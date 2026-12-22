/**
 * RUGGEDSYNC FIELD LAYER — Hardened Express 5 Server & Reference Sync API
 * Serves the Cloud Dynasty Operations Dashboard on 0.0.0.0:3000 and exposes
 * rate-limited, validated /api/* endpoints backed by the RuggedSync engine.
 */
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

// Prefer compiled TypeScript build (dist/) when available; fall back to pure JS (src-js/)
const distEntry = path.join(__dirname, "dist", "index.js");
const rsLib = fs.existsSync(distEntry) ? require(distEntry) : require("./src-js");

const { RuggedSync, MemoryStorageAdapter, EncryptedStorageAdapter, RateLimiter, validateMimeType, validateSafeUri, redactSensitiveText } = rsLib;

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const demoDir = path.join(__dirname, "demo");

// Server-side RuggedSync instance (in-memory; ephemeral on container restart)
const baseStorage = new MemoryStorageAdapter();
const storage =
  process.env.RUGGEDSYNC_ENCRYPTION_KEY &&
  process.env.RUGGEDSYNC_ENCRYPTION_KEY.length >= 16 &&
  typeof EncryptedStorageAdapter === "function"
    ? new EncryptedStorageAdapter(baseStorage, process.env.RUGGEDSYNC_ENCRYPTION_KEY)
    : baseStorage;

const serverSync = new RuggedSync(
  {
    deviceId: "ruggedsync-server-01",
    techId: "system",
    maxRetries: 5,
    mediaConcurrency: 2,
    userRole: "admin",
  },
  storage
);

const limiter =
  typeof RateLimiter === "function"
    ? new RateLimiter(120, 60_000)
    : (() => {
        const buckets = new Map();
        return {
          check(key) {
            const t = Date.now();
            const arr = (buckets.get(key) || []).filter((ts) => ts > t - 60_000);
            if (arr.length >= 120) return { allowed: false, remaining: 0, resetAt: arr[0] + 60_000 };
            arr.push(t);
            buckets.set(key, arr);
            return { allowed: true, remaining: 120 - arr.length, resetAt: arr[0] + 60_000 };
          },
        };
      })();

app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "2mb" }));

// Safe security headers (no X-Frame-Options so AI Studio iframe preview renders)
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; connect-src 'self'"
  );
  next();
});

// Rate limiting on /api/*
app.use("/api", (req, res, next) => {
  const ip = req.ip || "local";
  const result = limiter.check(ip);
  res.setHeader("X-RateLimit-Remaining", String(result.remaining));
  if (!result.allowed) {
    return res.status(429).json({ error: "Rate limit exceeded. Retry shortly." });
  }
  next();
});

// Optional Bearer API key protection when RUGGEDSYNC_API_KEY is configured
function requireApiKeyIfConfigured(req, res, next) {
  const configured = process.env.RUGGEDSYNC_API_KEY;
  if (!configured) return next();
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Authorization Bearer token required" });
  }
  const supplied = auth.slice(7);
  const a = Buffer.from(supplied);
  const b = Buffer.from(configured);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({ error: "Invalid API token" });
  }
  next();
}

// --- Public Status & Health Routes ---
app.get("/api/health", async (_req, res) => {
  try {
    const health = await serverSync.getHealth();
    res.json({
      status: "ok",
      service: "ruggedsync-field-layer",
      version: "2.0.0",
      engine: fs.existsSync(distEntry) ? "typescript-dist" : "pure-js",
      encryptionAtRest: Boolean(
        process.env.RUGGEDSYNC_ENCRYPTION_KEY &&
          process.env.RUGGEDSYNC_ENCRYPTION_KEY.length >= 16
      ),
      apiKeyProtected: Boolean(process.env.RUGGEDSYNC_API_KEY),
      fsmBackendConfigured: Boolean(process.env.FSM_API_BASE_URL),
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
      storageMode: "in-memory-ephemeral",
      healthScore: health.healthScore ?? 100,
      connection: health.connection,
      timestamp: Date.now(),
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to evaluate server health" });
  }
});

app.get("/api/ai/status", (_req, res) => {
  res.json({
    configured: Boolean(process.env.GEMINI_API_KEY),
    provider: process.env.GEMINI_API_KEY ? "gemini-server-side" : "none",
    offlineFallbackAvailable: true,
    note: process.env.GEMINI_API_KEY
      ? "External AI key detected on server."
      : "No GEMINI_API_KEY configured; core offline reliability runs independently with local heuristic helpers.",
  });
});

// --- Protected Sync API Endpoints ---
app.get("/api/sync/status", requireApiKeyIfConfigured, async (_req, res) => {
  try {
    res.json(await serverSync.getHealth());
  } catch {
    res.status(500).json({ error: "Failed to load sync status" });
  }
});

app.get("/api/sync/search", requireApiKeyIfConfigured, async (req, res) => {
  try {
    if (!serverSync.search) {
      return res.json({ items: [], total: 0, page: 1, pageSize: 20, totalPages: 1 });
    }
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 200) : undefined;
    const status = typeof req.query.status === "string" ? req.query.status.slice(0, 40) : undefined;
    const jobId = typeof req.query.jobId === "string" ? req.query.jobId.slice(0, 128) : undefined;
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || 20;
    const results = await serverSync.search.search({ query: q, status, jobId, page, pageSize });
    res.json(results);
  } catch {
    res.status(400).json({ error: "Invalid search parameters" });
  }
});

app.post("/api/sync/media", requireApiKeyIfConfigured, async (req, res) => {
  try {
    const { jobId, localUri, mimeType, sizeBytes, priority, category } = req.body || {};
    if (typeof jobId !== "string" || !jobId.trim()) {
      return res.status(400).json({ error: "jobId is required" });
    }
    if (typeof localUri !== "string" || !validateSafeUri(localUri)) {
      return res.status(400).json({ error: "Invalid or unsafe localUri" });
    }
    if (typeof mimeType !== "string" || !validateMimeType(mimeType)) {
      return res.status(400).json({ error: "Unsupported MIME type" });
    }
    const size = Number(sizeBytes);
    if (!Number.isFinite(size) || size < 0 || size > 250 * 1024 * 1024) {
      return res.status(400).json({ error: "sizeBytes must be between 0 and 250MB" });
    }
    const item = await serverSync.media.enqueue(
      jobId.trim().slice(0, 128),
      localUri.trim().slice(0, 1024),
      mimeType,
      size,
      {},
      { priority, category }
    );
    res.status(201).json({ item, mode: serverSync.media.getUploadMode ? serverSync.media.getUploadMode() : "simulated" });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Media enqueue failed" });
  }
});

app.post("/api/sync/notes", requireApiKeyIfConfigured, async (req, res) => {
  try {
    const { jobId, title, content, authorId } = req.body || {};
    if (typeof jobId !== "string" || typeof title !== "string" || typeof content !== "string") {
      return res.status(400).json({ error: "jobId, title, and content strings are required" });
    }
    const note = await serverSync.notes.createNote(jobId, title, content, typeof authorId === "string" ? authorId : undefined);
    res.status(201).json({ note });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Note creation failed" });
  }
});

app.post("/api/sync/invoices", requireApiKeyIfConfigured, async (req, res) => {
  try {
    const { jobId, type, customerName, lineItems, notes, currency, discount } = req.body || {};
    if (typeof jobId !== "string" || (type !== "invoice" && type !== "estimate") || typeof customerName !== "string") {
      return res.status(400).json({ error: "Valid jobId, type, and customerName are required" });
    }
    const safeItems = Array.isArray(lineItems) ? lineItems.slice(0, 200) : [];
    const draft = await serverSync.invoices.createDraft(jobId, type, customerName, safeItems, typeof notes === "string" ? notes : undefined, { currency, discount });
    res.status(201).json({ invoice: draft, totals: serverSync.invoices.calculateTotals(draft) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Invoice creation failed" });
  }
});

app.post("/api/sync/invoices/pdf", requireApiKeyIfConfigured, (req, res) => {
  try {
    if (typeof rsLib.generateInvoicePdf !== "function") {
      return res.status(501).json({ error: "PDF generator requires compiled TypeScript dist/" });
    }
    const { invoice } = req.body || {};
    if (!invoice || typeof invoice !== "object" || !Array.isArray(invoice.lineItems)) {
      return res.status(400).json({ error: "Valid invoice payload required" });
    }
    if (invoice.type !== "invoice" && invoice.type !== "estimate") {
      return res.status(400).json({ error: "invoice.type must be 'invoice' or 'estimate'" });
    }
    if (invoice.lineItems.length > 200) {
      return res.status(400).json({ error: "Too many line items (maximum 200)" });
    }
    const validation = serverSync.invoices.validateDraft(invoice);
    if (!validation.valid) {
      return res.status(400).json({ error: "Invalid invoice payload", details: validation.errors });
    }
    const normalized = {
      ...invoice,
      localVersion: Number.isFinite(invoice.localVersion) ? invoice.localVersion : 1,
      checksum: typeof invoice.checksum === "string" && invoice.checksum ? invoice.checksum : "unverified-draft",
    };
    const totals = serverSync.invoices.calculateTotals(normalized);
    const pdfBuf = rsLib.generateInvoicePdf(normalized, totals);
    const safeId = String(normalized.id || "draft").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "draft";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="ruggedsync-${safeId}.pdf"`);
    res.send(pdfBuf);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "PDF generation failed" });
  }
});

app.post("/api/reliability/recover", requireApiKeyIfConfigured, async (req, res) => {
  try {
    if (!serverSync.reliability) {
      return res.json({ stuckMediaRecovered: 0, deadLetterMediaRequeued: 0, stuckOpsRecovered: 0, deadLetterOpsRequeued: 0 });
    }
    const includeDeadLetter = Boolean(req.body?.includeDeadLetter);
    const result = await serverSync.reliability.runSafeRecovery({ includeDeadLetter });
    res.json(result);
  } catch {
    res.status(500).json({ error: "Recovery operation failed" });
  }
});

// JSON error handler — never leak stack traces or sensitive fields
app.use((err, _req, res, _next) => {
  const safeMsg =
    typeof redactSensitiveText === "function"
      ? redactSensitiveText(err?.message || "Server error")
      : "Server error";
  res.status(err?.status || 500).json({ error: safeMsg });
});

// Clean JSON 404 for unknown /api routes (avoids ENOENT on Vercel serverless)
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found" });
});

// Static Cloud Dynasty Dashboard (served by Vercel CDN in serverless mode)
if (fs.existsSync(demoDir)) {
  app.use(express.static(demoDir));
}

app.use((_req, res) => {
  const indexPath = path.join(demoDir, "index.html");
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.status(404).json({ error: "Not found" });
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`RUGGEDSYNC Field Layer v2.0 server listening at http://${HOST}:${PORT}`);
  });
}

module.exports = { app, serverSync, limiter };
