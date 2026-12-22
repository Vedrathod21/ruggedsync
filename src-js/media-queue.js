/**
 * RUGGEDSYNC — Media Queue Engine
 */
const { generateId, simpleChecksum, now, sleep } = require("./utils");

class MediaQueue {
  constructor(storage, config, uploadFn) {
    this.storage = storage;
    this.config = config;
    this.uploadFn =
      uploadFn ||
      (async (item) => {
        await sleep(30 + Math.random() * 50);
        if (Math.random() < 0.03) {
          return { remoteUrl: "", success: false, error: "Simulated network error" };
        }
        return {
          remoteUrl: `https://cdn.clouddynasty.cloud/media/${item.id}`,
          success: true,
        };
      });
    this.processing = false;
    this.online = true;
  }

  setOnline(state) {
    this.online = state;
    if (state) this.processQueue().catch(() => {});
  }

  async enqueue(jobId, localUri, mimeType, sizeBytes, metadata) {
    const id = generateId("media");
    const checksum = simpleChecksum(`${localUri}:${sizeBytes}:${mimeType}`);
    const item = {
      id,
      jobId,
      localUri,
      mimeType,
      sizeBytes,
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

  async processQueue() {
    if (this.processing || !this.online) return;
    this.processing = true;
    try {
      const pending = (await this.storage.getAllMedia()).filter(
        (m) => m.status === "queued" || m.status === "failed"
      );
      const concurrency = this.config.mediaConcurrency || 2;
      for (let i = 0; i < pending.length; i += concurrency) {
        const batch = pending.slice(i, i + concurrency);
        await Promise.all(batch.map((item) => this.uploadOne(item)));
      }
    } finally {
      this.processing = false;
    }
  }

  async uploadOne(item) {
    if (item.retryCount >= this.config.maxRetries) {
      item.status = "failed";
      item.lastError = "Max retries exceeded";
      item.updatedAt = now();
      await this.storage.setMedia(item);
      await this.logEvent(item.id, "max_retries", false, item.lastError);
      return;
    }
    item.status = "uploading";
    item.updatedAt = now();
    await this.storage.setMedia(item);
    try {
      const result = await this.uploadFn(item);
      if (result.success) {
        item.status = "uploaded";
        item.remoteUrl = result.remoteUrl;
        item.lastError = undefined;
      } else {
        item.status = "failed";
        item.retryCount += 1;
        item.lastError = result.error || "Upload failed";
      }
    } catch (err) {
      item.status = "failed";
      item.retryCount += 1;
      item.lastError = err.message || "Unknown upload error";
    }
    item.updatedAt = now();
    await this.storage.setMedia(item);
    await this.logEvent(
      item.id,
      item.status === "uploaded" ? "uploaded" : "upload_failed",
      item.status === "uploaded",
      item.lastError
    );
  }

  async getQueueStatus(jobId) {
    const items = await this.storage.getAllMedia(jobId);
    return {
      total: items.length,
      queued: items.filter((i) => i.status === "queued").length,
      uploading: items.filter((i) => i.status === "uploading").length,
      uploaded: items.filter((i) => i.status === "uploaded").length,
      failed: items.filter((i) => i.status === "failed").length,
      items,
    };
  }

  async retryFailed(jobId) {
    const items = await this.storage.getAllMedia(jobId);
    let count = 0;
    for (const item of items) {
      if (item.status === "failed") {
        item.status = "queued";
        item.retryCount = 0;
        item.lastError = undefined;
        item.updatedAt = now();
        await this.storage.setMedia(item);
        count++;
      }
    }
    if (this.online) this.processQueue().catch(() => {});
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
