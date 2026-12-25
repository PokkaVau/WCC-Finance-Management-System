/**
 * WCC Finance Management & Accounting System
 * Transactions Module
 */

class TransactionsModule {
  constructor() {
    this.filterType = 'all';
    this.searchQuery = '';
  }

  render() {
    const container = document.getElementById('transactions-table-body');
    if (!container) return;

    let list = [...window.store.data.transactions];

    // Filter by type
    if (this.filterType !== 'all') {
      list = list.filter(t => t.type.toLowerCase() === this.filterType.toLowerCase());
    }

    // Filter by search
    if (this.searchQuery) {
      const q = this.searchQuery.toLowerCase();
      list = list.filter(t => 
        (t.id && t.id.toLowerCase().includes(q)) ||
        (t.description && t.description.toLowerCase().includes(q)) ||
        (t.category && t.category.toLowerCase().includes(q)) ||
        (t.activityName && t.activityName.toLowerCase().includes(q)) ||
        (t.accountName && t.accountName.toLowerCase().includes(q)) ||
        (t.paymentMethod && t.paymentMethod.toLowerCase().includes(q)) ||
        (t.vendorOrMember && t.vendorOrMember.toLowerCase().includes(q)) ||
        (t.paidBy && t.paidBy.toLowerCase().includes(q)) ||
        (t.receivedFrom && t.receivedFrom.toLowerCase().includes(q))
      );
    }

    if (list.length === 0) {
      container.innerHTML = `
        <tr>
          <td colspan="9" class="text-center py-5">
            <div class="empty-state">
              <div class="empty-state-icon">📋</div>
              <div class="empty-state-title">No transactions found</div>
              <div class="empty-state-desc">Try clearing filters or recording a new income or expense.</div>
            </div>
          </td>
        </tr>
      `;
      return;
    }

    const canEdit = window.auth && window.auth.canEditFinance();
    const canDelete = window.auth && window.auth.canDeleteFinance();

    container.innerHTML = list.map(t => {
      const isIncome = t.type === 'Income';
      const amountClass = isIncome ? 'text-success' : 'text-danger';
      const amountPrefix = isIncome ? '+' : '-';
      const party = t.vendorOrMember || t.paidBy || t.receivedFrom || '-';

      return `
        <tr>
          <td><span class="code-pill">${window.escapeHTML(t.id)}</span></td>
          <td>${window.UI.formatDate(t.date)}</td>
          <td>
            <span class="badge ${isIncome ? 'badge-approved' : 'badge-draft'}">${window.escapeHTML(t.type)}</span>
          </td>
          <td>
            <div style="font-weight:600; color:var(--text-primary);">${window.escapeHTML(t.activityName || 'General Fund')}</div>
            <div style="font-size:11.5px; color:var(--text-tertiary);">${window.escapeHTML(t.category)}</div>
          </td>
          <td>
            <div style="max-width:240px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${window.escapeHTML(t.description || '')}">
              ${window.escapeHTML(t.description || '-')}
            </div>
          </td>
          <td>${window.escapeHTML(party)}</td>
          <td style="font-weight:700; font-family:var(--font-mono);" class="${amountClass}">
            ${amountPrefix}${window.UI.formatMoney(t.amount)}
          </td>
          <td>${window.UI.getStatusBadge(t.status)}</td>
          <td class="actions-cell">
            ${(canEdit || canDelete) ? `
              <div class="action-btn-group">
                ${canEdit ? `
                  <button type="button" class="btn btn-outline btn-xs" onclick="window.transactionsModule.openEditTransaction('${window.escapeHTML(t.id)}')" title="Edit Transaction Record">
                    ✏️ Edit
                  </button>
                ` : ''}
                ${canDelete ? `
                  <button type="button" class="btn btn-outline-danger btn-xs" onclick="window.transactionsModule.confirmDeleteTransaction('${window.escapeHTML(t.id)}')" title="Delete Transaction Record">
                    🗑️ Delete
                  </button>
                ` : ''}
              </div>
            ` : '-'}
          </td>
        </tr>
      `;
    }).join('');
  }

  findLinkedRecord(txn) {
    if (!txn) return null;
    if (txn.type === 'Expense') {
      return (window.store.data.expenses || []).find(e =>
        window.api.matchesLocalTransaction(txn, 'Expense', e)
      ) || null;
    }
    if (txn.type === 'Income') {
      return (window.store.data.income || []).find(i =>
        window.api.matchesLocalTransaction(txn, 'Income', i)
      ) || null;
    }
    return null;
  }

  openEditTransaction(txnId) {
    if (!window.auth || !window.auth.canEditFinance()) {
      window.UI.showToast('You do not have permission to edit financial records.', 'warning');
      return;
    }
    const txn = (window.store.data.transactions || []).find(t => t.id === txnId);
    if (!txn) {
      window.UI.showToast('Transaction record not found.', 'error');
      return;
    }
    const linked = this.findLinkedRecord(txn);
    if (linked) {
      if (txn.type === 'Expense' && window.expensesModule) {
        window.expensesModule.openEditModal(linked.id);
        return;
      }
      if (txn.type === 'Income' && window.incomeModule) {
        window.incomeModule.openEditModal(linked.id);
        return;
      }
    }
    window.UI.showToast('Could not find linked record to edit.', 'warning');
  }

  confirmDeleteTransaction(txnId) {
    if (!window.auth || !window.auth.canDeleteFinance()) {
      window.UI.showToast('Permission denied: Only Admin and Finance Manager can delete records.', 'error');
      return;
    }
    const txn = (window.store.data.transactions || []).find(t => t.id === txnId);
    if (!txn) {
      window.UI.showToast('Transaction record not found.', 'error');
      return;
    }
    const linked = this.findLinkedRecord(txn);
    if (linked) {
      if (txn.type === 'Expense' && window.expensesModule) {
        window.expensesModule.confirmDeleteExpense(linked.id);
        return;
      }
      if (txn.type === 'Income' && window.incomeModule) {
        window.incomeModule.confirmDeleteIncome(linked.id);
        return;
      }
    }
    window.UI.showToast('Could not find linked Expense/Income record to delete.', 'warning');
  }

  setFilter(type) {
    this.filterType = type;
    this.render();
  }

  search(q) {
    this.searchQuery = q;
    this.render();
  }
}

window.transactionsModule = new TransactionsModule();
