/**
 * RUGGEDSYNC — Media Queue Engine (Pure JS, v2.0.0)
 * Race-free drain, SHA-256 checksum, dedup, priority, backoff+jitter, dead-letter, stuck recovery.
 */
const {
  calculateBackoffMs,
  classifyError,
  compareByPriorityAndAge,
  generateId,
  nodeChecksum,
  now,
  sleep,
  validateMimeType,
  validateSafeUri,
} = require("./utils");

class MediaQueue {
  constructor(storage, config, uploadFn) {
    this.storage = storage;
    this.config = config;
    this.isCustomUploader = Boolean(uploadFn);
    this.uploadFn =
      uploadFn ||
      (async (item) => {
        await sleep(30 + Math.random() * 50);
        if (Math.random() < 0.03) {
          return { remoteUrl: "", success: false, error: "Simulated network error" };
        }
        return {
          remoteUrl: `https://cdn.clouddynasty.cloud/media/${item.id}`,
          serverChecksum: item.checksum,
          success: true,
        };
      });
    this.activeProcessing = null;
    this.rerunRequested = false;
    this.online = true;
  }

  setOnline(state) {
    this.online = state;
    if (state) this.processQueue().catch(() => {});
  }

  async enqueue(jobId, localUri, mimeType, sizeBytes, metadata, options = {}) {
    if (!options.skipValidation) {
      if (!jobId || !String(jobId).trim()) throw new Error("Validation error: jobId is required");
      if (!validateSafeUri(localUri)) throw new Error("Validation error: unsafe localUri");
      if (!validateMimeType(mimeType)) throw new Error(`Validation error: unsupported MIME type '${mimeType}'`);
      if (!Number.isFinite(sizeBytes) || sizeBytes < 0) throw new Error("Validation error: invalid sizeBytes");
    }

    const checksum = options.contentHash || nodeChecksum(`${localUri}:${sizeBytes}:${mimeType}`);
    const existing = (await this.storage.getAllMedia()).find(
      (m) => m.checksum === checksum && m.status !== "cancelled" && m.status !== "dead_letter"
    );
    if (existing && !options.allowDuplicate) {
      await this.logEvent(existing.id, "duplicate_skipped", true, `Duplicate of ${existing.id}`);
      return existing;
    }

    const id = generateId("media");
    const item = {
      id,
      jobId,
      localUri,
      mimeType,
      sizeBytes,
      priority: options.priority || "normal",
      checksum,
      status: "queued",
      createdAt: now(),
      updatedAt: now(),
      retryCount: 0,
      metadata: metadata || {},
    };
    await this.storage.setMedia(item);
    await this.logEvent(item.id, "enqueued", true, "Media queued offline-safe");
    if (this.online) this.processQueue().catch(() => {});
    return item;
  }

  async processQueue(options = {}) {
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
              if (options.ignoreBackoff) return true;
              return !m.nextRetryAt || m.nextRetryAt <= currentTime;
            }
            return false;
          })
          .sort(compareByPriorityAndAge);

        const concurrency = this.config.mediaConcurrency || 2;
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

  async uploadOne(item) {
    if (item.retryCount >= this.config.maxRetries) {
      item.status = "dead_letter";
      item.lastError = item.lastError || "Max retries exceeded";
      item.errorCategory = classifyError(item.lastError);
      item.updatedAt = now();
      await this.storage.setMedia(item);
      await this.logEvent(item.id, "moved_to_dead_letter", false, item.lastError);
      return;
    }
    item.status = "uploading";
    item.uploadStartedAt = now();
    item.updatedAt = now();
    await this.storage.setMedia(item);
    try {
      const result = await this.uploadFn(item);
      const mismatch = Boolean(result.serverChecksum) && result.serverChecksum !== item.checksum;
      if (result.success && result.remoteUrl && !mismatch) {
        item.status = "uploaded";
        item.remoteUrl = result.remoteUrl;
        item.serverChecksum = result.serverChecksum;
        item.confirmedAt = now();
        item.lastError = undefined;
        item.errorCategory = undefined;
        item.nextRetryAt = undefined;
      } else {
        this.markFailure(item, mismatch ? "Server checksum mismatch" : result.error || "Upload failed");
      }
    } catch (err) {
      this.markFailure(item, err.message || "Unknown upload error");
    }
    item.updatedAt = now();
    await this.storage.setMedia(item);
    await this.logEvent(
      item.id,
      item.status === "uploaded" ? "uploaded" : item.status === "dead_letter" ? "moved_to_dead_letter" : "upload_failed",
      item.status === "uploaded",
      item.lastError
    );
  }

  markFailure(item, message) {
    item.retryCount += 1;
    item.lastError = message;
    item.errorCategory = classifyError(message);
    if (item.retryCount >= this.config.maxRetries) {
      item.status = "dead_letter";
      item.nextRetryAt = undefined;
    } else {
      item.status = "failed";
      item.nextRetryAt = now() + calculateBackoffMs(item.retryCount, this.config.baseRetryDelayMs || 250, this.config.maxRetryDelayMs || 30000);
    }
  }

  async recoverStuckUploads(thresholdMs = 60000) {
    const cutoff = now() - thresholdMs;
    const all = await this.storage.getAllMedia();
    let count = 0;
    for (const item of all) {
      if (item.status === "uploading" && (item.uploadStartedAt || item.updatedAt) <= cutoff) {
        item.status = "queued";
        item.lastError = "Recovered interrupted upload";
        item.updatedAt = now();
        await this.storage.setMedia(item);
        count++;
      }
    }
    return count;
  }

  async getQueueStatus(jobId) {
    const items = await this.storage.getAllMedia(jobId);
    return {
      total: items.length,
      queued: items.filter((i) => i.status === "queued").length,
      uploading: items.filter((i) => i.status === "uploading").length,
      uploaded: items.filter((i) => i.status === "uploaded").length,
      failed: items.filter((i) => i.status === "failed").length,
      deadLetter: items.filter((i) => i.status === "dead_letter").length,
      uploadMode: this.isCustomUploader ? "custom" : "simulated",
      items,
    };
  }

  async retryFailed(jobId, includeDeadLetter = false) {
    const items = await this.storage.getAllMedia(jobId);
    let count = 0;
    for (const item of items) {
      if (item.status === "failed" || (includeDeadLetter && item.status === "dead_letter")) {
        item.status = "queued";
        item.retryCount = 0;
        item.lastError = undefined;
        item.errorCategory = undefined;
        item.nextRetryAt = undefined;
        item.updatedAt = now();
        await this.storage.setMedia(item);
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

  async logEvent(entityId, action, success, message) {
    await this.storage.appendEvent({
      id: generateId("evt"),
      type: "media",
      entityId,
      action,
      timestamp: now(),
      success,
      message,
    });
  }
}

module.exports = { MediaQueue };
