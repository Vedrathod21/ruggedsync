/**
 * RUGGEDSYNC — Sync Orchestrator (Pure JS, v2.0.0)
 * Cloud Dynasty · Beyond Boundaries. Beyond Time.
 */
const { MemoryStorageAdapter } = require("./storage");
const { MediaQueue } = require("./media-queue");
const { NoteEngine } = require("./note-engine");
const { InvoiceEngine } = require("./invoice-engine");
const { generateId, now } = require("./utils");

class RuggedSync {
  constructor(config = {}, storage, uploadFn) {
    this.config = {
      deviceId: config.deviceId || `device_${generateId("dev")}`,
      techId: config.techId || "tech_001",
      maxRetries: config.maxRetries ?? 5,
      mediaConcurrency: config.mediaConcurrency ?? 2,
      autoSyncIntervalMs: config.autoSyncIntervalMs ?? 15000,
      storagePrefix: config.storagePrefix || "ruggedsync:",
      apiBaseUrl: config.apiBaseUrl,
    };
    this.storage = storage || new MemoryStorageAdapter();
    this.media = new MediaQueue(this.storage, this.config, uploadFn);
    this.notes = new NoteEngine(this.storage, this.config);
    this.invoices = new InvoiceEngine(this.storage, this.config);
    this.connection = "online";
    this.strategy = { notes: "three-way", invoices: "local-prefer", media: "requeue" };
    this.autoSyncTimer = null;
    this.listeners = [];
  }

  start() {
    if (this.autoSyncTimer) return;
    this.autoSyncTimer = setInterval(() => {
      if (this.connection !== "offline") this.syncAll().catch(() => {});
    }, this.config.autoSyncIntervalMs);
  }

  stop() {
    if (this.autoSyncTimer) {
      clearInterval(this.autoSyncTimer);
      this.autoSyncTimer = null;
    }
  }

  setConnection(state) {
    const prev = this.connection;
    this.connection = state;
    this.media.setOnline(state !== "offline");
    this.listeners.forEach((fn) => fn(state));
    if (prev === "offline" && state !== "offline") {
      this.syncAll().catch(() => {});
    }
  }

  getConnection() {
    return this.connection;
  }

  setConflictStrategy(strategy) {
    this.strategy = { ...this.strategy, ...strategy };
  }

  onConnectionChange(fn) {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  async syncAll() {
    if (this.connection === "offline") {
      return {
        syncMode: "local-simulation",
        media: await this.media.getQueueStatus(),
        notesPending: (await this.notes.getPendingSync()).length,
        invoicesPending: (await this.invoices.getPendingSync()).length,
        events: await this.storage.getEvents(20),
      };
    }
    await this.media.processQueue();
    const pendingNotes = await this.notes.getPendingSync();
    for (const n of pendingNotes) {
      if (n.status !== "conflict" && n.status !== "deleted") await this.notes.markSynced(n.id);
    }
    const pendingInv = await this.invoices.getPendingSync();
    for (const inv of pendingInv) {
      if (inv.status !== "conflict" && inv.status !== "finalized") {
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
      message: `Mode: local-simulation, Notes: ${pendingNotes.length}, Invoices: ${pendingInv.length}`,
    });
    return {
      syncMode: "local-simulation",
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
      syncMode: "local-simulation",
      deviceId: this.config.deviceId,
      techId: this.config.techId,
      media,
      notes: {
        total: notes.filter((n) => n.status !== "deleted").length,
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

module.exports = { RuggedSync };
