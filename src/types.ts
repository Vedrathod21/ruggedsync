/**
 * RUGGEDSYNC FIELD LAYER — Core Types
 * Cloud Dynasty Architecture · Beyond Boundaries. Beyond Time.
 */

export type ConnectionState = "online" | "offline" | "degraded";

export type MediaStatus =
  | "queued"
  | "uploading"
  | "uploaded"
  | "failed"
  | "conflict"
  | "cancelled";

export type NoteStatus = "local" | "synced" | "conflict" | "resolved";

export type InvoiceStatus =
  | "draft"
  | "pending_sync"
  | "synced"
  | "conflict"
  | "finalized";

export interface MediaItem {
  id: string;
  jobId: string;
  localUri: string;
  remoteUrl?: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  status: MediaStatus;
  createdAt: number;
  updatedAt: number;
  retryCount: number;
  lastError?: string;
  metadata?: Record<string, unknown>;
}

export interface NoteVersion {
  versionId: string;
  content: string;
  authorId: string;
  timestamp: number;
  vectorClock: Record<string, number>;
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
}

export interface InvoiceLineItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate?: number;
}

export interface InvoiceDraft {
  id: string;
  jobId: string;
  type: "invoice" | "estimate";
  customerName: string;
  customerId?: string;
  lineItems: InvoiceLineItem[];
  notes?: string;
  status: InvoiceStatus;
  localVersion: number;
  remoteVersion?: number;
  createdAt: number;
  updatedAt: number;
  lastSyncedAt?: number;
  checksum: string;
}

export interface SyncEvent {
  id: string;
  type: "media" | "note" | "invoice" | "system";
  entityId: string;
  action: string;
  timestamp: number;
  success: boolean;
  message?: string;
}

export interface RuggedSyncConfig {
  deviceId: string;
  techId: string;
  maxRetries: number;
  mediaConcurrency: number;
  autoSyncIntervalMs: number;
  storagePrefix: string;
  apiBaseUrl?: string;
}

export interface ConflictResolutionStrategy {
  notes: "last-write-wins" | "manual" | "merge-vector";
  invoices: "local-prefer" | "remote-prefer" | "manual";
  media: "requeue" | "skip";
}
