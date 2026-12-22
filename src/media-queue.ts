/**
 * RUGGEDSYNC — Media Queue Engine
 * Offline media capture → durable queue → reliable upload with retries & checksum.
 * Never lose a job photo again.
 */

import {
  MediaItem,
  MediaStatus,
  RuggedSyncConfig,
  SyncEvent,
} from "./types";
import { StorageAdapter } from "./storage";
import { generateId, nodeChecksum, now, sleep } from "./utils";

export type UploadFn = (
  item: MediaItem
) => Promise<{ remoteUrl: string; success: boolean; error?: string }>;

export class MediaQueue {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;
  private uploadFn: UploadFn;
  private processing = false;
  private online = true;

  constructor(
    storage: StorageAdapter,
    config: RuggedSyncConfig,
    uploadFn?: UploadFn
  ) {
    this.storage = storage;
    this.config = config;
    this.uploadFn =
      uploadFn ??
      (async (item) => {
        // Simulated cloud upload for demo / tests
        await sleep(50 + Math.random() * 100);
        if (Math.random() < 0.05) {
          return { remoteUrl: "", success: false, error: "Simulated network error" };
        }
        return {
          remoteUrl: `https://cdn.clouddynasty.cloud/media/${item.id}`,
          success: true,
        };
      });
  }

  setOnline(state: boolean) {
    this.online = state;
    if (state) this.processQueue().catch(() => {});
  }

  async enqueue(
    jobId: string,
    localUri: string,
    mimeType: string,
    sizeBytes: number,
    metadata?: Record<string, unknown>
  ): Promise<MediaItem> {
    const id = generateId("media");
    const checksum = nodeChecksum(`${localUri}:${sizeBytes}:${mimeType}`);
    const item: MediaItem = {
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
      metadata,
    };
    await this.storage.setMedia(item);
    await this.logEvent(item.id, "enqueued", true, "Media queued offline-safe");
    if (this.online) this.processQueue().catch(() => {});
    return item;
  }

  async processQueue(): Promise<void> {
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

  private async uploadOne(item: MediaItem): Promise<void> {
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
        item.lastError = result.error ?? "Upload failed";
      }
    } catch (err: any) {
      item.status = "failed";
      item.retryCount += 1;
      item.lastError = err?.message ?? "Unknown upload error";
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

  async getQueueStatus(jobId?: string) {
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

  async retryFailed(jobId?: string): Promise<number> {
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
