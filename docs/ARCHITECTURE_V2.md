# RUGGEDSYNC FIELD LAYER — v2.0.0 Architecture & Migration Guide

## System Architecture

```text
┌───────────────────────────────────────────────────────────────────┐
│                Existing FSM Mobile / Web App                      │
│              (ServiceTitan / Jobber / Custom FSM)                 │
└───────────────────────────────┬───────────────────────────────────┘
                                │ thin adapter / hooks
┌───────────────────────────────▼───────────────────────────────────┐
│                    RUGGEDSYNC FIELD LAYER v2.0                    │
│                                                                   │
│  ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────┐ │
│  │ Media Queue  │ │ Note Engine  │ │Invoice Engine│ │Job Engine│ │
│  │ dedup/retry  │ │ 3-way merge  │ │ cents/PDF    │ │ dossier  │ │
│  │ multipart    │ │ vector clock │ │ multi-tax    │ │ checklist│ │
│  │ dead-letter  │ │ soft delete  │ │ payments*    │ │ timeline │ │
│  └──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └────┬─────┘ │
│         └────────────────┼────────────────┴──────────────┘       │
│                  Sync Orchestrator (Idempotent)                   │
│       Connectivity Probe · Priority Ops · Progress Events         │
│                                                                   │
│  ┌────────────────┐ ┌────────────────┐ ┌───────────────────────┐ │
│  │Reliability Eng.│ │ Search & Export│ │ Security & Audit      │ │
│  │ health 0-100   │ │ offline index  │ │ RBAC / Sessions / RL  │ │
│  │ safe recovery  │ │ CSV safe export│ │ PII Redaction         │ │
│  └────────────────┘ └────────────────┘ └───────────────────────┘ │
│  ┌──────────────────────────────────────────────────────────────┐ │
│  │ Optional AI Intelligence (privacy-redacted, never required)  │ │
│  └──────────────────────────────────────────────────────────────┘ │
│                                                                   │
│                        Storage Adapters                           │
│   MemoryStorage · LocalStorage · IndexedDB · Encrypted (AES-GCM) │
└───────────────────────────────┬───────────────────────────────────┘
                                │ optional RemoteSyncAdapter / CDN
┌───────────────────────────────▼───────────────────────────────────┐
│           Express 5 Reference Sync API (`server.js`)              │
│   /api/health · /api/sync/* · /api/reliability/* · /api/ai/status │
└───────────────────────────────────────────────────────────────────┘
* Local ledger tracking only; no external payment processor wired.
```

## Migration Guide (v1.0.0 → v2.0.0)

1. **Backward compatibility**: All v1 constructor signatures (`new RuggedSync(config, storage, uploadFn)`), `MediaQueue`, `NoteEngine`, `InvoiceEngine`, and `MemoryStorageAdapter` APIs remain supported.
2. **Sync mode awareness**: `syncAll()` now returns `syncMode: "local-simulation" | "remote"`. Wire `options.remoteAdapter` for authoritative server-backed sync.
3. **Media confirmation**: Custom `uploadFn` implementations must return both `success: true` and a non-empty `remoteUrl` (and optional matching `serverChecksum`) before an item transitions to `"uploaded"`.
4. **Invoice totals**: `calculateTotals()` remains backward compatible (`subtotal`, `tax`, `total`) while adding `currency`, `discountTotal`, `taxableSubtotal`, `paidTotal`, `balanceDue`, `taxBreakdown`, and exact `cents` integers.
5. **Vitest config**: `vitest.config.ts` scopes `npm test` to `tests/**/*.test.ts`; run pure JS Node tests via `npm run test:js`.
6. **Optional encryption**: Wrap any `StorageAdapter` in `new EncryptedStorageAdapter(inner, process.env.RUGGEDSYNC_ENCRYPTION_KEY)` for AES-256-GCM protection of note bodies and customer contact fields.

## Security Posture

- Zero hardcoded API keys, tokens, or encryption secrets.
- `SessionManager` keeps HMAC-signed expiring sessions strictly in memory.
- `RateLimiter` enforces sliding-window limits on `/api/*`.
- `validateSafeUri()` blocks `javascript:` / `vbscript:` / null-byte URIs.
- `validateMimeType()` restricts media uploads to an explicit allowlist.
- `escapeCsvCell()` neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`).
- `redactSensitiveText()` strips emails, phone numbers, Bearer tokens, and API key prefixes before logging or AI calls.
- Dashboard DOM updates use safe `textContent` / element creation (no `innerHTML` injection).
- `server.js` sets `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, disables `x-powered-by`, enforces `2mb` JSON body limit, and omits `X-Frame-Options` for iframe preview compatibility.
