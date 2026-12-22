/**
 * RUGGEDSYNC — Conflict-Proof Note Engine (vector clocks)
 */
const {
  generateId,
  mergeVectorClocks,
  now,
  vectorClockCompare,
} = require("./utils");

class NoteEngine {
  constructor(storage, config) {
    this.storage = storage;
    this.config = config;
    this.deviceId = config.deviceId;
  }

  async createNote(jobId, title, content, authorId) {
    const id = generateId("note");
    const version = {
      versionId: generateId("nv"),
      content,
      authorId: authorId || this.config.techId,
      timestamp: now(),
      vectorClock: { [this.deviceId]: 1 },
    };
    const note = {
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

  async updateNote(noteId, newContent, authorId) {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    const lastClock = note.versions[note.versions.length - 1]?.vectorClock || {};
    const nextClock = { ...lastClock };
    nextClock[this.deviceId] = (nextClock[this.deviceId] || 0) + 1;
    const version = {
      versionId: generateId("nv"),
      content: newContent,
      authorId: authorId || this.config.techId,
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

  async applyRemoteVersion(noteId, remoteVersion) {
    let note = await this.storage.getNote(noteId);
    if (!note) {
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
      note.versions.push(remoteVersion);
      note.status = "local";
      note.updatedAt = now();
      await this.storage.setNote(note);
      return { note, conflict: false };
    }

    // concurrent
    note.versions.push(remoteVersion);
    note.conflictVersions = [localLatest, remoteVersion];
    note.status = "conflict";
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("conflict_detected", note.id, false, "Concurrent edit");
    return { note, conflict: true };
  }

  async resolveConflict(noteId, chosenContent) {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    const lastClock = note.versions[note.versions.length - 1]?.vectorClock || {};
    const mergedClock = mergeVectorClocks(lastClock, {});
    mergedClock[this.deviceId] = (mergedClock[this.deviceId] || 0) + 1;
    const resolution = {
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
    await this.log("conflict_resolved", note.id, true);
    return note;
  }

  async getNotesForJob(jobId) {
    return this.storage.getAllNotes(jobId);
  }

  async getPendingSync() {
    const all = await this.storage.getAllNotes();
    return all.filter((n) => n.status === "local" || n.status === "resolved");
  }

  async markSynced(noteId) {
    const note = await this.storage.getNote(noteId);
    if (!note) return;
    note.status = "synced";
    note.lastSyncedAt = now();
    note.updatedAt = now();
    await this.storage.setNote(note);
  }

  async log(action, entityId, success, message) {
    await this.storage.appendEvent({
      id: generateId("evt"),
      type: "note",
      entityId,
      action,
      timestamp: now(),
      success,
      message,
    });
  }
}

module.exports = { NoteEngine };
