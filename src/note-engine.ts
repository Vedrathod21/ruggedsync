/**
 * RUGGEDSYNC — Conflict-Proof Note Engine
 * Vector-clock versioned notes. Concurrent edits are detected, preserved, and resolvable.
 * "66 notes" style: unlimited version history, never lose a technician note.
 */

import { Note, NoteVersion, RuggedSyncConfig, SyncEvent } from "./types";
import { StorageAdapter } from "./storage";
import {
  generateId,
  mergeVectorClocks,
  now,
  vectorClockCompare,
} from "./utils";

export class NoteEngine {
  private storage: StorageAdapter;
  private config: RuggedSyncConfig;
  private deviceId: string;

  constructor(storage: StorageAdapter, config: RuggedSyncConfig) {
    this.storage = storage;
    this.config = config;
    this.deviceId = config.deviceId;
  }

  async createNote(
    jobId: string,
    title: string,
    content: string,
    authorId?: string
  ): Promise<Note> {
    const id = generateId("note");
    const version: NoteVersion = {
      versionId: generateId("nv"),
      content,
      authorId: authorId ?? this.config.techId,
      timestamp: now(),
      vectorClock: { [this.deviceId]: 1 },
    };
    const note: Note = {
      id,
      jobId,
      title,
      currentContent: content,
      status: "local",
      versions: [version],
      createdAt: now(),
      updatedAt: now(),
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

    const lastClock =
      note.versions[note.versions.length - 1]?.vectorClock ?? {};
    const nextClock = { ...lastClock };
    nextClock[this.deviceId] = (nextClock[this.deviceId] ?? 0) + 1;

    const version: NoteVersion = {
      versionId: generateId("nv"),
      content: newContent,
      authorId: authorId ?? this.config.techId,
      timestamp: now(),
      vectorClock: nextClock,
    };

    note.versions.push(version);
    note.currentContent = newContent;
    note.status = "local";
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("updated", note.id, true);
    return note;
  }

  /**
   * Apply a remote version. Detects concurrent edits via vector clocks
   * and marks conflict while preserving both versions.
   */
  async applyRemoteVersion(
    noteId: string,
    remoteVersion: NoteVersion
  ): Promise<{ note: Note; conflict: boolean }> {
    let note = await this.storage.getNote(noteId);
    if (!note) {
      // Remote-created note
      note = {
        id: noteId,
        jobId: "remote",
        title: "Synced Note",
        currentContent: remoteVersion.content,
        status: "synced",
        versions: [remoteVersion],
        createdAt: remoteVersion.timestamp,
        updatedAt: now(),
        lastSyncedAt: now(),
      };
      await this.storage.setNote(note);
      return { note, conflict: false };
    }

    const localLatest = note.versions[note.versions.length - 1];
    const cmp = vectorClockCompare(
      localLatest.vectorClock,
      remoteVersion.vectorClock
    );

    if (cmp === "before" || cmp === "equal") {
      // Remote is newer or same → accept
      note.versions.push(remoteVersion);
      note.currentContent = remoteVersion.content;
      note.status = "synced";
      note.lastSyncedAt = now();
      note.updatedAt = now();
      note.conflictVersions = undefined;
      await this.storage.setNote(note);
      await this.log("remote_applied", note.id, true);
      return { note, conflict: false };
    }

    if (cmp === "after") {
      // Local is strictly newer → keep local, still record remote
      note.versions.push(remoteVersion);
      note.status = "local";
      note.updatedAt = now();
      await this.storage.setNote(note);
      return { note, conflict: false };
    }

    // Concurrent → conflict
    note.versions.push(remoteVersion);
    note.conflictVersions = [localLatest, remoteVersion];
    note.status = "conflict";
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("conflict_detected", note.id, false, "Concurrent edit");
    return { note, conflict: true };
  }

  async resolveConflict(
    noteId: string,
    chosenContent: string,
    strategy: "keep-local" | "keep-remote" | "merge" = "merge"
  ): Promise<Note> {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);

    const lastClock =
      note.versions[note.versions.length - 1]?.vectorClock ?? {};
    const mergedClock = mergeVectorClocks(lastClock, {});
    mergedClock[this.deviceId] = (mergedClock[this.deviceId] ?? 0) + 1;

    const resolution: NoteVersion = {
      versionId: generateId("nv"),
      content: chosenContent,
      authorId: this.config.techId,
      timestamp: now(),
      vectorClock: mergedClock,
    };

    note.versions.push(resolution);
    note.currentContent = chosenContent;
    note.status = "resolved";
    note.conflictVersions = undefined;
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("conflict_resolved", note.id, true, strategy);
    return note;
  }

  async getNotesForJob(jobId: string): Promise<Note[]> {
    return this.storage.getAllNotes(jobId);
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
    };
    await this.storage.appendEvent(event);
  }
}
