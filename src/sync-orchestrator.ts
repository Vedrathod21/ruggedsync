/**
 * RUGGEDSYNC — Sync Orchestrator (v2.0.0)
 * Coordinates offline/online detection, connectivity verification, idempotent operation queue,
 * media, notes, invoices, jobs, search, security/RBAC, self-healing reliability, and optional AI.
 */

import {
  ConflictResolutionStrategy,
  ConnectionState,
  NetworkProfile,
  RemoteSyncAdapter,
  RuggedSyncConfig,
  SyncEvent,
  SyncOperation,
  SyncPriority,
  SyncProgressSnapshot,
  UserRole,
} from "./types";
import { StorageAdapter, MemoryStorageAdapter } from "./storage";
import { MediaQueue, MultipartUploadFn, UploadFn } from "./media-queue";
import { NoteEngine } from "./note-engine";
import { InvoiceEngine } from "./invoice-engine";
import { JobEngine } from "./job-engine";
import { ReliabilityEngine } from "./reliability";
import { SearchEngine } from "./search-engine";
import { SecurityGuard } from "./security";
import { AIIntelligenceLayer, AIProvider } from "./ai-adapter";
import {
  calculateBackoffMs,
  classifyError,
  compareByPriorityAndAge,
  generateId,
  generateIdempotencyKey,
  now,
} from "./utils";

export interface RuggedSyncOptions {
  remoteAdapter?: RemoteSyncAdapter;
  multipartUploadFn?: MultipartUploadFn;
  aiProvider?: AIProvider;
  aiEnabled?: boolean;
  connectivityProbe?: () => Promise<boolean>;
}

export class RuggedSync {
  readonly storage: StorageAdapter;
  readonly media: MediaQueue;
  readonly notes: NoteEngine;
  readonly invoices: InvoiceEngine;
  readonly jobs: JobEngine;
  readonly reliability: ReliabilityEngine;
  readonly search: SearchEngine;
  readonly security: SecurityGuard;
  readonly ai: AIIntelligenceLayer;
  readonly config: RuggedSyncConfig;

  private connection: ConnectionState = "online";
  private remoteAdapter?: RemoteSyncAdapter;
  private connectivityProbe?: () => Promise<boolean>;
  private networkProfile: NetworkProfile = { effectiveType: "unknown" };
  private strategy: ConflictResolutionStrategy = {
    notes: "three-way",
    invoices: "local-prefer",
    media: "requeue",
  };
  private autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  private listeners: Array<(state: ConnectionState) => void> = [];
  private progressListeners: Array<(snap: SyncProgressSnapshot) => void> = [];
  private syncingPromise: Promise<{
    syncMode: "remote" | "local-simulation";
    media: Awaited<ReturnType<MediaQueue["getQueueStatus"]>>;
    notesPending: number;
    invoicesPending: number;
    operationsProcessed: number;
    events: SyncEvent[];
  }> | null = null;

  constructor(
    config: Partial<RuggedSyncConfig> = {},
    storage?: StorageAdapter,
    uploadFn?: UploadFn,
    options: RuggedSyncOptions = {}
  ) {
    this.config = {
      deviceId: config.deviceId ?? `device_${generateId("dev")}`,
      techId: config.techId ?? "tech_001",
      maxRetries: config.maxRetries ?? 5,
      mediaConcurrency: config.mediaConcurrency ?? 2,
      autoSyncIntervalMs: config.autoSyncIntervalMs ?? 15000,
      storagePrefix: config.storagePrefix ?? "ruggedsync:",
      apiBaseUrl: config.apiBaseUrl,
      maxStorageBytes: config.maxStorageBytes ?? 500 * 1024 * 1024,
      stuckUploadThresholdMs: config.stuckUploadThresholdMs ?? 60_000,
      baseRetryDelayMs: config.baseRetryDelayMs ?? 250,
      maxRetryDelayMs: config.maxRetryDelayMs ?? 30_000,
      defaultCurrency: config.defaultCurrency ?? "USD",
      userRole: config.userRole ?? "technician",
      enforcePermissions: config.enforcePermissions ?? false,
      multipartChunkSizeBytes: config.multipartChunkSizeBytes ?? 512 * 1024,
    };

    this.storage = storage ?? new MemoryStorageAdapter();
    this.remoteAdapter = options.remoteAdapter;
    this.connectivityProbe = options.connectivityProbe;
    this.media = new MediaQueue(
      this.storage,
      this.config,
      uploadFn,
      options.multipartUploadFn
    );
    this.notes = new NoteEngine(this.storage, this.config);
    this.invoices = new InvoiceEngine(this.storage, this.config);
    this.jobs = new JobEngine(this.storage, this.config);
    this.reliability = new ReliabilityEngine(this.storage, this.config, this.media);
    this.search = new SearchEngine(this.storage, this.invoices);
    this.security = new SecurityGuard({
      role: this.config.userRole,
      actorId: this.config.techId,
      deviceId: this.config.deviceId,
      enforce: this.config.enforcePermissions,
    });
    this.ai = new AIIntelligenceLayer({
      provider: options.aiProvider,
      enabled: options.aiEnabled ?? false,
    });
  }

  getSyncMode(): "remote" | "local-simulation" {
    return this.remoteAdapter ? "remote" : "local-simulation";
  }

  setUserRole(role: UserRole) {
    this.security.setRole(role);
  }

  start() {
    if (this.autoSyncTimer) return;
    this.autoSyncTimer = setInterval(() => {
      if (this.connection === "online" || this.connection === "degraded") {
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
    this.media.setOnline(state !== "offline");
    if (state === "degraded") {
      this.media.setNetworkProfile({ ...this.networkProfile, effectiveType: "2g" });
    } else if (state === "online") {
      this.media.setNetworkProfile(this.networkProfile);
    }
    this.listeners.forEach((fn) => fn(state));
    if (prev === "offline" && state !== "offline") {
      this.syncAll().catch(() => {});
    }
  }

  setNetworkProfile(profile: NetworkProfile) {
    this.networkProfile = { ...profile };
    this.media.setNetworkProfile(profile);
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

  onProgress(fn: (snap: SyncProgressSnapshot) => void) {
    this.progressListeners.push(fn);
    return () => {
      this.progressListeners = this.progressListeners.filter((l) => l !== fn);
    };
  }

  private emitProgress(
    phase: SyncProgressSnapshot["phase"],
    completed: number,
    total: number,
    message?: string,
    currentEntityId?: string
  ) {
    const percentage = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 100;
    const snap: SyncProgressSnapshot = {
      phase,
      completed,
      total,
      percentage,
      currentEntityId,
      message,
      timestamp: now(),
    };
    this.progressListeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // Ignore UI listener error
      }
    });
  }

  /**
   * Verifies real connectivity using an injected probe or remoteAdapter.ping().
   * Updates connection state accurately instead of trusting navigator.onLine alone.
   */
  async verifyConnectivity(probeFn?: () => Promise<boolean>): Promise<ConnectionState> {
    const probe = probeFn ?? this.connectivityProbe ?? this.remoteAdapter?.ping?.bind(this.remoteAdapter);
    if (!probe) {
      const state: ConnectionState =
        typeof navigator !== "undefined" && navigator.onLine === false
          ? "offline"
          : this.connection;
      return state;
    }

    const start = now();
    try {
      const ok = await probe();
      const latency = now() - start;
      const next: ConnectionState = !ok
        ? "offline"
        : latency > 2500
          ? "degraded"
          : "online";
      this.setConnection(next);
      return next;
    } catch {
      this.setConnection("offline");
      return "offline";
    }
  }

  setConflictStrategy(strategy: Partial<ConflictResolutionStrategy>) {
    this.strategy = { ...this.strategy, ...strategy };
  }

  getConflictStrategy(): ConflictResolutionStrategy {
    return { ...this.strategy };
  }

  /**
   * Enqueues an idempotent sync operation with duplicate prevention.
   */
  async enqueueOperation(input: {
    entityType: SyncOperation["entityType"];
    entityId: string;
    action: string;
    versionOrChecksum: string | number;
    priority?: SyncPriority;
    payload?: Record<string, unknown>;
  }): Promise<SyncOperation> {
    if (!this.storage.getAllOperations || !this.storage.setOperation) {
      throw new Error("Storage adapter does not support persistent operations");
    }

    const idempotencyKey = generateIdempotencyKey(
      input.entityType,
      input.entityId,
      input.action,
      input.versionOrChecksum
    );
    const existing = (await this.storage.getAllOperations()).find(
      (op) => op.idempotencyKey === idempotencyKey && op.status !== "dead_letter"
    );
    if (existing) {
      return existing;
    }

    const ts = now();
    const op: SyncOperation = {
      id: generateId("op"),
      idempotencyKey,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      payload: input.payload,
      priority: input.priority ?? "normal",
      status: "pending",
      attempts: 0,
      maxRetries: this.config.maxRetries,
      createdAt: ts,
      updatedAt: ts,
    };
    await this.storage.setOperation(op);
    return op;
  }

  /** Safe startup recovery: restores interrupted uploads/operations left behind by crashes. */
  async recoverOnStartup(stuckThresholdMs?: number) {
    this.emitProgress("recovering", 0, 1, "Scanning for interrupted operations");
    const result = await this.reliability.runSafeRecovery({
      includeDeadLetter: false,
      stuckThresholdMs,
    });
    this.emitProgress("idle", 1, 1, "Startup recovery complete");
    return result;
  }

  /**
   * Full sync cycle.
   * When a `remoteAdapter` is configured, pushes notes and invoices with idempotency keys
   * and only marks synced on actual remote confirmation. Otherwise runs explicitly in
   * `local-simulation` mode for demos/tests.
   */
  async syncAll() {
    this.security.assertPermission("sync:force", "orchestrator", this.config.deviceId);

    if (this.syncingPromise) {
      return this.syncingPromise;
    }

    this.syncingPromise = this.runSyncCycle().finally(() => {
      this.syncingPromise = null;
    });
    return this.syncingPromise;
  }

  private async runSyncCycle() {
    const syncMode = this.getSyncMode();
    if (this.connection === "offline") {
      return {
        syncMode,
        media: await this.media.getQueueStatus(),
        notesPending: (await this.notes.getPendingSync()).length,
        invoicesPending: (await this.invoices.getPendingSync()).length,
        operationsProcessed: 0,
        events: await this.storage.getEvents(20),
      };
    }

    const pendingNotes = await this.notes.getPendingSync();
    const pendingInv = await this.invoices.getPendingSync();
    const pendingOps = this.storage.getAllOperations
      ? (await this.storage.getAllOperations())
          .filter(
            (o) =>
              o.status === "pending" ||
              (o.status === "failed" && (!o.nextRetryAt || o.nextRetryAt <= now()))
          )
          .sort(compareByPriorityAndAge)
      : [];

    const totalWork = pendingNotes.length + pendingInv.length + pendingOps.length + 1;
    let completed = 0;

    // 1. Drain media queue
    this.emitProgress("media", completed, totalWork, "Processing media queue");
    await this.media.processQueue();
    completed++;

    // 2. Push pending notes
    for (const n of pendingNotes.sort(compareByPriorityAndAge)) {
      if (n.status === "conflict" || n.status === "deleted") {
        completed++;
        continue;
      }
      this.emitProgress("notes", completed, totalWork, `Syncing note ${n.title}`, n.id);
      const latestVer = n.versions[n.versions.length - 1];
      const idemKey = generateIdempotencyKey("note", n.id, "push", latestVer?.versionId ?? n.updatedAt);

      if (this.remoteAdapter) {
        const res = await this.remoteAdapter.pushNote(n, idemKey);
        if (res.ok) {
          if (res.remoteVersion) {
            await this.notes.applyRemoteVersion(n.id, res.remoteVersion);
          } else {
            await this.notes.markSynced(n.id);
          }
        } else {
          await this.storage.appendEvent({
            id: generateId("evt"),
            type: "note",
            entityId: n.id,
            action: "sync_failed",
            timestamp: now(),
            success: false,
            errorCategory: classifyError(res.error),
            idempotencyKey: idemKey,
            message: res.error ?? "Remote note push failed",
          });
        }
      } else {
        // Explicit local simulation mode (no external FSM server connected)
        await this.notes.markSynced(n.id);
      }
      completed++;
    }

    // 3. Push pending invoices
    for (const inv of pendingInv.sort(compareByPriorityAndAge)) {
      if (inv.status === "conflict" || inv.status === "finalized") {
        completed++;
        continue;
      }
      this.emitProgress("invoices", completed, totalWork, `Syncing ${inv.type} ${inv.id}`, inv.id);
      const idemKey = generateIdempotencyKey("invoice", inv.id, "push", inv.checksum);

      if (this.remoteAdapter) {
        const res = await this.remoteAdapter.pushInvoice(inv, idemKey);
        if (res.ok) {
          if (res.remoteInvoice) {
            await this.invoices.applyRemote(inv.id, res.remoteInvoice);
          } else {
            inv.status = "synced";
            inv.lastSyncedAt = now();
            await this.storage.setInvoice(inv);
          }
        } else {
          await this.storage.appendEvent({
            id: generateId("evt"),
            type: "invoice",
            entityId: inv.id,
            action: "sync_failed",
            timestamp: now(),
            success: false,
            errorCategory: classifyError(res.error),
            idempotencyKey: idemKey,
            message: res.error ?? "Remote invoice push failed",
          });
        }
      } else {
        inv.status = "synced";
        inv.lastSyncedAt = now();
        await this.storage.setInvoice(inv);
      }
      completed++;
    }

    // 4. Process generic idempotent operations
    let operationsProcessed = 0;
    if (this.storage.setOperation) {
      for (const op of pendingOps) {
        this.emitProgress("operations", completed, totalWork, `Processing op ${op.action}`, op.id);

        if (this.remoteAdapter && typeof this.remoteAdapter.pushOperation !== "function") {
          // Do not falsely mark generic remote operations completed without an adapter handler
          await this.storage.appendEvent({
            id: generateId("evt"),
            type: "system",
            entityId: op.id,
            action: "operation_skipped",
            timestamp: now(),
            success: false,
            idempotencyKey: op.idempotencyKey,
            message: `Skipped ${op.entityType}:${op.action} — remoteAdapter '${this.remoteAdapter.name}' does not implement pushOperation`,
          });
          completed++;
          continue;
        }

        op.status = "in_flight";
        op.attempts += 1;
        op.updatedAt = now();
        await this.storage.setOperation(op);

        try {
          if (this.remoteAdapter?.pushOperation) {
            const res = await this.remoteAdapter.pushOperation(op, op.idempotencyKey);
            if (!res.ok) {
              throw new Error(res.error ?? "Remote operation push failed");
            }
          }
          op.status = "completed";
          op.completedAt = now();
          op.lastError = undefined;
          op.errorCategory = undefined;
          operationsProcessed++;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : "Operation error";
          op.lastError = msg;
          op.errorCategory = classifyError(msg);
          if (op.attempts >= op.maxRetries) {
            op.status = "dead_letter";
          } else {
            op.status = "failed";
            op.nextRetryAt =
              now() +
              calculateBackoffMs(
                op.attempts,
                this.config.baseRetryDelayMs,
                this.config.maxRetryDelayMs
              );
          }
        }
        op.updatedAt = now();
        await this.storage.setOperation(op);
        completed++;
      }
    }

    await this.storage.appendEvent({
      id: generateId("evt"),
      type: "system",
      entityId: "orchestrator",
      action: "sync_cycle_complete",
      timestamp: now(),
      success: true,
      message: `Mode: ${syncMode}, Notes: ${pendingNotes.length}, Invoices: ${pendingInv.length}, Ops: ${operationsProcessed}`,
    });

    this.emitProgress("complete", totalWork, totalWork, "Sync cycle complete");

    return {
      syncMode,
      media: await this.media.getQueueStatus(),
      notesPending: (await this.notes.getPendingSync()).length,
      invoicesPending: (await this.invoices.getPendingSync()).length,
      operationsProcessed,
      events: await this.storage.getEvents(30),
    };
  }

  async getHealth() {
    const [media, notes, invoices, jobs, events, reliability, quota] =
      await Promise.all([
        this.media.getQueueStatus(),
        this.storage.getAllNotes(),
        this.storage.getAllInvoices(),
        this.storage.getAllJobs ? this.storage.getAllJobs() : Promise.resolve([]),
        this.storage.getEvents(50),
        this.reliability.evaluateHealth(this.connection),
        this.media.checkQuota(0),
      ]);

    const activeNotes = notes.filter((n) => n.status !== "deleted");

    return {
      connection: this.connection,
      syncMode: this.getSyncMode(),
      deviceId: this.config.deviceId,
      techId: this.config.techId,
      role: this.security.getRole(),
      healthScore: reliability.score,
      healthGrade: reliability.grade,
      reliability,
      storage: quota,
      media,
      notes: {
        total: activeNotes.length,
        local: activeNotes.filter((n) => n.status === "local").length,
        conflict: activeNotes.filter((n) => n.status === "conflict").length,
        resolved: activeNotes.filter((n) => n.status === "resolved").length,
        synced: activeNotes.filter((n) => n.status === "synced").length,
        deleted: notes.length - activeNotes.length,
      },
      invoices: {
        total: invoices.length,
        draft: invoices.filter((i) => i.status === "draft").length,
        pending: invoices.filter((i) => i.status === "pending_sync").length,
        conflict: invoices.filter((i) => i.status === "conflict").length,
        synced: invoices.filter((i) => i.status === "synced").length,
        finalized: invoices.filter((i) => i.status === "finalized").length,
      },
      jobs: {
        total: jobs.length,
        inProgress: jobs.filter((j) => j.status === "in_progress").length,
        completed: jobs.filter((j) => j.status === "completed").length,
      },
      ai: this.ai.getStatus(),
      recentEvents: events.slice(-15),
    };
  }

  async reset() {
    this.stop();
    await this.storage.clearAll();
    this.media.invalidateIndex();
    this.security.audit.clear();
  }
}
