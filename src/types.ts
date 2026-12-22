/**
 * RUGGEDSYNC FIELD LAYER — Core Types (v2.0.0)
 * Cloud Dynasty Architecture · Beyond Boundaries. Beyond Time.
 */

export type ConnectionState = "online" | "offline" | "degraded";

export type SyncPriority = "critical" | "high" | "normal" | "low";

export type MediaCategory =
  | "photo"
  | "video"
  | "document"
  | "audio"
  | "signature"
  | "other";

export type MediaStatus =
  | "queued"
  | "uploading"
  | "uploaded"
  | "failed"
  | "dead_letter"
  | "conflict"
  | "cancelled";

export type NoteStatus =
  | "local"
  | "synced"
  | "conflict"
  | "resolved"
  | "deleted";

export type InvoiceStatus =
  | "draft"
  | "pending_sync"
  | "synced"
  | "conflict"
  | "finalized";

export type PaymentStatus = "unpaid" | "partial" | "paid";

export type JobStatus =
  | "scheduled"
  | "in_progress"
  | "on_hold"
  | "completed"
  | "cancelled";

export type ErrorCategory =
  | "network"
  | "auth"
  | "quota"
  | "validation"
  | "conflict"
  | "integrity"
  | "timeout"
  | "unknown";

export type UserRole =
  | "admin"
  | "supervisor"
  | "technician"
  | "billing"
  | "viewer";

export type Permission =
  | "media:read"
  | "media:write"
  | "media:delete"
  | "notes:read"
  | "notes:write"
  | "notes:resolve"
  | "notes:delete"
  | "invoices:read"
  | "invoices:write"
  | "invoices:finalize"
  | "invoices:export"
  | "jobs:read"
  | "jobs:write"
  | "sync:force"
  | "reliability:recover"
  | "search:read"
  | "audit:read"
  | "ai:use"
  | "data:export"
  | "data:delete";

export interface MediaUploadProgress {
  uploadedBytes: number;
  totalBytes: number;
  percentage: number;
  completedParts: number;
  totalParts: number;
  uploadSessionId?: string;
}

export interface MediaItem {
  id: string;
  jobId: string;
  localUri: string;
  remoteUrl?: string;
  mimeType: string;
  sizeBytes: number;
  originalSizeBytes?: number;
  compressed?: boolean;
  thumbnailUri?: string;
  category?: MediaCategory;
  priority?: SyncPriority;
  checksum: string;
  serverChecksum?: string;
  status: MediaStatus;
  createdAt: number;
  updatedAt: number;
  retryCount: number;
  nextRetryAt?: number;
  lastError?: string;
  errorCategory?: ErrorCategory;
  progress?: MediaUploadProgress;
  quality?: number;
  duplicateOf?: string;
  uploadStartedAt?: number;
  confirmedAt?: number;
  metadata?: Record<string, unknown>;
}

export interface NoteAttachment {
  id: string;
  type: "media" | "document" | "link";
  refId: string;
  label: string;
  mimeType?: string;
  addedAt: number;
  addedBy: string;
}

export interface NoteVersion {
  versionId: string;
  content: string;
  authorId: string;
  timestamp: number;
  vectorClock: Record<string, number>;
  deviceId?: string;
  reason?:
    | "create"
    | "edit"
    | "remote"
    | "resolve"
    | "restore"
    | "soft_delete"
    | "merge";
  checksum?: string;
}

export interface ThreeWayMergeResult {
  hasConflicts: boolean;
  mergedContent: string;
  conflicts: Array<{
    lineStart: number;
    base: string;
    local: string;
    remote: string;
  }>;
  autoMergedLines: number;
}

export interface Note {
  id: string;
  jobId: string;
  title: string;
  currentContent: string;
  status: NoteStatus;
  versions: NoteVersion[];
  createdAt: number;
  updatedAt: number;
  lastSyncedAt?: number;
  conflictVersions?: NoteVersion[];
  attachments?: NoteAttachment[];
  tags?: string[];
  deletedAt?: number;
  deletedBy?: string;
  previousStatus?: Exclude<NoteStatus, "deleted">;
  priority?: SyncPriority;
}

export interface CustomerInfo {
  id?: string;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  taxId?: string;
}

export interface InvoiceDiscount {
  type: "percent" | "fixed";
  value: number;
  label?: string;
}

export interface TaxRule {
  id: string;
  name: string;
  rate: number;
  compound?: boolean;
}

export interface PaymentRecord {
  id: string;
  amount: number;
  amountCents: number;
  method: "cash" | "check" | "card_external" | "ach_external" | "other";
  reference?: string;
  note?: string;
  recordedAt: number;
  recordedBy: string;
  externalVerified: boolean;
}

export interface InvoiceLineItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate?: number;
  sku?: string;
  unit?: string;
  discountPercent?: number;
}

export interface InvoiceHistoryEntry {
  version: number;
  timestamp: number;
  actorId: string;
  action: string;
  checksum: string;
  totalCents: number;
}

export interface InvoiceTotals {
  currency: string;
  subtotal: number;
  discountTotal: number;
  taxableSubtotal: number;
  tax: number;
  total: number;
  paidTotal: number;
  balanceDue: number;
  taxBreakdown: Array<{ name: string; rate: number; amount: number }>;
  cents: {
    subtotal: number;
    discountTotal: number;
    taxableSubtotal: number;
    tax: number;
    total: number;
    paidTotal: number;
    balanceDue: number;
  };
}

export interface InvoiceDraft {
  id: string;
  jobId: string;
  type: "invoice" | "estimate";
  customerName: string;
  customerId?: string;
  customer?: CustomerInfo;
  currency?: string;
  lineItems: InvoiceLineItem[];
  discount?: InvoiceDiscount;
  taxRules?: TaxRule[];
  payments?: PaymentRecord[];
  paymentStatus?: PaymentStatus;
  notes?: string;
  terms?: string;
  dueDate?: number;
  templateId?: string;
  convertedFromEstimateId?: string;
  convertedToInvoiceId?: string;
  status: InvoiceStatus;
  localVersion: number;
  remoteVersion?: number;
  createdAt: number;
  updatedAt: number;
  lastSyncedAt?: number;
  finalizedAt?: number;
  checksum: string;
  history?: InvoiceHistoryEntry[];
  conflictRemote?: InvoiceDraft;
  priority?: SyncPriority;
}

export interface InvoiceTemplate {
  id: string;
  name: string;
  type: "invoice" | "estimate";
  currency: string;
  lineItems: Omit<InvoiceLineItem, "id">[];
  taxRules?: TaxRule[];
  discount?: InvoiceDiscount;
  terms?: string;
  notes?: string;
  createdAt: number;
}

export interface JobChecklistItem {
  id: string;
  label: string;
  completed: boolean;
  completedAt?: number;
  completedBy?: string;
  required: boolean;
}

export interface JobActivityEntry {
  id: string;
  timestamp: number;
  actorId: string;
  action: string;
  summary: string;
  entityType?: "job" | "media" | "note" | "invoice";
  entityId?: string;
}

export interface JobRecord {
  id: string;
  title: string;
  customerName: string;
  customerId?: string;
  siteAddress?: string;
  assignedTechId: string;
  status: JobStatus;
  priority: SyncPriority;
  scheduledAt?: number;
  startedAt?: number;
  completedAt?: number;
  checklist: JobChecklistItem[];
  activity: JobActivityEntry[];
  tags?: string[];
  notesSummary?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SyncOperation {
  id: string;
  idempotencyKey: string;
  entityType: "media" | "note" | "invoice" | "job";
  entityId: string;
  action: string;
  payload?: Record<string, unknown>;
  priority: SyncPriority;
  status: "pending" | "in_flight" | "completed" | "failed" | "dead_letter";
  attempts: number;
  maxRetries: number;
  nextRetryAt?: number;
  lastError?: string;
  errorCategory?: ErrorCategory;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
}

export interface SyncEvent {
  id: string;
  type: "media" | "note" | "invoice" | "job" | "security" | "reliability" | "system";
  entityId: string;
  action: string;
  timestamp: number;
  success: boolean;
  message?: string;
  actorId?: string;
  role?: UserRole;
  errorCategory?: ErrorCategory;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  actorId: string;
  role: UserRole;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: "allowed" | "denied" | "error";
  reason?: string;
  deviceId?: string;
}

export interface NetworkProfile {
  effectiveType?: "slow-2g" | "2g" | "3g" | "4g" | "wifi" | "unknown";
  downlinkMbps?: number;
  rttMs?: number;
  saveData?: boolean;
}

export interface RuggedSyncConfig {
  deviceId: string;
  techId: string;
  maxRetries: number;
  mediaConcurrency: number;
  autoSyncIntervalMs: number;
  storagePrefix: string;
  apiBaseUrl?: string;
  maxStorageBytes?: number;
  stuckUploadThresholdMs?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  defaultCurrency?: string;
  userRole?: UserRole;
  enforcePermissions?: boolean;
  multipartChunkSizeBytes?: number;
}

export interface ConflictResolutionStrategy {
  notes: "last-write-wins" | "manual" | "merge-vector" | "three-way";
  invoices: "local-prefer" | "remote-prefer" | "manual";
  media: "requeue" | "skip";
}

export interface HealthIssue {
  id: string;
  severity: "info" | "warning" | "critical";
  component: "media" | "notes" | "invoices" | "operations" | "storage" | "connection";
  category: ErrorCategory;
  message: string;
  recommendation: string;
  entityId?: string;
  recoverable: boolean;
}

export interface HealthScoreReport {
  score: number;
  grade: "healthy" | "degraded" | "at_risk" | "critical";
  deductions: Array<{ reason: string; points: number }>;
  issues: HealthIssue[];
  deadLetterCount: number;
  stuckMediaCount: number;
  storageUtilizationPct: number;
  computedAt: number;
}

export interface SearchQuery {
  query?: string;
  types?: Array<"media" | "note" | "invoice" | "job">;
  jobId?: string;
  customer?: string;
  status?: string;
  fromTimestamp?: number;
  toTimestamp?: number;
  page?: number;
  pageSize?: number;
}

export interface SearchResultItem {
  id: string;
  type: "media" | "note" | "invoice" | "job";
  jobId: string;
  title: string;
  snippet: string;
  status: string;
  customerName?: string;
  updatedAt: number;
  score: number;
}

export interface SearchResultPage {
  items: SearchResultItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  queryTimeMs: number;
}

export interface SyncProgressSnapshot {
  phase: "idle" | "recovering" | "media" | "notes" | "invoices" | "operations" | "complete" | "error";
  completed: number;
  total: number;
  percentage: number;
  currentEntityId?: string;
  message?: string;
  timestamp: number;
}

export interface RemoteSyncAdapter {
  readonly name: string;
  pushNote(note: Note, idempotencyKey: string): Promise<{ ok: boolean; remoteVersion?: NoteVersion; error?: string }>;
  pushInvoice(invoice: InvoiceDraft, idempotencyKey: string): Promise<{ ok: boolean; remoteInvoice?: InvoiceDraft; error?: string }>;
  pushOperation?(operation: SyncOperation, idempotencyKey: string): Promise<{ ok: boolean; error?: string }>;
  ping?(): Promise<boolean>;
}
