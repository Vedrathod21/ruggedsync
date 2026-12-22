/**
 * RUGGEDSYNC — Sync Orchestrator
 * Coordinates online/offline state, media, notes, and invoices into one reliability layer.
 */

import {
  ConnectionState,
  RuggedSyncConfig,
  ConflictResolutionStrategy,
  SyncEvent,
} from "./types";
import { StorageAdapter, MemoryStorageAdapter } from "./storage";
import { MediaQueue, UploadFn } from "./media-queue";
import { NoteEngine } from "./note-engine";
import { InvoiceEngine } from "./invoice-engine";
import { generateId, now } from "./utils";

export class RuggedSync {
  readonly storage: StorageAdapter;
  readonly media: MediaQueue;
  readonly notes: NoteEngine;
  readonly invoices: InvoiceEngine;
  readonly config: RuggedSyncConfig;

  private connection: ConnectionState = "online";
  private strategy: ConflictResolutionStrategy = {
    notes: "merge-vector",
    invoices: "local-prefer",
    media: "requeue",
  };
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private listeners: Array<(state: ConnectionState) => void> = [];

  constructor(
    config: Partial<RuggedSyncConfig> = {},
    storage?: StorageAdapter,
    uploadFn?: UploadFn
  ) {
    this.config = {
      deviceId: config.deviceId ?? `device_${generateId("dev")}`,
      techId: config.techId ?? "tech_001",
      maxRetries: config.maxRetries ?? 5,
      mediaConcurrency: config.mediaConcurrency ?? 2,
      autoSyncIntervalMs: config.autoSyncIntervalMs ?? 15000,
      storagePrefix: config.storagePrefix ?? "ruggedsync:",
      apiBaseUrl: config.apiBaseUrl,
    };
    this.storage = storage ?? new MemoryStorageAdapter();
    this.media = new MediaQueue(this.storage, this.config, uploadFn);
    this.notes = new NoteEngine(this.storage, this.config);
    this.invoices = new InvoiceEngine(this.storage, this.config);
  }

  /** Start the reliability layer (auto-sync loop) */
  start() {
    if (this.autoSyncTimer) return;
    this.autoSyncTimer = setInterval(() => {
      if (this.connection === "online") {
        this.syncAll().catch(() => {});
      }
    }, this.config.autoSyncIntervalMs);
  }

  stop() {
    if (this.autoSyncTimer) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
  }

  setConnection(state: ConnectionState) {
    const prev = this.connection;
    this.connection = state;
    this.media.setOnline(state === "online");
    this.listeners.forEach((fn) => fn(state));
    if (prev !== "online" && state === "online") {
      this.syncAll().catch(() => {});
    }
  }

  getConnection(): ConnectionState {
    return this.connection;
  }

  onConnectionChange(fn: (state: ConnectionState) => void) {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  setConflictStrategy(strategy: Partial<ConflictResolutionStrategy>) {
    this.strategy = { ...this.strategy, ...strategy };
  }

  /**
   * Full sync cycle: push local changes, process media queue.
   * In a real deployment this would call the FSM backend APIs.
   */
  async syncAll(): Promise<{
    media: Awaited<ReturnType<MediaQueue["getQueueStatus"]>>;
    notesPending: number;
    invoicesPending: number;
    events: SyncEvent[];
  }> {
    if (this.connection !== "online") {
      return {
        media: await this.media.getQueueStatus(),
        notesPending: (await this.notes.getPendingSync()).length,
        invoicesPending: (await this.invoices.getPendingSync()).length,
        events: await this.storage.getEvents(20),
      };
    }

    // Process media uploads
    await this.media.processQueue();

    // Mark pending notes as synced (simulated backend ack)
    const pendingNotes = await this.notes.getPendingSync();
    for (const n of pendingNotes) {
      if (n.status !== "conflict") {
        await this.notes.markSynced(n.id);
      }
    }

    // Mark pending invoices
    const pendingInv = await this.invoices.getPendingSync();
    for (const inv of pendingInv) {
      if (inv.status !== "conflict") {
        inv.status = "synced";
        inv.lastSyncedAt = now();
        await this.storage.setInvoice(inv);
      }
    }

    await this.storage.appendEvent({
      id: generateId("evt"),
      type: "system",
      entityId: "orchestrator",
      action: "sync_cycle_complete",
      timestamp: now(),
      success: true,
      message: `Notes: ${pendingNotes.length}, Invoices: ${pendingInv.length}`,
    });

    return {
      media: await this.media.getQueueStatus(),
      notesPending: (await this.notes.getPendingSync()).length,
      invoicesPending: (await this.invoices.getPendingSync()).length,
      events: await this.storage.getEvents(30),
    };
  }

  async getHealth() {
    const media = await this.media.getQueueStatus();
    const notes = await this.storage.getAllNotes();
    const invoices = await this.storage.getAllInvoices();
    const events = await this.storage.getEvents(50);
    return {
      connection: this.connection,
      deviceId: this.config.deviceId,
      techId: this.config.techId,
      media,
      notes: {
        total: notes.length,
        local: notes.filter((n) => n.status === "local").length,
        conflict: notes.filter((n) => n.status === "conflict").length,
        synced: notes.filter((n) => n.status === "synced").length,
      },
      invoices: {
        total: invoices.length,
        draft: invoices.filter((i) => i.status === "draft").length,
        pending: invoices.filter((i) => i.status === "pending_sync").length,
        conflict: invoices.filter((i) => i.status === "conflict").length,
        synced: invoices.filter((i) => i.status === "synced").length,
      },
      recentEvents: events.slice(-10),
    };
  }

  async reset() {
    this.stop();
    await this.storage.clearAll();
  }
}
