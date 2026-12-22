# RUGGEDSYNC FIELD LAYER v2.0.0 — External Dependencies & Future Build Checklist

This file tracks every external dependency, service, and integration that is **currently simulated, optional, or pending** in RuggedSync Field Layer v2.0.0, so each one can be built and connected cleanly in the future.

> **Security Rule:** Never hardcode real API keys, passwords, or tokens in code or this file. Store real secrets only in environment variables or a secret manager (see `.env.example` for placeholder names).

---

## Quick Status Overview

| # | Dependency | Current State | Priority | Existing Code Hook / Interface |
|---|---|---|---|---|
| 1 | Persistent Database (PostgreSQL / Cloud SQL or Firestore) | Ephemeral in-memory on server (`MemoryStorageAdapter`); browser uses `localStorage` | **P1** | `StorageAdapter` in `src/storage.ts` (`SCHEMA_VERSION = 2`) |
| 2 | Production Auth, RBAC & Secret Configuration | Optional Bearer key (`RUGGEDSYNC_API_KEY`); open when unset | **P1** | `requireApiKeyIfConfigured` in `server.js`, `SecurityGuard` / `SessionManager` in `src/security.ts` |
| 3 | Object Storage / CDN Multipart Uploader (S3 / GCS / Azure Blob) | Simulated local `uploadFn` (`getUploadMode() === "simulated"`) | **P2** | `UploadFn` / `MultipartUploadFn` in `src/media-queue.ts` |
| 4 | Upstream FSM Backend API | Explicit local simulation (`syncMode === "local-simulation"`) | **P2** | `RemoteSyncAdapter` (`pushNote`, `pushInvoice`, `pushOperation`, `ping`) in `src/types.ts` & `src/sync-orchestrator.ts` |
| 5 | Live AI Server Proxy (`@google/genai`) | Local heuristic fallback (`mode: "local-heuristic"`); `/api/ai/status` only reports flag | **P2 (Optional)** | `AIProvider` / `AIIntelligenceLayer` in `src/ai-adapter.ts` |
| 6 | Live Payment Gateway (Stripe / Razorpay / ACH) | Local ledger only (`externalVerified: false`) | **P3** | `InvoiceEngine.recordPayment()` in `src/invoice-engine.ts` |
| 7 | Browser-Safe Shared Core Bundle (Web Crypto) | `/demo/app.js` mirrors logic against `localStorage` | **P1** | `src/utils.ts` & `src/security.ts` (replace Node `crypto` imports for browser builds) |
| 8 | Mobile / SQLite Storage Adapter | Not implemented | **P2** | `StorageAdapter` in `src/storage.ts` |
| 9 | Pure-JS (`src-js/`) Full v2 Parity | Core 7 modules updated; missing advanced TS modules | **P2** | `src-js/index.js` vs `dist/index.js` |
| 10 | Observability, Metrics & Alerting | In-memory event log + `ReliabilityEngine` health score | **P3** | `AuditLogger` (`src/security.ts`), `ReliabilityEngine` (`src/reliability.ts`) |
| 11 | Automated Headless Browser E2E Suite | API & engine tests exist (`42/42`), no UI click-through automation | **P3** | `demo/index.html`, `demo/app.js` |

---

## Detailed Build Specifications

### 1. Persistent Database (`P1` — Required for Production)
- **Why needed:** `server.js` currently uses `MemoryStorageAdapter`, so all server-side media, notes, invoices, jobs, and operations reset on restart.
- **Options:**
  - **PostgreSQL / Cloud SQL** (recommended if relational reporting, SQL joins, and strict invoice transactions are needed).
  - **Firebase Firestore** (recommended if real-time mobile sync and managed offline SDK features are preferred).
- **What to build:**
  - Implement a class conforming to `StorageAdapter` (`src/storage.ts`) with full CRUD for `media`, `notes`, `invoices`, `jobs`, `operations`, `templates`, `auditLogs`, and `events`.
  - Add schema migration support using `SCHEMA_VERSION = 2`.
  - Replace `const baseStorage = new MemoryStorageAdapter();` in `server.js`.
- **Env vars needed:** Database connection string or cloud project config (add to `.env` only, never commit).
- **Done when:** Creating a note/media/invoice via API survives a full server restart.

---

### 2. Production Authentication, RBAC & Secrets (`P1` — Required Before Public Launch)
- **Why needed:** When `RUGGEDSYNC_API_KEY` is unset, `/api/sync/*` and `/api/reliability/*` endpoints accept unauthenticated requests (intended for local demo only).
- **Existing env vars (`.env.example`):**
  - `RUGGEDSYNC_API_KEY=` (use a 32+ char random secret)
  - `RUGGEDSYNC_ENCRYPTION_KEY=` (use a 32+ char random secret to enable AES-256-GCM at-rest wrapper)
- **What to build:**
  - Enable `enforcePermissions: true` in `serverSync` (`server.js`).
  - Connect real user authentication (JWT / OAuth / Firebase Auth / SSO) resolving user identity to one of the 5 existing roles (`admin`, `supervisor`, `technician`, `billing`, `viewer`).
  - Persist `AuditLogger` entries to the database instead of in-memory array.
  - Ensure HTTPS/TLS termination is enforced by the hosting proxy.
- **Done when:** Unauthenticated requests return `401`, unauthorized role actions return `403`, and audit logs persist across restarts.

---

### 3. Object Storage / CDN Multipart Uploader (`P2`)
- **Why needed:** Default `MediaQueue` upload function simulates upload latency/URLs without transferring real bytes.
- **Options:** AWS S3, Google Cloud Storage, Azure Blob Storage, or Cloudflare R2.
- **What to build:**
  - Server route to generate short-lived presigned upload URLs (verifying auth, MIME allowlist, and size limit).
  - Client/server `multipartUploadFn` uploading byte chunks, tracking `uploadSessionId` and `completedParts`, and returning `{ success, remoteUrl, serverChecksum, uploadedBytes }`.
  - Ensure the server computes and returns the real SHA-256 checksum so `MediaQueue`'s integrity invariant stays enforced.
- **Env vars needed (suggested):** `STORAGE_BUCKET`, `STORAGE_REGION`, `STORAGE_ENDPOINT` (plus cloud IAM / credentials via secret manager).
- **Done when:** A real image/video uploads in chunks, resumes after interruption, matches SHA-256 on server, and returns a real stored object URL.

---

### 4. Upstream FSM Backend Sync Adapter (`P2`)
- **Why needed:** Without a `RemoteSyncAdapter`, `RuggedSync.syncAll()` runs in `syncMode: "local-simulation"`.
- **Existing env var (`.env.example`):**
  - `FSM_API_BASE_URL=`
- **What to build:**
  - Implement `HttpRemoteSyncAdapter` matching `RemoteSyncAdapter`:
    - `name: string`
    - `pushNote(note, idempotencyKey)` → sends idempotency header, returns remote version on conflict/success
    - `pushInvoice(invoice, idempotencyKey)` → sends idempotency header + checksum
    - `pushOperation(operation, idempotencyKey)` → executes generic queued actions (never skipped silently once implemented)
    - `ping()` → lightweight health probe for `verifyConnectivity()`
  - Pass it into `new RuggedSync(config, storage, uploadFn, { remoteAdapter })`.
- **Done when:** Retrying the same request with identical `Idempotency-Key` causes no duplicate records upstream, and `getSyncMode()` returns `"remote"`.

---

### 5. Live AI Server Integration (`P2` — Optional)
- **Why needed:** `AIIntelligenceLayer` currently runs local heuristics (`mode: "local-heuristic"`). Core offline sync **must never depend** on AI.
- **Existing env var (`.env.example`):**
  - `GEMINI_API_KEY=` (server-side only; never expose to browser)
- **What to build:**
  - Implement a server-side `AIProvider` calling the AI API from Express routes (`POST /api/ai/summarize`, `POST /api/ai/explain`).
  - Keep `redactSensitiveText()` active before any text leaves the server.
  - Keep graceful fallback to local heuristics when offline, rate-limited, or unconfigured.
- **Done when:** Routes respond with `mode: "external-ai"` when configured and fall back cleanly to `local-heuristic` when offline.

---

### 6. Payment Gateway Verification (`P3`)
- **Why needed:** `InvoiceEngine.recordPayment()` records manual ledger entries only (`externalVerified: false`).
- **Options:** Stripe, Razorpay, Square, or ACH processor.
- **What to build:**
  - Server-side payment intent / checkout session creation (never trust client-supplied totals — recompute with `calculateTotals()`).
  - Signed webhook receiver verifying payment provider signatures idempotently.
  - Only set `externalVerified: true` inside the verified webhook handler.
- **Env vars needed (suggested):** `PAYMENT_SECRET_KEY`, `PAYMENT_WEBHOOK_SECRET`.
- **Done when:** Sandbox webhook confirms a payment idempotently and updates `paymentStatus` (`partial` / `paid`) with `externalVerified: true`.

---

### 7. Browser-Safe Shared Core & Mobile SQLite (`P1` / `P2`)
- **Why needed:**
  - `/demo/app.js` currently mirrors core logic because `src/utils.ts` and `src/security.ts` import Node's `crypto` module.
  - Mobile apps (React Native / Capacitor / Flutter bridge) benefit from a SQLite `StorageAdapter` instead of `localStorage`.
- **What to build:**
  - Extract a small `crypto-adapter` interface (Node `crypto` in server builds, Web Crypto API in browser builds).
  - Bundle the shared browser core (e.g., esbuild/Vite) for `/demo/` to eliminate mirror drift.
  - Optional: implement `SqliteStorageAdapter` for mobile field clients.
  - Decide whether to expand `src-js/` with missing v2 modules or deprecate `src-js/` in favor of compiled `dist/`.

---

### 8. Inverted Search Index, Observability & UI E2E Tests (`P3`)
- **Search Scaling:** Add an inverted token index (or SQL FTS / `pg_trgm`) if offline/server datasets exceed 10,000+ records (current full scan is ~16.4 ms at 1,500 records, ~34 ms at 3,000 records).
- **Observability:** Wire OpenTelemetry / structured JSON logs (`redactLogObject`) for queue depth, conflict count, dead-letter count, retry backoff distribution, and p95 sync latency.
- **UI E2E Tests:** Add Playwright/Cypress automated tests covering all 7 dashboard views, offline/online toggles, real file input compression, three-way merge modal, and PDF download.

---

## Suggested Build Order

1. **Set Production Secrets & Auth** (`RUGGEDSYNC_API_KEY`, `RUGGEDSYNC_ENCRYPTION_KEY`, `enforcePermissions: true`).
2. **Connect Persistent Database** (`StorageAdapter` for PostgreSQL/Cloud SQL or Firestore).
3. **Connect Object Storage Uploader** (`multipartUploadFn` with SHA-256 verification).
4. **Connect Upstream FSM Backend** (`RemoteSyncAdapter` with `pushOperation` + idempotency keys).
5. **Unify Browser Core Bundle** (Web Crypto abstraction for `/demo/`).
6. **Optional Enhancements** (server-side AI routes, live payment webhooks, observability, Playwright E2E).

---

*Saved on 2026-12-22 based on the verified RUGGEDSYNC FIELD LAYER v2.0.0 repository state (`42/42` automated tests passing, `6/6` simulation scenarios passing).*
