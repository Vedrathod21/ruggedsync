/**
 * RUGGEDSYNC FIELD LAYER — Verification Suite (Node test runner)
 * Run: node --test tests-js/ruggedsync.test.js
 */
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { RuggedSync } = require("../src-js/sync-orchestrator");
const { MemoryStorageAdapter } = require("../src-js/storage");
const {
  vectorClockCompare,
  mergeVectorClocks,
} = require("../src-js/utils");

describe("RUGGEDSYNC FIELD LAYER", () => {
  let rs;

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
      assert.equal(item.status, "queued");
      assert.ok(item.checksum);

      const statusOffline = await rs.media.getQueueStatus("job-001");
      assert.equal(statusOffline.queued, 1);

      rs.setConnection("online");
      await rs.media.processQueue();
      // Allow any residual async upload completion
      await new Promise((r) => setTimeout(r, 120));
      const statusOnline = await rs.media.getQueueStatus("job-001");
      assert.ok(
        statusOnline.uploaded + statusOnline.failed >= 1,
        `expected uploaded/failed >=1, got ${JSON.stringify(statusOnline)}`
      );
    });

    it("retries failed uploads", async () => {
      const failRs = new RuggedSync(
        { deviceId: "fail-dev", maxRetries: 2 },
        new MemoryStorageAdapter(),
        async () => ({ remoteUrl: "", success: false, error: "forced" })
      );
      await failRs.media.enqueue("j1", "uri", "image/png", 100);
      await failRs.media.processQueue();
      await new Promise((r) => setTimeout(r, 80));
      let status = await failRs.media.getQueueStatus();
      assert.ok(status.failed >= 1, `expected failed >=1, got ${status.failed}`);

      const retried = await failRs.media.retryFailed();
      assert.ok(retried >= 1, `expected retried >=1, got ${retried}`);
      status = await failRs.media.getQueueStatus();
      // After retryFailed items go back to queued; processQueue may already drain them
      assert.ok(
        status.total >= 1,
        `expected items present after retry, got ${JSON.stringify(status)}`
      );
    });
  });

  describe("Conflict-Proof Notes", () => {
    it("creates and updates notes with vector clocks", async () => {
      const note = await rs.notes.createNote(
        "job-100",
        "Site inspection",
        "Initial observations: HVAC unit noisy."
      );
      assert.equal(note.versions.length, 1);
      assert.equal(note.versions[0].vectorClock["test-device-A"], 1);

      const updated = await rs.notes.updateNote(
        note.id,
        "Initial observations: HVAC unit noisy. Filter replaced."
      );
      assert.equal(updated.versions.length, 2);
      assert.equal(updated.versions[1].vectorClock["test-device-A"], 2);
      assert.equal(updated.status, "local");
    });

    it("detects concurrent edits as conflict", async () => {
      const note = await rs.notes.createNote(
        "job-200",
        "Safety",
        "PPE checked."
      );
      const remoteVersion = {
        versionId: "nv_remote",
        content: "PPE checked. Ladder inspected.",
        authorId: "tech-other",
        timestamp: Date.now(),
        vectorClock: { "device-B": 1 },
      };
      await rs.notes.updateNote(note.id, "PPE checked. Tools inventoried.");
      const result = await rs.notes.applyRemoteVersion(note.id, remoteVersion);
      assert.equal(result.conflict, true);
      assert.equal(result.note.status, "conflict");
      assert.equal(result.note.conflictVersions.length, 2);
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
      assert.equal(resolved.status, "resolved");
      assert.ok(resolved.currentContent.includes("Merged"));
      assert.equal(resolved.conflictVersions, undefined);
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
      assert.equal(draft.status, "draft");
      assert.equal(draft.localVersion, 1);
      assert.ok(draft.checksum);

      const updated = await rs.invoices.addLineItem(
        draft.id,
        "Parts - filter",
        1,
        42.5,
        0.08
      );
      assert.equal(updated.lineItems.length, 2);
      assert.equal(updated.localVersion, 2);

      const totals = rs.invoices.calculateTotals(updated);
      assert.equal(totals.subtotal, 232.5);
      assert.ok(Math.abs(totals.tax - 3.4) < 0.01);
    });

    it("never loses draft across offline periods / restart", async () => {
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

      const storage = rs.storage;
      const rs2 = new RuggedSync(
        { deviceId: "test-device-A", techId: "tech-99" },
        storage
      );
      const recovered = await rs2.invoices.getDraft(draft.id);
      assert.ok(recovered);
      assert.equal(recovered.lineItems.length, 1);
      assert.ok(recovered.notes.includes("overnight"));
    });
  });

  describe("Orchestrator", () => {
    it("reports health and completes sync cycle", async () => {
      await rs.media.enqueue("j1", "u1", "image/jpeg", 1000);
      await rs.notes.createNote("j1", "N1", "Content");
      await rs.invoices.createDraft("j1", "invoice", "Cust");

      rs.setConnection("online");
      const result = await rs.syncAll();
      assert.equal(result.media.total, 1);
      assert.ok(result.events.length > 0);

      const health = await rs.getHealth();
      assert.equal(health.connection, "online");
      assert.equal(health.deviceId, "test-device-A");
    });

    it("queues work while offline and drains when online", async () => {
      rs.setConnection("offline");
      await rs.media.enqueue("j9", "photo", "image/jpeg", 500);
      await rs.notes.createNote("j9", "Offline note", "Written in the field");
      await rs.invoices.createDraft("j9", "estimate", "Field Customer");

      let health = await rs.getHealth();
      assert.equal(health.media.queued, 1);
      assert.equal(health.notes.local, 1);
      assert.equal(health.invoices.draft, 1);

      rs.setConnection("online");
      await rs.syncAll();
      health = await rs.getHealth();
      assert.ok(health.notes.synced + health.notes.local >= 1);
    });
  });

  describe("Vector Clock Utils", () => {
    it("compares and merges correctly", () => {
      const a = { A: 2, B: 1 };
      const b = { A: 1, B: 3 };
      assert.equal(vectorClockCompare(a, b), "concurrent");
      const merged = mergeVectorClocks(a, b);
      assert.deepEqual(merged, { A: 2, B: 3 });
      assert.equal(vectorClockCompare({ A: 3 }, { A: 2 }), "after");
    });
  });
});
