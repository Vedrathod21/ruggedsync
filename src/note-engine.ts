/**
 * RUGGEDSYNC — Conflict-Proof Note Engine (v2.0.0)
 * Vector-clock versioned notes with full causality merging, line-level three-way merge,
 * soft deletion, rollback, attachments, search/filter, and conflict notifications.
 */

import {
  Note,
  NoteAttachment,
  NoteStatus,
  NoteVersion,
  RuggedSyncConfig,
  SyncEvent,
  SyncPriority,
  ThreeWayMergeResult,
} from "./types";
import { StorageAdapter } from "./storage";
import {
  generateId,
  incrementVectorClock,
  mergeAllVectorClocks,
  nodeChecksum,
  now,
  sanitizeString,
  vectorClockCompare,
} from "./utils";

/**
 * Deterministic line-level three-way merge.
 * Preserves every conflicting region explicitly — never silently drops edits.
 */
export function threeWayMerge(
  baseText: string,
  localText: string,
  remoteText: string
): ThreeWayMergeResult {
  if (localText === remoteText) {
    return {
      hasConflicts: false,
      mergedContent: localText,
      conflicts: [],
      autoMergedLines: 0,
    };
  }
  if (localText === baseText) {
    return {
      hasConflicts: false,
      mergedContent: remoteText,
      conflicts: [],
      autoMergedLines: 1,
    };
  }
  if (remoteText === baseText) {
    return {
      hasConflicts: false,
      mergedContent: localText,
      conflicts: [],
      autoMergedLines: 1,
    };
  }

  const baseLines = baseText.split("\n");
  const localLines = localText.split("\n");
  const remoteLines = remoteText.split("\n");
  const maxLen = Math.max(baseLines.length, localLines.length, remoteLines.length);

  const mergedLines: string[] = [];
  const conflicts: ThreeWayMergeResult["conflicts"] = [];
  let autoMergedLines = 0;

  for (let i = 0; i < maxLen; i++) {
    const b = baseLines[i] ?? "";
    const l = localLines[i] ?? "";
    const r = remoteLines[i] ?? "";

    if (l === r) {
      mergedLines.push(l);
    } else if (l === b && r !== b) {
      mergedLines.push(r);
      autoMergedLines++;
    } else if (r === b && l !== b) {
      mergedLines.push(l);
      autoMergedLines++;
    } else {
      conflicts.push({ lineStart: i + 1, base: b, local: l, remote: r });
      mergedLines.push("<<<<<<< LOCAL");
      mergedLines.push(l);
      mergedLines.push("=======");
      mergedLines.push(r);
      mergedLines.push(">>>>>>> REMOTE");
    }
  }

  return {
    hasConflicts: conflicts.length > 0,
    mergedContent: mergedLines.join("\n"),
    conflicts,
    autoMergedLines,
  };
}

export class NoteEngine {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;
  private deviceId: string;
  private conflictListeners: Array<(note: Note) => void> = [];

  constructor(storage: StorageAdapter, config: RuggedSyncConfig) {
    this.storage = storage;
    this.config = config;
    this.deviceId = config.deviceId;
  }

  onConflict(listener: (note: Note) => void): () => void {
    this.conflictListeners.push(listener);
    return () => {
      this.conflictListeners = this.conflictListeners.filter((l) => l !== listener);
    };
  }

  private emitConflict(note: Note) {
    for (const listener of this.conflictListeners) {
      try {
        listener(note);
      } catch {
        // Never break state persistence because of a listener error
      }
    }
  }

  async createNote(
    jobId: string,
    title: string,
    content: string,
    authorId?: string,
    options?: { tags?: string[]; priority?: SyncPriority }
  ): Promise<Note> {
    const cleanTitle = sanitizeString(title, 300).trim() || "Untitled Note";
    const cleanContent = sanitizeString(content, 100_000);
    const id = generateId("note");
    const ts = now();
    const version: NoteVersion = {
      versionId: generateId("nv"),
      content: cleanContent,
      authorId: authorId ?? this.config.techId,
      deviceId: this.deviceId,
      timestamp: ts,
      vectorClock: { [this.deviceId]: 1 },
      reason: "create",
      checksum: nodeChecksum(cleanContent),
    };
    const note: Note = {
      id,
      jobId: sanitizeString(jobId, 128),
      title: cleanTitle,
      currentContent: cleanContent,
      status: "local",
      versions: [version],
      attachments: [],
      tags: options?.tags ?? [],
      priority: options?.priority ?? "normal",
      createdAt: ts,
      updatedAt: ts,
    };
    await this.storage.setNote(note);
    await this.log("created", note.id, true);
    return note;
  }

  async updateNote(
    noteId: string,
    newContent: string,
    authorId?: string
  ): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    if (note.status === "deleted") {
      throw new Error(`Note ${noteId} is soft-deleted; restore it before editing`);
    }

    const cleanContent = sanitizeString(newContent, 100_000);
    const mergedPrior = mergeAllVectorClocks(
      note.versions.map((v) => v.vectorClock)
    );
    const nextClock = incrementVectorClock(mergedPrior, this.deviceId);

    const version: NoteVersion = {
      versionId: generateId("nv"),
      content: cleanContent,
      authorId: authorId ?? this.config.techId,
      deviceId: this.deviceId,
      timestamp: now(),
      vectorClock: nextClock,
      reason: "edit",
      checksum: nodeChecksum(cleanContent),
    };

    note.versions.push(version);
    note.currentContent = cleanContent;
    note.status = note.conflictVersions?.length ? "conflict" : "local";
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("updated", note.id, true);
    return note;
  }

  /**
   * Apply a remote version. Detects concurrent edits via vector clocks
   * and preserves ALL conflicting versions until explicitly resolved.
   */
  async applyRemoteVersion(
    noteId: string,
    remoteVersion: NoteVersion
  ): Promise<{ note: Note; conflict: boolean }> {
    let note = await this.storage.getNote(noteId);
    const stampedRemote: NoteVersion = {
      ...remoteVersion,
      reason: remoteVersion.reason ?? "remote",
      checksum: remoteVersion.checksum ?? nodeChecksum(remoteVersion.content),
    };

    if (!note) {
      note = {
        id: noteId,
        jobId: "remote",
        title: "Synced Note",
        currentContent: stampedRemote.content,
        status: "synced",
        versions: [stampedRemote],
        attachments: [],
        createdAt: stampedRemote.timestamp,
        updatedAt: now(),
        lastSyncedAt: now(),
      };
      await this.storage.setNote(note);
      return { note, conflict: false };
    }

    const localLatest = note.versions[note.versions.length - 1];
    const cmp = vectorClockCompare(
      localLatest.vectorClock,
      stampedRemote.vectorClock
    );

    if (cmp === "before" || cmp === "equal") {
      note.versions.push(stampedRemote);
      note.currentContent = stampedRemote.content;
      note.status = "synced";
      note.lastSyncedAt = now();
      note.updatedAt = now();
      note.conflictVersions = undefined;
      await this.storage.setNote(note);
      await this.log("remote_applied", note.id, true);
      return { note, conflict: false };
    }

    if (cmp === "after") {
      // Local is strictly newer; still keep remote version in history.
      note.versions.push(stampedRemote);
      note.status = "local";
      note.updatedAt = now();
      await this.storage.setNote(note);
      return { note, conflict: false };
    }

    // Concurrent edit detected → preserve all conflicting versions without overwriting.
    note.versions.push(stampedRemote);
    const existing = note.conflictVersions ?? [localLatest];
    note.conflictVersions = [
      ...existing.filter((v) => v.versionId !== stampedRemote.versionId),
      stampedRemote,
    ];
    note.status = "conflict";
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("conflict_detected", note.id, false, "Concurrent edit");
    this.emitConflict(note);
    return { note, conflict: true };
  }

  /**
   * Computes a line-level three-way merge preview for a conflicted note
   * using the common ancestor version prior to conflict.
   */
  async computeThreeWayMerge(noteId: string): Promise<ThreeWayMergeResult> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    if (!note.conflictVersions || note.conflictVersions.length < 2) {
      return {
        hasConflicts: false,
        mergedContent: note.currentContent,
        conflicts: [],
        autoMergedLines: 0,
      };
    }
    const localV = note.conflictVersions[0];
    const remoteV = note.conflictVersions[note.conflictVersions.length - 1];
    const conflictIds = new Set(note.conflictVersions.map((v) => v.versionId));
    const baseCandidates = note.versions.filter((v) => !conflictIds.has(v.versionId));
    const baseText =
      baseCandidates.length > 0
        ? baseCandidates[baseCandidates.length - 1].content
        : "";
    return threeWayMerge(baseText, localV.content, remoteV.content);
  }

  async resolveConflict(
    noteId: string,
    chosenContent: string,
    strategy: "keep-local" | "keep-remote" | "merge" | "three-way" = "merge",
    authorId?: string
  ): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);

    // Bug fix: merge ALL version clocks (including concurrent/conflict branches)
    // so the resolution causally dominates every prior branch.
    const mergedClock = mergeAllVectorClocks([
      ...note.versions.map((v) => v.vectorClock),
      ...(note.conflictVersions ?? []).map((v) => v.vectorClock),
    ]);
    const finalClock = incrementVectorClock(mergedClock, this.deviceId);
    const cleanContent = sanitizeString(chosenContent, 100_000);

    const resolution: NoteVersion = {
      versionId: generateId("nv"),
      content: cleanContent,
      authorId: authorId ?? this.config.techId,
      deviceId: this.deviceId,
      timestamp: now(),
      vectorClock: finalClock,
      reason: strategy === "three-way" ? "merge" : "resolve",
      checksum: nodeChecksum(cleanContent),
    };

    note.versions.push(resolution);
    note.currentContent = cleanContent;
    note.status = "resolved";
    note.conflictVersions = undefined;
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("conflict_resolved", note.id, true, strategy);
    return note;
  }

  async restoreVersion(
    noteId: string,
    versionId: string,
    authorId?: string
  ): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    const target = note.versions.find((v) => v.versionId === versionId);
    if (!target) throw new Error(`Version ${versionId} not found on note ${noteId}`);

    const mergedClock = mergeAllVectorClocks(
      note.versions.map((v) => v.vectorClock)
    );
    const restored: NoteVersion = {
      versionId: generateId("nv"),
      content: target.content,
      authorId: authorId ?? this.config.techId,
      deviceId: this.deviceId,
      timestamp: now(),
      vectorClock: incrementVectorClock(mergedClock, this.deviceId),
      reason: "restore",
      checksum: nodeChecksum(target.content),
    };

    note.versions.push(restored);
    note.currentContent = target.content;
    note.status = "local";
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("version_restored", note.id, true, `Restored ${versionId}`);
    return note;
  }

  async softDeleteNote(noteId: string, actorId?: string): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    if (note.status === "deleted") return note;

    note.previousStatus = note.status;
    note.status = "deleted";
    note.deletedAt = now();
    note.deletedBy = actorId ?? this.config.techId;
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("soft_deleted", note.id, true);
    return note;
  }

  async restoreNote(noteId: string): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    if (note.status !== "deleted") return note;

    note.status = note.previousStatus ?? "local";
    note.previousStatus = undefined;
    note.deletedAt = undefined;
    note.deletedBy = undefined;
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("note_restored", note.id, true);
    return note;
  }

  async addAttachment(
    noteId: string,
    attachment: Omit<NoteAttachment, "id" | "addedAt" | "addedBy">,
    addedBy?: string
  ): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    const entry: NoteAttachment = {
      ...attachment,
      id: generateId("att"),
      addedAt: now(),
      addedBy: addedBy ?? this.config.techId,
    };
    note.attachments = [...(note.attachments ?? []), entry];
    note.updatedAt = now();
    if (note.status === "synced") note.status = "local";
    await this.storage.setNote(note);
    await this.log("attachment_added", note.id, true, entry.label);
    return note;
  }

  async removeAttachment(noteId: string, attachmentId: string): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    note.attachments = (note.attachments ?? []).filter((a) => a.id !== attachmentId);
    note.updatedAt = now();
    if (note.status === "synced") note.status = "local";
    await this.storage.setNote(note);
    await this.log("attachment_removed", note.id, true, attachmentId);
    return note;
  }

  async searchNotes(options: {
    query?: string;
    jobId?: string;
    status?: NoteStatus;
    includeDeleted?: boolean;
  }): Promise<Note[]> {
    const all = await this.storage.getAllNotes(options.jobId);
    const q = options.query?.trim().toLowerCase();
    return all.filter((n) => {
      if (!options.includeDeleted && n.status === "deleted") return false;
      if (options.status && n.status !== options.status) return false;
      if (q) {
        const hay = `${n.title} ${n.currentContent} ${(n.tags ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  async getNotesForJob(jobId: string, includeDeleted = false): Promise<Note[]> {
    const notes = await this.storage.getAllNotes(jobId);
    return includeDeleted ? notes : notes.filter((n) => n.status !== "deleted");
  }

  async getPendingSync(): Promise<Note[]> {
    const all = await this.storage.getAllNotes();
    return all.filter((n) => n.status === "local" || n.status === "resolved");
  }

  async markSynced(noteId: string): Promise<void> {
    const note = await this.storage.getNote(noteId);
    if (!note) return;
    note.status = "synced";
    note.lastSyncedAt = now();
    note.updatedAt = now();
    await this.storage.setNote(note);
  }

  private async log(
    action: string,
    entityId: string,
    success: boolean,
    message?: string
  ) {
    const event: SyncEvent = {
      id: generateId("evt"),
      type: "note",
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
