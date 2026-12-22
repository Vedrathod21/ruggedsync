# Document 2 — Technical Documentation
## RUGGEDSYNC FIELD LAYER v2.0.0 · API, Architecture & Module Reference

**Package:** `@clouddynasty/ruggedsync-field-layer` v2.0.0  
**Runtime:** Node.js v22.24.0 (`linux/x64`), npm, TypeScript 5.6.3, Express 5.3.0, Vitest 2.1.9  
**Entry Points:** `dist/index.js` (compiled TS), `dist/index.d.ts` (types), `src-js/index.js` (pure JS core), `server.js` (Express 5 HTTP server & dashboard)

---

## 1. Repository Module Map

| Path | Language | Role | Parity Status |
|---|---|---|---|
| `src/types.ts` | TS | Complete v2 types, `RemoteSyncAdapter` (with optional `pushOperation`), RBAC permissions, health/search/job models | Full v2 |
| `src/utils.ts` | TS | Crypto IDs, idempotency keys, SHA-256 checksums, vector clocks, backoff+jitter, cents math, MIME/URI validation, PII redaction, CSV escaping | Full v2 (`src-js/utils.js` aligned core) |
| `src/storage.ts` | TS | `SCHEMA_VERSION = 2`, `MemoryStorageAdapter`, `LocalStorageAdapter`, `IndexedDBStorageAdapter`, Node AES-256-GCM `EncryptedStorageAdapter` | Full v2 (`src-js/storage.js` has `MemoryStorageAdapter`) |
| `src/media-queue.ts` | TS | Single-flight queue, priority + network-aware concurrency, single-scan quota/dedup, multipart progress, backoff+jitter, `dead_letter`, recovery | Full v2 (`src-js/media-queue.js` aligned core) |
| `src/note-engine.ts` | TS | Vector-clock notes, `threeWayMerge(base, local, remote)`, full-clock conflict resolution, version restore, soft delete, attachments | Full v2 (`src-js/note-engine.js` aligned core) |
| `src/invoice-pdf.ts` | TS | Zero-dependency binary `%PDF-1.4` invoice/estimate generator with xref table | TS/dist only |
| `src/invoice-engine.ts` | TS | Exact integer-cent totals, multi-tax, discounts, templates, conversion, local payment ledger, SHA-256 checksum, export/import, PDF | Full v2 (`src-js/invoice-engine.js` aligned core) |
| `src/job-engine.ts` | TS | Optional FSM sidecar: jobs, checklist enforcement, activity log, aggregated job dossiers | TS/dist only |
| `src/reliability.ts` | TS | Deterministic 0–100 health scoring, graded diagnostics, non-destructive recovery, error recommendations | TS/dist only |
| `src/search-engine.ts` | TS | Multi-entity tokenized search, scoring, filtering, pagination, analytics, JSON/formula-safe CSV export | TS/dist only |
| `src/security.ts` | TS | 5-role RBAC matrix, HMAC-SHA256 `SessionManager`, auto-pruning `RateLimiter`, redacted `AuditLogger`, `SecurityGuard` | TS/dist only |
| `src/ai-adapter.ts` | TS | Optional `AIProvider` interface with PII redaction and local heuristic fallback (`local-heuristic` / `external-ai`) | TS/dist only |
| `src/sync-orchestrator.ts` | TS | Unified coordinator: connectivity probe, network profile, idempotent operations, `pushOperation` guard, startup recovery, health | Full v2 (`src-js/sync-orchestrator.js` aligned core) |
| `src/index.ts` | TS | Public barrel export & default `RuggedSync` export | Full v2 (`src-js/index.js` core exports) |
| `server.js` | JS | Hardened Express 5 server, CSP/security headers, rate limit, optional Bearer key, `/api/*` routes, static `/demo/` dashboard | Exports `{ app, serverSync, limiter }` |
| `demo/index.html`, `demo/styles.css`, `demo/app.js` | HTML/CSS/JS | 7-view Cloud Dynasty Operations Dashboard persisted in `localStorage` (`ruggedsync_dashboard_v2`) | Browser-native mirror |
| `tests/ruggedsync.test.ts` | TS | 24 Vitest unit & integration tests (includes original 11 preserved + 13 v2/audit tests) | Passing (24/24) |
| `tests/api.test.ts` | TS | 7 in-process HTTP API integration tests against exported Express 5 `app` | Passing (7/7) |
| `tests-js/ruggedsync.test.js` | JS | 10 Node built-in `node --test` tests for `src-js/` | Passing (10/10) |
| `scripts/benchmark.cjs` | JS | Reproducible performance benchmark measuring 1,500-record corpus timings & heap usage | Output saved to `docs/benchmark-results.json` |

---

## 2. Core Contracts & Key Algorithms

### 2.1 Single-Flight Media Queue (`src/media-queue.ts`)
- **Concurrency lock:** Uses `activeProcessing: Promise<void> | null` + `rerunRequested: boolean`. Calling `processQueue()` while a drain is active requests one follow-up pass and awaits completion — eliminating dropped items and double-uploads.
- **Enqueue optimization (v2.0.0 audit pass):** `enqueue()` reads `await this.storage.getAllMedia()` **once**, validating both `maxStorageBytes` quota and SHA-256 deduplication from that single snapshot (35.2% faster at 500 items vs. two scans).
- **Confirmation invariant:** A media item only transitions to `uploaded` when `uploadFn` returns `{ success: true, remoteUrl }` and (if `serverChecksum` is returned) matches the local checksum.
- **Backoff & Dead-letter:** Failed uploads compute bounded exponential backoff with jitter via `calculateBackoffMs(attempts, baseMs, maxMs)`. After `maxRetries`, items transition to `dead_letter` (recoverable explicitly via `reliability.runSafeRecovery({ includeDeadLetter: true })`).

### 2.2 Vector Clocks & Three-Way Merge (`src/note-engine.ts`)
- `vectorClockCompare(a, b)` returns `"equal" | "before" | "after" | "concurrent"`.
- On concurrent remote edits, notes retain both versions and enter `status: "conflict"`.
- `threeWayMerge(base, local, remote)` performs line-level comparison:
  - Disjoint edits merge cleanly (`clean: true`, `conflictCount: 0`).
  - Overlapping divergent lines emit explicit conflict markers (`<<<<<<< LOCAL`, `=======`, `>>>>>>> REMOTE`) with `clean: false`.
- `resolveConflict` and `updateNote` call `mergeAllVectorClocks(...)` over **every** stored version and conflict clock to prevent regressions/resurrected conflicts.

### 2.3 Exact Minor-Unit Invoice Math (`src/invoice-engine.ts`)
- All subtotal, discount, taxable base, multi-tax, payment, and balance computations execute in integer cents (`toCents(n) = Math.round(n * 100)`), converting back via `fromCents(c)`.
- Prevents floating-point drift (e.g., `0.1 + 0.2 === 0.30`, `cents.subtotal === 30`).
- `computeChecksum()` hashes full commercial payload (ID, job, customer, currency, line items, discount, tax rules, payments, notes, terms, version, status) using SHA-256 truncated to 24 hex characters (`nodeChecksum`).
- `recordPayment()` tracks local ledger receipts with `externalVerified: false` — no real payment processor is invoked.

### 2.4 Generic Idempotent Operations (`src/sync-orchestrator.ts`)
- `enqueueOperation()` computes deterministic `idempotencyKey = generateIdempotencyKey(entityType, entityId, action, versionOrChecksum)` and deduplicates active entries.
- `runSyncCycle()` enforces strict honesty:
  - If `remoteAdapter` is configured **with** `pushOperation`: invokes it and marks `completed` only when `{ ok: true }`; otherwise backs off or moves to `dead_letter`.
  - If `remoteAdapter` is configured **without** `pushOperation`: leaves the op `pending` and appends an `operation_skipped` event rather than falsely marking it complete.
  - If no `remoteAdapter` is configured: runs in explicit `syncMode: "local-simulation"`.

### 2.5 Security Controls (`src/security.ts` + `server.js`)
- **RBAC:** 5 roles (`admin`, `supervisor`, `technician`, `billing`, `viewer`) across 20 fine-grained permissions.
- **Sessions:** `SessionManager` signs tokens with HMAC-SHA256, compares signatures with `crypto.timingSafeEqual`, supports expiry + revocation + `pruneExpired()`.
- **Rate Limiter:** Sliding window (`120 req / 60s` per IP on `/api/*`). Automatically prunes expired buckets when `buckets.size > 1000` (and exposes `pruneExpired(referenceTime)`).
- **HTTP Headers (`server.js`):** `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `x-powered-by` disabled, **no `X-Frame-Options`** (compatible with embedded iframe preview).
- **Optional Auth:** When `RUGGEDSYNC_API_KEY` is set, protected `/api/sync/*` and `/api/reliability/*` endpoints verify `Authorization: Bearer <token>` using `crypto.timingSafeEqual`.

---

## 3. HTTP API Reference (`server.js`)

| Method | Path | Auth | Validation & Behavior | Status Codes |
|---|---|---|---|---|
| `GET` | `/api/health` | Public | Server liveness, engine (`typescript-dist`/`pure-js`), encryption/API-key/FSM/AI boolean flags (never secret values), health score | `200`, `500` |
| `GET` | `/api/ai/status` | Public | AI configuration flag & offline fallback availability (no key exposure) | `200` |
| `GET` | `/api/sync/status` | Optional Bearer | Full `serverSync.getHealth()` snapshot | `200`, `401`, `403`, `500` |
| `GET` | `/api/sync/search` | Optional Bearer | Paginated offline search (`q`, `status`, `jobId`, `page`, `pageSize`) | `200`, `400`, `401`, `403` |
| `POST` | `/api/sync/media` | Optional Bearer | Validates `jobId`, safe URI (`validateSafeUri`), MIME allowlist (`validateMimeType`), `sizeBytes` (0–250 MB) | `201`, `400`, `401`, `403` |
| `POST` | `/api/sync/notes` | Optional Bearer | Validates string `jobId`, `title`, `content` | `201`, `400`, `401`, `403` |
| `POST` | `/api/sync/invoices` | Optional Bearer | Validates `jobId`, `type` (`invoice`/`estimate`), `customerName`; caps `lineItems` at 200; returns exact `totals` | `201`, `400`, `401`, `403` |
| `POST` | `/api/sync/invoices/pdf` | Optional Bearer | Validates `type`, max 200 `lineItems`, runs `validateDraft(invoice)`, streams binary `%PDF-1.4` attachment | `200`, `400`, `401`, `403`, `501` |
| `POST` | `/api/reliability/recover` | Optional Bearer | Executes `runSafeRecovery({ includeDeadLetter })` | `200`, `401`, `403`, `500` |

---

## 4. Environment Variables (`.env.example`)

| Variable | Required | Default | Effect |
|---|---|---|---|
| `PORT` | No | `3000` | HTTP server port |
| `RUGGEDSYNC_API_KEY` | No | unset | Enables Bearer auth on `/api/sync/*` & `/api/reliability/*` |
| `RUGGEDSYNC_ENCRYPTION_KEY` | No | unset | When >= 16 chars, wraps server `MemoryStorageAdapter` with AES-256-GCM `EncryptedStorageAdapter` |
| `GEMINI_API_KEY` | No | unset | Detected for `/api/ai/status` reporting; core offline engine operates independently |
| `FSM_API_BASE_URL` | No | unset | Flagged in `/api/health`; requires custom `RemoteSyncAdapter` wiring for live upstream sync |

---

## 5. Verification & Build Commands

```bash
npm run build                    # Compile TypeScript -> dist/
npm run lint                     # Strict type-check (tsc --noEmit)
npm test                         # Run 31 Vitest unit + HTTP API integration tests
npm run test:js                  # Run 10 Node built-in tests on src-js/
npm run verify                   # Run build + Vitest + Node tests
node scripts/benchmark.cjs       # Run reproducible 1,500-record local benchmark
node scripts/benchmark.cjs --write  # Save JSON snapshot to docs/benchmark-results.json
npm run start                    # Launch Express 5 server on http://0.0.0.0:3000
```
