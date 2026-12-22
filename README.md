# 🚀 RUGGEDSYNC FIELD LAYER v2.0.0

**Cloud Dynasty Architecture · Beyond Boundaries. Beyond Time.**  
*Built on Vision. United by Purpose. Defined by Infinity.*

---

## 📌 What is this project?

**RUGGEDSYNC FIELD LAYER** is an offline-to-online reliability sidecar for Field Service Management (FSM) applications. It helps developers and field-operations teams capture media, collaborate on versioned technician notes, and build exact-precision invoice and estimate drafts without losing work during unstable connectivity, app restarts, or concurrent edits.

---

## 🎯 Problem Statement

Many users and developers working on field-service tools face challenges such as:

- **Lost Photos & Interrupted Uploads:** Cellular drops inside basements, industrial plants, or rural sites abort large media uploads or create duplicates on retry.
- **Silent Note Overwrites:** Concurrent edits by field technicians and office supervisors silently clobber critical inspection notes.
- **Retyped Invoices & Rounding Errors:** Offline draft loss forces re-entry, while floating-point math causes penny drift across multi-tax and discount rules.
- **False Sync Statuses:** Apps prematurely report "uploaded" or "synced" before receiving real server confirmation or checksum verification.
- **No Safe Crash Recovery:** Tasks stuck mid-flight after browser or app crashes remain permanently wedged without diagnostics or dead-letter quarantine.

---

## ✨ Features

- **Single-Flight Media Queue:** Priority-based draining, network-aware concurrency, self-verifying **O(1)** SHA-256 deduplication and byte-quota index, multipart/resumable progress hooks, exponential backoff with jitter, dead-letter quarantine, and stuck-upload crash recovery.
- **Conflict-Proof Field Notes:** Vector-clock causality detection, line-level `threeWayMerge(base, local, remote)`, full version history, rollback, soft delete, attachments, and non-destructive conflict preservation.
- **Never-Retype Invoice & Estimate Engine:** Exact integer-cent arithmetic (`toCents` / `fromCents`), discounts, multi-tax rules, currency support, templates, estimate-to-invoice conversion, local payment ledger (`externalVerified: false`), SHA-256 integrity seal, export/import tamper detection, and zero-dependency binary `%PDF-1.4` generation.
- **Optional FSM Sidecar (`JobEngine`):** Job records, required completion checklists, activity timelines, and unified job dossiers.
- **Self-Healing Reliability Engine:** Deterministic `0–100` health scoring, issue classification, actionable recovery recommendations, and safe non-destructive recovery.
- **Offline Search & Safe Exports:** Tokenized multi-entity search across media, notes, invoices, and jobs with pagination plus JSON and formula-safe CSV export.
- **Security & RBAC Layer:** 5-role permission matrix (`admin`, `supervisor`, `technician`, `billing`, `viewer`), HMAC-SHA256 expiring sessions, auto-pruning sliding-window `RateLimiter`, AES-256-GCM Node `EncryptedStorageAdapter`, and PII-redacted audit logging.
- **Optional AI Adapter:** Privacy-redacted note summarization and error explanation interface (`local-heuristic` fallback; zero runtime dependency on external AI APIs).
- **Cloud Dynasty Dashboard (`/demo/`):** Responsive 7-tab operations workspace plus **Dynasty System** brand architecture view (Celestial Sovereignty palette, 5-font typography stack, original animated SVG emblem, Light Realm contrast section, celestial scroll progress indicator, and `prefers-reduced-motion` accessibility).
- **Dual Implementations:** Full TypeScript platform (`src/` → `dist/`) and aligned pure-JS core (`src-js/`).

---

## 🛠️ Tech Stack

- **Languages:** TypeScript `5.6.3`, JavaScript (Node.js `22+`), HTML5, CSS3
- **Server / API:** Express `5.3.0` (`server.js` with CSP, security headers, rate limiting, and optional Bearer API key auth)
- **Utilities:** Node `crypto` (SHA-256, HMAC-SHA256, AES-256-GCM, `timingSafeEqual`), `uuid` `^11.0.3`
- **Testing & QA:** Vitest `2.1.9` (core + in-process HTTP API tests), Node built-in `node --test` (`tests-js/`)
- **Storage Adapters:** `MemoryStorageAdapter`, `LocalStorageAdapter`, `IndexedDBStorageAdapter`, `EncryptedStorageAdapter` (`SCHEMA_VERSION = 2`)
- **Typography & Brand System:** Cormorant Garamond, Instrument Serif, Manrope, Space Grotesk, IBM Plex Mono

---

## 📥 Installation

### Requirements
- **Node.js** `>= 20` (verified on `v22.24.0`)
- **npm** (included with Node.js)

### Setup
```bash
git clone https://github.com/Vedrathod21/ruggedsync.git
cd ruggedsync
npm install
cp .env.example .env   # Optional: configure PORT, RUGGEDSYNC_API_KEY, RUGGEDSYNC_ENCRYPTION_KEY
npm run build
```

---

## 🚀 How to Use

### Start the Dashboard & Reference API Server
```bash
npm start
# Opens at http://localhost:3000
```

### Run Verification, Tests, Benchmarks & Simulations
```bash
npm run lint                            # Strict TypeScript type-check (tsc --noEmit)
npm test                                # Run 32 Vitest unit + HTTP API integration tests
npm run test:js                         # Run 10 Node built-in tests on src-js/
npm run verify                          # Build + Vitest + Node JS tests (42/42 passing)
node scripts/benchmark.cjs --write      # Reproducible 1,500-record benchmark
node scripts/simulate_scenarios.cjs     # 6-scenario Simulation Lab (Normal..Future)
```

### Programmatic TypeScript / Node.js Example
```ts
import { RuggedSync, MemoryStorageAdapter } from "@clouddynasty/ruggedsync-field-layer";

const rs = new RuggedSync(
  { deviceId: "field-tablet-01", techId: "tech_01", maxRetries: 5 },
  new MemoryStorageAdapter()
);

rs.setConnection("offline");
await rs.media.enqueue("JOB-101", "local://panel.jpg", "image/jpeg", 250_000);
const note = await rs.notes.createNote("JOB-101", "Inspection", "Pressure nominal at 142 PSI");
const draft = await rs.invoices.createDraft("JOB-101", "invoice", "Acme Industrial", [
  { description: "Service Call", quantity: 1, unitPrice: 125.0, taxRate: 0.08 },
]);

rs.setConnection("online");
await rs.syncAll(); // Explicit local-simulation unless remoteAdapter is provided
```

---

## 🏗️ Project Architecture

The project follows a modular layered architecture:

- **Input Layer:** Browser dashboard (`demo/`), REST API (`server.js` — `/api/sync/*`, `/api/reliability/recover`, `/api/health`, `/api/ai/status`), local file inputs (Web Crypto SHA-256 + Canvas compression), and SDK method calls (`src/index.ts`, `src-js/index.js`).
- **Processing Layer:** Security & validation middleware (CSP, `RateLimiter`, optional timing-safe Bearer auth, MIME/URI allowlists), `MediaQueue` O(1) indexing and single-flight worker pool, `NoteEngine` vector-clock comparison and `threeWayMerge`, and `InvoiceEngine` minor-unit cent calculator.
- **Logic Layer:** `SyncOrchestrator` (`verifyConnectivity`, idempotent `enqueueOperation`, `RemoteSyncAdapter.pushOperation` guard, startup recovery), `JobEngine` checklist enforcement, `ReliabilityEngine` deterministic `0–100` health scoring, `SearchEngine` tokenized ranking, and optional `AIIntelligenceLayer` with PII redaction.
- **Output Layer:** Pluggable `StorageAdapter` (`SCHEMA_VERSION = 2`), binary `%PDF-1.4` invoice streams, formula-safe CSV/JSON exports, redacted audit logs, live dashboard UI, and verified documentation deliverables (`docs/`).

---

## 💡 Why use this project?

- **Zero Silent Data Loss:** Strict upload confirmation invariants, preserved conflicting note versions, and tamper-checked invoice drafts.
- **Measurably Fast:** Verified O(1) `MediaQueue` index delivers **2.95× faster** 500-item online enqueue (`2,158.5 ms → 731.3 ms`) and enqueues **2,000 offline media items in 48.73 ms**.
- **Honest External Boundaries:** Clearly distinguishes verified local behavior from simulated external adapters (`syncMode: "local-simulation"`, `externalVerified: false`). See [`docs/EXTERNAL_DEPENDENCIES_ROADMAP.md`](docs/EXTERNAL_DEPENDENCIES_ROADMAP.md) for production integrations.
- **Enterprise-Ready Structure:** Modular TypeScript core, strict types, 42/42 automated tests, 6/6 passing failure/stress scenarios, and zero unnecessary runtime bloat.

---

## ❓ Frequently Asked Questions (FAQ)

**What is this project?**  
RuggedSync Field Layer is an offline-first reliability middleware for field-service apps covering durable media queueing, conflict-proof notes, exact-cent invoices/estimates, job dossiers, and self-healing diagnostics.

**Is this project free?**  
Yes. It is released under the **MIT License** — free to use, modify, and integrate in personal or commercial projects.

**How can I install it?**  
Clone the repository, run `npm install`, `npm run build`, and `npm start`. See the full guide in [`FAQ.md`](FAQ.md).

**Can developers contribute?**  
Yes! Read [`CONTRIBUTING.md`](CONTRIBUTING.md) and open a Pull Request or Issue.

**Is it suitable for beginners?**  
Yes. The codebase has clear modular TypeScript files, a pure-JS core (`src-js/`), an interactive browser dashboard, and documented test scripts.

More answers are available in [`FAQ.md`](FAQ.md).

---

## 🤝 Contributing

Contributions, bug reports, documentation improvements, and new storage/remote adapters are welcome! Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) before submitting a Pull Request.

---

## 🐛 Issues and Feedback

Found a bug or want to suggest an enhancement? Use our GitHub Issue Template at [`.github/ISSUE_TEMPLATE/bug_report.md`](.github/ISSUE_TEMPLATE/bug_report.md) with reproduction steps, environment details, and redacted logs.

---

## 📄 License

Distributed under the **MIT License**. Built by **Cloud Dynasty × Rathod Ved Manishkumar**.

---

## ⭐ Support

If RuggedSync Field Layer helps your project or inspires your offline-first architecture:

- Star the repository on GitHub: [github.com/Vedrathod21/ruggedsync](https://github.com/Vedrathod21/ruggedsync)
- Connect with the author: [`AUTHOR/ABOUT.md`](AUTHOR/ABOUT.md)
- Review future external integration plans: [`docs/EXTERNAL_DEPENDENCIES_ROADMAP.md`](docs/EXTERNAL_DEPENDENCIES_ROADMAP.md)

---

### Relevant Keywords / Topics

`offline-first` · `field-service-management` · `fsm` · `sync-engine` · `vector-clocks` · `three-way-merge` · `media-queue` · `resumable-uploads` · `conflict-resolution` · `invoice-engine` · `pdf-generation` · `typescript` · `nodejs` · `express5` · `reliability-engineering` · `self-healing` · `rbac` · `cloud-dynasty` · `ruggedsync` · `open-source`
