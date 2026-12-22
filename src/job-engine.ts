/**
 * RUGGEDSYNC — Optional Job Intelligence Sidecar Layer
 * Interoperable reliability view over existing FSM jobs — NOT an FSM replacement.
 */

import {
  JobActivityEntry,
  JobChecklistItem,
  JobRecord,
  JobStatus,
  RuggedSyncConfig,
  SyncEvent,
  SyncPriority,
} from "./types";
import { StorageAdapter } from "./storage";
import { generateId, now, sanitizeString } from "./utils";

export class JobEngine {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;

  constructor(storage: StorageAdapter, config: RuggedSyncConfig) {
    this.storage = storage;
    this.config = config;
  }

  async createJob(input: {
    id?: string;
    title: string;
    customerName: string;
    customerId?: string;
    siteAddress?: string;
    assignedTechId?: string;
    priority?: SyncPriority;
    scheduledAt?: number;
    checklist?: Array<{ label: string; required?: boolean }>;
    tags?: string[];
  }): Promise<JobRecord> {
    if (!this.storage.setJob) {
      throw new Error("Storage adapter does not support job records");
    }
    const id = input.id ? sanitizeString(input.id, 128) : generateId("job");
    const ts = now();
    const job: JobRecord = {
      id,
      title: sanitizeString(input.title, 240).trim() || "Field Service Job",
      customerName: sanitizeString(input.customerName, 200).trim() || "Customer",
      customerId: input.customerId,
      siteAddress: input.siteAddress
        ? sanitizeString(input.siteAddress, 400)
        : undefined,
      assignedTechId: input.assignedTechId ?? this.config.techId,
      status: "scheduled",
      priority: input.priority ?? "normal",
      scheduledAt: input.scheduledAt,
      checklist: (input.checklist ?? []).map((c) => ({
        id: generateId("chk"),
        label: sanitizeString(c.label, 240),
        completed: false,
        required: c.required ?? true,
      })),
      activity: [
        {
          id: generateId("act"),
          timestamp: ts,
          actorId: this.config.techId,
          action: "job_created",
          summary: `Job ${id} registered in RuggedSync sidecar`,
          entityType: "job",
          entityId: id,
        },
      ],
      tags: input.tags ?? [],
      createdAt: ts,
      updatedAt: ts,
    };
    await this.storage.setJob(job);
    await this.log("job_created", job.id, true, job.title);
    return job;
  }

  async getJob(jobId: string): Promise<JobRecord | null> {
    return this.storage.getJob ? this.storage.getJob(jobId) : null;
  }

  async listJobs(filter?: { status?: JobStatus; techId?: string }): Promise<JobRecord[]> {
    if (!this.storage.getAllJobs) return [];
    const all = await this.storage.getAllJobs();
    return all.filter((j) => {
      if (filter?.status && j.status !== filter.status) return false;
      if (filter?.techId && j.assignedTechId !== filter.techId) return false;
      return true;
    });
  }

  async updateStatus(jobId: string, status: JobStatus): Promise<JobRecord> {
    const job = await this.getJob(jobId);
    if (!job || !this.storage.setJob) throw new Error(`Job ${jobId} not found`);

    if (status === "completed") {
      const missingRequired = job.checklist.filter((c) => c.required && !c.completed);
      if (missingRequired.length > 0) {
        throw new Error(
          `Cannot mark job completed: ${missingRequired.length} required checklist item(s) incomplete`
        );
      }
      job.completedAt = now();
    }
    if (status === "in_progress" && !job.startedAt) {
      job.startedAt = now();
    }

    const prev = job.status;
    job.status = status;
    job.updatedAt = now();
    job.activity.push({
      id: generateId("act"),
      timestamp: now(),
      actorId: this.config.techId,
      action: "status_changed",
      summary: `Status changed from ${prev} to ${status}`,
      entityType: "job",
      entityId: job.id,
    });
    await this.storage.setJob(job);
    await this.log("status_changed", job.id, true, `${prev} -> ${status}`);
    return job;
  }

  async toggleChecklistItem(
    jobId: string,
    itemId: string,
    completed: boolean
  ): Promise<JobRecord> {
    const job = await this.getJob(jobId);
    if (!job || !this.storage.setJob) throw new Error(`Job ${jobId} not found`);

    job.checklist = job.checklist.map((item): JobChecklistItem =>
      item.id === itemId
        ? {
            ...item,
            completed,
            completedAt: completed ? now() : undefined,
            completedBy: completed ? this.config.techId : undefined,
          }
        : item
    );
    job.updatedAt = now();
    job.activity.push({
      id: generateId("act"),
      timestamp: now(),
      actorId: this.config.techId,
      action: "checklist_updated",
      summary: `${completed ? "Completed" : "Reopened"} checklist item`,
      entityType: "job",
      entityId: job.id,
    });
    await this.storage.setJob(job);
    return job;
  }

  async addChecklistItem(
    jobId: string,
    label: string,
    required = true
  ): Promise<JobRecord> {
    const job = await this.getJob(jobId);
    if (!job || !this.storage.setJob) throw new Error(`Job ${jobId} not found`);
    job.checklist.push({
      id: generateId("chk"),
      label: sanitizeString(label, 240),
      completed: false,
      required,
    });
    job.updatedAt = now();
    await this.storage.setJob(job);
    return job;
  }

  async recordActivity(
    jobId: string,
    entry: Omit<JobActivityEntry, "id" | "timestamp" | "actorId">
  ): Promise<void> {
    const job = await this.getJob(jobId);
    if (!job || !this.storage.setJob) return;
    job.activity.push({
      ...entry,
      id: generateId("act"),
      timestamp: now(),
      actorId: this.config.techId,
    });
    job.updatedAt = now();
    await this.storage.setJob(job);
  }

  /** Returns unified offline dossier linking job metadata, media, notes, and invoices. */
  async getJobDossier(jobId: string) {
    const [job, media, notes, invoices] = await Promise.all([
      this.getJob(jobId),
      this.storage.getAllMedia(jobId),
      this.storage.getAllNotes(jobId),
      this.storage.getAllInvoices(jobId),
    ]);

    const activeNotes = notes.filter((n) => n.status !== "deleted");
    const pendingMedia = media.filter(
      (m) =>
        m.status === "queued" ||
        m.status === "uploading" ||
        m.status === "failed" ||
        m.status === "dead_letter"
    ).length;
    const pendingNotes = activeNotes.filter(
      (n) => n.status === "local" || n.status === "resolved" || n.status === "conflict"
    ).length;
    const pendingInvoices = invoices.filter(
      (i) => i.status === "draft" || i.status === "pending_sync" || i.status === "conflict"
    ).length;

    const timeline: JobActivityEntry[] = [
      ...(job?.activity ?? []),
      ...media.map((m) => ({
        id: `m_${m.id}`,
        timestamp: m.updatedAt,
        actorId: this.config.techId,
        action: `media:${m.status}`,
        summary: `${m.category ?? "media"} (${m.localUri}) — ${m.status}`,
        entityType: "media" as const,
        entityId: m.id,
      })),
      ...activeNotes.map((n) => ({
        id: `n_${n.id}`,
        timestamp: n.updatedAt,
        actorId: n.versions[n.versions.length - 1]?.authorId ?? this.config.techId,
        action: `note:${n.status}`,
        summary: `Note "${n.title}" (${n.versions.length} version${n.versions.length === 1 ? "" : "s"}) — ${n.status}`,
        entityType: "note" as const,
        entityId: n.id,
      })),
      ...invoices.map((i) => ({
        id: `i_${i.id}`,
        timestamp: i.updatedAt,
        actorId: this.config.techId,
        action: `${i.type}:${i.status}`,
        summary: `${i.type} for ${i.customerName} (v${i.localVersion}) — ${i.status}`,
        entityType: "invoice" as const,
        entityId: i.id,
      })),
    ].sort((a, b) => b.timestamp - a.timestamp);

    return {
      job,
      media,
      notes: activeNotes,
      invoices,
      timeline,
      syncSummary: {
        fullySynced:
          pendingMedia === 0 && pendingNotes === 0 && pendingInvoices === 0,
        pendingMedia,
        pendingNotes,
        pendingInvoices,
        conflicts:
          activeNotes.filter((n) => n.status === "conflict").length +
          invoices.filter((i) => i.status === "conflict").length,
      },
    };
  }

  private async log(
    action: string,
    entityId: string,
    success: boolean,
    message?: string
  ) {
    const event: SyncEvent = {
      id: generateId("evt"),
      type: "job",
      entityId,
      action,
      timestamp: now(),
      success,
      message,
      actorId: this.config.techId,
    };
    await this.storage.appendEvent(event);
  }
}
