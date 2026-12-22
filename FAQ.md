# Frequently Asked Questions (FAQ)

---

## General Questions

### What is RUGGEDSYNC FIELD LAYER?
**RUGGEDSYNC FIELD LAYER** is an offline-to-online reliability sidecar built under **Cloud Dynasty Architecture** for Field Service Management (FSM) applications. It protects media captures, versioned field notes, and invoice/estimate drafts across unstable networks, crashes, and concurrent edits.

### Why was this project created?
Field technicians routinely work in low-signal environments (basements, cold-storage sites, rural plants, rooftops) where conventional cloud-first web forms lose uploads, overwrite notes, or force retyping of invoices. RuggedSync was created to provide zero silent data loss, deterministic conflict resolution, exact financial arithmetic, and safe self-recovery as a modular drop-in layer.

### Who can use this project?
- **Field-service software developers** integrating offline-first resilience into existing FSM apps.
- **Independent builders & students** learning vector clocks, three-way merging, idempotent sync queues, and Express 5 security hardening.
- **Operations & QA teams** evaluating reliability scoring, dead-letter recovery, and scenario simulation.

---

## Installation Questions

### How do I install this project?
```bash
git clone https://github.com/Vedrathod21/ruggedsync.git
cd ruggedsync
npm install
npm run build
npm start
```
Then open `http://localhost:3000` in your browser to launch the Cloud Dynasty Operations Dashboard.

### What are the requirements?
- **Node.js** `>= 20` (tested and verified on `v22.24.0`)
- **npm** (bundled with Node.js)
- Optional environment variables in `.env` (copied from `.env.example`): `PORT`, `RUGGEDSYNC_API_KEY`, `RUGGEDSYNC_ENCRYPTION_KEY`, `GEMINI_API_KEY`, `FSM_API_BASE_URL`
- Optional **Python 3** (stdlib only) if regenerating the `.docx` and `.pdf` deliverable reports via `scripts/build_reports.py` or `scripts/build_infinity_report.py`

---

## Technical Questions

### Which technologies are used?
- **Core Engine:** TypeScript `5.6.3` (`src/` → `dist/`) and aligned pure-JavaScript core (`src-js/`)
- **Backend Server:** Express `5.3.0` (`server.js`) with CSP, security headers, sliding-window rate limiting, and optional timing-safe Bearer authentication
- **Security & Integrity:** Node `crypto` (SHA-256 checksums, HMAC-SHA256 sessions, AES-256-GCM at-rest storage wrapper), CSV formula neutralization, PII redaction
- **Frontend Dashboard:** Vanilla HTML5, CSS3 (Cloud Dynasty design tokens & 5-font typography), and safe DOM-builder JavaScript persisted to `localStorage`
- **Testing & QA:** Vitest `2.1.9` (`32` unit + HTTP API integration tests) and Node `node --test` (`10` pure-JS tests)

### Can I modify the source code?
Yes. The project is licensed under the **MIT License**. You are free to inspect, modify, extend, and adapt any module—including plugging in custom `StorageAdapter`, `RemoteSyncAdapter`, `UploadFn`/`MultipartUploadFn`, or `AIProvider` implementations.

### Does it support APIs?
Yes. `server.js` exposes validated, rate-limited JSON and PDF endpoints:
- `GET /api/health` — liveness, engine mode, configuration flags (never secret values), health score
- `GET /api/ai/status` — optional AI configuration status and offline fallback flag
- `GET /api/sync/status` — full orchestrator health snapshot
- `GET /api/sync/search` — paginated offline/server search with filters
- `POST /api/sync/media` — validated media queueing (`validateSafeUri`, MIME allowlist, size limit)
- `POST /api/sync/notes` — note creation
- `POST /api/sync/invoices` — draft creation with exact integer-cent totals
- `POST /api/sync/invoices/pdf` — validated draft-to-binary `%PDF-1.4` download
- `POST /api/reliability/recover` — safe non-destructive stuck/dead-letter recovery

*Note:* Server-side storage is currently ephemeral in-memory (`MemoryStorageAdapter`), and remote FSM sync / CDN upload / payment gateways are documented as future external integrations in [`docs/EXTERNAL_DEPENDENCIES_ROADMAP.md`](docs/EXTERNAL_DEPENDENCIES_ROADMAP.md).

---

## Contribution Questions

### How can I contribute?
1. Read [`CONTRIBUTING.md`](CONTRIBUTING.md).
2. Fork the repo and create a feature or fix branch.
3. Make clean, well-typed changes and preserve backward compatibility.
4. Run `npm run lint && npm run verify` to confirm all builds and tests pass (`42/42`).
5. Open a Pull Request describing the change and test results.

### How can I report bugs?
Open an issue on GitHub using [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md). Include clear reproduction steps, OS/Node version, expected vs. actual behavior, and redacted logs (never paste real API keys, tokens, or customer emails).

---

## Support

- **GitHub Repository & Issues:** [github.com/Vedrathod21/ruggedsync](https://github.com/Vedrathod21/ruggedsync)
- **Author Profile:** [`AUTHOR/ABOUT.md`](AUTHOR/ABOUT.md)
- **Email:** vedrathod2003@gmail.com
- **Architecture & Roadmap:** [`docs/ARCHITECTURE_V2.md`](docs/ARCHITECTURE_V2.md) · [`docs/EXTERNAL_DEPENDENCIES_ROADMAP.md`](docs/EXTERNAL_DEPENDENCIES_ROADMAP.md)
