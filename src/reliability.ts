/**
 * RUGGEDSYNC — Self-Healing & Reliability Engine
 * Detects failures, stuck tasks, dead-letter exhaustion, conflicts, and storage pressure.
 * Produces transparent, deterministic health scores (0-100) and safe recovery actions.
 */

import {
  ConnectionState,
  HealthIssue,
  HealthScoreReport,
  RuggedSyncConfig,
  SyncEvent,
} from "./types";
import { StorageAdapter } from "./storage";
import { MediaQueue } from "./media-queue";
import { classifyError, generateId, now } from "./utils";

export class ReliabilityEngine {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;
  private media: MediaQueue;

  constructor(
    storage: StorageAdapter,
    config: RuggedSyncConfig,
    media: MediaQueue
  ) {
    this.storage = storage;
    this.config = config;
    this.media = media;
  }

  async evaluateHealth(connection: ConnectionState): Promise<HealthScoreReport> {
    const [mediaItems, notes, invoices, operations, quota] = await Promise.all([
      this.storage.getAllMedia(),
      this.storage.getAllNotes(),
      this.storage.getAllInvoices(),
      this.storage.getAllOperations ? this.storage.getAllOperations() : Promise.resolve([]),
      this.media.checkQuota(0),
    ]);

    const issues: HealthIssue[] = [];
    const deductions: Array<{ reason: string; points: number }> = [];
    let score = 100;

    const deduct = (reason: string, points: number) => {
      if (points <= 0) return;
      score = Math.max(0, score - points);
      deductions.push({ reason, points });
    };

    if (connection === "offline") {
      deduct("Device currently offline", 15);
      issues.push({
        id: generateId("iss"),
        severity: "warning",
        component: "connection",
        category: "network",
        message: "Device is offline; mutations are safely queued locally.",
        recommendation: "Verify connectivity when signal returns to drain queued sync items.",
        recoverable: false,
      });
    } else if (connection === "degraded") {
      deduct("Degraded network connectivity", 8);
      issues.push({
        id: generateId("iss"),
        severity: "info",
        component: "connection",
        category: "network",
        message: "Connectivity is degraded; concurrency is reduced automatically.",
        recommendation: "Wait for stronger signal before uploading large video attachments.",
        recoverable: false,
      });
    }

    const stuckThreshold = this.config.stuckUploadThresholdMs ?? 60_000;
    const stuckCutoff = now() - stuckThreshold;
    const stuckMedia = mediaItems.filter(
      (m) =>
        m.status === "uploading" && (m.uploadStartedAt ?? m.updatedAt) <= stuckCutoff
    );
    if (stuckMedia.length > 0) {
      deduct(`${stuckMedia.length} stuck media upload(s)`, Math.min(20, stuckMedia.length * 10));
      for (const m of stuckMedia) {
        issues.push({
          id: generateId("iss"),
          severity: "warning",
          component: "media",
          category: "timeout",
          message: `Media ${m.id} has remained in uploading state past threshold.`,
          recommendation: "Run safe recovery to requeue interrupted upload without data loss.",
          entityId: m.id,
          recoverable: true,
        });
      }
    }

    const deadLetterMedia = mediaItems.filter((m) => m.status === "dead_letter");
    const deadLetterOps = operations.filter((o) => o.status === "dead_letter");
    const deadLetterCount = deadLetterMedia.length + deadLetterOps.length;
    if (deadLetterCount > 0) {
      deduct(`${deadLetterCount} dead-letter item(s)`, Math.min(30, deadLetterCount * 12));
      for (const m of deadLetterMedia) {
        issues.push({
          id: generateId("iss"),
          severity: "critical",
          component: "media",
          category: m.errorCategory ?? classifyError(m.lastError),
          message: `Media ${m.id} exhausted retries: ${m.lastError ?? "unknown error"}`,
          recommendation: this.recommendForError(m.errorCategory ?? classifyError(m.lastError)),
          entityId: m.id,
          recoverable: true,
        });
      }
      for (const op of deadLetterOps) {
        issues.push({
          id: generateId("iss"),
          severity: "critical",
          component: "operations",
          category: op.errorCategory ?? classifyError(op.lastError),
          message: `Operation ${op.id} (${op.entityType}:${op.action}) exhausted retries.`,
          recommendation: this.recommendForError(op.errorCategory ?? classifyError(op.lastError)),
          entityId: op.id,
          recoverable: true,
        });
      }
    }

    const failedMedia = mediaItems.filter((m) => m.status === "failed");
    if (failedMedia.length > 0) {
      deduct(`${failedMedia.length} transiently failed upload(s)`, Math.min(15, failedMedia.length * 4));
    }

    const noteConflicts = notes.filter((n) => n.status === "conflict");
    const invConflicts = invoices.filter((i) => i.status === "conflict");
    if (noteConflicts.length > 0) {
      deduct(`${noteConflicts.length} unresolved note conflict(s)`, Math.min(20, noteConflicts.length * 6));
      for (const n of noteConflicts) {
        issues.push({
          id: generateId("iss"),
          severity: "warning",
          component: "notes",
          category: "conflict",
          message: `Note "${n.title}" has concurrent edits awaiting resolution.`,
          recommendation: "Open the three-way merge resolver to preserve both authors' changes.",
          entityId: n.id,
          recoverable: false,
        });
      }
    }
    if (invConflicts.length > 0) {
      deduct(`${invConflicts.length} unresolved invoice conflict(s)`, Math.min(20, invConflicts.length * 8));
      for (const inv of invConflicts) {
        issues.push({
          id: generateId("iss"),
          severity: "warning",
          component: "invoices",
          category: "conflict",
          message: `Invoice ${inv.id} diverged from remote checksum.`,
          recommendation: "Review local vs remote snapshot before selecting the winning draft.",
          entityId: inv.id,
          recoverable: false,
        });
      }
    }

    if (quota.utilizationPct >= 90) {
      deduct(`Storage utilization critical (${quota.utilizationPct}%)`, 20);
      issues.push({
        id: generateId("iss"),
        severity: "critical",
        component: "storage",
        category: "quota",
        message: `Local media storage at ${quota.utilizationPct}% capacity.`,
        recommendation: "Sync uploaded media and purge local cached binaries after server confirmation.",
        recoverable: false,
      });
    } else if (quota.utilizationPct >= 75) {
      deduct(`Storage utilization elevated (${quota.utilizationPct}%)`, 8);
      issues.push({
        id: generateId("iss"),
        severity: "warning",
        component: "storage",
        category: "quota",
        message: `Local media storage at ${quota.utilizationPct}% capacity.`,
        recommendation: "Enable image compression or drain pending uploads.",
        recoverable: false,
      });
    }

    const grade: HealthScoreReport["grade"] =
      score >= 85
        ? "healthy"
        : score >= 65
          ? "degraded"
          : score >= 40
            ? "at_risk"
            : "critical";

    return {
      score,
      grade,
      deductions,
      issues,
      deadLetterCount,
      stuckMediaCount: stuckMedia.length,
      storageUtilizationPct: quota.utilizationPct,
      computedAt: now(),
    };
  }

  /**
   * Executes safe, non-destructive recovery:
   * - requeues stuck "uploading" media
   * - resets stuck "in_flight" operations to "pending"
   * - NEVER deletes user data or auto-overwrites conflicts
   */
  async runSafeRecovery(options?: {
    includeDeadLetter?: boolean;
    stuckThresholdMs?: number;
  }): Promise<{
    stuckMediaRecovered: number;
    deadLetterMediaRequeued: number;
    stuckOpsRecovered: number;
    deadLetterOpsRequeued: number;
  }> {
    const stuckMediaRecovered = await this.media.recoverStuckUploads(
      options?.stuckThresholdMs
    );
    const deadLetterMediaRequeued = options?.includeDeadLetter
      ? await this.media.retryFailed(undefined, true)
      : 0;

    let stuckOpsRecovered = 0;
    let deadLetterOpsRequeued = 0;

    if (this.storage.getAllOperations && this.storage.setOperation) {
      const ops = await this.storage.getAllOperations();
      const cutoff = now() - (options?.stuckThresholdMs ?? this.config.stuckUploadThresholdMs ?? 60_000);
      for (const op of ops) {
        if (op.status === "in_flight" && op.updatedAt <= cutoff) {
          op.status = "pending";
          op.lastError = "Recovered interrupted operation";
          op.updatedAt = now();
          await this.storage.setOperation(op);
          stuckOpsRecovered++;
        } else if (options?.includeDeadLetter && op.status === "dead_letter") {
          op.status = "pending";
          op.attempts = 0;
          op.lastError = undefined;
          op.errorCategory = undefined;
          op.nextRetryAt = undefined;
          op.updatedAt = now();
          await this.storage.setOperation(op);
          deadLetterOpsRequeued++;
        }
      }
    }

    const total =
      stuckMediaRecovered +
      deadLetterMediaRequeued +
      stuckOpsRecovered +
      deadLetterOpsRequeued;

    const event: SyncEvent = {
      id: generateId("evt"),
      type: "reliability",
      entityId: "self-healing",
      action: "safe_recovery_completed",
      timestamp: now(),
      success: true,
      message: `Recovered ${total} item(s) safely`,
    };
    await this.storage.appendEvent(event);

    return {
      stuckMediaRecovered,
      deadLetterMediaRequeued,
      stuckOpsRecovered,
      deadLetterOpsRequeued,
    };
  }

  recommendForError(category: string): string {
    switch (category) {
      case "auth":
        return "Refresh the user session or verify API credentials before retrying.";
      case "quota":
        return "Free local storage by confirming uploaded assets or lowering media quality.";
      case "integrity":
        return "Recalculate checksum from source file; avoid forcing upload of corrupted data.";
      case "conflict":
        return "Inspect both versions and complete manual/three-way resolution.";
      case "validation":
        return "Check MIME type, URI safety, and required metadata fields.";
      case "timeout":
      case "network":
        return "Keep queued until connectivity stabilizes, then trigger recovery sync.";
      default:
        return "Review diagnostic logs and retry manually when service is nominal.";
    }
  }
}
