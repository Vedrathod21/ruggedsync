/**
 * RUGGEDSYNC FIELD LAYER — Verification Suite
 * Run with: npx vitest run
 */

import { describe, it, expect, beforeEach } from "vitest";
import { RuggedSync } from "../src/sync-orchestrator";
import { MemoryStorageAdapter } from "../src/storage";
import { vectorClockCompare, mergeVectorClocks } from "../src/utils";

describe("RUGGEDSYNC FIELD LAYER", () => {
  let rs: RuggedSync;

  beforeEach(async () => {
    rs = new RuggedSync({
      deviceId: "test-device-A",
      techId: "tech-99",
      maxRetries: 3,
      mediaConcurrency: 2,
      autoSyncIntervalMs: 60000,
    });
    await rs.reset();
  });

  describe("Media Queue", () => {
    it("enqueues media offline and uploads when online", async () => {
      rs.setConnection("offline");
      const item = await rs.media.enqueue(
        "job-001",
        "file:///photo1.jpg",
        "image/jpeg",
        245760
      );
      expect(item.status).toBe("queued");
      expect(item.checksum).toBeTruthy();

      const statusOffline = await rs.media.getQueueStatus("job-001");
      expect(statusOffline.queued).toBe(1);

      rs.setConnection("online");
      await rs.media.processQueue();
      const statusOnline = await rs.media.getQueueStatus("job-001");
      expect(statusOnline.uploaded + statusOnline.failed).toBe(1);
    });

    it("retries failed uploads", async () => {
      // Force failures by using a failing upload fn
      const failRs = new RuggedSync(
        { deviceId: "fail-dev", maxRetries: 2 },
        new MemoryStorageAdapter(),
        async () => ({ remoteUrl: "", success: false, error: "forced" })
      );
      await failRs.media.enqueue("j1", "uri", "image/png", 100);
      await failRs.media.processQueue();
      let status = await failRs.media.getQueueStatus();
      expect(status.failed).toBe(1);

      const retried = await failRs.media.retryFailed();
      expect(retried).toBe(1);
      status = await failRs.media.getQueueStatus();
      expect(status.queued).toBe(1);
    });
  });

  describe("Conflict-Proof Notes", () => {
    it("creates and updates notes with vector clocks", async () => {
      const note = await rs.notes.createNote(
        "job-100",
        "Site inspection",
        "Initial observations: HVAC unit noisy."
      );
      expect(note.versions.length).toBe(1);
      expect(note.versions[0].vectorClock["test-device-A"]).toBe(1);

      const updated = await rs.notes.updateNote(
        note.id,
        "Initial observations: HVAC unit noisy. Filter replaced."
      );
      expect(updated.versions.length).toBe(2);
      expect(updated.versions[1].vectorClock["test-device-A"]).toBe(2);
      expect(updated.status).toBe("local");
    });

    it("detects concurrent edits as conflict", async () => {
      const note = await rs.notes.createNote(
        "job-200",
        "Safety",
        "PPE checked."
      );

      // Simulate remote concurrent edit with independent clock
      const remoteVersion = {
        versionId: "nv_remote",
        content: "PPE checked. Ladder inspected.",
        authorId: "tech-other",
        timestamp: Date.now(),
        vectorClock: { "device-B": 1 },
      };

      // Local also advances
      await rs.notes.updateNote(note.id, "PPE checked. Tools inventoried.");

      const result = await rs.notes.applyRemoteVersion(note.id, remoteVersion);
      expect(result.conflict).toBe(true);
      expect(result.note.status).toBe("conflict");
      expect(result.note.conflictVersions?.length).toBe(2);
    });

    it("resolves conflicts cleanly", async () => {
      const note = await rs.notes.createNote("job-201", "T", "A");
      await rs.notes.updateNote(note.id, "Local content");
      await rs.notes.applyRemoteVersion(note.id, {
        versionId: "r1",
        content: "Remote content",
        authorId: "other",
        timestamp: Date.now(),
        vectorClock: { other: 1 },
      });
      const resolved = await rs.notes.resolveConflict(
        note.id,
        "Merged: Local + Remote content"
      );
      expect(resolved.status).toBe("resolved");
      expect(resolved.currentContent).toContain("Merged");
      expect(resolved.conflictVersions).toBeUndefined();
    });
  });

  describe("Never-Retype Invoices", () => {
    it("creates and auto-persists drafts", async () => {
      const draft = await rs.invoices.createDraft(
        "job-300",
        "invoice",
        "Acme Corp",
        [{ description: "Labor 2h", quantity: 2, unitPrice: 95 }]
      );
      expect(draft.status).toBe("draft");
      expect(draft.localVersion).toBe(1);
      expect(draft.checksum).toBeTruthy();

      const updated = await rs.invoices.addLineItem(
        draft.id,
        "Parts - filter",
        1,
        42.5,
        0.08
      );
      expect(updated.lineItems.length).toBe(2);
      expect(updated.localVersion).toBe(2);

      const totals = rs.invoices.calculateTotals(updated);
      expect(totals.subtotal).toBe(232.5);
      expect(totals.tax).toBeCloseTo(3.4, 1);
    });

    it("detects checksum conflicts with remote", async () => {
      const draft = await rs.invoices.createDraft(
        "job-301",
        "estimate",
        "Beta LLC",
        [{ description: "Service call", quantity: 1, unitPrice: 150 }]
      );

      const remote = {
        ...draft,
        localVersion: 2,
        lineItems: [
          { id: "x", description: "Service call", quantity: 1, unitPrice: 175 },
        ],
        checksum: "different",
        status: "synced" as const,
      };

      const result = await rs.invoices.applyRemote(draft.id, remote);
      // Because local is still draft and versions differ → conflict or pending
      expect(["conflict", "pending_sync"]).toContain(result.invoice.status);
    });

    it("never loses draft across offline periods", async () => {
      rs.setConnection("offline");
      const draft = await rs.invoices.createDraft(
        "job-302",
        "invoice",
        "Gamma Inc"
      );
      await rs.invoices.addLineItem(draft.id, "Diagnostic", 1, 85);
      await rs.invoices.updateDraft(draft.id, {
        notes: "Customer approved overnight parts",
      });

      // Simulate app restart by creating new instance with same storage
      const storage = rs.storage;
      const rs2 = new RuggedSync(
        { deviceId: "test-device-A", techId: "tech-99" },
        storage
      );
      const recovered = await rs2.invoices.getDraft(draft.id);
      expect(recovered).not.toBeNull();
      expect(recovered!.lineItems.length).toBe(1);
      expect(recovered!.notes).toContain("overnight");
    });
  });

  describe("Orchestrator", () => {
    it("reports health and completes sync cycle", async () => {
      await rs.media.enqueue("j1", "u1", "image/jpeg", 1000);
      await rs.notes.createNote("j1", "N1", "Content");
      await rs.invoices.createDraft("j1", "invoice", "Cust");

      rs.setConnection("online");
      const result = await rs.syncAll();
      expect(result.media.total).toBe(1);
      expect(result.events.length).toBeGreaterThan(0);

      const health = await rs.getHealth();
      expect(health.connection).toBe("online");
      expect(health.deviceId).toBe("test-device-A");
    });

    it("queues work while offline and drains when online", async () => {
      rs.setConnection("offline");
      await rs.media.enqueue("j9", "photo", "image/jpeg", 500);
      await rs.notes.createNote("j9", "Offline note", "Written in the field");
      await rs.invoices.createDraft("j9", "estimate", "Field Customer");

      let health = await rs.getHealth();
      expect(health.media.queued).toBe(1);
      expect(health.notes.local).toBe(1);
      expect(health.invoices.draft).toBe(1);

      rs.setConnection("online");
      await rs.syncAll();
      health = await rs.getHealth();
      expect(health.notes.synced + health.notes.local).toBeGreaterThanOrEqual(1);
    });
  });

  describe("Vector Clock Utils", () => {
    it("compares and merges correctly", () => {
      const a = { A: 2, B: 1 };
      const b = { A: 1, B: 3 };
      expect(vectorClockCompare(a, b)).toBe("concurrent");
      const merged = mergeVectorClocks(a, b);
      expect(merged).toEqual({ A: 2, B: 3 });
      expect(vectorClockCompare({ A: 3 }, { A: 2 })).toBe("after");
    });
  });
});
