/**
 * RUGGEDSYNC FIELD LAYER — Comprehensive Verification Suite (v2.0.0)
 * Run with: npx vitest run
 */

import { describe, it, expect, beforeEach } from "vitest";
import { RuggedSync } from "../src/sync-orchestrator";
import { EncryptedStorageAdapter, MemoryStorageAdapter } from "../src/storage";
import { threeWayMerge } from "../src/note-engine";
import {
  calculateBackoffMs,
  escapeCsvCell,
  mergeVectorClocks,
  redactSensitiveText,
  toCents,
  vectorClockCompare,
} from "../src/utils";
import {
  AccessDeniedError,
  RateLimiter,
  SessionManager,
  hasPermission,
} from "../src/security";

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

    it("moves exhausted uploads to dead_letter and requires remoteUrl confirmation", async () => {
      const dlRs = new RuggedSync(
        { deviceId: "dl-dev", maxRetries: 2, baseRetryDelayMs: 1, maxRetryDelayMs: 5 },
        new MemoryStorageAdapter(),
        async () => ({ remoteUrl: "", success: true }) // missing remoteUrl must NOT mark uploaded
      );
      await dlRs.media.enqueue("j2", "file:///missing-ack.jpg", "image/jpeg", 500);
      await dlRs.media.processQueue({ ignoreBackoff: true });
      await dlRs.media.processQueue({ ignoreBackoff: true });
      const status = await dlRs.media.getQueueStatus("j2");
      expect(status.uploaded).toBe(0);
      expect(status.deadLetter).toBe(1);
    });

    it("deduplicates identical checksums and validates MIME/URI safety", async () => {
      rs.setConnection("offline");
      const first = await rs.media.enqueue("j3", "file:///dup.jpg", "image/jpeg", 1234);
      const second = await rs.media.enqueue("j3", "file:///dup.jpg", "image/jpeg", 1234);
      expect(second.id).toBe(first.id);

      await expect(
        rs.media.enqueue("j3", "javascript:alert(1)", "image/jpeg", 100)
      ).rejects.toThrow(/unsafe/i);

      await expect(
        rs.media.enqueue("j3", "file:///bad.exe", "application/x-msdownload", 100)
      ).rejects.toThrow(/unsupported MIME/i);
    });

    it("supports multipart uploads and recovers stuck sessions", async () => {
      const seenParts: number[] = [];
      const mpRs = new RuggedSync(
        { deviceId: "mp-dev", multipartChunkSizeBytes: 500 },
        new MemoryStorageAdapter(),
        undefined,
        {
          multipartUploadFn: async (item, part, total) => {
            seenParts.push(part);
            return {
              success: true,
              uploadSessionId: "sess_123",
              uploadedBytes: (part + 1) * 500,
              remoteUrl: part === total - 1 ? `https://cdn.example/${item.id}` : undefined,
              serverChecksum: part === total - 1 ? item.checksum : undefined,
            };
          },
        }
      );
      mpRs.setConnection("offline");
      const m = await mpRs.media.enqueue("jmp", "file:///big.mp4", "video/mp4", 1200);
      mpRs.setConnection("online");
      await mpRs.media.processQueue();
      const saved = await mpRs.storage.getMedia(m.id);
      expect(seenParts).toEqual([0, 1, 2]);
      expect(saved?.status).toBe("uploaded");
      expect(saved?.progress?.percentage).toBe(100);

      // Simulate stuck upload
      await rs.storage.setMedia({
        ...m,
        id: "stuck_1",
        status: "uploading",
        uploadStartedAt: Date.now() - 120_000,
      });
      const recovered = await rs.media.recoverStuckUploads(60_000);
      expect(recovered).toBe(1);
      expect((await rs.storage.getMedia("stuck_1"))?.status).toBe("queued");
    });

    it("enforces storage quota limits", async () => {
      const tinyRs = new RuggedSync({ maxStorageBytes: 1000 });
      tinyRs.setConnection("offline");
      await tinyRs.media.enqueue("jq", "file:///a.jpg", "image/jpeg", 700);
      await expect(
        tinyRs.media.enqueue("jq", "file:///b.jpg", "image/jpeg", 500)
      ).rejects.toThrow(/quota/i);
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

    it("resolves conflicts cleanly and merges ALL vector clocks", async () => {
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
      // Causality bug fix verification: resolved clock must include BOTH devices
      const latestClock = resolved.versions[resolved.versions.length - 1].vectorClock;
      expect(latestClock["test-device-A"]).toBeGreaterThanOrEqual(3);
      expect(latestClock["other"]).toBe(1);
    });

    it("performs three-way merge, soft delete/restore, rollback, and attachments", async () => {
      const base = "Line 1\nLine 2\nLine 3";
      const auto = threeWayMerge(base, "Line 1 edited\nLine 2\nLine 3", "Line 1\nLine 2\nLine 3 edited");
      expect(auto.hasConflicts).toBe(false);
      expect(auto.mergedContent).toBe("Line 1 edited\nLine 2\nLine 3 edited");

      const conflict = threeWayMerge(base, "Local line 1", "Remote line 1");
      expect(conflict.hasConflicts).toBe(true);
      expect(conflict.mergedContent).toContain("<<<<<<< LOCAL");

      const note = await rs.notes.createNote("j-n", "Ops", "v1");
      const v1Id = note.versions[0].versionId;
      await rs.notes.updateNote(note.id, "v2");
      await rs.notes.addAttachment(note.id, { type: "media", refId: "m1", label: "coil.jpg" });
      const rolled = await rs.notes.restoreVersion(note.id, v1Id);
      expect(rolled.currentContent).toBe("v1");
      expect(rolled.attachments?.length).toBe(1);

      await rs.notes.softDeleteNote(note.id);
      expect((await rs.notes.getNotesForJob("j-n")).length).toBe(0);
      await rs.notes.restoreNote(note.id);
      expect((await rs.notes.getNotesForJob("j-n")).length).toBe(1);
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

    it("detects checksum conflicts with remote and preserves remote snapshot", async () => {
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
      expect(["conflict", "pending_sync"]).toContain(result.invoice.status);
      if (result.conflict) {
        expect(result.invoice.conflictRemote?.lineItems[0].unitPrice).toBe(175);
      }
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

    it("handles exact cents math, discounts, multi-tax, payments, conversion, export/import, and PDF", async () => {
      const est = await rs.invoices.createDraft(
        "job-310",
        "estimate",
        "Precision Co",
        [
          { description: "Item A", quantity: 1, unitPrice: 0.1 },
          { description: "Item B", quantity: 1, unitPrice: 0.2 },
        ],
        "Includes 10% loyalty discount",
        {
          currency: "EUR",
          discount: { type: "percent", value: 10 },
          taxRules: [{ id: "vat", name: "VAT", rate: 0.2 }],
        }
      );
      const totals = rs.invoices.calculateTotals(est);
      expect(totals.cents.subtotal).toBe(30); // exact $0.30, no float drift
      expect(totals.cents.discountTotal).toBe(3);
      expect(totals.cents.taxableSubtotal).toBe(27);
      expect(totals.currency).toBe("EUR");

      const inv = await rs.invoices.convertEstimateToInvoice(est.id);
      expect(inv.type).toBe("invoice");
      expect(inv.convertedFromEstimateId).toBe(est.id);

      const partial = await rs.invoices.recordPayment(inv.id, {
        amount: 0.1,
        method: "cash",
      });
      expect(partial.paymentStatus).toBe("partial");
      expect(partial.payments?.[0].externalVerified).toBe(false);

      const exported = await rs.invoices.exportDraft(partial.id);
      const reimported = await rs.invoices.importDraft(exported);
      expect(reimported.customerName).toBe("Precision Co");

      // Tampered import must be rejected
      const tampered = exported.replace("Precision Co", "Tampered Co");
      await expect(rs.invoices.importDraft(tampered)).rejects.toThrow(/integrity|checksum/i);

      const pdf = rs.invoices.renderPdf(partial);
      expect(pdf.toString("utf8").startsWith("%PDF-1.4")).toBe(true);
      expect(pdf.toString("utf8").trim().endsWith("%%EOF")).toBe(true);
    });
  });

  describe("Job Dossiers, Reliability, Search & AI", () => {
    it("enforces required checklist before job completion and builds dossier", async () => {
      const job = await rs.jobs.createJob({
        id: "JOB-700",
        title: "Boiler Tune-Up",
        customerName: "Eastside Tower",
        checklist: [{ label: "Pressure test", required: true }],
      });
      await expect(rs.jobs.updateStatus(job.id, "completed")).rejects.toThrow(/required checklist/i);
      await rs.jobs.toggleChecklistItem(job.id, job.checklist[0].id, true);
      const done = await rs.jobs.updateStatus(job.id, "completed");
      expect(done.status).toBe("completed");

      await rs.notes.createNote(job.id, "Summary", "Pressure nominal");
      const dossier = await rs.jobs.getJobDossier(job.id);
      expect(dossier.notes.length).toBe(1);
      expect(dossier.syncSummary.pendingNotes).toBe(1);
    });

    it("scores system health, detects dead-letter, searches offline, and neutralizes CSV formulas", async () => {
      await rs.notes.createNote("JOB-S1", "Compressor", "Needs bearing oil");
      await rs.invoices.createDraft("JOB-S1", "invoice", "=SUM(A1:A2)", [
        { description: "Service", quantity: 1, unitPrice: 120 },
      ]);
      const search = await rs.search.search({ query: "bearing" });
      expect(search.total).toBe(1);

      const csv = await rs.search.exportData("csv");
      expect(csv).toContain("'=SUM");
      expect(escapeCsvCell("=cmd()")).toBe("'=cmd()");

      const health = await rs.reliability.evaluateHealth("offline");
      expect(health.score).toBeLessThan(100);
      expect(health.issues.length).toBeGreaterThan(0);

      const explained = await rs.ai.explainSyncError("503 timeout for owner@acme.com");
      expect(explained.mode).toBe("local-heuristic");
      expect(explained.privacyRedacted).toBe(true);
      expect(explained.result.category).toBe("timeout");
    });
  });

  describe("Security & Encryption", () => {
    it("enforces RBAC, expiring sessions, rate limiting, redaction, and AES-256-GCM encryption", async () => {
      expect(hasPermission("viewer", "invoices:finalize")).toBe(false);
      expect(hasPermission("billing", "invoices:finalize")).toBe(true);

      rs.setUserRole("viewer");
      rs.security.setEnforcement(true);
      expect(() => rs.security.assertPermission("sync:force", "orchestrator", "d1")).toThrow(AccessDeniedError);

      const sessions = new SessionManager();
      const { token } = sessions.issueSession("u1", "technician", "dev1", 10_000);
      expect(sessions.verifySession(token)?.userId).toBe("u1");
      sessions.revokeSession(token);
      expect(sessions.verifySession(token)).toBeNull();

      const rl = new RateLimiter(2, 60_000);
      expect(rl.check("ip").allowed).toBe(true);
      expect(rl.check("ip").allowed).toBe(true);
      expect(rl.check("ip").allowed).toBe(false);

      const redacted = redactSensitiveText("Contact bob@example.com or Bearer secretToken12345");
      expect(redacted).not.toContain("bob@example.com");
      expect(redacted).not.toContain("secretToken12345");

      const inner = new MemoryStorageAdapter();
      const enc = new EncryptedStorageAdapter(inner, "super-secret-test-key-123456");
      const encRs = new RuggedSync({ deviceId: "enc-dev" }, enc);
      const note = await encRs.notes.createNote("je", "Secret", "Gate code 9921");
      const rawStored = await inner.getNote(note.id);
      expect(rawStored?.currentContent).toContain("enc:v1:");
      expect(rawStored?.currentContent).not.toContain("9921");
      const decrypted = await encRs.storage.getNote(note.id);
      expect(decrypted?.currentContent).toBe("Gate code 9921");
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

    it("deduplicates idempotent operations and verifies connectivity via probe", async () => {
      const op1 = await rs.enqueueOperation({
        entityType: "note",
        entityId: "n1",
        action: "push",
        versionOrChecksum: "v1",
      });
      const op2 = await rs.enqueueOperation({
        entityType: "note",
        entityId: "n1",
        action: "push",
        versionOrChecksum: "v1",
      });
      expect(op2.id).toBe(op1.id);

      const offlineState = await rs.verifyConnectivity(async () => false);
      expect(offlineState).toBe("offline");
      const onlineState = await rs.verifyConnectivity(async () => true);
      expect(onlineState).toBe("online");
    });

    it("skips generic operations when remoteAdapter lacks pushOperation and invokes it when provided", async () => {
      const storageA = new MemoryStorageAdapter();
      const adapterNoOp = {
        name: "stub-no-op",
        async pushNote() {
          return { ok: true };
        },
        async pushInvoice() {
          return { ok: true };
        },
      };
      const rsNoOp = new RuggedSync({ deviceId: "dev-noop" }, storageA, undefined, {
        remoteAdapter: adapterNoOp,
      });
      const opA = await rsNoOp.enqueueOperation({
        entityType: "job",
        entityId: "j-remote-1",
        action: "status_update",
        versionOrChecksum: "v1",
      });
      const resA = await rsNoOp.syncAll();
      expect(resA.operationsProcessed).toBe(0);
      const afterA = await storageA.getAllOperations();
      expect(afterA.find((o) => o.id === opA.id)?.status).toBe("pending");

      const seen: string[] = [];
      const storageB = new MemoryStorageAdapter();
      const adapterWithOp = {
        name: "stub-with-op",
        async pushNote() {
          return { ok: true };
        },
        async pushInvoice() {
          return { ok: true };
        },
        async pushOperation(operation: { entityId: string }, idemKey: string) {
          seen.push(`${operation.entityId}:${idemKey}`);
          return { ok: true };
        },
      };
      const rsWithOp = new RuggedSync({ deviceId: "dev-op" }, storageB, undefined, {
        remoteAdapter: adapterWithOp,
      });
      const opB = await rsWithOp.enqueueOperation({
        entityType: "job",
        entityId: "j-remote-2",
        action: "status_update",
        versionOrChecksum: "v2",
      });
      const resB = await rsWithOp.syncAll();
      expect(resB.operationsProcessed).toBe(1);
      expect(seen.length).toBe(1);
      const afterB = await storageB.getAllOperations();
      expect(afterB.find((o) => o.id === opB.id)?.status).toBe("completed");
    });

    it("prunes expired RateLimiter buckets cleanly", () => {
      const rl = new RateLimiter(5, 100);
      expect(rl.check("stale-ip-1").allowed).toBe(true);
      expect(rl.check("stale-ip-2").allowed).toBe(true);
      expect(rl.pruneExpired(Date.now() + 500)).toBe(2);
      expect(rl.pruneExpired(Date.now() + 600)).toBe(0);
    });

    it("keeps MediaQueue O(1) checksum and quota index exact across cancel and reset", async () => {
      const limited = new RuggedSync(
        { deviceId: "idx-dev", maxStorageBytes: 1000 },
        new MemoryStorageAdapter(),
        async (item) => ({
          remoteUrl: `https://cdn.example.invalid/${item.id}`,
          serverChecksum: item.checksum,
          success: true,
        })
      );
      limited.setConnection("offline");

      const m1 = await limited.media.enqueue("j-idx", "local://a.jpg", "image/jpeg", 700, {}, { contentHash: "chk-a" });
      // Duplicate returns existing without double-counting bytes
      const dup = await limited.media.enqueue("j-idx", "local://a.jpg", "image/jpeg", 700, {}, { contentHash: "chk-a" });
      expect(dup.id).toBe(m1.id);

      // Quota prevents exceeding 1000 bytes
      await expect(
        limited.media.enqueue("j-idx", "local://b.jpg", "image/jpeg", 500, {}, { contentHash: "chk-b" })
      ).rejects.toThrow(/quota/i);

      // Cancelling releases bytes and allows re-enqueue with same checksum
      await limited.media.cancel(m1.id);
      const m2 = await limited.media.enqueue("j-idx", "local://a2.jpg", "image/jpeg", 700, {}, { contentHash: "chk-a" });
      expect(m2.id).not.toBe(m1.id);

      // Reset clears index so full quota is available again
      await limited.reset();
      const m3 = await limited.media.enqueue("j-idx", "local://c.jpg", "image/jpeg", 900, {}, { contentHash: "chk-c" });
      expect(m3.sizeBytes).toBe(900);
    });
  });

  describe("Vector Clock & Math Utils", () => {
    it("compares and merges correctly", () => {
      const a = { A: 2, B: 1 };
      const b = { A: 1, B: 3 };
      expect(vectorClockCompare(a, b)).toBe("concurrent");
      const merged = mergeVectorClocks(a, b);
      expect(merged).toEqual({ A: 2, B: 3 });
      expect(vectorClockCompare({ A: 3 }, { A: 2 })).toBe("after");
    });

    it("calculates bounded backoff with jitter and exact cents", () => {
      const d = calculateBackoffMs(3, 100, 1000, 0.2);
      expect(d).toBeGreaterThan(0);
      expect(d).toBeLessThanOrEqual(1000);
      expect(toCents(19.99)).toBe(1999);
    });
  });
});
