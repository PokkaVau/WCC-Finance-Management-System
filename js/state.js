/**
 * WCC Finance Management & Accounting System
 * Central Reactive State Store
 */

class StateStore {
  constructor() {
    this.listeners = [];
    this._saveScheduled = false;
    this.loadState();
  }

  loadState() {
    const DATA_VERSION = 'WCC_CLEAN_V2';
    const currentVersion = localStorage.getItem('WCC_DATA_VERSION');

    if (currentVersion !== DATA_VERSION) {
      localStorage.removeItem(CONFIG.STORAGE_KEYS.CACHED_DATA);
      localStorage.setItem('WCC_DATA_VERSION', DATA_VERSION);
    }

    const cached = localStorage.getItem(CONFIG.STORAGE_KEYS.CACHED_DATA);
    if (cached) {
      try {
        this.data = JSON.parse(cached);
      } catch (e) {
        this.data = JSON.parse(JSON.stringify(INITIAL_MOCK_DATA));
      }
    } else {
      this.data = JSON.parse(JSON.stringify(INITIAL_MOCK_DATA));
      this.saveState();
    }

    // Ensure all required collections exist
    const requiredKeys = ['transactions', 'expenses', 'income', 'activities', 'projects', 'reimbursements', 'advances', 'advanceSettlements', 'accounts', 'vendors', 'members', 'categories', 'auditLogs', 'users'];
    requiredKeys.forEach(k => {
      if (!Array.isArray(this.data[k])) {
        this.data[k] = INITIAL_MOCK_DATA[k] ? JSON.parse(JSON.stringify(INITIAL_MOCK_DATA[k])) : [];
      }
    });

    // Recompute derived account/member/activity balances to stay drift-free
    this.recalculateDerivedBalances();

    // Active session
    const savedUser = localStorage.getItem(CONFIG.STORAGE_KEYS.AUTH_USER);
    this.currentUser = savedUser ? JSON.parse(savedUser) : this.data.users[0];


    // Current View & Filter State
    this.activeView = 'dashboard';
    this.activeActivityId = null;
    this.dateRangeFilter = 'thisYear';
    this.searchQuery = '';
    const storedUrl = localStorage.getItem(CONFIG.STORAGE_KEYS.API_URL) || CONFIG.API_URL || '';
    const storedMock = localStorage.getItem(CONFIG.STORAGE_KEYS.USE_MOCK);
    this.isLiveMode = Boolean(storedUrl) && (storedMock !== 'true');
  }

  saveState(immediate = false) {
    if (immediate) {
      this._flushSave();
      return;
    }
    if (this._saveScheduled) return;
    this._saveScheduled = true;
    queueMicrotask(() => this._flushSave());
  }

  _flushSave() {
    this._saveScheduled = false;
    try {
      localStorage.setItem(CONFIG.STORAGE_KEYS.CACHED_DATA, JSON.stringify(this.data));
    } catch (e) {
      console.error('Failed to persist state:', e);
    }
  }

  subscribe(listener) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  notify(event, payload) {
    this.saveState();
    this.listeners.forEach(fn => {
      try {
        fn(event, payload, this.data);
      } catch (err) {
        console.error('State listener error:', err);
      }
    });
  }

  resetToDemo() {
    this.data = JSON.parse(JSON.stringify(INITIAL_MOCK_DATA));
    this.saveState();
    this.notify('DATA_RESET', null);
  }

  // --- Deterministic Derived Balance Engine (Zero Drift / Zero Double-Counting) ---
  recalculateDerivedBalances() {
    const round2 = (v) => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
    const income = this.data.income || [];
    const expenses = this.data.expenses || [];
    const reimbursements = this.data.reimbursements || [];
    const advances = this.data.advances || [];
    const settlements = this.data.advanceSettlements || [];
    const accounts = this.data.accounts || [];
    const activities = this.data.activities || [];
    const members = this.data.members || [];

    const reimByExpenseId = new Map();
    reimbursements.forEach(r => {
      if (r.expenseId) reimByExpenseId.set(String(r.expenseId).trim(), r);
    });

    // 1. Accounts: openingBalance + income - directExpenses - paidReimbursements - advances + positiveRefunds
    const accDelta = new Map();
    const addAccDelta = (accId, amt) => {
      const id = String(accId || '').trim();
      if (!id) return;
      accDelta.set(id, (accDelta.get(id) || 0) + Number(amt || 0));
    };

    income.forEach(i => addAccDelta(i.accountId, Number(i.amount || 0)));
    expenses.forEach(e => {
      const isPersonal = !!e.isMemberPersonalExpense;
      if (!isPersonal) {
        addAccDelta(e.accountId, -Number(e.amount || 0));
      } else if (!reimByExpenseId.has(String(e.id || '').trim()) && e.status === 'Paid' && e.accountId) {
        addAccDelta(e.accountId, -Number(e.amount || 0));
      }
    });
    reimbursements.forEach(r => {
      if (r.approvalStatus === 'Paid') {
        addAccDelta(r.paymentAccountId, -Number(r.amount || 0));
      }
    });
    advances.forEach(a => addAccDelta(a.accountId, -Number(a.advanceAmount || 0)));
    settlements.forEach(s => {
      const diff = Number(s.advanceAmount || 0) - Number(s.actualExpense || 0);
      if (diff > 0) addAccDelta(s.refundAccountId, diff);
    });

    accounts.forEach(acc => {
      const opening = Number(acc.openingBalance || 0);
      const delta = accDelta.get(String(acc.id || '').trim()) || 0;
      acc.currentBalance = round2(opening + delta);
    });

    // 2. Activities: actualExpense = sum of linked expenses
    const actTotals = new Map();
    expenses.forEach(e => {
      const aid = String(e.activityId || '').trim();
      if (aid) actTotals.set(aid, (actTotals.get(aid) || 0) + Number(e.amount || 0));
    });
    activities.forEach(act => {
      act.actualExpense = round2(actTotals.get(String(act.id || '').trim()) || 0);
    });

    // 3. Members: personal expenses, reimbursed, outstanding, active advances
    const mbrStats = new Map();
    const mbrNameToId = new Map();
    members.forEach(m => {
      const id = String(m.id || '').trim();
      if (id) {
        mbrStats.set(id, { personal: 0, reimbursed: 0, outstanding: 0, activeAdvances: 0 });
        if (m.name) mbrNameToId.set(String(m.name).trim().toLowerCase(), id);
      }
    });
    const getMbr = (id, name) => {
      const tid = String(id || '').trim();
      if (tid && mbrStats.has(tid)) return mbrStats.get(tid);
      const tname = String(name || '').trim().toLowerCase();
      if (tname && mbrNameToId.has(tname)) return mbrStats.get(mbrNameToId.get(tname));
      return null;
    };

    expenses.forEach(e => {
      if (e.isMemberPersonalExpense) {
        const linkedReim = reimByExpenseId.get(String(e.id || '').trim());
        const st = getMbr(linkedReim ? linkedReim.memberId : '', e.paidBy);
        if (st) st.personal += Number(e.amount || 0);
      }
    });
    reimbursements.forEach(r => {
      const st = getMbr(r.memberId, r.memberName);
      if (!st) return;
      const amt = Number(r.amount || 0);
      if (r.approvalStatus === 'Paid') st.reimbursed += amt;
      else if (r.approvalStatus !== 'Rejected') st.outstanding += amt;
    });
    advances.forEach(a => {
      if (a.status !== 'Settled' && a.status !== 'Closed') {
        const st = getMbr(a.memberId, a.memberName);
        if (st) st.activeAdvances += Number(a.advanceAmount || 0);
      }
    });
    members.forEach(m => {
      const st = mbrStats.get(String(m.id || '').trim());
      if (st) {
        m.totalPersonalExpenses = round2(st.personal);
        m.totalReimbursed = round2(st.reimbursed);
        m.currentOutstanding = round2(st.outstanding);
        m.activeAdvances = round2(st.activeAdvances);
      }
    });
  }

  // --- Financial Aggregators & Accounting Computations ---

  getFinancialKPIs() {
    // Total Inflows
    const totalIncome = this.data.income.reduce((sum, item) => sum + Number(item.amount || 0), 0);

    // Total Paid Outflows (Directly paid by WCC or already reimbursed)
    const totalPaidExpenses = this.data.expenses
      .filter(exp => exp.status === 'Paid')
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);

    // Outstanding Reimbursement Claims (Personal expenses incurred by members that WCC has not yet reimbursed)
    const pendingReimbursements = this.data.reimbursements
      .filter(r => r.approvalStatus === 'Approved' || r.approvalStatus === 'Submitted')
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);

    // Total Incurred Expenses (Regardless of whether cash is paid yet or pending reimbursement)
    const totalIncurredExpenses = this.data.expenses.reduce((sum, item) => sum + Number(item.amount || 0), 0);

    // Current Total Cash & Bank Liquidity (Sum of all active account current balances)
    const currentBalance = this.data.accounts.reduce((sum, acc) => sum + Number(acc.currentBalance || 0), 0);

    // Active Projects Count
    const activeProjectsCount = this.data.projects.filter(p => p.status === 'Active').length;

    // Pending Approvals Count
    const pendingApprovalsCount = this.data.reimbursements.filter(r => r.approvalStatus === 'Submitted').length;

    return {
      totalIncome,
      totalPaidExpenses,
      totalIncurredExpenses,
      currentBalance,
      pendingReimbursements,
      activeProjectsCount,
      pendingApprovalsCount
    };
  }

  getActivityFinancialSummary(activityId) {
    const activity = this.data.activities.find(a => a.id === activityId) || 
                     this.data.projects.find(p => p.id === activityId);
    
    if (!activity) return null;

    const expenses = this.data.expenses.filter(e => e.activityId === activityId);
    const income = this.data.income.filter(i => i.activityId === activityId);
    const reimbursements = this.data.reimbursements.filter(r => r.activityId === activityId);
    const advances = this.data.advances.filter(a => a.activityId === activityId);
    const categoryBudgets = this.data.budgets.filter(b => b.activityId === activityId);

    const totalExpense = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const totalIncome = income.reduce((sum, i) => sum + Number(i.amount || 0), 0);
    const budget = Number(activity.budget || 0);
    const remaining = budget - totalExpense;
    const utilization = budget > 0 ? ((totalExpense / budget) * 100).toFixed(1) : 0;

    // Grouping by Category
    const categoryBreakdown = {};
    expenses.forEach(e => {
      categoryBreakdown[e.category] = (categoryBreakdown[e.category] || 0) + Number(e.amount || 0);
    });

    // Grouping by Payment Method
    const paymentMethodBreakdown = {};
    expenses.forEach(e => {
      const method = e.paymentMethod || 'Other';
      paymentMethodBreakdown[method] = (paymentMethodBreakdown[method] || 0) + Number(e.amount || 0);
    });

    // Pending checks for Activity Closing
    const pendingReims = reimbursements.filter(r => r.approvalStatus !== 'Paid' && r.approvalStatus !== 'Rejected');
    const unsettledAdvances = advances.filter(a => a.status !== 'Settled' && a.status !== 'Closed');

    return {
      activity,
      budget,
      totalExpense,
      totalIncome,
      remaining,
      utilization,
      transactionsCount: expenses.length + income.length,
      categoryBreakdown,
      paymentMethodBreakdown,
      expenses,
      income,
      reimbursements,
      advances,
      categoryBudgets,
      pendingReimbursementsCount: pendingReims.length,
      unsettledAdvancesCount: unsettledAdvances.length,
      canClose: pendingReims.length === 0 && unsettledAdvances.length === 0
    };
  }

  // --- Unique Auto-ID Generation ---
  generateId(prefix) {
    const year = new Date().getFullYear();
    const randomSeq = Math.floor(100000 + Math.random() * 900000);
    return `${prefix}-${year}-${randomSeq}`;
  }

  // --- Audit Logger ---
  logAction(action, module, recordId, details, skipSave = false) {
    const newLog = {
      id: `WCC-LOG-${Math.floor(100000 + Math.random() * 900000)}`,
      timestamp: new Date().toISOString().replace('T', ' ').substring(0, 19),
      user: this.currentUser ? this.currentUser.name : 'System User',
      role: this.currentUser ? this.currentUser.role : 'Admin',
      action,
      module,
      recordId,
      details
    };
    this.data.auditLogs.unshift(newLog);
    if (!skipSave) {
      this.saveState();
    }
  }
}

window.store = new StateStore();
