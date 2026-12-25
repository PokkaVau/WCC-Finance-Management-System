/**
 * WCC Finance Management & Accounting System
 * Google Apps Script - Expense Logic
 */

function gasCreateExpense(payload, user) {
  var amount = Number(payload.amount);
  if (isNaN(amount) || amount <= 0 || !isFinite(amount) || amount > 100000000) {
    throw new Error('Invalid expense amount: must be a positive number up to ৳100,000,000');
  }

  var expId = generateUniqueId('WCC-EXP', GAS_CONFIG.SHEETS.EXPENSES);
  var txnId = generateUniqueId('WCC-TXN', GAS_CONFIG.SHEETS.TRANSACTIONS);
  var now = new Date().toISOString().substring(0, 19).replace('T', ' ');

  var isPersonal = !!payload.isMemberPersonalExpense;
  var status = isPersonal ? 'Pending Reimbursement' : 'Paid';
  var reimId = '';

  // If Member Personal Expense, automatically generate Reimbursement Record
  if (isPersonal) {
    reimId = generateUniqueId('WCC-REIM', GAS_CONFIG.SHEETS.REIMBURSEMENTS);
    var reimRow = [
      reimId,
      payload.memberId || '',
      payload.paidBy || '',
      expId,
      payload.activityId || '',
      payload.activityName || '',
      payload.category || '',
      payload.description || '',
      amount,
      payload.date || now.substring(0, 10),
      'Submitted',
      '',
      'Pending',
      '',
      '',
      payload.attachmentUrl || '',
      'Auto-created from Personal Expense entry'
    ];
    appendSheetRow(GAS_CONFIG.SHEETS.REIMBURSEMENTS, reimRow);
  }

  var expRow = [
    expId,
    payload.date,
    payload.activityId,
    payload.activityName,
    payload.category,
    payload.description,
    amount,
    payload.paymentMethod,
    payload.accountId || '',
    payload.accountName || (isPersonal ? 'Pending Reimbursement' : ''),
    payload.paidBy,
    payload.vendorOrMember || '',
    payload.referenceNumber || '',
    payload.attachmentUrl || '',
    status,
    isPersonal ? 'TRUE' : 'FALSE',
    reimId,
    payload.settledFromAdvanceId || '',
    user ? user.name : 'System',
    now,
    payload.remarks || ''
  ];
  appendSheetRow(GAS_CONFIG.SHEETS.EXPENSES, expRow);

  // Mirror into central Transactions ledger
  var txnRow = [
    txnId,
    payload.date,
    'Expense',
    payload.activityId,
    payload.activityName,
    payload.category,
    payload.description,
    Number(payload.amount),
    payload.paymentMethod,
    payload.accountId || '',
    payload.accountName || (isPersonal ? 'Pending Reimbursement' : ''),
    payload.paidBy,
    '',
    payload.vendorOrMember || '',
    payload.referenceNumber || '',
    status,
    payload.attachmentUrl || '',
    user ? user.name : 'System',
    now
  ];
  appendSheetRow(GAS_CONFIG.SHEETS.TRANSACTIONS, txnRow);

  gasLogAudit(user, 'Create Expense', 'Expenses', expId, 'Recorded expense of ৳' + payload.amount + ' for ' + payload.activityName);

  return {
    id: expId,
    expenseId: expId,
    transactionId: txnId,
    reimbursementId: reimId,
    date: payload.date,
    activityId: payload.activityId,
    activityName: payload.activityName,
    category: payload.category,
    description: payload.description,
    amount: Number(payload.amount),
    paymentMethod: payload.paymentMethod,
    accountId: payload.accountId || null,
    accountName: payload.accountName || (isPersonal ? 'Pending Reimbursement' : ''),
    paidBy: payload.paidBy,
    vendorOrMember: payload.vendorOrMember || '',
    referenceNumber: payload.referenceNumber || '',
    attachmentUrl: payload.attachmentUrl || '',
    status: status,
    isMemberPersonalExpense: isPersonal,
    settledFromAdvanceId: payload.settledFromAdvanceId || '',
    createdBy: user ? user.name : 'System',
    remarks: payload.remarks || ''
  };
}

function gasUpdateExpense(payload, user) {
  var expenseId = payload.expenseId || payload.id;
  if (!expenseId) throw new Error('Expense ID is required for update.');

  var amount = Number(payload.amount);
  if (isNaN(amount) || amount <= 0 || !isFinite(amount) || amount > 100000000) {
    throw new Error('Invalid expense amount: must be a positive number up to ৳100,000,000');
  }

  var expSheet = getSheet(GAS_CONFIG.SHEETS.EXPENSES);
  var expData = expSheet.getDataRange().getValues();
  var foundRow = -1;
  var reimId = '';

  var oldReimId = '';
  for (var i = 1; i < expData.length; i++) {
    if (String(expData[i][0] || '').trim() === String(expenseId).trim()) {
      foundRow = i + 1;
      oldReimId = String(expData[i][16] || '').trim();
      break;
    }
  }

  if (foundRow === -1) throw new Error('Expense not found with ID: ' + expenseId);

  var oldRow = expData[foundRow - 1];
  var oldWasPersonal = (oldRow[15] === true || String(oldRow[15]).toUpperCase() === 'TRUE');
  var isPersonal = !!payload.isMemberPersonalExpense;
  var status = isPersonal ? 'Pending Reimbursement' : 'Paid';
  var reimId = oldReimId;

  // Handle Personal <-> Direct transitions cleanly (prevent orphaned reimbursements)
  if (oldWasPersonal && !isPersonal) {
    deleteMatchingRows(GAS_CONFIG.SHEETS.REIMBURSEMENTS, function(row) {
      var matchId = reimId && String(row[0] || '').trim() === reimId;
      var matchExp = String(row[3] || '').trim() === String(expenseId).trim();
      return (matchId || matchExp) && String(row[10] || '').trim() !== 'Paid';
    });
    reimId = '';
  } else if (!oldWasPersonal && isPersonal && !reimId) {
    reimId = generateUniqueId('WCC-REIM', GAS_CONFIG.SHEETS.REIMBURSEMENTS);
    appendSheetRow(GAS_CONFIG.SHEETS.REIMBURSEMENTS, [
      reimId,
      payload.memberId || '',
      payload.paidBy || '',
      expenseId,
      payload.activityId || '',
      payload.activityName || '',
      payload.category || '',
      payload.description || '',
      amount,
      payload.date || new Date().toISOString().substring(0, 10),
      'Submitted',
      '',
      'Pending',
      '',
      '',
      oldRow[13] || '',
      'Auto-created when expense switched to Personal Payment'
    ]);
  } else if (isPersonal && reimId) {
    var reimSheet = getSheet(GAS_CONFIG.SHEETS.REIMBURSEMENTS);
    var reimData = reimSheet.getDataRange().getValues();
    for (var r = 1; r < reimData.length; r++) {
      if (String(reimData[r][0] || '').trim() === reimId || String(reimData[r][3] || '').trim() === String(expenseId).trim()) {
        var rr = reimData[r].slice();
        if (String(rr[10] || '').trim() === 'Paid') {
          status = 'Paid'; // Preserve Paid status if reimbursement was already disbursed
        }
        if (payload.memberId !== undefined) rr[1] = payload.memberId || '';
        if (payload.paidBy) rr[2] = payload.paidBy;
        rr[4] = payload.activityId;
        rr[5] = payload.activityName;
        rr[6] = payload.category;
        rr[7] = payload.description;
        rr[8] = amount;
        reimSheet.getRange(r + 1, 1, 1, rr.length).setValues([rr]);
        break;
      }
    }
  }

  var oldRecord = {
    id: oldRow[0],
    date: oldRow[1],
    activityId: oldRow[2],
    description: oldRow[5],
    amount: oldRow[6],
    referenceNumber: oldRow[12]
  };

  // Batch-update Expenses row in a single RPC call
  var updatedExpRow = [
    oldRow[0],
    payload.date,
    payload.activityId,
    payload.activityName,
    payload.category,
    payload.description,
    amount,
    payload.paymentMethod,
    isPersonal ? (status === 'Paid' ? (oldRow[8] || '') : '') : (payload.accountId || ''),
    isPersonal ? (status === 'Paid' ? (oldRow[9] || '') : 'Pending Reimbursement') : (payload.accountName || ''),
    payload.paidBy,
    payload.vendorOrMember || '',
    payload.referenceNumber || '',
    oldRow[13] || '',
    status,
    isPersonal ? 'TRUE' : 'FALSE',
    reimId,
    oldRow[17] || '',
    oldRow[18] || '',
    oldRow[19] || '',
    payload.remarks !== undefined ? payload.remarks : (oldRow[20] || '')
  ];
  expSheet.getRange(foundRow, 1, 1, updatedExpRow.length).setValues([updatedExpRow]);

  // Sync with Transactions Sheet safely in a single RPC call
  var txnSheet = getSheet(GAS_CONFIG.SHEETS.TRANSACTIONS);
  var txnData = txnSheet.getDataRange().getValues();
  for (var t = 1; t < txnData.length; t++) {
    if (matchesTransactionRow(txnData[t], 'Expense', oldRecord)) {
      var tr = txnData[t].slice();
      tr[1] = payload.date;
      tr[3] = payload.activityId;
      tr[4] = payload.activityName;
      tr[5] = payload.category;
      tr[6] = payload.description;
      tr[7] = amount;
      tr[8] = payload.paymentMethod;
      tr[9] = updatedExpRow[8];
      tr[10] = updatedExpRow[9];
      tr[11] = payload.paidBy;
      tr[13] = payload.vendorOrMember || '';
      tr[14] = payload.referenceNumber || '';
      tr[15] = status;
      txnSheet.getRange(t + 1, 1, 1, tr.length).setValues([tr]);
      break;
    }
  }

  gasLogAudit(user, 'Update Expense', 'Expenses', expenseId, 'Updated expense to ৳' + amount + ' for ' + payload.activityName);

  return {
    success: true,
    id: expenseId,
    reimbursementId: reimId,
    status: status,
    amount: amount,
    activityName: payload.activityName
  };
}

function gasDeleteExpense(payload, user) {
  var expenseId = payload.expenseId || payload.id;
  if (!expenseId) throw new Error('Expense ID is required for deletion.');

  var deleted = deleteMatchingRows(GAS_CONFIG.SHEETS.EXPENSES, function(row) {
    return String(row[0] || '') === String(expenseId);
  });

  if (deleted.length === 0) throw new Error('Expense not found with ID: ' + expenseId);

  var oldRow = deleted[0];
  var reimId = String(oldRow[16] || '');
  var oldRecord = {
    id: oldRow[0],
    date: oldRow[1],
    activityId: oldRow[2],
    description: oldRow[5],
    amount: oldRow[6],
    referenceNumber: oldRow[12]
  };

  // Delete linked reimbursement row if any
  if (reimId) {
    deleteMatchingRows(GAS_CONFIG.SHEETS.REIMBURSEMENTS, function(row) {
      return String(row[0] || '') === reimId || String(row[3] || '') === String(expenseId);
    });
  } else {
    deleteMatchingRows(GAS_CONFIG.SHEETS.REIMBURSEMENTS, function(row) {
      return String(row[3] || '') === String(expenseId);
    });
  }

  // Delete matching transaction row (stop after first match)
  var matchedTxn = false;
  deleteMatchingRows(GAS_CONFIG.SHEETS.TRANSACTIONS, function(row) {
    if (matchedTxn) return false;
    if (matchesTransactionRow(row, 'Expense', oldRecord)) {
      matchedTxn = true;
      return true;
    }
    return false;
  });

  gasLogAudit(user, 'Delete Expense', 'Expenses', expenseId, 'Deleted expense of ৳' + Number(oldRow[6] || 0) + ' for ' + (oldRow[3] || 'Unknown'));

  return {
    success: true,
    id: expenseId,
    deletedAmount: Number(oldRow[6] || 0),
    reimbursementId: reimId
  };
}
