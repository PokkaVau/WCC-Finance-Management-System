/**
 * WCC Finance Management & Accounting System
 * Google Apps Script - Activities Logic
 */

function gasCreateActivity(payload, user) {
  var actId = generateUniqueId('WCC-ACT', GAS_CONFIG.SHEETS.ACTIVITIES);
  var now = new Date().toISOString().substring(0, 10);

  var actRow = [
    actId,
    payload.name,
    payload.type,
    payload.startDate,
    payload.endDate || '',
    payload.location || 'Dhaka',
    payload.description || '',
    Number(payload.budget || 0),
    0,
    payload.responsiblePerson || '',
    'Active',
    now,
    payload.notes || ''
  ];
  appendSheetRow(GAS_CONFIG.SHEETS.ACTIVITIES, actRow);

  gasLogAudit(user, 'Create Activity', 'Activities', actId, 'Created activity "' + payload.name + '" with budget ৳' + payload.budget);

  return {
    id: actId,
    activityId: actId,
    name: payload.name,
    type: payload.type,
    startDate: payload.startDate,
    endDate: payload.endDate || '',
    location: payload.location || 'Dhaka',
    description: payload.description || '',
    budget: Number(payload.budget || 0),
    actualExpense: 0,
    responsiblePerson: payload.responsiblePerson || '',
    status: 'Active',
    createdDate: now,
    notes: payload.notes || ''
  };
}

function gasCloseActivity(payload, user) {
  var sheet = getSheet(GAS_CONFIG.SHEETS.ACTIVITIES);
  var data = sheet.getDataRange().getValues();
  var actId = payload.activityId;
  var foundRow = -1;

  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0] || '').trim() === String(actId).trim()) {
      foundRow = i + 1;
      break;
    }
  }

  if (foundRow === -1) throw new Error('Activity ID not found: ' + actId);

  // Update Status column (Index 11 -> Column K) to 'Completed'
  sheet.getRange(foundRow, 11).setValue('Completed');

  gasLogAudit(user, 'Close Activity', 'Activities', actId, 'Activity marked as Completed and locked');

  return { activityId: actId, status: 'Completed' };
}

function gasUpdateActivity(payload, user) {
  var actId = payload.activityId || payload.id;
  if (!actId) throw new Error('Activity ID is required for update.');

  var budget = Number(payload.budget || 0);
  if (isNaN(budget) || budget < 0 || !isFinite(budget) || budget > 1000000000) {
    throw new Error('Invalid budget: must be a non-negative number up to ৳1,000,000,000');
  }

  var sheet = getSheet(GAS_CONFIG.SHEETS.ACTIVITIES);
  var data = sheet.getDataRange().getValues();
  var foundRow = -1;

  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0] || '').trim() === String(actId).trim()) {
      foundRow = i + 1;
      break;
    }
  }

  if (foundRow === -1) throw new Error('Activity ID not found: ' + actId);

  var oldRow = data[foundRow - 1];
  var updatedRow = [
    oldRow[0],
    payload.name,
    payload.type,
    payload.startDate,
    payload.endDate || '',
    payload.location || 'Dhaka',
    payload.description || '',
    budget,
    oldRow[8] || 0,
    payload.responsiblePerson || '',
    oldRow[10] || 'Active',
    oldRow[11] || '',
    payload.notes !== undefined ? payload.notes : (oldRow[12] || '')
  ];
  sheet.getRange(foundRow, 1, 1, updatedRow.length).setValues([updatedRow]);

  gasLogAudit(user, 'Update Activity', 'Activities', actId, 'Updated activity "' + payload.name + '" (Budget: ৳' + budget + ')');

  return {
    success: true,
    activityId: actId,
    name: payload.name,
    budget: budget
  };
}

/**
 * Delete an Activity and cascade-delete all linked expenses, reimbursements,
 * expense transactions, advances, and advance settlements.
 * Linked Income records are preserved and reassigned to General Fund.
 */
function gasDeleteActivity(payload, user) {
  var actId = payload.activityId || payload.id;
  if (!actId) throw new Error('Activity ID is required for deletion.');

  var deletedActs = deleteMatchingRows(GAS_CONFIG.SHEETS.ACTIVITIES, function(row) {
    return String(row[0] || '') === String(actId);
  });

  if (deletedActs.length === 0) {
    // Fallback: check Projects sheet in case it originated there
    deletedActs = deleteMatchingRows(GAS_CONFIG.SHEETS.PROJECTS, function(row) {
      return String(row[0] || '') === String(actId);
    });
  }

  if (deletedActs.length === 0) throw new Error('Activity ID not found: ' + actId);

  var actName = String(deletedActs[0][1] || actId);

  // 1. Delete all linked expenses
  var deletedExpenses = deleteMatchingRows(GAS_CONFIG.SHEETS.EXPENSES, function(row) {
    return String(row[2] || '') === String(actId);
  });

  var deletedExpenseIds = {};
  for (var e = 0; e < deletedExpenses.length; e++) {
    deletedExpenseIds[String(deletedExpenses[e][0])] = true;
  }

  // 2. Delete all linked reimbursements (by activityId or deleted expenseId)
  var deletedReims = deleteMatchingRows(GAS_CONFIG.SHEETS.REIMBURSEMENTS, function(row) {
    return String(row[4] || '') === String(actId) || deletedExpenseIds[String(row[3] || '')];
  });

  // 3. Delete all linked advances and advance settlements
  var deletedAdvances = deleteMatchingRows(GAS_CONFIG.SHEETS.ADVANCES, function(row) {
    return String(row[3] || '') === String(actId);
  });
  var deletedSettlements = deleteMatchingRows(GAS_CONFIG.SHEETS.ADVANCE_SETTLEMENTS, function(row) {
    return String(row[4] || '') === String(actId);
  });

  // 4. Delete expense transactions linked to this activity; reassign Income transactions to General Fund
  var deletedTxns = deleteMatchingRows(GAS_CONFIG.SHEETS.TRANSACTIONS, function(row) {
    return String(row[3] || '') === String(actId) && String(row[2] || '') !== 'Income';
  });

  // Reassign any Income rows (both Income and Transactions sheets) to General Fund so real donations are never lost
  var incSheet = getSheet(GAS_CONFIG.SHEETS.INCOME);
  if (incSheet.getLastRow() > 1) {
    var incData = incSheet.getDataRange().getValues();
    var incChanged = false;
    for (var i = 1; i < incData.length; i++) {
      if (String(incData[i][4] || '') === String(actId)) {
        incData[i][4] = '';
        incData[i][5] = 'General Fund';
        incChanged = true;
      }
    }
    if (incChanged) {
      incSheet.getRange(1, 1, incData.length, incData[0].length).setValues(incData);
    }
  }

  var txnSheet = getSheet(GAS_CONFIG.SHEETS.TRANSACTIONS);
  if (txnSheet.getLastRow() > 1) {
    var txnData = txnSheet.getDataRange().getValues();
    var txnChanged = false;
    for (var t = 1; t < txnData.length; t++) {
      if (String(txnData[t][3] || '') === String(actId) && String(txnData[t][2] || '') === 'Income') {
        txnData[t][3] = '';
        txnData[t][4] = 'General Fund';
        txnChanged = true;
      }
    }
    if (txnChanged) {
      txnSheet.getRange(1, 1, txnData.length, txnData[0].length).setValues(txnData);
    }
  }

  gasLogAudit(
    user,
    'Delete Activity',
    'Activities',
    actId,
    'Deleted activity "' + actName + '" along with ' + deletedExpenses.length + ' expense(s), ' +
    deletedReims.length + ' reimbursement(s), ' + deletedAdvances.length + ' advance(s), ' +
    deletedSettlements.length + ' settlement(s), and ' + deletedTxns.length + ' transaction(s).'
  );

  return {
    success: true,
    activityId: actId,
    name: actName,
    deletedExpensesCount: deletedExpenses.length,
    deletedReimbursementsCount: deletedReims.length,
    deletedAdvancesCount: deletedAdvances.length,
    deletedSettlementsCount: deletedSettlements.length,
    deletedTransactionsCount: deletedTxns.length
  };
}
