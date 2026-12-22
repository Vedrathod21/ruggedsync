/**
 * RUGGEDSYNC — Conflict-Proof Note Engine (Pure JS, v2.0.0)
 * Full vector-clock merge fix, three-way merge, soft delete, rollback, attachments.
 */
const {
  generateId,
  incrementVectorClock,
  mergeAllVectorClocks,
  nodeChecksum,
  now,
  vectorClockCompare,
} = require("./utils");

function threeWayMerge(baseText, localText, remoteText) {
  if (localText === remoteText) return { hasConflicts: false, mergedContent: localText, conflicts: [], autoMergedLines: 0 };
  if (localText === baseText) return { hasConflicts: false, mergedContent: remoteText, conflicts: [], autoMergedLines: 1 };
  if (remoteText === baseText) return { hasConflicts: false, mergedContent: localText, conflicts: [], autoMergedLines: 1 };

  const baseLines = baseText.split("\n");
  const localLines = localText.split("\n");
  const remoteLines = remoteText.split("\n");
  const maxLen = Math.max(baseLines.length, localLines.length, remoteLines.length);
  const merged = [];
  const conflicts = [];
  let autoMergedLines = 0;

  for (let i = 0; i < maxLen; i++) {
    const b = baseLines[i] ?? "";
    const l = localLines[i] ?? "";
    const r = remoteLines[i] ?? "";
    if (l === r) merged.push(l);
    else if (l === b && r !== b) { merged.push(r); autoMergedLines++; }
    else if (r === b && l !== b) { merged.push(l); autoMergedLines++; }
    else {
      conflicts.push({ lineStart: i + 1, base: b, local: l, remote: r });
      merged.push("<<<<<<< LOCAL", l, "=======", r, ">>>>>>> REMOTE");
    }
  }
  return { hasConflicts: conflicts.length > 0, mergedContent: merged.join("\n"), conflicts, autoMergedLines };
}

class NoteEngine {
  constructor(storage, config) {
    this.storage = storage;
    this.config = config;
    this.deviceId = config.deviceId;
  }

  async createNote(jobId, title, content, authorId) {
    const id = generateId("note");
    const ts = now();
    const version = {
      versionId: generateId("nv"),
      content,
      authorId: authorId || this.config.techId,
      deviceId: this.deviceId,
      timestamp: ts,
      vectorClock: { [this.deviceId]: 1 },
      reason: "create",
      checksum: nodeChecksum(content),
    };
    const note = {
      id,
      jobId,
      title,
      currentContent: content,
      status: "local",
      versions: [version],
      attachments: [],
      createdAt: ts,
      updatedAt: ts,
    };
    await this.storage.setNote(note);
    await this.log("created", note.id, true);
    return note;
  }

  async updateNote(noteId, newContent, authorId) {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    if (note.status === "deleted") throw new Error("Cannot edit soft-deleted note");
    const mergedPrior = mergeAllVectorClocks(note.versions.map((v) => v.vectorClock));
    const version = {
      versionId: generateId("nv"),
      content: newContent,
      authorId: authorId || this.config.techId,
      deviceId: this.deviceId,
      timestamp: now(),
      vectorClock: incrementVectorClock(mergedPrior, this.deviceId),
      reason: "edit",
      checksum: nodeChecksum(newContent),
    };
    note.versions.push(version);
    note.currentContent = newContent;
    note.status = note.conflictVersions?.length ? "conflict" : "local";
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
    const cmp = vectorClockCompare(localLatest.vectorClock, remoteVersion.vectorClock);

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

    note.versions.push(remoteVersion);
    const existing = note.conflictVersions || [localLatest];
    note.conflictVersions = [
      ...existing.filter((v) => v.versionId !== remoteVersion.versionId),
      remoteVersion,
    ];
    note.status = "conflict";
    note.updatedAt = now();
    await this.storage.setNote(note);
    await this.log("conflict_detected", note.id, false, "Concurrent edit");
    return { note, conflict: true };
  }

  async resolveConflict(noteId, chosenContent, strategy = "merge") {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    const mergedClock = mergeAllVectorClocks([
      ...note.versions.map((v) => v.vectorClock),
      ...(note.conflictVersions || []).map((v) => v.vectorClock),
    ]);
    const resolution = {
      versionId: generateId("nv"),
      content: chosenContent,
      authorId: this.config.techId,
      deviceId: this.deviceId,
      timestamp: now(),
      vectorClock: incrementVectorClock(mergedClock, this.deviceId),
      reason: strategy === "three-way" ? "merge" : "resolve",
      checksum: nodeChecksum(chosenContent),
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

  async softDeleteNote(noteId) {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    note.previousStatus = note.status;
    note.status = "deleted";
    note.deletedAt = now();
    note.updatedAt = now();
    await this.storage.setNote(note);
    return note;
  }

  async restoreNote(noteId) {
    const note = await this.storage.getNote(noteId);
    if (!note) throw new Error(`Note ${noteId} not found`);
    note.status = note.previousStatus || "local";
    note.previousStatus = undefined;
    note.deletedAt = undefined;
    note.updatedAt = now();
    await this.storage.setNote(note);
    return note;
  }

  async getNotesForJob(jobId) {
    return (await this.storage.getAllNotes(jobId)).filter((n) => n.status !== "deleted");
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

module.exports = { NoteEngine, threeWayMerge };
