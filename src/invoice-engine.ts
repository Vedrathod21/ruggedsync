/**
 * RUGGEDSYNC — Never-Retype Invoice / Estimate Engine
 * Auto-persisting drafts with checksum versioning.
 * Technicians never lose partial invoices when connectivity drops.
 */

import {
  InvoiceDraft,
  InvoiceLineItem,
  InvoiceStatus,
  RuggedSyncConfig,
  SyncEvent,
} from "./types";
import { StorageAdapter } from "./storage";
import { generateId, simpleChecksum, now } from "./utils";

export class InvoiceEngine {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;

  constructor(storage: StorageAdapter, config: RuggedSyncConfig) {
    this.storage = storage;
    this.config = config;
  }

  private computeChecksum(inv: Omit<InvoiceDraft, "checksum">): string {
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

  async createDraft(
    jobId: string,
    type: "invoice" | "estimate",
    customerName: string,
    lineItems: Omit<InvoiceLineItem, "id">[] = [],
    notes?: string
  ): Promise<InvoiceDraft> {
    const id = generateId("inv");
    const items: InvoiceLineItem[] = lineItems.map((li) => ({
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
      status: "draft" as InvoiceStatus,
      localVersion: 1,
      createdAt: now(),
      updatedAt: now(),
    };
    const draft: InvoiceDraft = {
      ...base,
      checksum: this.computeChecksum(base),
    };
    await this.storage.setInvoice(draft);
    await this.log("draft_created", id, true);
    return draft;
  }

  async updateDraft(
    invoiceId: string,
    updates: Partial<{
      customerName: string;
      lineItems: InvoiceLineItem[];
      notes: string;
      status: InvoiceStatus;
    }>
  ): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    if (inv.status === "finalized") {
      throw new Error("Cannot edit a finalized invoice");
    }

    const next = {
      ...inv,
      ...updates,
      localVersion: inv.localVersion + 1,
      status: (updates.status ?? "draft") as InvoiceStatus,
      updatedAt: now(),
    };
    // Ensure status reflects pending sync if previously synced
    if (inv.status === "synced" && !updates.status) {
      next.status = "pending_sync";
    }
    next.checksum = this.computeChecksum(next);
    await this.storage.setInvoice(next);
    await this.log("draft_updated", invoiceId, true);
    return next;
  }

  async addLineItem(
    invoiceId: string,
    description: string,
    quantity: number,
    unitPrice: number,
    taxRate?: number
  ): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const item: InvoiceLineItem = {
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

  async getDraft(invoiceId: string): Promise<InvoiceDraft | null> {
    return this.storage.getInvoice(invoiceId);
  }

  async getDraftsForJob(jobId: string): Promise<InvoiceDraft[]> {
    return this.storage.getAllInvoices(jobId);
  }

  async getPendingSync(): Promise<InvoiceDraft[]> {
    const all = await this.storage.getAllInvoices();
    return all.filter(
      (i) => i.status === "draft" || i.status === "pending_sync"
    );
  }

  /**
   * Apply remote state. Uses checksum + version to detect conflicts.
   */
  async applyRemote(
    invoiceId: string,
    remote: InvoiceDraft
  ): Promise<{ invoice: InvoiceDraft; conflict: boolean }> {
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

    // Different content
    if (
      local.localVersion > (remote.remoteVersion ?? remote.localVersion) &&
      local.status !== "synced"
    ) {
      // Local is ahead → keep local, mark pending
      local.status = "pending_sync";
      await this.storage.setInvoice(local);
      return { invoice: local, conflict: false };
    }

    // Potential conflict
    local.status = "conflict";
    local.updatedAt = now();
    await this.storage.setInvoice(local);
    await this.log("conflict", invoiceId, false, "Checksum mismatch");
    return { invoice: local, conflict: true };
  }

  async resolveConflict(
    invoiceId: string,
    prefer: "local" | "remote",
    remote?: InvoiceDraft
  ): Promise<InvoiceDraft> {
    const local = await this.storage.getInvoice(invoiceId);
    if (!local) throw new Error(`Invoice ${invoiceId} not found`);

    if (prefer === "local") {
      local.status = "pending_sync";
      local.updatedAt = now();
      await this.storage.setInvoice(local);
      await this.log("conflict_resolved_local", invoiceId, true);
      return local;
    }

    if (!remote) throw new Error("Remote invoice required when preferring remote");
    remote.status = "synced";
    remote.lastSyncedAt = now();
    await this.storage.setInvoice(remote);
    await this.log("conflict_resolved_remote", invoiceId, true);
    return remote;
  }

  async finalize(invoiceId: string): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    inv.status = "finalized";
    inv.updatedAt = now();
    inv.checksum = this.computeChecksum(inv);
    await this.storage.setInvoice(inv);
    await this.log("finalized", invoiceId, true);
    return inv;
  }

  calculateTotals(invoice: InvoiceDraft) {
    let subtotal = 0;
    let tax = 0;
    for (const li of invoice.lineItems) {
      const line = li.quantity * li.unitPrice;
      subtotal += line;
      tax += line * (li.taxRate ?? 0);
    }
    return {
      subtotal: Math.round(subtotal * 100) / 100,
      tax: Math.round(tax * 100) / 100,
      total: Math.round((subtotal + tax) * 100) / 100,
    };
  }

  private async log(
    action: string,
    entityId: string,
    success: boolean,
    message?: string
  ) {
    const event: SyncEvent = {
      id: generateId("evt"),
      type: "invoice",
      entityId,
      action,
      timestamp: now(),
      success,
      message,
    };
    await this.storage.appendEvent(event);
  }
}
