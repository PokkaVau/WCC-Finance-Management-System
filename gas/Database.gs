/**
 * WCC Finance Management & Accounting System
 * Google Apps Script - Database Engine & Auto Schema Initializer
 */

var _cachedSS = null;
var _cachedSheets = {};

function getSpreadsheet() {
  if (_cachedSS) return _cachedSS;
  if (GAS_CONFIG.SPREADSHEET_ID && GAS_CONFIG.SPREADSHEET_ID.trim() !== '') {
    _cachedSS = SpreadsheetApp.openById(GAS_CONFIG.SPREADSHEET_ID);
  } else {
    _cachedSS = SpreadsheetApp.getActiveSpreadsheet();
  }
  return _cachedSS;
}

function getSheet(sheetName) {
  if (_cachedSheets[sheetName]) return _cachedSheets[sheetName];
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  _cachedSheets[sheetName] = sheet;
  return sheet;
}

/**
 * Execute callback under a single ScriptLock (avoids redundant waitLock calls)
 */
var _lockDepth = 0;
function withScriptLock(fn, timeoutMs) {
  if (_lockDepth > 0) {
    return fn();
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(timeoutMs || 15000);
  _lockDepth++;
  try {
    return fn();
  } finally {
    _lockDepth--;
    lock.releaseLock();
  }
}

/**
 * Generate Guaranteed Unique Sequential ID (safe even after row deletions)
 * e.g., WCC-TXN-2026-000001
 */
function generateUniqueId(prefix, sheetName) {
  var year = new Date().getFullYear();
  var sheet = getSheet(sheetName);
  var lastRow = sheet.getLastRow();
  var maxNum = 0;

  if (lastRow > 1) {
    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    var targetPrefix = prefix + '-' + year + '-';
    for (var i = 0; i < ids.length; i++) {
      var val = String(ids[i][0] || '');
      if (val.indexOf(targetPrefix) === 0) {
        var num = parseInt(val.substring(targetPrefix.length), 10);
        if (!isNaN(num) && num > maxNum) maxNum = num;
      }
    }
  }

  var nextNum = maxNum + 1;
  var paddedNum = ('000000' + nextNum).slice(-6);
  return prefix + '-' + year + '-' + paddedNum;
}

/**
 * Delete all rows matching predicateFn(rowArray) efficiently bottom-to-top
 * using contiguous sheet.deleteRows(startRow, count) calls.
 * Returns array of deleted row arrays.
 */
function deleteMatchingRows(sheetName, predicateFn) {
  var sheet = getSheet(sheetName);
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  var data = sheet.getDataRange().getValues();
  var indicesToDelete = [];
  var deletedRows = [];

  for (var i = 1; i < data.length; i++) {
    if (predicateFn(data[i])) {
      indicesToDelete.push(i + 1); // 1-based sheet row
      deletedRows.push(data[i]);
    }
  }

  if (indicesToDelete.length === 0) return [];

  // Delete contiguous ranges bottom-to-top to keep row indices valid
  var rangeEnd = indicesToDelete[indicesToDelete.length - 1];
  var rangeStart = rangeEnd;

  for (var j = indicesToDelete.length - 2; j >= 0; j--) {
    if (indicesToDelete[j] === rangeStart - 1) {
      rangeStart = indicesToDelete[j];
    } else {
      sheet.deleteRows(rangeStart, rangeEnd - rangeStart + 1);
      rangeEnd = indicesToDelete[j];
      rangeStart = rangeEnd;
    }
  }
  sheet.deleteRows(rangeStart, rangeEnd - rangeStart + 1);

  return deletedRows;
}

/**
 * Match a transaction row safely without ever matching empty reference numbers.
 */
function matchesTransactionRow(txnRow, type, record) {
  var txnId = String(txnRow[0] || '').trim();
  var recId = String(record.id || '').trim();
  if (recId && txnId === recId) return true;
  if (String(txnRow[2] || '').trim() !== type) return false;

  var txnDate = normalizeSheetDate(txnRow[1]);
  var recDate = normalizeSheetDate(record.date);
  var txnAmount = Number(txnRow[7] || 0);
  var recAmount = Number(record.amount || 0);
  var txnRef = String(txnRow[14] || '').trim();
  var recRef = String(record.referenceNumber || '').trim();

  if (recRef && txnRef === recRef && Math.abs(txnAmount - recAmount) < 0.01) {
    return true;
  }

  if (txnDate && recDate && txnDate === recDate && Math.abs(txnAmount - recAmount) < 0.01) {
    if (type === 'Expense') {
      return String(txnRow[6] || '').trim() === String(record.description || '').trim() &&
             String(txnRow[3] || '').trim() === String(record.activityId || '').trim();
    }
    if (type === 'Income') {
      return String(txnRow[12] || '').trim() === String(record.sourceOrDonor || '').trim();
    }
  }
  return false;
}

function getSheetTimeZone() {
  try {
    return getSpreadsheet().getSpreadsheetTimeZone() || Session.getScriptTimeZone() || 'Asia/Dhaka';
  } catch (e) {
    return Session.getScriptTimeZone() || 'Asia/Dhaka';
  }
}

function normalizeSheetDate(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, getSheetTimeZone(), 'yyyy-MM-dd');
  }
  var s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.substring(0, 10);
  return s;
}

function normalizeSheetTimestamp(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return Utilities.formatDate(val, getSheetTimeZone(), 'yyyy-MM-dd HH:mm:ss');
  }
  return String(val).trim();
}

function roundMoney(val) {
  return Math.round((Number(val || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Recompute and persist derived balances in Accounts, Activities, and Members sheets
 * directly from authoritative ledger rows (prevents balance drift permanently).
 */
function syncDerivedBalancesOnServer() {
  var incData = getSheet(GAS_CONFIG.SHEETS.INCOME).getDataRange().getValues();
  var expData = getSheet(GAS_CONFIG.SHEETS.EXPENSES).getDataRange().getValues();
  var reimData = getSheet(GAS_CONFIG.SHEETS.REIMBURSEMENTS).getDataRange().getValues();
  var advData = getSheet(GAS_CONFIG.SHEETS.ADVANCES).getDataRange().getValues();
  var setData = getSheet(GAS_CONFIG.SHEETS.ADVANCE_SETTLEMENTS).getDataRange().getValues();

  // Map reimbursements by expenseId and id to avoid double-counting personal expenses
  var reimByExpenseId = {};
  for (var ri = 1; ri < reimData.length; ri++) {
    var rExpId = String(reimData[ri][3] || '').trim();
    if (rExpId) reimByExpenseId[rExpId] = reimData[ri];
  }

  // 1. Account balances
  var accSheet = getSheet(GAS_CONFIG.SHEETS.ACCOUNTS);
  if (accSheet.getLastRow() > 1) {
    var accData = accSheet.getDataRange().getValues();
    var accDelta = {};
    var addDelta = function(accId, amt) {
      var id = String(accId || '').trim();
      if (!id) return;
      accDelta[id] = (accDelta[id] || 0) + Number(amt || 0);
    };

    for (var i = 1; i < incData.length; i++) {
      addDelta(incData[i][8], Number(incData[i][6] || 0));
    }
    for (var e = 1; e < expData.length; e++) {
      var expId = String(expData[e][0] || '').trim();
      var isPersonal = expData[e][15] === true || String(expData[e][15]).toUpperCase() === 'TRUE';
      var expStatus = String(expData[e][14] || '').trim();
      if (!isPersonal) {
        addDelta(expData[e][8], -Number(expData[e][6] || 0));
      } else if (!reimByExpenseId[expId] && expStatus === 'Paid' && expData[e][8]) {
        addDelta(expData[e][8], -Number(expData[e][6] || 0));
      }
    }
    for (var r = 1; r < reimData.length; r++) {
      if (String(reimData[r][10] || '').trim() === 'Paid') {
        addDelta(reimData[r][13], -Number(reimData[r][8] || 0));
      }
    }
    for (var a = 1; a < advData.length; a++) {
      addDelta(advData[a][9], -Number(advData[a][6] || 0));
    }
    for (var s = 1; s < setData.length; s++) {
      var diff = Number(setData[s][6] || 0) - Number(setData[s][7] || 0);
      if (diff > 0) {
        addDelta(setData[s][10], diff);
      }
    }

    var newBalances = [];
    var accChanged = false;
    for (var ai = 1; ai < accData.length; ai++) {
      var aId = String(accData[ai][0] || '').trim();
      var opening = Number(accData[ai][5] || 0);
      var computed = roundMoney(opening + (accDelta[aId] || 0));
      var current = roundMoney(accData[ai][6] || 0);
      if (Math.abs(computed - current) > 0.001) accChanged = true;
      newBalances.push([computed]);
    }
    if (accChanged && newBalances.length > 0) {
      accSheet.getRange(2, 7, newBalances.length, 1).setValues(newBalances);
    }
  }

  // 2. Activity Actual_Expense (Column I -> index 8)
  var actSheet = getSheet(GAS_CONFIG.SHEETS.ACTIVITIES);
  if (actSheet.getLastRow() > 1) {
    var actData = actSheet.getDataRange().getValues();
    var actExpTotals = {};
    for (var e2 = 1; e2 < expData.length; e2++) {
      var exActId = String(expData[e2][2] || '').trim();
      if (exActId) {
        actExpTotals[exActId] = (actExpTotals[exActId] || 0) + Number(expData[e2][6] || 0);
      }
    }
    var newActTotals = [];
    var actChanged = false;
    for (var k = 1; k < actData.length; k++) {
      var actKey = String(actData[k][0] || '').trim();
      var compExp = roundMoney(actExpTotals[actKey] || 0);
      var curExp = roundMoney(actData[k][8] || 0);
      if (Math.abs(compExp - curExp) > 0.001) actChanged = true;
      newActTotals.push([compExp]);
    }
    if (actChanged && newActTotals.length > 0) {
      actSheet.getRange(2, 9, newActTotals.length, 1).setValues(newActTotals);
    }
  }

  // 3. Member derived metrics (Cols J..M -> indices 9..12)
  var mbrSheet = getSheet(GAS_CONFIG.SHEETS.MEMBERS);
  if (mbrSheet.getLastRow() > 1) {
    var mbrData = mbrSheet.getDataRange().getValues();
    var mbrNameToId = {};
    var mbrStats = {};
    for (var mi = 1; mi < mbrData.length; mi++) {
      var mId = String(mbrData[mi][0] || '').trim();
      var mName = String(mbrData[mi][1] || '').trim().toLowerCase();
      if (mId) {
        mbrStats[mId] = { personal: 0, reimbursed: 0, outstanding: 0, activeAdvances: 0 };
        if (mName) mbrNameToId[mName] = mId;
      }
    }
    var resolveMbr = function(id, name) {
      var tid = String(id || '').trim();
      if (tid && mbrStats[tid]) return mbrStats[tid];
      var tname = String(name || '').trim().toLowerCase();
      if (tname && mbrNameToId[tname]) return mbrStats[mbrNameToId[tname]];
      return null;
    };

    for (var e3 = 1; e3 < expData.length; e3++) {
      var isP = expData[e3][15] === true || String(expData[e3][15]).toUpperCase() === 'TRUE';
      if (isP) {
        var rMatch = reimByExpenseId[String(expData[e3][0] || '').trim()];
        var ms = resolveMbr(rMatch ? rMatch[1] : '', expData[e3][10]);
        if (ms) ms.personal += Number(expData[e3][6] || 0);
      }
    }
    for (var r2 = 1; r2 < reimData.length; r2++) {
      var ms2 = resolveMbr(reimData[r2][1], reimData[r2][2]);
      if (!ms2) continue;
      var st = String(reimData[r2][10] || '').trim();
      var amt = Number(reimData[r2][8] || 0);
      if (st === 'Paid') ms2.reimbursed += amt;
      else if (st !== 'Rejected') ms2.outstanding += amt;
    }
    for (var a2 = 1; a2 < advData.length; a2++) {
      var ast = String(advData[a2][12] || '').trim();
      if (ast !== 'Settled' && ast !== 'Closed') {
        var ms3 = resolveMbr(advData[a2][1], advData[a2][2]);
        if (ms3) ms3.activeAdvances += Number(advData[a2][6] || 0);
      }
    }

    var newMbrCols = [];
    var mbrChanged = false;
    for (var mj = 1; mj < mbrData.length; mj++) {
      var mid = String(mbrData[mj][0] || '').trim();
      var stObj = mbrStats[mid] || { personal: 0, reimbursed: 0, outstanding: 0, activeAdvances: 0 };
      var rowVals = [
        roundMoney(stObj.personal),
        roundMoney(stObj.reimbursed),
        roundMoney(stObj.outstanding),
        roundMoney(stObj.activeAdvances)
      ];
      for (var c = 0; c < 4; c++) {
        if (Math.abs(rowVals[c] - roundMoney(mbrData[mj][9 + c] || 0)) > 0.001) {
          mbrChanged = true;
        }
      }
      newMbrCols.push(rowVals);
    }
    if (mbrChanged && newMbrCols.length > 0) {
      mbrSheet.getRange(2, 10, newMbrCols.length, 4).setValues(newMbrCols);
    }
  }
}

/**
 * Read Entire Sheet Data as Array of Objects (Primary Key protected + Foreign Keys mapped)
 */
function readSheetData(sheetName) {
  var sheet = getSheet(sheetName);
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];

  var headers = data[0];
  var rows = [];

  // Map every column header to its distinct camelCase key (NEVER overwrite primary key 'id'!)
  var headerMap = {
    // IDs (foreign & entity keys — column 0 always sets rowObj.id)
    'Vendor_ID': 'vendorId',
    'Expense_ID': 'expenseId',
    'Income_ID': 'incomeId',
    'Activity_ID': 'activityId',
    'Project_ID': 'projectId',
    'Program_ID': 'programId',
    'Meeting_ID': 'meetingId',
    'Account_ID': 'accountId',
    'Member_ID': 'memberId',
    'Category_ID': 'categoryId',
    'Reimbursement_ID': 'reimbursementId',
    'Advance_ID': 'advanceId',
    'Settlement_ID': 'settlementId',
    'Transaction_ID': 'transactionId',
    'Attachment_ID': 'attachmentId',
    'User_ID': 'userId',
    'Approval_ID': 'approvalId',
    'Log_ID': 'logId',
    'Budget_ID': 'budgetId',

    // Fields
    'Name': 'name',
    'Meeting_Title': 'name',
    'Service_Type': 'serviceType',
    'Contact_Person': 'contactPerson',
    'Phone': 'phone',
    'Email': 'email',
    'Address': 'address',
    'Total_Transactions': 'totalTransactions',
    'Total_Paid': 'totalPaid',
    'Outstanding_Balance': 'outstanding',
    'Current_Outstanding': 'currentOutstanding',
    'Date': 'date',
    'Type': 'type',
    'Activity_Name': 'activityName',
    'Category': 'category',
    'Description': 'description',
    'Amount': 'amount',
    'Payment_Method': 'paymentMethod',
    'Account_Name': 'accountName',
    'Paid_By': 'paidBy',
    'Received_From': 'receivedFrom',
    'Vendor_Or_Member': 'vendorOrMember',
    'Reference_No': 'referenceNumber',
    'Status': 'status',
    'Attachment_URL': 'attachmentUrl',
    'Created_By': 'createdBy',
    'Created_Date': 'createdDate',
    'Remarks': 'remarks',
    'Notes': 'notes',
    'Is_Personal_Expense': 'isMemberPersonalExpense',
    'Settled_From_Advance_ID': 'settledFromAdvanceId',
    'Income_Type': 'incomeType',
    'Source_Or_Donor': 'sourceOrDonor',
    'Supporting_Doc_URL': 'supportingDocUrl',
    'Start_Date': 'startDate',
    'End_Date': 'endDate',
    'Location': 'location',
    'Budget': 'budget',
    'Actual_Expense': 'actualExpense',
    'Responsible_Person': 'responsiblePerson',
    'Lead_Person': 'responsiblePerson',
    'Organizer': 'responsiblePerson',
    'Designation': 'designation',
    'Bank_Name': 'bankName',
    'Bank_Account_No': 'accountNumber',
    'MFS_Type': 'mfsType',
    'MFS_Number': 'mfsNumber',
    'Total_Personal_Expenses': 'totalPersonalExpenses',
    'Total_Reimbursed': 'totalReimbursed',
    'Active_Advances': 'activeAdvances',
    'Account_Type': 'accountType',
    'Account_Number': 'accountNumber',
    'Opening_Balance': 'openingBalance',
    'Current_Balance': 'currentBalance',
    'Branch_Name': 'branchName',
    'Routing_Number': 'routingNumber',
    'Allocated_Budget': 'allocatedBudget',
    'Spent_Amount': 'spentAmount',
    'Variance': 'variance',
    'Member_Name': 'memberName',
    'Request_Date': 'requestDate',
    'Approval_Status': 'approvalStatus',
    'Payment_Date': 'paymentDate',
    'Payment_Account_ID': 'paymentAccountId',
    'Payment_Reference': 'paymentReference',
    'Bill_URL': 'billUrl',
    'Purpose': 'purpose',
    'Advance_Amount': 'advanceAmount',
    'Disbursement_Date': 'disbursementDate',
    'Actual_Expense_Submitted': 'actualExpenseSubmitted',
    'Settlement_Balance': 'settlementBalance',
    'Settlement_Type': 'settlementType',
    'Approved_By': 'approvedBy',
    'Settlement_Action': 'settlementAction',
    'Refund_Account_ID': 'refundAccountId',
    'Refund_Account_Name': 'refundAccountName',
    'Settlement_Date': 'settlementDate',
    'Supporting_Expenses_List': 'supportingExpensesList',
    'Settled_By': 'settledBy',
    'File_Name': 'fileName',
    'Drive_File_ID': 'driveFileId',
    'Drive_URL': 'driveUrl',
    'MIME_Type': 'mimeType',
    'Role': 'role',
    'Timestamp': 'timestamp',
    'User': 'user',
    'Action': 'action',
    'Module': 'module',
    'Record_ID': 'recordId',
    'Details': 'details',
    'Metric_Key': 'metricKey',
    'Metric_Name': 'metricName',
    'Value': 'value',
    'Last_Updated': 'lastUpdated'
  };

  var numericFields = [
    'amount', 'budget', 'actualExpense', 'openingBalance', 'currentBalance',
    'outstanding', 'totalTransactions', 'totalPaid', 'totalPersonalExpenses',
    'totalReimbursed', 'currentOutstanding', 'activeAdvances', 'advanceAmount',
    'actualExpenseSubmitted', 'settlementBalance', 'variance', 'allocatedBudget', 'spentAmount'
  ];

  var dateFields = [
    'date', 'startDate', 'endDate', 'requestDate', 'paymentDate',
    'disbursementDate', 'settlementDate', 'uploadDate'
  ];

  var timestampFields = ['timestamp', 'createdDate', 'lastUpdated'];

  var idFields = [
    'vendorId', 'expenseId', 'incomeId', 'activityId', 'projectId', 'programId',
    'meetingId', 'accountId', 'memberId', 'categoryId', 'reimbursementId',
    'advanceId', 'settlementId', 'transactionId', 'attachmentId', 'userId',
    'approvalId', 'logId', 'budgetId', 'paymentAccountId', 'refundAccountId',
    'settledFromAdvanceId', 'recordId'
  ];

  for (var i = 1; i < data.length; i++) {
    var rowObj = {};
    var hasContent = false;

    for (var j = 0; j < headers.length; j++) {
      var headerKey = String(headers[j] || '').trim();
      var val = data[i][j];

      if (val !== '' && val !== null && val !== undefined) {
        hasContent = true;
      }

      // Preserve raw key (with safe date formatting if Date object)
      var rawVal = (val instanceof Date) ? normalizeSheetDate(val) : val;
      rowObj[headerKey] = rawVal;

      // Map to camelCase normalized key
      var camelKey = headerMap[headerKey] || headerKey;

      // Type casting
      if (numericFields.indexOf(camelKey) !== -1) {
        rowObj[camelKey] = Number(val || 0);
      } else if (camelKey === 'isMemberPersonalExpense') {
        rowObj[camelKey] = (val === true || String(val).toUpperCase() === 'TRUE');
      } else if (dateFields.indexOf(camelKey) !== -1) {
        rowObj[camelKey] = normalizeSheetDate(val);
      } else if (timestampFields.indexOf(camelKey) !== -1) {
        rowObj[camelKey] = normalizeSheetTimestamp(val);
      } else if (idFields.indexOf(camelKey) !== -1) {
        rowObj[camelKey] = val !== null && val !== undefined ? String(val).trim() : '';
      } else {
        rowObj[camelKey] = val;
      }

      // Column 0 is ALWAYS the authoritative primary key 'id' (never overwritten by later FK columns)
      if (j === 0) {
        rowObj.id = val !== null && val !== undefined ? String(val).trim() : '';
      }
    }

    if (hasContent) {
      // Security: Scrub sensitive credentials if reading Users table
      if (sheetName === GAS_CONFIG.SHEETS.USERS) {
        delete rowObj['password'];
        delete rowObj['Password'];
        delete rowObj['newPassword'];
      }
      // Fallback ID only if col 0 was genuinely empty
      if (!rowObj.id) {
        rowObj.id = 'ROW-' + i;
      }
      rows.push(rowObj);
    }
  }
  return rows;
}

/**
 * Append Row to Sheet (reuses active ScriptLock when already inside withScriptLock)
 */
function appendSheetRow(sheetName, rowArray) {
  withScriptLock(function() {
    var sheet = getSheet(sheetName);
    sheet.appendRow(rowArray);
  }, 15000);
}

/**
 * AUTOMATED DATABASE SETUP: Creates and styles all 21 sheets with required headers!
 * Run this function once from Google Apps Script editor.
 */
function initDatabase() {
  var ss = getSpreadsheet();

  var schema = {
    'Dashboard_Data': ['Metric_Key', 'Metric_Name', 'Value', 'Last_Updated'],
    'Transactions': ['Transaction_ID', 'Date', 'Type', 'Activity_ID', 'Activity_Name', 'Category', 'Description', 'Amount', 'Payment_Method', 'Account_ID', 'Account_Name', 'Paid_By', 'Received_From', 'Vendor_Or_Member', 'Reference_No', 'Status', 'Attachment_URL', 'Created_By', 'Created_Date'],
    'Income': ['Income_ID', 'Date', 'Income_Type', 'Source_Or_Donor', 'Activity_ID', 'Activity_Name', 'Amount', 'Payment_Method', 'Account_ID', 'Account_Name', 'Reference_No', 'Supporting_Doc_URL', 'Remarks', 'Created_By', 'Created_Date'],
    'Expenses': ['Expense_ID', 'Date', 'Activity_ID', 'Activity_Name', 'Category', 'Description', 'Amount', 'Payment_Method', 'Account_ID', 'Account_Name', 'Paid_By', 'Vendor_Or_Member', 'Reference_No', 'Attachment_URL', 'Status', 'Is_Personal_Expense', 'Reimbursement_ID', 'Settled_From_Advance_ID', 'Created_By', 'Created_Date', 'Remarks'],
    'Activities': ['Activity_ID', 'Name', 'Type', 'Start_Date', 'End_Date', 'Location', 'Description', 'Budget', 'Actual_Expense', 'Responsible_Person', 'Status', 'Created_Date', 'Notes'],
    'Projects': ['Project_ID', 'Name', 'Description', 'Start_Date', 'End_Date', 'Budget', 'Actual_Expense', 'Responsible_Person', 'Status', 'Notes'],
    'Programs': ['Program_ID', 'Name', 'Description', 'Lead_Person', 'Annual_Budget', 'Status'],
    'Meetings': ['Meeting_ID', 'Meeting_Title', 'Date', 'Location', 'Total_Expense', 'Organizer', 'Status', 'Notes'],
    'Categories': ['Category_ID', 'Name', 'Type', 'Status'],
    'Vendors': ['Vendor_ID', 'Name', 'Service_Type', 'Contact_Person', 'Phone', 'Email', 'Address', 'Total_Transactions', 'Total_Paid', 'Outstanding_Balance'],
    'Members': ['Member_ID', 'Name', 'Designation', 'Email', 'Phone', 'Bank_Name', 'Bank_Account_No', 'MFS_Type', 'MFS_Number', 'Total_Personal_Expenses', 'Total_Reimbursed', 'Current_Outstanding', 'Active_Advances'],
    'Accounts': ['Account_ID', 'Name', 'Account_Type', 'Account_Number', 'Bank_Name', 'Opening_Balance', 'Current_Balance', 'Status', 'Branch_Name', 'Routing_Number', 'Notes', 'Created_By', 'Created_Date'],
    'Budgets': ['Budget_ID', 'Activity_ID', 'Category', 'Allocated_Budget', 'Spent_Amount', 'Variance'],
    'Reimbursements': ['Reimbursement_ID', 'Member_ID', 'Member_Name', 'Expense_ID', 'Activity_ID', 'Activity_Name', 'Category', 'Description', 'Amount', 'Request_Date', 'Approval_Status', 'Payment_Date', 'Payment_Method', 'Payment_Account_ID', 'Payment_Reference', 'Bill_URL', 'Notes'],
    'Advances': ['Advance_ID', 'Member_ID', 'Member_Name', 'Activity_ID', 'Activity_Name', 'Purpose', 'Advance_Amount', 'Disbursement_Date', 'Payment_Method', 'Account_ID', 'Account_Name', 'Payment_Reference', 'Status', 'Actual_Expense_Submitted', 'Settlement_Balance', 'Settlement_Type', 'Settlement_ID', 'Approved_By', 'Notes'],
    'Advance_Settlements': ['Settlement_ID', 'Advance_ID', 'Member_ID', 'Member_Name', 'Activity_ID', 'Activity_Name', 'Advance_Amount', 'Actual_Expense', 'Variance', 'Settlement_Action', 'Refund_Account_ID', 'Refund_Account_Name', 'Settlement_Date', 'Supporting_Expenses_List', 'Status', 'Settled_By', 'Notes'],
    'Attachments': ['Attachment_ID', 'File_Name', 'Drive_File_ID', 'Drive_URL', 'MIME_Type', 'Transaction_ID', 'Activity_ID', 'Uploaded_By', 'Upload_Date'],
    'Users': ['User_ID', 'Name', 'Email', 'Role', 'Phone', 'Status'],
    'Approvals': ['Approval_ID', 'Module', 'Record_ID', 'Submitted_By', 'Reviewed_By', 'Approval_Status', 'Timestamp', 'Comments'],
    'Audit_Log': ['Log_ID', 'Timestamp', 'User', 'Role', 'Action', 'Module', 'Record_ID', 'Details'],
    'Settings': ['Setting_Key', 'Setting_Value', 'Description']
  };

  for (var sheetName in schema) {
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
    }

    var headers = schema[sheetName];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    
    // Style Header Row (Deep Crimson background with white text)
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setBackground('#B62A35');
    headerRange.setFontColor('#FFFFFF');
    headerRange.setFontWeight('bold');
    headerRange.setFontFamily('Inter');
    sheet.setFrozenRows(1);
  }

  Logger.log('WCC Database initialized successfully with all 21 sheets.');
}
