# Document 4 — Project Management Report
## RUGGEDSYNC FIELD LAYER v2.0.0 · Milestones, Prioritization, Risk & Improvement Registers

---

## 1. Milestone & Delivery Summary

| Phase | Milestone | Owner Team (Logical) | Status | Verification Evidence |
|---|---|---|---|---|
| M1 | Import Migration (`Vedrathod21/ruggedsync` → npm/Node 22/Express 5) | DevOps & Backend | **VERIFIED** | `bun.lock` removed, server live on `:3000` |
| M2 | Fix Pre-Existing Media Queue Race & Split Test Runners | Distributed Systems & QA | **VERIFIED** | `vitest.config.ts` + single-flight lock (`41/41` passing) |
| M3 | RuggedSync v2.0.0 Engine Expansion (13 TS modules + 7 JS core modules) | Architecture & Core Eng | **VERIFIED** | `tsc` + `tsc --noEmit` exit 0 |
| M4 | Hardened Express 5 API + 7-View Cloud Dynasty Dashboard | Full-Stack & UI/UX | **VERIFIED** | Live curl + 7 API tests passing |
| M5 | Level A/B/C Audit Fixes (`pushOperation`, PDF `validateDraft`, `RateLimiter.pruneExpired`, single-scan enqueue) | Security & Performance | **VERIFIED** | 35.2% faster 500-item enqueue + 2 new audit tests |
| M6 | Reproducible Benchmark & Formal 5-Document + PDF/DOCX Deliverables | QA & Documentation | **VERIFIED** | `docs/benchmark-results.json`, `docs/01..05*.md`, `.docx`, `.pdf` |

---

## 2. Prioritization Matrix (P0–P3)

| Priority | Item | Effort | Impact | Status |
|---|---|---|---|---|
| **P0** | Race-free single-flight `MediaQueue`, backoff+jitter, `dead_letter` | Medium | Critical | **DONE** |
| **P0** | Exact integer-cent invoice math, checksums, PDF 1.4 export | Medium | Critical | **DONE** |
| **P0** | Honest `pushOperation` semantics & `POST /api/sync/invoices/pdf` validation | Small | High | **DONE** |
| **P0** | `RateLimiter` memory pruning & Express 5 security headers | Small | High | **DONE** |
| **P1** | O(1) checksum/quota index inside `MediaQueue` / `StorageAdapter` (fix remaining O(n²) clone scan) | Small | High | **PENDING** |
| **P1** | Persistent server-side database (`PostgreSQL/Cloud SQL` or `Firestore`) | Medium | Critical | **PENDING** |
| **P1** | Browser-safe Web Crypto core bundle so `/demo/` consumes `src/` directly | Medium | High | **PENDING** |
| **P2** | Real `RemoteSyncAdapter` (FSM backend) + real object-storage multipart uploader | Large | High | **PENDING** |
| **P2** | Pure-JS parity in `src-js/` for `security`, `reliability`, `job-engine`, `search-engine`, `invoice-pdf` (or deprecate `src-js/` in favor of `dist/`) | Medium | Medium | **PENDING** |
| **P2** | Wire server-side `/api/ai/summarize` and `/api/ai/explain` via `@google/genai` with PII redaction | Small | Medium | **PENDING** |
| **P3** | Live PSP payment verification (Stripe/ACH webhooks), multi-tenant org isolation, OpenTelemetry tracing | Large | Medium | **PENDING** |

---

## 3. Risk Register

| Risk ID | Risk Description | Likelihood | Severity | Mitigation Applied / Planned | Status |
|---|---|---|---|---|---|
| R-01 | Data loss on server restart due to `MemoryStorageAdapter` | High (if prod) | Critical | Disclosed explicitly as `"storageMode": "in-memory-ephemeral"` in `/api/health`; implement DB adapter in P1 | Open (Known Limit) |
| R-02 | False-positive sync completion for generic `SyncOperation` | Medium | High | **Fixed:** `runSyncCycle` skips ops when `remoteAdapter` lacks `pushOperation` | Mitigated |
| R-03 | Invalid PDF payload causing runtime throw / malformed totals | Medium | Medium | **Fixed:** `POST /api/sync/invoices/pdf` checks `type`, 200-item limit, and `validateDraft()` | Mitigated |
| R-04 | Unbounded IP bucket growth inside `RateLimiter` | Medium | Medium | **Fixed:** `pruneExpired()` runs automatically when `buckets.size > 1000` | Mitigated |
| R-05 | O(n²) enqueue slowdown above 2,000+ queued media items | Medium | Medium | **Partially Mitigated:** 2 scans reduced to 1 (-35.2% latency); P1 adds O(1) index | Open (P1) |
| R-06 | Drift between `/demo/app.js` mirror and `src/` core | Medium | Medium | Documented transparently; P1 extracts Web Crypto core bundle | Open (P1) |
| R-07 | Floating-point currency rounding bugs | High (pre-v2) | High | **Fixed:** Integer minor units (`toCents` / `fromCents`) | Mitigated |
| R-08 | CSV formula injection during export | Medium | Medium | **Fixed:** `escapeCsvCell` prefixes dangerous leading characters | Mitigated |
| R-09 | `src-js/` lacking newer v2 helper modules | Low (server uses `dist/`) | Low | `server.js` prefers `dist/index.js`; document scope boundary clearly | Open (P2) |
| R-10 | Vitest CJS Vite Node API deprecation warning | Low | Low | Non-blocking warning in Vite 5 / Vitest 2.1.9; upgrade Vitest or switch config to ESM in maintenance | Open (Low) |

---

## 4. Meta-Intelligence Improvement Register

1. **Catching Real Bottlenecks via Execution, Not Assumption:** Writing and executing `scripts/benchmark.cjs` immediately revealed two real defects that static review missed: (a) a stub contract mismatch (`success: true` / `contentHash`) and (b) duplicate `getAllMedia()` scans costing ~760 ms on 500 enqueues.
2. **Preventing Silent Optimistic Lies:** Auditing `sync-orchestrator.ts` caught `op.status = "completed"` executing unconditionally for generic operations even when a `RemoteSyncAdapter` was attached without a handler. Future sync adapters should declare explicit capability flags.
3. **In-Process Server Exportability:** Refactoring `server.js` with `if (require.main === module)` made real HTTP integration tests (`tests/api.test.ts`) fast (`128 ms`), deterministic, and collision-free on ephemeral port `0`.
4. **Zero-Dependency Artifact Generation:** Building real `.pdf` and `.docx` reports using Node/Python stdlib avoids bloating `node_modules` with fragile transitive dependencies while delivering genuine openable documents.
5. **Single Source of Truth Recommendation:** Maintaining `src/` + `dist/` + `src-js/` + browser mirror `/demo/app.js` introduces triple-maintenance cost. Moving to a single bundler-built TypeScript core (Web Crypto + pluggable crypto adapter) will reduce defect surface area dramatically.

---

## 5. Next-Phase Execution Roadmap

### Sprint 1 (P1 — Storage & Scale)
- Implement `PostgresStorageAdapter` or `FirestoreStorageAdapter` conforming to `StorageAdapter` (`SCHEMA_VERSION = 2`).
- Add O(1) checksum/usedBytes index in `MediaQueue` to bring 500-item enqueue under `50 ms` and handle 10,000+ queued items smoothly.
- Extract `src/crypto-adapter.ts` (Web Crypto / Node Crypto) for browser-native ESM builds.

### Sprint 2 (P2 — Real Connectivity & AI)
- Implement production `HttpRemoteSyncAdapter` (with `pushNote`, `pushInvoice`, `pushOperation`, `ping`) against `FSM_API_BASE_URL` with mutual TLS / Bearer auth.
- Wire presigned multipart object storage uploader (`multipartUploadFn`) with server-side SHA-256 verification.
- Add optional server-side `/api/ai/summarize` and `/api/ai/explain` proxy endpoints using `@google/genai` with PII scrubbing already provided by `redactSensitiveText`.

### Sprint 3 (P3 — Enterprise Governance)
- Add multi-tenant workspace isolation, RBAC enforcement enabled by default in server mode, and persistent audit logs.
- Integrate verified PSP webhooks for invoice payments (`externalVerified: true`).
- Add OpenTelemetry metrics/tracing for queue depth, conflict frequency, retry distribution, and p95 sync latency.
