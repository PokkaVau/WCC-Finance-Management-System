/**
 * WCC Finance Management & Accounting System
 * Google Apps Script - Income Logic
 */

function gasCreateIncome(payload, user) {
  var amount = Number(payload.amount);
  if (isNaN(amount) || amount <= 0 || !isFinite(amount) || amount > 100000000) {
    throw new Error('Invalid income amount: must be a positive number up to ৳100,000,000');
  }

  var incId = generateUniqueId('WCC-INC', GAS_CONFIG.SHEETS.INCOME);
  var txnId = generateUniqueId('WCC-TXN', GAS_CONFIG.SHEETS.TRANSACTIONS);
  var now = new Date().toISOString().substring(0, 19).replace('T', ' ');

  var incRow = [
    incId,
    payload.date,
    payload.incomeType,
    payload.sourceOrDonor,
    payload.activityId || '',
    payload.activityName || 'General Fund',
    amount,
    payload.paymentMethod,
    payload.accountId || '',
    payload.accountName || '',
    payload.referenceNumber || '',
    payload.supportingDocUrl || '',
    payload.remarks || '',
    user ? user.name : 'System',
    now
  ];
  appendSheetRow(GAS_CONFIG.SHEETS.INCOME, incRow);

  var txnRow = [
    txnId,
    payload.date,
    'Income',
    payload.activityId || '',
    payload.activityName || 'General Fund',
    payload.incomeType,
    'Income received from ' + payload.sourceOrDonor,
    amount,
    payload.paymentMethod,
    payload.accountId || '',
    payload.accountName || '',
    '',
    payload.sourceOrDonor,
    payload.sourceOrDonor,
    payload.referenceNumber || '',
    'Paid',
    payload.supportingDocUrl || '',
    user ? user.name : 'System',
    now
  ];
  appendSheetRow(GAS_CONFIG.SHEETS.TRANSACTIONS, txnRow);

  gasLogAudit(user, 'Create Income', 'Income', incId, 'Received ৳' + amount + ' from ' + payload.sourceOrDonor);

  return {
    id: incId,
    incomeId: incId,
    transactionId: txnId,
    date: payload.date,
    incomeType: payload.incomeType,
    sourceOrDonor: payload.sourceOrDonor,
    activityId: payload.activityId || null,
    activityName: payload.activityName || 'General Fund',
    amount: Number(payload.amount),
    paymentMethod: payload.paymentMethod,
    accountId: payload.accountId || null,
    accountName: payload.accountName || '',
    referenceNumber: payload.referenceNumber || '',
    supportingDocUrl: payload.supportingDocUrl || '',
    remarks: payload.remarks || '',
    createdBy: user ? user.name : 'System'
  };
}

function gasUpdateIncome(payload, user) {
  var incomeId = payload.incomeId || payload.id;
  if (!incomeId) throw new Error('Income ID is required for update.');

  var amount = Number(payload.amount);
  if (isNaN(amount) || amount <= 0 || !isFinite(amount) || amount > 100000000) {
    throw new Error('Invalid income amount: must be a positive number up to ৳100,000,000');
  }

  var incSheet = getSheet(GAS_CONFIG.SHEETS.INCOME);
  var incData = incSheet.getDataRange().getValues();
  var foundRow = -1;

  for (var i = 1; i < incData.length; i++) {
    if (String(incData[i][0] || '').trim() === String(incomeId).trim()) {
      foundRow = i + 1;
      break;
    }
  }

  if (foundRow === -1) throw new Error('Income record not found with ID: ' + incomeId);

  var oldRow = incData[foundRow - 1];
  var oldRecord = {
    id: oldRow[0],
    date: oldRow[1],
    sourceOrDonor: oldRow[3],
    activityId: oldRow[4],
    amount: oldRow[6],
    referenceNumber: oldRow[10]
  };

  // Batch-update entire Income row in a single RPC call
  var updatedIncRow = [
    oldRow[0],
    payload.date,
    payload.incomeType,
    payload.sourceOrDonor,
    payload.activityId || '',
    payload.activityName || 'General Fund',
    amount,
    payload.paymentMethod,
    payload.accountId || '',
    payload.accountName || '',
    payload.referenceNumber !== undefined ? payload.referenceNumber : (oldRow[10] || ''),
    oldRow[11] || '',
    payload.remarks !== undefined ? payload.remarks : (oldRow[12] || ''),
    oldRow[13] || '',
    oldRow[14] || ''
  ];
  incSheet.getRange(foundRow, 1, 1, updatedIncRow.length).setValues([updatedIncRow]);

  // Sync matching row in Transactions sheet in a single RPC call
  var txnSheet = getSheet(GAS_CONFIG.SHEETS.TRANSACTIONS);
  var txnData = txnSheet.getDataRange().getValues();
  for (var t = 1; t < txnData.length; t++) {
    if (matchesTransactionRow(txnData[t], 'Income', oldRecord)) {
      var tr = txnData[t].slice();
      tr[1] = payload.date;
      tr[3] = payload.activityId || '';
      tr[4] = payload.activityName || 'General Fund';
      tr[5] = payload.incomeType;
      tr[6] = 'Income from ' + payload.sourceOrDonor;
      tr[7] = amount;
      tr[8] = payload.paymentMethod;
      tr[9] = payload.accountId || '';
      tr[10] = payload.accountName || '';
      tr[12] = payload.sourceOrDonor;
      tr[13] = payload.sourceOrDonor;
      tr[14] = payload.referenceNumber || '';
      txnSheet.getRange(t + 1, 1, 1, tr.length).setValues([tr]);
      break;
    }
  }

  gasLogAudit(user, 'Update Income', 'Income', incomeId, 'Updated income to ৳' + amount + ' from ' + payload.sourceOrDonor);

  return {
    success: true,
    id: incomeId,
    amount: amount,
    sourceOrDonor: payload.sourceOrDonor
  };
}

function gasDeleteIncome(payload, user) {
  var incomeId = payload.incomeId || payload.id;
  if (!incomeId) throw new Error('Income ID is required for deletion.');

  var deleted = deleteMatchingRows(GAS_CONFIG.SHEETS.INCOME, function(row) {
    return String(row[0] || '') === String(incomeId);
  });

  if (deleted.length === 0) throw new Error('Income record not found with ID: ' + incomeId);

  var oldRow = deleted[0];
  var oldRecord = {
    id: oldRow[0],
    date: oldRow[1],
    sourceOrDonor: oldRow[3],
    activityId: oldRow[4],
    amount: oldRow[6],
    referenceNumber: oldRow[10]
  };

  // Delete matching transaction row (stop after first match)
  var matchedTxn = false;
  deleteMatchingRows(GAS_CONFIG.SHEETS.TRANSACTIONS, function(row) {
    if (matchedTxn) return false;
    if (matchesTransactionRow(row, 'Income', oldRecord)) {
      matchedTxn = true;
      return true;
    }
    return false;
  });

  gasLogAudit(user, 'Delete Income', 'Income', incomeId, 'Deleted income of ৳' + Number(oldRow[6] || 0) + ' from ' + (oldRow[3] || 'Unknown'));

  return {
    success: true,
    id: incomeId,
    deletedAmount: Number(oldRow[6] || 0)
  };
}
