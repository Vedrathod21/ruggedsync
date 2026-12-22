/**
 * RUGGEDSYNC — Never-Retype Invoice / Estimate Engine (v2.0.0)
 * Exact minor-unit (cents) arithmetic, multi-tax, discounts, currency support,
 * templates, estimate-to-invoice conversion, partial payment ledger tracking,
 * validation, integrity verification, version history, export/import, and PDF generation.
 *
 * NOTE: Payment recording tracks customer payments on the local ledger only.
 * It does NOT process real credit cards, ACH, or bank transfers.
 */

import {
  CustomerInfo,
  InvoiceDiscount,
  InvoiceDraft,
  InvoiceHistoryEntry,
  InvoiceLineItem,
  InvoiceStatus,
  InvoiceTemplate,
  InvoiceTotals,
  PaymentRecord,
  PaymentStatus,
  RuggedSyncConfig,
  SyncEvent,
  SyncPriority,
  TaxRule,
} from "./types";
import { StorageAdapter } from "./storage";
import {
  deepClone,
  fromCents,
  generateId,
  nodeChecksum,
  now,
  sanitizeString,
  toCents,
} from "./utils";
import { generateInvoicePdf } from "./invoice-pdf";

export interface InvoiceValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export class InvoiceEngine {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;

  constructor(storage: StorageAdapter, config: RuggedSyncConfig) {
    this.storage = storage;
    this.config = config;
  }

  computeChecksum(inv: Omit<InvoiceDraft, "checksum">): string {
    const payload = JSON.stringify({
      id: inv.id,
      jobId: inv.jobId,
      type: inv.type,
      customerName: inv.customerName,
      customerId: inv.customerId,
      customer: inv.customer,
      currency: inv.currency ?? this.config.defaultCurrency ?? "USD",
      lineItems: inv.lineItems,
      discount: inv.discount,
      taxRules: inv.taxRules,
      payments: inv.payments,
      notes: inv.notes,
      terms: inv.terms,
      localVersion: inv.localVersion,
      status: inv.status,
    });
    return nodeChecksum(payload);
  }

  private pushHistory(inv: InvoiceDraft, action: string): InvoiceHistoryEntry[] {
    const totals = this.calculateTotals(inv);
    const entry: InvoiceHistoryEntry = {
      version: inv.localVersion,
      timestamp: now(),
      actorId: this.config.techId,
      action,
      checksum: inv.checksum,
      totalCents: totals.cents.total,
    };
    return [...(inv.history ?? []), entry];
  }

  validateDraft(draft: Partial<InvoiceDraft>): InvoiceValidationResult {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!draft.jobId || !String(draft.jobId).trim()) {
      errors.push("jobId is required");
    }
    const custName = draft.customer?.name ?? draft.customerName;
    if (!custName || !String(custName).trim()) {
      errors.push("customerName is required");
    }
    if (draft.type && draft.type !== "invoice" && draft.type !== "estimate") {
      errors.push("type must be 'invoice' or 'estimate'");
    }
    if (draft.currency && !/^[A-Z]{3}$/.test(draft.currency)) {
      errors.push("currency must be a 3-letter ISO code (e.g. USD)");
    }

    for (const [idx, li] of (draft.lineItems ?? []).entries()) {
      if (!li.description || !li.description.trim()) {
        errors.push(`Line item ${idx + 1}: description is required`);
      }
      if (!Number.isFinite(li.quantity) || li.quantity <= 0) {
        errors.push(`Line item ${idx + 1}: quantity must be > 0`);
      }
      if (!Number.isFinite(li.unitPrice) || li.unitPrice < 0) {
        errors.push(`Line item ${idx + 1}: unitPrice must be >= 0`);
      }
      if (li.taxRate !== undefined && (!Number.isFinite(li.taxRate) || li.taxRate < 0 || li.taxRate > 1)) {
        errors.push(`Line item ${idx + 1}: taxRate must be between 0 and 1`);
      }
      if (
        li.discountPercent !== undefined &&
        (!Number.isFinite(li.discountPercent) ||
          li.discountPercent < 0 ||
          li.discountPercent > 100)
      ) {
        errors.push(`Line item ${idx + 1}: discountPercent must be 0..100`);
      }
    }

    if (draft.discount) {
      if (!Number.isFinite(draft.discount.value) || draft.discount.value < 0) {
        errors.push("discount.value must be >= 0");
      }
      if (draft.discount.type === "percent" && draft.discount.value > 100) {
        errors.push("percentage discount cannot exceed 100%");
      }
    }

    if ((draft.lineItems ?? []).length === 0) {
      warnings.push("Draft currently has no line items");
    }

    return { valid: errors.length === 0, errors, warnings };
  }

  verifyIntegrity(invoice: InvoiceDraft): {
    valid: boolean;
    expectedChecksum: string;
    actualChecksum: string;
  } {
    const { checksum, ...rest } = invoice;
    const expected = this.computeChecksum(rest);
    return {
      valid: expected === checksum,
      expectedChecksum: expected,
      actualChecksum: checksum,
    };
  }

  async createDraft(
    jobId: string,
    type: "invoice" | "estimate",
    customerName: string,
    lineItems: Omit<InvoiceLineItem, "id">[] = [],
    notes?: string,
    options?: {
      customer?: CustomerInfo;
      currency?: string;
      discount?: InvoiceDiscount;
      taxRules?: TaxRule[];
      terms?: string;
      dueDate?: number;
      templateId?: string;
      priority?: SyncPriority;
    }
  ): Promise<InvoiceDraft> {
    const cleanCustomerName = sanitizeString(
      options?.customer?.name ?? customerName,
      200
    ).trim();
    const items: InvoiceLineItem[] = lineItems.map((li) => ({
      ...li,
      id: generateId("li"),
      description: sanitizeString(li.description, 500),
    }));

    const validation = this.validateDraft({
      jobId,
      type,
      customerName: cleanCustomerName,
      currency: options?.currency ?? this.config.defaultCurrency ?? "USD",
      lineItems: items,
      discount: options?.discount,
    });
    if (!validation.valid) {
      throw new Error(`Invalid invoice draft: ${validation.errors.join("; ")}`);
    }

    const id = generateId("inv");
    const ts = now();
    const base: Omit<InvoiceDraft, "checksum"> = {
      id,
      jobId: sanitizeString(jobId, 128),
      type,
      customerName: cleanCustomerName,
      customerId: options?.customer?.id,
      customer: options?.customer ?? { name: cleanCustomerName },
      currency: (options?.currency ?? this.config.defaultCurrency ?? "USD").toUpperCase(),
      lineItems: items,
      discount: options?.discount,
      taxRules: options?.taxRules ?? [],
      payments: [],
      paymentStatus: "unpaid",
      notes: notes ? sanitizeString(notes, 4000) : undefined,
      terms: options?.terms ? sanitizeString(options.terms, 2000) : undefined,
      dueDate: options?.dueDate,
      templateId: options?.templateId,
      priority: options?.priority ?? "normal",
      status: "draft" as InvoiceStatus,
      localVersion: 1,
      createdAt: ts,
      updatedAt: ts,
    };
    const draft: InvoiceDraft = {
      ...base,
      checksum: this.computeChecksum(base),
    };
    draft.history = this.pushHistory(draft, "draft_created");
    await this.storage.setInvoice(draft);
    await this.log("draft_created", id, true);
    return draft;
  }

  async updateDraft(
    invoiceId: string,
    updates: Partial<{
      customerName: string;
      customer: CustomerInfo;
      currency: string;
      lineItems: InvoiceLineItem[];
      discount: InvoiceDiscount | undefined;
      taxRules: TaxRule[];
      notes: string;
      terms: string;
      dueDate: number;
      status: InvoiceStatus;
      priority: SyncPriority;
    }>
  ): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    if (inv.status === "finalized") {
      throw new Error("Cannot edit a finalized invoice");
    }

    const nextBase: Omit<InvoiceDraft, "checksum"> = {
      ...inv,
      ...updates,
      customerName:
        updates.customer?.name ?? updates.customerName ?? inv.customerName,
      customer: updates.customer ?? (
        updates.customerName
          ? { ...(inv.customer ?? {}), name: updates.customerName }
          : inv.customer
      ),
      localVersion: inv.localVersion + 1,
      status: (updates.status ??
        (inv.status === "synced" ? "pending_sync" : "draft")) as InvoiceStatus,
      updatedAt: now(),
    };

    const validation = this.validateDraft(nextBase);
    if (!validation.valid) {
      throw new Error(`Invalid invoice update: ${validation.errors.join("; ")}`);
    }

    const next: InvoiceDraft = {
      ...nextBase,
      checksum: this.computeChecksum(nextBase),
    };
    next.paymentStatus = this.derivePaymentStatus(next);
    next.history = this.pushHistory(next, "draft_updated");
    await this.storage.setInvoice(next);
    await this.log("draft_updated", invoiceId, true);
    return next;
  }

  async addLineItem(
    invoiceId: string,
    description: string,
    quantity: number,
    unitPrice: number,
    taxRate?: number,
    options?: { sku?: string; unit?: string; discountPercent?: number }
  ): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const item: InvoiceLineItem = {
      id: generateId("li"),
      description: sanitizeString(description, 500),
      quantity,
      unitPrice,
      taxRate,
      sku: options?.sku,
      unit: options?.unit,
      discountPercent: options?.discountPercent,
    };
    return this.updateDraft(invoiceId, {
      lineItems: [...inv.lineItems, item],
    });
  }

  async updateLineItem(
    invoiceId: string,
    lineItemId: string,
    patch: Partial<Omit<InvoiceLineItem, "id">>
  ): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const updated = inv.lineItems.map((li) =>
      li.id === lineItemId ? { ...li, ...patch, id: li.id } : li
    );
    return this.updateDraft(invoiceId, { lineItems: updated });
  }

  async removeLineItem(
    invoiceId: string,
    lineItemId: string
  ): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const remaining = inv.lineItems.filter((li) => li.id !== lineItemId);
    return this.updateDraft(invoiceId, { lineItems: remaining });
  }

  async convertEstimateToInvoice(estimateId: string): Promise<InvoiceDraft> {
    const est = await this.storage.getInvoice(estimateId);
    if (!est) throw new Error(`Estimate ${estimateId} not found`);
    if (est.type !== "estimate") {
      throw new Error(`Document ${estimateId} is already an invoice`);
    }

    const invoice = await this.createDraft(
      est.jobId,
      "invoice",
      est.customerName,
      est.lineItems.map(({ id: _id, ...rest }) => rest),
      est.notes,
      {
        customer: est.customer,
        currency: est.currency,
        discount: est.discount,
        taxRules: est.taxRules,
        terms: est.terms,
        dueDate: est.dueDate,
        priority: est.priority,
      }
    );
    invoice.convertedFromEstimateId = est.id;
    invoice.checksum = this.computeChecksum(invoice);
    await this.storage.setInvoice(invoice);

    if (est.status !== "finalized") {
      est.convertedToInvoiceId = invoice.id;
      est.updatedAt = now();
      est.checksum = this.computeChecksum(est);
      await this.storage.setInvoice(est);
    }

    await this.log(
      "estimate_converted",
      invoice.id,
      true,
      `Converted from ${estimateId}`
    );
    return invoice;
  }

  /**
   * Records a payment entry on the local ledger (supports partial payments).
   * Does NOT perform external payment processing.
   */
  async recordPayment(
    invoiceId: string,
    payment: {
      amount: number;
      method: PaymentRecord["method"];
      reference?: string;
      note?: string;
    }
  ): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    if (inv.type !== "invoice") {
      throw new Error("Cannot record payments on an estimate; convert to invoice first");
    }
    if (!Number.isFinite(payment.amount) || payment.amount <= 0) {
      throw new Error("Payment amount must be greater than zero");
    }

    const amountCents = toCents(payment.amount);
    const entry: PaymentRecord = {
      id: generateId("pay"),
      amount: fromCents(amountCents),
      amountCents,
      method: payment.method,
      reference: payment.reference ? sanitizeString(payment.reference, 120) : undefined,
      note: payment.note ? sanitizeString(payment.note, 500) : undefined,
      recordedAt: now(),
      recordedBy: this.config.techId,
      externalVerified: false, // Local ledger entry only; no live PSP wired
    };

    const nextBase: Omit<InvoiceDraft, "checksum"> = {
      ...inv,
      payments: [...(inv.payments ?? []), entry],
      localVersion: inv.localVersion + 1,
      updatedAt: now(),
    };
    const next: InvoiceDraft = {
      ...nextBase,
      checksum: this.computeChecksum(nextBase),
    };
    next.paymentStatus = this.derivePaymentStatus(next);
    next.history = this.pushHistory(next, `payment_recorded:${entry.method}`);
    await this.storage.setInvoice(next);
    await this.log(
      "payment_recorded",
      invoiceId,
      true,
      `Ledger entry ${fromCents(amountCents).toFixed(2)} ${next.currency ?? "USD"} (${entry.method})`
    );
    return next;
  }

  private derivePaymentStatus(invoice: InvoiceDraft): PaymentStatus {
    const totals = this.calculateTotals(invoice);
    if (totals.cents.paidTotal <= 0) return "unpaid";
    if (totals.cents.paidTotal >= totals.cents.total && totals.cents.total > 0) {
      return "paid";
    }
    return "partial";
  }

  async saveTemplate(
    name: string,
    source: InvoiceDraft
  ): Promise<InvoiceTemplate> {
    const tpl: InvoiceTemplate = {
      id: generateId("tpl"),
      name: sanitizeString(name, 120).trim() || "Untitled Template",
      type: source.type,
      currency: source.currency ?? "USD",
      lineItems: source.lineItems.map(({ id: _id, ...rest }) => ({ ...rest })),
      taxRules: source.taxRules ? deepClone(source.taxRules) : [],
      discount: source.discount ? deepClone(source.discount) : undefined,
      terms: source.terms,
      notes: source.notes,
      createdAt: now(),
    };
    if (this.storage.setTemplate) {
      await this.storage.setTemplate(tpl);
    }
    await this.log("template_saved", tpl.id, true, tpl.name);
    return tpl;
  }

  async createFromTemplate(
    template: InvoiceTemplate,
    jobId: string,
    customerName: string
  ): Promise<InvoiceDraft> {
    return this.createDraft(
      jobId,
      template.type,
      customerName,
      template.lineItems,
      template.notes,
      {
        currency: template.currency,
        discount: template.discount,
        taxRules: template.taxRules,
        terms: template.terms,
        templateId: template.id,
      }
    );
  }

  async listTemplates(): Promise<InvoiceTemplate[]> {
    return this.storage.getAllTemplates ? this.storage.getAllTemplates() : [];
  }

  async exportDraft(invoiceId: string): Promise<string> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    return JSON.stringify(
      {
        format: "ruggedsync-invoice-v2",
        exportedAt: now(),
        invoice: inv,
      },
      null,
      2
    );
  }

  async importDraft(json: string): Promise<InvoiceDraft> {
    const parsed = JSON.parse(json) as { invoice?: InvoiceDraft } & Partial<InvoiceDraft>;
    const candidate = parsed.invoice ?? (parsed as InvoiceDraft);
    const validation = this.validateDraft(candidate);
    if (!validation.valid) {
      throw new Error(`Import validation failed: ${validation.errors.join("; ")}`);
    }
    const existingIntegrity = candidate.checksum
      ? this.verifyIntegrity(candidate)
      : { valid: true };
    if (!existingIntegrity.valid) {
      throw new Error("Import rejected: checksum integrity mismatch");
    }

    const imported = await this.createDraft(
      candidate.jobId!,
      candidate.type ?? "invoice",
      candidate.customerName!,
      (candidate.lineItems ?? []).map(({ id: _id, ...rest }) => rest),
      candidate.notes,
      {
        customer: candidate.customer,
        currency: candidate.currency,
        discount: candidate.discount,
        taxRules: candidate.taxRules,
        terms: candidate.terms,
        dueDate: candidate.dueDate,
      }
    );
    await this.log("draft_imported", imported.id, true);
    return imported;
  }

  renderPdf(invoice: InvoiceDraft): Buffer {
    const totals = this.calculateTotals(invoice);
    return generateInvoicePdf(invoice, totals);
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
   * Apply remote state using checksum + version checks.
   * Preserves remote snapshot inside `conflictRemote` so zero data is lost.
   */
  async applyRemote(
    invoiceId: string,
    remote: InvoiceDraft
  ): Promise<{ invoice: InvoiceDraft; conflict: boolean }> {
    const local = await this.storage.getInvoice(invoiceId);
    if (!local) {
      const stored: InvoiceDraft = {
        ...deepClone(remote),
        status: "synced",
        lastSyncedAt: now(),
      };
      await this.storage.setInvoice(stored);
      return { invoice: stored, conflict: false };
    }

    if (local.checksum === remote.checksum) {
      local.status = "synced";
      local.lastSyncedAt = now();
      local.remoteVersion = remote.localVersion;
      local.conflictRemote = undefined;
      await this.storage.setInvoice(local);
      return { invoice: local, conflict: false };
    }

    if (
      local.localVersion > (remote.remoteVersion ?? remote.localVersion) &&
      local.status !== "synced"
    ) {
      local.status = "pending_sync";
      await this.storage.setInvoice(local);
      return { invoice: local, conflict: false };
    }

    local.status = "conflict";
    local.conflictRemote = deepClone(remote);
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
      local.conflictRemote = undefined;
      local.localVersion += 1;
      local.updatedAt = now();
      local.checksum = this.computeChecksum(local);
      local.history = this.pushHistory(local, "conflict_resolved_local");
      await this.storage.setInvoice(local);
      await this.log("conflict_resolved_local", invoiceId, true);
      return local;
    }

    const chosenRemote = remote ?? local.conflictRemote;
    if (!chosenRemote) {
      throw new Error("Remote invoice required when preferring remote");
    }
    const merged: InvoiceDraft = {
      ...deepClone(chosenRemote),
      status: "synced",
      lastSyncedAt: now(),
      conflictRemote: undefined,
    };
    merged.history = [...(local.history ?? []), ...(chosenRemote.history ?? [])];
    await this.storage.setInvoice(merged);
    await this.log("conflict_resolved_remote", invoiceId, true);
    return merged;
  }

  async finalize(invoiceId: string): Promise<InvoiceDraft> {
    const inv = await this.storage.getInvoice(invoiceId);
    if (!inv) throw new Error(`Invoice ${invoiceId} not found`);
    const validation = this.validateDraft(inv);
    if (!validation.valid) {
      throw new Error(`Cannot finalize invalid invoice: ${validation.errors.join("; ")}`);
    }
    const integrity = this.verifyIntegrity(inv);
    if (!integrity.valid) {
      throw new Error("Cannot finalize: invoice checksum integrity check failed");
    }

    inv.status = "finalized";
    inv.finalizedAt = now();
    inv.localVersion += 1;
    inv.updatedAt = now();
    inv.checksum = this.computeChecksum(inv);
    inv.history = this.pushHistory(inv, "finalized");
    await this.storage.setInvoice(inv);
    await this.log("finalized", invoiceId, true);
    return inv;
  }

  /**
   * Exact integer-cent financial calculation avoiding floating-point rounding drift.
   */
  calculateTotals(invoice: InvoiceDraft): InvoiceTotals {
    const currency = invoice.currency ?? this.config.defaultCurrency ?? "USD";
    let subtotalCents = 0;
    let lineTaxCents = 0;

    for (const li of invoice.lineItems) {
      const grossCents = Math.round(li.quantity * toCents(li.unitPrice));
      const lineDiscountCents = li.discountPercent
        ? Math.round((grossCents * li.discountPercent) / 100)
        : 0;
      const netLineCents = Math.max(0, grossCents - lineDiscountCents);
      subtotalCents += netLineCents;
      if (li.taxRate && li.taxRate > 0) {
        lineTaxCents += Math.round(netLineCents * li.taxRate);
      }
    }

    let discountCents = 0;
    if (invoice.discount) {
      if (invoice.discount.type === "percent") {
        discountCents = Math.round((subtotalCents * invoice.discount.value) / 100);
      } else {
        discountCents = toCents(invoice.discount.value);
      }
      discountCents = Math.min(subtotalCents, Math.max(0, discountCents));
    }

    const taxableSubtotalCents = Math.max(0, subtotalCents - discountCents);

    // Adjust per-line tax proportionally if a document-level discount exists
    if (subtotalCents > 0 && discountCents > 0 && lineTaxCents > 0) {
      lineTaxCents = Math.round(
        (lineTaxCents * taxableSubtotalCents) / subtotalCents
      );
    }

    const taxBreakdown: InvoiceTotals["taxBreakdown"] = [];
    let ruleTaxCents = 0;
    let compoundBaseCents = taxableSubtotalCents;

    for (const rule of invoice.taxRules ?? []) {
      const base = rule.compound ? compoundBaseCents : taxableSubtotalCents;
      const amtCents = Math.round(base * rule.rate);
      ruleTaxCents += amtCents;
      if (rule.compound) compoundBaseCents += amtCents;
      taxBreakdown.push({
        name: rule.name,
        rate: rule.rate,
        amount: fromCents(amtCents),
      });
    }

    if (lineTaxCents > 0) {
      taxBreakdown.unshift({
        name: "Line Item Tax",
        rate:
          taxableSubtotalCents > 0
            ? Math.round((lineTaxCents / taxableSubtotalCents) * 10000) / 10000
            : 0,
        amount: fromCents(lineTaxCents),
      });
    }

    const taxCents = lineTaxCents + ruleTaxCents;
    const totalCents = taxableSubtotalCents + taxCents;
    const paidCents = (invoice.payments ?? []).reduce(
      (sum, p) => sum + (p.amountCents ?? toCents(p.amount)),
      0
    );
    const balanceDueCents = Math.max(0, totalCents - paidCents);

    return {
      currency,
      subtotal: fromCents(subtotalCents),
      discountTotal: fromCents(discountCents),
      taxableSubtotal: fromCents(taxableSubtotalCents),
      tax: fromCents(taxCents),
      total: fromCents(totalCents),
      paidTotal: fromCents(paidCents),
      balanceDue: fromCents(balanceDueCents),
      taxBreakdown,
      cents: {
        subtotal: subtotalCents,
        discountTotal: discountCents,
        taxableSubtotal: taxableSubtotalCents,
        tax: taxCents,
        total: totalCents,
        paidTotal: paidCents,
        balanceDue: balanceDueCents,
      },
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
      actorId: this.config.techId,
    };
    await this.storage.appendEvent(event);
  }
}
