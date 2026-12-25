/**
 * WCC Finance Management & Accounting System
 * Google Apps Script - Reimbursements Logic
 */

function gasDisburseReimbursement(payload, user) {
  var sheet = getSheet(GAS_CONFIG.SHEETS.REIMBURSEMENTS);
  var data = sheet.getDataRange().getValues();
  var reimId = payload.reimbursementId;
  var foundRow = -1;
  var memberName = '';
  var amount = 0;
  var expenseId = '';

  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0] || '').trim() === String(reimId).trim()) {
      foundRow = i + 1;
      memberName = data[i][2];
      expenseId = String(data[i][3] || '').trim();
      amount = data[i][8];
      break;
    }
  }

  if (foundRow === -1) throw new Error('Reimbursement ID not found: ' + reimId);

  var now = payload.paymentDate || new Date().toISOString().substring(0, 10);

  // Batch-update Reimbursement row
  var rr = data[foundRow - 1].slice();
  rr[10] = 'Paid';
  rr[11] = now;
  rr[12] = payload.paymentMethod;
  rr[13] = payload.paymentAccountId || '';
  rr[14] = payload.paymentReference || '';
  sheet.getRange(foundRow, 1, 1, rr.length).setValues([rr]);

  // Also update linked Expense record & matching Transaction row
  if (expenseId) {
    var expSheet = getSheet(GAS_CONFIG.SHEETS.EXPENSES);
    var expData = expSheet.getDataRange().getValues();
    for (var k = 1; k < expData.length; k++) {
      if (String(expData[k][0] || '').trim() === expenseId) {
        var er = expData[k].slice();
        var oldRec = {
          id: er[0],
          date: er[1],
          activityId: er[2],
          description: er[5],
          amount: er[6],
          referenceNumber: er[12]
        };
        er[7] = payload.paymentMethod;
        er[8] = payload.paymentAccountId || er[8] || '';
        if (payload.paymentAccountName) er[9] = payload.paymentAccountName;
        er[14] = 'Paid';
        expSheet.getRange(k + 1, 1, 1, er.length).setValues([er]);

        var txnSheet = getSheet(GAS_CONFIG.SHEETS.TRANSACTIONS);
        var txnData = txnSheet.getDataRange().getValues();
        for (var t = 1; t < txnData.length; t++) {
          if (matchesTransactionRow(txnData[t], 'Expense', oldRec)) {
            var tr = txnData[t].slice();
            tr[8] = payload.paymentMethod;
            tr[9] = payload.paymentAccountId || tr[9] || '';
            if (payload.paymentAccountName) tr[10] = payload.paymentAccountName;
            tr[15] = 'Paid';
            txnSheet.getRange(t + 1, 1, 1, tr.length).setValues([tr]);
            break;
          }
        }
        break;
      }
    }
  }

  gasLogAudit(user, 'Disburse Reimbursement', 'Reimbursements', reimId, 'Paid ৳' + amount + ' reimbursement to ' + memberName);

  return {
    id: reimId,
    reimbursementId: reimId,
    expenseId: expenseId,
    memberName: memberName,
    amount: Number(amount),
    status: 'Paid',
    approvalStatus: 'Paid',
    paymentDate: now,
    paymentMethod: payload.paymentMethod,
    paymentAccountId: payload.paymentAccountId || '',
    paymentReference: payload.paymentReference || ''
  };
}

function gasUpdateReimbursement(payload, user) {
  var reimId = payload.reimbursementId || payload.id;
  if (!reimId) throw new Error('Reimbursement ID is required for update.');

  var amount = Number(payload.amount);
  if (isNaN(amount) || amount <= 0 || !isFinite(amount) || amount > 100000000) {
    throw new Error('Invalid reimbursement amount: must be a positive number up to ৳100,000,000');
  }

  var reimSheet = getSheet(GAS_CONFIG.SHEETS.REIMBURSEMENTS);
  var reimData = reimSheet.getDataRange().getValues();
  var foundRow = -1;
  var expenseId = '';

  for (var i = 1; i < reimData.length; i++) {
    if (String(reimData[i][0] || '').trim() === String(reimId).trim()) {
      foundRow = i + 1;
      expenseId = String(reimData[i][3] || '').trim();
      break;
    }
  }

  if (foundRow === -1) throw new Error('Reimbursement claim not found: ' + reimId);

  var rr = reimData[foundRow - 1].slice();
  rr[6] = payload.category;
  rr[7] = payload.description;
  rr[8] = amount;
  if (payload.notes !== undefined) rr[16] = payload.notes;
  reimSheet.getRange(foundRow, 1, 1, rr.length).setValues([rr]);

  // Sync with Expense record & matching Transaction if linked
  if (expenseId) {
    var expSheet = getSheet(GAS_CONFIG.SHEETS.EXPENSES);
    var expData = expSheet.getDataRange().getValues();
    for (var k = 1; k < expData.length; k++) {
      if (String(expData[k][0] || '').trim() === expenseId) {
        var er = expData[k].slice();
        var oldRec = {
          id: er[0],
          date: er[1],
          activityId: er[2],
          description: er[5],
          amount: er[6],
          referenceNumber: er[12]
        };
        er[4] = payload.category;
        er[5] = payload.description;
        er[6] = amount;
        expSheet.getRange(k + 1, 1, 1, er.length).setValues([er]);

        var txnSheet = getSheet(GAS_CONFIG.SHEETS.TRANSACTIONS);
        var txnData = txnSheet.getDataRange().getValues();
        for (var t = 1; t < txnData.length; t++) {
          if (matchesTransactionRow(txnData[t], 'Expense', oldRec)) {
            var tr = txnData[t].slice();
            tr[5] = payload.category;
            tr[6] = payload.description;
            tr[7] = amount;
            txnSheet.getRange(t + 1, 1, 1, tr.length).setValues([tr]);
            break;
          }
        }
        break;
      }
    }
  }

  gasLogAudit(user, 'Update Reimbursement', 'Reimbursements', reimId, 'Updated claim to ৳' + amount);

  return {
    success: true,
    reimbursementId: reimId,
    amount: amount
  };
}
