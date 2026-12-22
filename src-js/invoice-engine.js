/**
 * RUGGEDSYNC — Never-Retype Invoice / Estimate Engine (Pure JS, v2.0.0)
 * Exact minor-unit (cents) arithmetic, SHA-256 checksum, discount/tax/payment tracking, conflict preservation.
 */
const { fromCents, generateId, nodeChecksum, now, toCents } = require("./utils");

class InvoiceEngine {
  constructor(storage, config) {
    this.storage = storage;
    this.config = config;
  }

  computeChecksum(inv) {
    const payload = JSON.stringify({
      id: inv.id,
      jobId: inv.jobId,
      type: inv.type,
      customerName: inv.customerName,
      currency: inv.currency || "USD",
      lineItems: inv.lineItems,
      discount: inv.discount,
      taxRules: inv.taxRules,
      payments: inv.payments,
      notes: inv.notes,
      localVersion: inv.localVersion,
      status: inv.status,
    });
    return nodeChecksum(payload);
  }

  async createDraft(jobId, type, customerName, lineItems = [], notes, options = {}) {
    const id = generateId("inv");
    const items = lineItems.map((li) => ({ ...li, id: generateId("li") }));
    const ts = now();
    const base = {
      id,
      jobId,
      type,
      customerName,
      currency: (options.currency || "USD").toUpperCase(),
      lineItems: items,
      discount: options.discount,
      taxRules: options.taxRules || [],
      payments: [],
      paymentStatus: "unpaid",
      notes,
      status: "draft",
      localVersion: 1,
      createdAt: ts,
      updatedAt: ts,
    };
    const draft = { ...base, checksum: this.computeChecksum(base) };
    await this.storage.setInvoice(draft);
    await this.log("draft_created", id, true);
    return draft;
  }

  async updateDraft(invoiceId, updates) {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    if (inv.status === "finalized") throw new Error("Cannot edit a finalized invoice");
    const next = {
      ...inv,
      ...updates,
      localVersion: inv.localVersion + 1,
      status: updates.status || (inv.status === "synced" ? "pending_sync" : "draft"),
      updatedAt: now(),
    };
    next.checksum = this.computeChecksum(next);
    await this.storage.setInvoice(next);
    await this.log("draft_updated", invoiceId, true);
    return next;
  }

  async addLineItem(invoiceId, description, quantity, unitPrice, taxRate) {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const item = { id: generateId("li"), description, quantity, unitPrice, taxRate };
    return this.updateDraft(invoiceId, { lineItems: [...inv.lineItems, item] });
  }

  async recordPayment(invoiceId, payment) {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const amountCents = toCents(payment.amount);
    const entry = {
      id: generateId("pay"),
      amount: fromCents(amountCents),
      amountCents,
      method: payment.method || "cash",
      reference: payment.reference,
      recordedAt: now(),
      externalVerified: false,
    };
    const next = {
      ...inv,
      payments: [...(inv.payments || []), entry],
      localVersion: inv.localVersion + 1,
      updatedAt: now(),
    };
    const totals = this.calculateTotals(next);
    next.paymentStatus = totals.cents.paidTotal >= totals.cents.total && totals.cents.total > 0 ? "paid" : totals.cents.paidTotal > 0 ? "partial" : "unpaid";
    next.checksum = this.computeChecksum(next);
    await this.storage.setInvoice(next);
    return next;
  }

  async convertEstimateToInvoice(estimateId) {
    const est = await this.storage.getInvoice(estimateId);
    if (!est) throw new Error(`Estimate ${estimateId} not found`);
    return this.createDraft(
      est.jobId,
      "invoice",
      est.customerName,
      est.lineItems.map(({ id: _id, ...rest }) => rest),
      est.notes,
      { currency: est.currency, discount: est.discount, taxRules: est.taxRules }
    );
  }

  async getDraft(invoiceId) {
    return this.storage.getInvoice(invoiceId);
  }

  async getDraftsForJob(jobId) {
    return this.storage.getAllInvoices(jobId);
  }

  async getPendingSync() {
    const all = await this.storage.getAllInvoices();
    return all.filter((i) => i.status === "draft" || i.status === "pending_sync");
  }

  async applyRemote(invoiceId, remote) {
    const local = await this.storage.getInvoice(invoiceId);
    if (!local) {
      remote.status = "synced";
      remote.lastSyncedAt = now();
      await this.storage.setInvoice(remote);
      return { invoice: remote, conflict: false };
    }
    if (local.checksum === remote.checksum) {
      local.status = "synced";
      local.lastSyncedAt = now();
      local.remoteVersion = remote.localVersion;
      local.conflictRemote = undefined;
      await this.storage.setInvoice(local);
      return { invoice: local, conflict: false };
    }
    if (local.localVersion > (remote.remoteVersion || remote.localVersion) && local.status !== "synced") {
      local.status = "pending_sync";
      await this.storage.setInvoice(local);
      return { invoice: local, conflict: false };
    }
    local.status = "conflict";
    local.conflictRemote = remote;
    local.updatedAt = now();
    await this.storage.setInvoice(local);
    await this.log("conflict", invoiceId, false, "Checksum mismatch");
    return { invoice: local, conflict: true };
  }

  async resolveConflict(invoiceId, prefer, remote) {
    const local = await this.storage.getInvoice(invoiceId);
    if (!local) throw new Error(`Invoice ${invoiceId} not found`);
    if (prefer === "local") {
      local.status = "pending_sync";
      local.conflictRemote = undefined;
      local.updatedAt = now();
      await this.storage.setInvoice(local);
      await this.log("conflict_resolved_local", invoiceId, true);
      return local;
    }
    const chosen = remote || local.conflictRemote;
    if (!chosen) throw new Error("Remote invoice required");
    chosen.status = "synced";
    chosen.lastSyncedAt = now();
    chosen.conflictRemote = undefined;
    await this.storage.setInvoice(chosen);
    await this.log("conflict_resolved_remote", invoiceId, true);
    return chosen;
  }

  async finalize(invoiceId) {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    inv.status = "finalized";
    inv.finalizedAt = now();
    inv.localVersion += 1;
    inv.updatedAt = now();
    inv.checksum = this.computeChecksum(inv);
    await this.storage.setInvoice(inv);
    await this.log("finalized", invoiceId, true);
    return inv;
  }

  calculateTotals(invoice) {
    const currency = invoice.currency || "USD";
    let subtotalCents = 0;
    let lineTaxCents = 0;
    for (const li of invoice.lineItems) {
      const gross = Math.round(li.quantity * toCents(li.unitPrice));
      const disc = li.discountPercent ? Math.round((gross * li.discountPercent) / 100) : 0;
      const net = Math.max(0, gross - disc);
      subtotalCents += net;
      if (li.taxRate) lineTaxCents += Math.round(net * li.taxRate);
    }
    let discountCents = 0;
    if (invoice.discount) {
      discountCents = invoice.discount.type === "percent"
        ? Math.round((subtotalCents * invoice.discount.value) / 100)
        : toCents(invoice.discount.value);
      discountCents = Math.min(subtotalCents, Math.max(0, discountCents));
    }
    const taxableCents = Math.max(0, subtotalCents - discountCents);
    if (subtotalCents > 0 && discountCents > 0 && lineTaxCents > 0) {
      lineTaxCents = Math.round((lineTaxCents * taxableCents) / subtotalCents);
    }
    let ruleTaxCents = 0;
    for (const r of invoice.taxRules || []) {
      ruleTaxCents += Math.round(taxableCents * r.rate);
    }
    const taxCents = lineTaxCents + ruleTaxCents;
    const totalCents = taxableCents + taxCents;
    const paidCents = (invoice.payments || []).reduce((s, p) => s + (p.amountCents || toCents(p.amount)), 0);
    const balanceDueCents = Math.max(0, totalCents - paidCents);
    return {
      currency,
      subtotal: fromCents(subtotalCents),
      discountTotal: fromCents(discountCents),
      taxableSubtotal: fromCents(taxableCents),
      tax: fromCents(taxCents),
      total: fromCents(totalCents),
      paidTotal: fromCents(paidCents),
      balanceDue: fromCents(balanceDueCents),
      cents: { subtotal: subtotalCents, discountTotal: discountCents, taxableSubtotal: taxableCents, tax: taxCents, total: totalCents, paidTotal: paidCents, balanceDue: balanceDueCents },
    };
  }

  async log(action, entityId, success, message) {
    await this.storage.appendEvent({
      id: generateId("evt"),
      type: "invoice",
      entityId,
      action,
      timestamp: now(),
      success,
      message,
    });
  }
}

module.exports = { InvoiceEngine };
