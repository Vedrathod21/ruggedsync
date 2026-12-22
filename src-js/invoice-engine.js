/**
 * RUGGEDSYNC — Never-Retype Invoice / Estimate Engine
 */
const { generateId, simpleChecksum, now } = require("./utils");

class InvoiceEngine {
  constructor(storage, config) {
    this.storage = storage;
    this.config = config;
  }

  computeChecksum(inv) {
    const payload = JSON.stringify({
      jobId: inv.jobId,
      type: inv.type,
      customerName: inv.customerName,
      lineItems: inv.lineItems,
      notes: inv.notes,
      localVersion: inv.localVersion,
    });
    return simpleChecksum(payload);
  }

  async createDraft(jobId, type, customerName, lineItems = [], notes) {
    const id = generateId("inv");
    const items = lineItems.map((li) => ({
      ...li,
      id: generateId("li"),
    }));
    const base = {
      id,
      jobId,
      type,
      customerName,
      lineItems: items,
      notes,
      status: "draft",
      localVersion: 1,
      createdAt: now(),
      updatedAt: now(),
    };
    const draft = {
      ...base,
      checksum: this.computeChecksum(base),
    };
    await this.storage.setInvoice(draft);
    await this.log("draft_created", id, true);
    return draft;
  }

  async updateDraft(invoiceId, updates) {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    if (inv.status === "finalized") {
      throw new Error("Cannot edit a finalized invoice");
    }
    const next = {
      ...inv,
      ...updates,
      localVersion: inv.localVersion + 1,
      status: updates.status || "draft",
      updatedAt: now(),
    };
    if (inv.status === "synced" && !updates.status) {
      next.status = "pending_sync";
    }
    next.checksum = this.computeChecksum(next);
    await this.storage.setInvoice(next);
    await this.log("draft_updated", invoiceId, true);
    return next;
  }

  async addLineItem(invoiceId, description, quantity, unitPrice, taxRate) {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const item = {
      id: generateId("li"),
      description,
      quantity,
      unitPrice,
      taxRate,
    };
    return this.updateDraft(invoiceId, {
      lineItems: [...inv.lineItems, item],
    });
  }

  async getDraft(invoiceId) {
    return this.storage.getInvoice(invoiceId);
  }

  async getDraftsForJob(jobId) {
    return this.storage.getAllInvoices(jobId);
  }

  async getPendingSync() {
    const all = await this.storage.getAllInvoices();
    return all.filter(
      (i) => i.status === "draft" || i.status === "pending_sync"
    );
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
      await this.storage.setInvoice(local);
      return { invoice: local, conflict: false };
    }
    if (
      local.localVersion > (remote.remoteVersion || remote.localVersion) &&
      local.status !== "synced"
    ) {
      local.status = "pending_sync";
      await this.storage.setInvoice(local);
      return { invoice: local, conflict: false };
    }
    local.status = "conflict";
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
      local.updatedAt = now();
      await this.storage.setInvoice(local);
      await this.log("conflict_resolved_local", invoiceId, true);
      return local;
    }
    if (!remote) throw new Error("Remote invoice required");
    remote.status = "synced";
    remote.lastSyncedAt = now();
    await this.storage.setInvoice(remote);
    await this.log("conflict_resolved_remote", invoiceId, true);
    return remote;
  }

  async finalize(invoiceId) {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    inv.status = "finalized";
    inv.updatedAt = now();
    inv.checksum = this.computeChecksum(inv);
    await this.storage.setInvoice(inv);
    await this.log("finalized", invoiceId, true);
    return inv;
  }

  calculateTotals(invoice) {
    let subtotal = 0;
    let tax = 0;
    for (const li of invoice.lineItems) {
      const line = li.quantity * li.unitPrice;
      subtotal += line;
      tax += line * (li.taxRate || 0);
    }
    return {
      subtotal: Math.round(subtotal * 100) / 100,
      tax: Math.round(tax * 100) / 100,
      total: Math.round((subtotal + tax) * 100) / 100,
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
