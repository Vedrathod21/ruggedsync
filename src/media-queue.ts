/**
 * RUGGEDSYNC — Media Queue Engine (v2.0.0)
 * Offline media capture → validation → dedup → priority queue → resumable/multipart
 * upload with exponential backoff, jitter, dead-letter queue, and server confirmation.
 */

import {
  MediaCategory,
  MediaItem,
  MediaStatus,
  NetworkProfile,
  RuggedSyncConfig,
  SyncEvent,
  SyncPriority,
} from "./types";
import { StorageAdapter } from "./storage";
import {
  calculateBackoffMs,
  classifyError,
  compareByPriorityAndAge,
  generateId,
  inferMediaCategory,
  nodeChecksum,
  now,
  sleep,
  validateMimeType,
  validateSafeUri,
} from "./utils";

export interface UploadResult {
  remoteUrl: string;
  success: boolean;
  serverChecksum?: string;
  error?: string;
}

export type UploadFn = (item: MediaItem) => Promise<UploadResult>;

export type MultipartUploadFn = (
  item: MediaItem,
  partIndex: number,
  totalParts: number,
  offsetBytes: number,
  chunkSizeBytes: number
) => Promise<{
  success: boolean;
  uploadedBytes?: number;
  uploadSessionId?: string;
  remoteUrl?: string;
  serverChecksum?: string;
  error?: string;
}>;

export interface MediaEnqueueOptions {
  category?: MediaCategory;
  priority?: SyncPriority;
  quality?: number;
  metadata?: Record<string, unknown>;
  contentHash?: string;
  allowDuplicate?: boolean;
  thumbnailUri?: string;
  originalSizeBytes?: number;
  compressed?: boolean;
  skipValidation?: boolean;
}

export class MediaQueue {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;
  private uploadFn: UploadFn;
  private multipartUploadFn?: MultipartUploadFn;
  private activeProcessing: Promise<void> | null = null;
  private rerunRequested = false;
  private online = true;
  private networkProfile: NetworkProfile = { effectiveType: "unknown" };
  private isCustomUploader: boolean;
  private indexReady = false;
  private activeChecksumToId = new Map<string, string>();
  private countedBytesById = new Map<string, number>();
  private usedBytesTotal = 0;

  constructor(
    storage: StorageAdapter,
    config: RuggedSyncConfig,
    uploadFn?: UploadFn,
    multipartUploadFn?: MultipartUploadFn
  ) {
    this.storage = storage;
    this.config = config;
    this.isCustomUploader = Boolean(uploadFn || multipartUploadFn);
    this.multipartUploadFn = multipartUploadFn;
    this.uploadFn =
      uploadFn ??
      (async (item) => {
        // Explicit simulation adapter for local demo/tests when no real CDN uploadFn is injected.
        await sleep(30 + Math.random() * 50);
        if (Math.random() < 0.05) {
          return {
            remoteUrl: "",
            success: false,
            error: "Simulated network error",
          };
        }
        return {
          remoteUrl: `https://cdn.clouddynasty.cloud/media/${item.id}`,
          serverChecksum: item.checksum,
          success: true,
        };
      });
  }

  getUploadMode(): "custom" | "simulated" {
    return this.isCustomUploader ? "custom" : "simulated";
  }

  setOnline(state: boolean) {
    this.online = state;
    if (state) {
      this.processQueue().catch(() => {});
    }
  }

  setNetworkProfile(profile: NetworkProfile) {
    this.networkProfile = { ...profile };
  }

  getEffectiveConcurrency(): number {
    const configured = this.config.mediaConcurrency || 2;
    if (this.networkProfile.saveData) return 1;
    if (
      this.networkProfile.effectiveType === "slow-2g" ||
      this.networkProfile.effectiveType === "2g"
    ) {
      return 1;
    }
    if (this.networkProfile.effectiveType === "3g") {
      return Math.min(2, configured);
    }
    return configured;
  }

  async checkQuota(additionalBytes = 0): Promise<{
    usedBytes: number;
    maxBytes: number;
    remainingBytes: number;
    utilizationPct: number;
    withinQuota: boolean;
  }> {
    const maxBytes = this.config.maxStorageBytes ?? 500 * 1024 * 1024; // 500MB default
    const items = await this.storage.getAllMedia();
    const usedBytes = items.reduce(
      (sum, item) =>
        item.status === "cancelled" ? sum : sum + (item.sizeBytes || 0),
      0
    );
    const projected = usedBytes + Math.max(0, additionalBytes);
    const utilizationPct =
      maxBytes > 0 ? Math.min(100, Math.round((usedBytes / maxBytes) * 1000) / 10) : 0;
    return {
      usedBytes,
      maxBytes,
      remainingBytes: Math.max(0, maxBytes - usedBytes),
      utilizationPct,
      withinQuota: projected <= maxBytes,
    };
  }

  /** Invalidates the in-memory quota/checksum index (e.g., after external storage clear). */
  invalidateIndex(): void {
    this.indexReady = false;
    this.activeChecksumToId.clear();
    this.countedBytesById.clear();
    this.usedBytesTotal = 0;
  }

  private async ensureIndex(): Promise<void> {
    if (this.indexReady) return;
    const all = await this.storage.getAllMedia();
    this.activeChecksumToId.clear();
    this.countedBytesById.clear();
    this.usedBytesTotal = 0;
    for (const m of all) {
      this.syncIndexItem(m);
    }
    this.indexReady = true;
  }

  private syncIndexItem(item: MediaItem): void {
    const prevBytes = this.countedBytesById.get(item.id);
    if (prevBytes !== undefined) {
      this.usedBytesTotal -= prevBytes;
      this.countedBytesById.delete(item.id);
    }
    if (item.status !== "cancelled") {
      const nextBytes = item.sizeBytes || 0;
      this.countedBytesById.set(item.id, nextBytes);
      this.usedBytesTotal += nextBytes;
    }

    const active = item.status !== "cancelled" && item.status !== "dead_letter";
    if (active) {
      this.activeChecksumToId.set(item.checksum, item.id);
    } else if (this.activeChecksumToId.get(item.checksum) === item.id) {
      this.activeChecksumToId.delete(item.checksum);
    }
  }

  async findDuplicateByChecksum(checksum: string): Promise<MediaItem | null> {
    await this.ensureIndex();
    const candidateId = this.activeChecksumToId.get(checksum);
    if (!candidateId) return null;
    const item = await this.storage.getMedia(candidateId);
    if (
      item &&
      item.checksum === checksum &&
      item.status !== "cancelled" &&
      item.status !== "dead_letter"
    ) {
      return item;
    }
    // Index drifted (e.g., external storage mutation); rebuild once and re-check
    this.invalidateIndex();
    await this.ensureIndex();
    const refreshedId = this.activeChecksumToId.get(checksum);
    return refreshedId ? await this.storage.getMedia(refreshedId) : null;
  }

  async enqueue(
    jobId: string,
    localUri: string,
    mimeType: string,
    sizeBytes: number,
    metadata?: Record<string, unknown>,
    options: MediaEnqueueOptions = {}
  ): Promise<MediaItem> {
    if (!options.skipValidation) {
      if (!jobId || !jobId.trim()) {
        throw new Error("Validation error: jobId is required");
      }
      if (!validateSafeUri(localUri)) {
        throw new Error("Validation error: unsafe or invalid localUri");
      }
      if (!validateMimeType(mimeType)) {
        throw new Error(`Validation error: unsupported MIME type '${mimeType}'`);
      }
      if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
        throw new Error("Validation error: sizeBytes must be a non-negative number");
      }
    }

    const checksum =
      options.contentHash ?? nodeChecksum(`${localUri}:${sizeBytes}:${mimeType}`);

    const duplicate = await this.findDuplicateByChecksum(checksum);
    if (duplicate && !options.allowDuplicate) {
      await this.logEvent(
        duplicate.id,
        "duplicate_skipped",
        true,
        `Duplicate media detected matching ${duplicate.id}`
      );
      return duplicate;
    }

    await this.ensureIndex();
    const maxBytes = this.config.maxStorageBytes ?? 500 * 1024 * 1024;
    if (this.usedBytesTotal + Math.max(0, sizeBytes) > maxBytes) {
      throw new Error(
        `Storage quota exceeded (${this.usedBytesTotal + sizeBytes} > ${maxBytes} bytes)`
      );
    }

    const id = generateId("media");
    const chunkSize = this.config.multipartChunkSizeBytes ?? 512 * 1024;
    const totalParts = Math.max(1, Math.ceil(Math.max(1, sizeBytes) / chunkSize));

    const item: MediaItem = {
      id,
      jobId,
      localUri,
      mimeType,
      sizeBytes,
      originalSizeBytes: options.originalSizeBytes ?? sizeBytes,
      compressed: options.compressed ?? false,
      thumbnailUri: options.thumbnailUri,
      category: options.category ?? inferMediaCategory(mimeType),
      priority: options.priority ?? "normal",
      quality: options.quality ?? 0.85,
      checksum,
      duplicateOf: duplicate?.id,
      status: "queued",
      createdAt: now(),
      updatedAt: now(),
      retryCount: 0,
      progress: {
        uploadedBytes: 0,
        totalBytes: sizeBytes,
        percentage: 0,
        completedParts: 0,
        totalParts,
      },
      metadata: {
        ...(metadata ?? {}),
        ...(options.metadata ?? {}),
      },
    };

    await this.storage.setMedia(item);
    this.syncIndexItem(item);
    await this.logEvent(item.id, "enqueued", true, "Media queued offline-safe");

    if (this.online) {
      // Trigger non-blocking background drain; callers needing completion await processQueue().
      this.processQueue().catch(() => {});
    }
    return item;
  }

  /**
   * Race-free queue processor: concurrent callers await the active run
   * and trigger a follow-up drain if new work arrived mid-run.
   */
  async processQueue(options?: { ignoreBackoff?: boolean }): Promise<void> {
    if (!this.online) return;
    if (this.activeProcessing) {
      this.rerunRequested = true;
      await this.activeProcessing;
      return;
    }

    this.activeProcessing = (async () => {
      do {
        this.rerunRequested = false;
        const currentTime = now();
        const pending = (await this.storage.getAllMedia())
          .filter((m) => {
            if (m.status === "queued") return true;
            if (m.status === "failed") {
              if (options?.ignoreBackoff) return true;
              return !m.nextRetryAt || m.nextRetryAt <= currentTime;
            }
            return false;
          })
          .sort(compareByPriorityAndAge);

        const concurrency = this.getEffectiveConcurrency();
        for (let i = 0; i < pending.length; i += concurrency) {
          if (!this.online) break;
          const batch = pending.slice(i, i + concurrency);
          await Promise.all(batch.map((item) => this.uploadOne(item)));
        }
      } while (this.rerunRequested && this.online);
    })().finally(() => {
      this.activeProcessing = null;
    });

    await this.activeProcessing;
  }

  private async uploadOne(item: MediaItem): Promise<void> {
    if (item.retryCount >= this.config.maxRetries) {
      item.status = "dead_letter";
      item.lastError = item.lastError ?? "Max retries exceeded";
      item.errorCategory = classifyError(item.lastError);
      item.updatedAt = now();
      await this.storage.setMedia(item);
      this.syncIndexItem(item);
      await this.logEvent(item.id, "moved_to_dead_letter", false, item.lastError);
      return;
    }

    item.status = "uploading";
    item.uploadStartedAt = now();
    item.updatedAt = now();
    await this.storage.setMedia(item);

    let finalStatus: MediaStatus = "failed";
    try {
      const result = this.multipartUploadFn
        ? await this.runMultipartUpload(item)
        : await this.uploadFn(item);

      // Strict confirmation invariant: never mark uploaded without a remoteUrl.
      const checksumMismatch =
        Boolean(result.serverChecksum) && result.serverChecksum !== item.checksum;

      if (result.success && result.remoteUrl && !checksumMismatch) {
        item.status = "uploaded";
        finalStatus = "uploaded";
        item.remoteUrl = result.remoteUrl;
        item.serverChecksum = result.serverChecksum;
        item.confirmedAt = now();
        item.lastError = undefined;
        item.errorCategory = undefined;
        item.nextRetryAt = undefined;
        item.progress = {
          uploadedBytes: item.sizeBytes,
          totalBytes: item.sizeBytes,
          percentage: 100,
          completedParts: item.progress?.totalParts ?? 1,
          totalParts: item.progress?.totalParts ?? 1,
          uploadSessionId: item.progress?.uploadSessionId,
        };
      } else {
        const errorMsg = checksumMismatch
          ? `Server checksum mismatch (expected ${item.checksum}, got ${result.serverChecksum})`
          : !result.remoteUrl && result.success
            ? "Upload confirmation missing remoteUrl"
            : result.error ?? "Upload failed";
        finalStatus = this.markFailure(item, errorMsg);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Unknown upload error";
      finalStatus = this.markFailure(item, msg);
    }

    item.updatedAt = now();
    await this.storage.setMedia(item);
    this.syncIndexItem(item);
    await this.logEvent(
      item.id,
      finalStatus === "uploaded"
        ? "uploaded"
        : finalStatus === "dead_letter"
          ? "moved_to_dead_letter"
          : "upload_failed",
      finalStatus === "uploaded",
      item.lastError
    );
  }

  private async runMultipartUpload(item: MediaItem): Promise<UploadResult> {
    const chunkSize = this.config.multipartChunkSizeBytes ?? 512 * 1024;
    const totalParts = Math.max(
      1,
      Math.ceil(Math.max(1, item.sizeBytes) / chunkSize)
    );
    let completedParts = item.progress?.completedParts ?? 0;
    let uploadedBytes = item.progress?.uploadedBytes ?? 0;
    let sessionId = item.progress?.uploadSessionId;
    let remoteUrl = "";
    let serverChecksum: string | undefined;

    for (let part = completedParts; part < totalParts; part++) {
      const offset = part * chunkSize;
      const res = await this.multipartUploadFn!(
        item,
        part,
        totalParts,
        offset,
        Math.min(chunkSize, Math.max(0, item.sizeBytes - offset))
      );
      if (!res.success) {
        return {
          remoteUrl: "",
          success: false,
          error: res.error ?? `Part ${part + 1}/${totalParts} failed`,
        };
      }
      sessionId = res.uploadSessionId ?? sessionId;
      completedParts = part + 1;
      uploadedBytes = Math.min(
        item.sizeBytes,
        res.uploadedBytes ?? Math.min(item.sizeBytes, offset + chunkSize)
      );
      remoteUrl = res.remoteUrl ?? remoteUrl;
      serverChecksum = res.serverChecksum ?? serverChecksum;

      item.progress = {
        uploadedBytes,
        totalBytes: item.sizeBytes,
        percentage:
          item.sizeBytes > 0
            ? Math.round((uploadedBytes / item.sizeBytes) * 100)
            : 100,
        completedParts,
        totalParts,
        uploadSessionId: sessionId,
      };
      item.updatedAt = now();
      await this.storage.setMedia(item);
    }

    return {
      remoteUrl,
      serverChecksum,
      success: Boolean(remoteUrl),
      error: remoteUrl ? undefined : "Multipart upload finished without remoteUrl",
    };
  }

  private markFailure(item: MediaItem, message: string): MediaStatus {
    item.retryCount += 1;
    item.lastError = message;
    item.errorCategory = classifyError(message);

    if (item.retryCount >= this.config.maxRetries) {
      item.status = "dead_letter";
      item.nextRetryAt = undefined;
      return "dead_letter";
    } else {
      item.status = "failed";
      const delay = calculateBackoffMs(
        item.retryCount,
        this.config.baseRetryDelayMs ?? 250,
        this.config.maxRetryDelayMs ?? 30_000
      );
      item.nextRetryAt = now() + delay;
      return "failed";
    }
  }

  /** Recovers uploads stuck in "uploading" after an app crash or interrupted session. */
  async recoverStuckUploads(thresholdMs?: number): Promise<number> {
    const threshold =
      thresholdMs ?? this.config.stuckUploadThresholdMs ?? 60_000;
    const cutoff = now() - threshold;
    const all = await this.storage.getAllMedia();
    let recovered = 0;

    for (const item of all) {
      const started = item.uploadStartedAt ?? item.updatedAt;
      if (item.status === "uploading" && started <= cutoff) {
        item.status = "queued";
        item.lastError = "Recovered from interrupted upload session";
        item.updatedAt = now();
        await this.storage.setMedia(item);
        await this.logEvent(item.id, "stuck_recovered", true, item.lastError);
        recovered++;
      }
    }
    return recovered;
  }

  async cancel(mediaId: string): Promise<MediaItem | null> {
    const item = await this.storage.getMedia(mediaId);
    if (!item) return null;
    item.status = "cancelled";
    item.updatedAt = now();
    await this.storage.setMedia(item);
    this.syncIndexItem(item);
    await this.logEvent(item.id, "cancelled", true);
    return item;
  }

  async getQueueStatus(jobId?: string) {
    const items = await this.storage.getAllMedia(jobId);
    const totalBytes = items.reduce((s, i) => s + (i.sizeBytes || 0), 0);
    const uploadedBytes = items
      .filter((i) => i.status === "uploaded")
      .reduce((s, i) => s + (i.sizeBytes || 0), 0);
    return {
      total: items.length,
      queued: items.filter((i) => i.status === "queued").length,
      uploading: items.filter((i) => i.status === "uploading").length,
      uploaded: items.filter((i) => i.status === "uploaded").length,
      failed: items.filter((i) => i.status === "failed").length,
      deadLetter: items.filter((i) => i.status === "dead_letter").length,
      cancelled: items.filter((i) => i.status === "cancelled").length,
      totalBytes,
      uploadedBytes,
      uploadMode: this.getUploadMode(),
      items,
    };
  }

  async retryFailed(jobId?: string, includeDeadLetter = false): Promise<number> {
    const items = await this.storage.getAllMedia(jobId);
    let count = 0;
    for (const item of items) {
      if (
        item.status === "failed" ||
        (includeDeadLetter && item.status === "dead_letter")
      ) {
        item.status = "queued";
        item.retryCount = 0;
        item.lastError = undefined;
        item.errorCategory = undefined;
        item.nextRetryAt = undefined;
        item.updatedAt = now();
        await this.storage.setMedia(item);
        this.syncIndexItem(item);
        count++;
      }
    }
    if (this.online && count > 0) {
      const timer = setTimeout(() => {
        if (this.online) this.processQueue({ ignoreBackoff: true }).catch(() => {});
      }, 0);
      if (typeof timer.unref === "function") timer.unref();
    }
    return count;
  }

  async getDiagnostics(): Promise<
    Array<{
      id: string;
      jobId: string;
      status: string;
      retryCount: number;
      errorCategory: string;
      lastError: string;
      nextRetryAt?: number;
    }>
  > {
    const all = await this.storage.getAllMedia();
    return all
      .filter((m) => m.status === "failed" || m.status === "dead_letter")
      .map((m) => ({
        id: m.id,
        jobId: m.jobId,
        status: m.status,
        retryCount: m.retryCount,
        errorCategory: m.errorCategory ?? "unknown",
        lastError: m.lastError ?? "Unknown error",
        nextRetryAt: m.nextRetryAt,
      }));
  }

  private async logEvent(
    entityId: string,
    action: string,
    success: boolean,
    message?: string
  ) {
    const event: SyncEvent = {
      id: generateId("evt"),
      type: "media",
      entityId,
      action,
      timestamp: now(),
      success,
      message,
    };
    await this.storage.appendEvent(event);
  }
}
