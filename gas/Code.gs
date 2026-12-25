/**
 * WCC Finance Management & Accounting System
 * Google Apps Script - Main Web App Gateway & Router
 */

function isValidCallback(callback) {
  if (!callback || typeof callback !== 'string') return false;
  if (callback.length > 64) return false;
  return /^[a-zA-Z_$][a-zA-Z0-9_$.]*$/.test(callback);
}

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'getInitialData';
  var callback = e && e.parameter && e.parameter.callback;

  try {
    var result = handleApiAction(action, e ? e.parameter : {}, null);
    var output = JSON.stringify({ success: true, data: result });

    if (callback) {
      if (!isValidCallback(callback)) {
        throw new Error('Invalid JSONP callback name.');
      }
      return ContentService.createTextOutput(callback + '(' + output + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }

    return ContentService.createTextOutput(output)
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    var errorOutput = JSON.stringify({ success: false, error: err.message });
    return ContentService.createTextOutput(errorOutput)
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(e) {
  try {
    var postData = JSON.parse(e.postData.contents);
    var action = postData.action;
    var payload = postData.payload || {};
    var user = postData.user || null;

    var result = handleApiAction(action, payload, user);

    return ContentService.createTextOutput(JSON.stringify({ success: true, data: result }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Server-Side Authentication & Role Verification against Database (cached 60s)
 */
var _usersListCache = null;

function getCachedUsersList() {
  if (_usersListCache) return _usersListCache;

  var scriptCache = CacheService.getScriptCache();
  var cachedJson = scriptCache.get('WCC_USERS_LIST');
  if (cachedJson) {
    try {
      _usersListCache = JSON.parse(cachedJson);
      return _usersListCache;
    } catch (e) {}
  }

  var usersSheet = getSheet(GAS_CONFIG.SHEETS.USERS);
  var data = usersSheet.getDataRange().getValues();
  var users = [];
  for (var i = 1; i < data.length; i++) {
    users.push({
      id: String(data[i][0] || '').trim(),
      name: String(data[i][1] || '').trim(),
      email: String(data[i][2] || '').trim(),
      role: String(data[i][3] || '').trim(),
      status: String(data[i][5] || 'Active').trim()
    });
  }

  try {
    scriptCache.put('WCC_USERS_LIST', JSON.stringify(users), 60);
  } catch (e) {}

  _usersListCache = users;
  return users;
}

function invalidateUsersCache() {
  _usersListCache = null;
  try {
    CacheService.getScriptCache().remove('WCC_USERS_LIST');
  } catch (e) {}
}

function verifyServerPermission(user, allowedRoles) {
  if (!user || (!user.email && !user.name)) {
    throw new Error('Authentication required: Missing user credentials.');
  }

  var users = getCachedUsersList();

  // If initial deployment has no users table rows yet, allow initial Admin bootstrapping
  if (users.length === 0) {
    return { name: user.name || 'Admin', role: user.role || 'Admin', email: user.email || 'admin@wcc.org' };
  }

  var normalizedEmail = user.email ? String(user.email).trim().toLowerCase() : '';
  var foundUser = null;

  for (var i = 0; i < users.length; i++) {
    var u = users[i];
    if ((normalizedEmail && u.email.toLowerCase() === normalizedEmail) || (user.id && u.id === user.id)) {
      foundUser = u;
      break;
    }
  }

  // Fallback to name match if email wasn't provided
  if (!foundUser && user.name) {
    var normalizedName = String(user.name).trim().toLowerCase();
    for (var j = 0; j < users.length; j++) {
      if (users[j].name.toLowerCase() === normalizedName) {
        foundUser = users[j];
        break;
      }
    }
  }

  if (!foundUser) {
    throw new Error('Unauthorized: User identity could not be verified in the WCC system.');
  }

  if (foundUser.status === 'Inactive') {
    throw new Error('Unauthorized: User account has been deactivated.');
  }

  if (allowedRoles && allowedRoles.length > 0) {
    if (foundUser.role !== 'Admin' && allowedRoles.indexOf(foundUser.role) === -1) {
      throw new Error('Forbidden: Role "' + foundUser.role + '" is not authorized for this operation.');
    }
  }

  return foundUser;
}

/**
 * Universal Server Action Router with Role-Based Access Control & Single-Lock Writes
 */
function handleApiAction(action, payload, user) {
  switch (action) {
    case 'getInitialData':
      return {
        transactions: readSheetData(GAS_CONFIG.SHEETS.TRANSACTIONS),
        expenses: readSheetData(GAS_CONFIG.SHEETS.EXPENSES),
        income: readSheetData(GAS_CONFIG.SHEETS.INCOME),
        activities: readSheetData(GAS_CONFIG.SHEETS.ACTIVITIES),
        projects: readSheetData(GAS_CONFIG.SHEETS.PROJECTS),
        reimbursements: readSheetData(GAS_CONFIG.SHEETS.REIMBURSEMENTS),
        advances: readSheetData(GAS_CONFIG.SHEETS.ADVANCES),
        advanceSettlements: readSheetData(GAS_CONFIG.SHEETS.ADVANCE_SETTLEMENTS),
        accounts: readSheetData(GAS_CONFIG.SHEETS.ACCOUNTS),
        vendors: readSheetData(GAS_CONFIG.SHEETS.VENDORS),
        members: readSheetData(GAS_CONFIG.SHEETS.MEMBERS),
        categories: readSheetData(GAS_CONFIG.SHEETS.CATEGORIES),
        users: readSheetData(GAS_CONFIG.SHEETS.USERS),
        auditLogs: readSheetData(GAS_CONFIG.SHEETS.AUDIT_LOG)
      };

    case 'createExpense': {
      var authUser = verifyServerPermission(user);
      return withScriptLock(function() {
        var res = gasCreateExpense(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'updateExpense': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer']);
      return withScriptLock(function() {
        var res = gasUpdateExpense(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'deleteExpense': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager']);
      return withScriptLock(function() {
        var res = gasDeleteExpense(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'createIncome': {
      var authUser = verifyServerPermission(user);
      return withScriptLock(function() {
        var res = gasCreateIncome(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'updateIncome': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer']);
      return withScriptLock(function() {
        var res = gasUpdateIncome(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'deleteIncome': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager']);
      return withScriptLock(function() {
        var res = gasDeleteIncome(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'createActivity': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer', 'Project Lead']);
      return withScriptLock(function() { return gasCreateActivity(payload, authUser); });
    }

    case 'updateActivity': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer', 'Project Lead']);
      return withScriptLock(function() { return gasUpdateActivity(payload, authUser); });
    }

    case 'deleteActivity': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager']);
      return withScriptLock(function() {
        var res = gasDeleteActivity(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'closeActivity': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer', 'Project Lead']);
      return withScriptLock(function() { return gasCloseActivity(payload, authUser); });
    }

    case 'createAdvance': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer', 'Treasurer']);
      return withScriptLock(function() {
        var res = gasCreateAdvance(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'updateAdvance': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer', 'Treasurer']);
      return withScriptLock(function() {
        var res = gasUpdateAdvance(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'settleAdvance': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer']);
      return withScriptLock(function() {
        var res = gasSettleAdvance(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'updateReimbursement': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer']);
      return withScriptLock(function() {
        var res = gasUpdateReimbursement(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'disburseReimbursement': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer']);
      return withScriptLock(function() {
        var res = gasDisburseReimbursement(payload, authUser);
        syncDerivedBalancesOnServer();
        return res;
      });
    }

    case 'createVendor': {
      var authUser = verifyServerPermission(user);
      return withScriptLock(function() { return gasCreateVendor(payload, authUser); });
    }

    case 'createAccount': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer']);
      return withScriptLock(function() { return gasCreateAccount(payload, authUser); });
    }

    case 'updateAccount': {
      var authUser = verifyServerPermission(user, ['Admin', 'Finance Manager', 'Finance Officer']);
      return withScriptLock(function() { return gasUpdateAccount(payload, authUser); });
    }

    case 'createUser': {
      var authUser = verifyServerPermission(user, ['Admin']);
      return withScriptLock(function() {
        var res = gasCreateUser(payload, authUser);
        invalidateUsersCache();
        return res;
      });
    }

    case 'updateUser': {
      var authUser = verifyServerPermission(user, ['Admin']);
      return withScriptLock(function() {
        var res = gasUpdateUser(payload, authUser);
        invalidateUsersCache();
        return res;
      });
    }

    case 'uploadDriveFile': {
      var authUser = verifyServerPermission(user);
      return gasUploadDriveFile(payload, authUser);
    }

    default:
      throw new Error('Unsupported server action: ' + action);
  }
}
