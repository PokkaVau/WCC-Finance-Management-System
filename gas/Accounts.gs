/**
 * WCC Finance Management & Accounting System
 * Google Apps Script - Financial Accounts & Vaults Management
 */

/**
 * Create a new Bank Account, bKash Merchant Wallet, or Cash Vault
 */
function gasCreateAccount(payload, user) {
  if (!payload.name || !payload.accountType) {
    throw new Error('Account name and account type are required.');
  }

  var openingBal = Number(payload.openingBalance || 0);
  if (isNaN(openingBal) || openingBal < 0 || !isFinite(openingBal) || openingBal > 1000000000) {
    throw new Error('Invalid opening balance: must be a non-negative number up to ৳1,000,000,000');
  }

  var accId = generateUniqueId('WCC-ACC', GAS_CONFIG.SHEETS.ACCOUNTS);
  var now = new Date().toISOString().substring(0, 19).replace('T', ' ');

  var accountRow = [
    accId,
    payload.name.trim(),
    payload.accountType,
    payload.accountNumber ? payload.accountNumber.trim() : '',
    payload.bankName ? payload.bankName.trim() : '',
    openingBal,
    openingBal, // Initial current balance equals opening balance
    payload.status || 'Active',
    payload.branchName ? payload.branchName.trim() : '',
    payload.routingNumber ? payload.routingNumber.trim() : '',
    payload.notes ? payload.notes.trim() : '',
    user ? user.name : 'System',
    now
  ];

  appendSheetRow(GAS_CONFIG.SHEETS.ACCOUNTS, accountRow);

  gasLogAudit(
    user,
    'Create Account',
    'Accounts',
    accId,
    'Created new financial account: ' + payload.name + ' (' + payload.accountType + ') with initial balance ৳' + openingBal
  );

  return {
    id: accId,
    name: payload.name.trim(),
    accountType: payload.accountType,
    accountNumber: payload.accountNumber ? payload.accountNumber.trim() : '',
    bankName: payload.bankName ? payload.bankName.trim() : '',
    openingBalance: openingBal,
    currentBalance: openingBal,
    status: payload.status || 'Active',
    branchName: payload.branchName ? payload.branchName.trim() : '',
    routingNumber: payload.routingNumber ? payload.routingNumber.trim() : '',
    notes: payload.notes ? payload.notes.trim() : '',
    createdBy: user ? user.name : 'System',
    createdDate: now
  };
}

/**
 * Update an existing Bank Account, bKash Merchant Wallet, or Cash Vault
 */
function gasUpdateAccount(payload, user) {
  if (!payload.accountId) {
    throw new Error('Account ID is required for updating.');
  }

  var sheet = getSheet(GAS_CONFIG.SHEETS.ACCOUNTS);
  var data = sheet.getDataRange().getValues();
  var accountId = payload.accountId;
  var foundRow = -1;

  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0] || '').trim() === String(accountId).trim()) {
      foundRow = i + 1;
      break;
    }
  }

  if (foundRow === -1) {
    throw new Error('Account ID not found: ' + accountId);
  }

  var oldRow = data[foundRow - 1];
  var updatedRow = [
    oldRow[0],
    payload.name ? payload.name.trim() : (oldRow[1] || ''),
    payload.accountType || oldRow[2] || '',
    payload.accountNumber !== undefined ? payload.accountNumber.trim() : (oldRow[3] || ''),
    payload.bankName !== undefined ? payload.bankName.trim() : (oldRow[4] || ''),
    oldRow[5] || 0,
    oldRow[6] || 0,
    payload.status || oldRow[7] || 'Active',
    payload.branchName !== undefined ? payload.branchName.trim() : (oldRow[8] || ''),
    payload.routingNumber !== undefined ? payload.routingNumber.trim() : (oldRow[9] || ''),
    payload.notes !== undefined ? payload.notes.trim() : (oldRow[10] || ''),
    oldRow[11] || '',
    oldRow[12] || ''
  ];
  sheet.getRange(foundRow, 1, 1, updatedRow.length).setValues([updatedRow]);

  gasLogAudit(
    user,
    'Update Account',
    'Accounts',
    accountId,
    'Updated account details for ' + (payload.name || accountId)
  );

  return {
    success: true,
    accountId: accountId
  };
}
