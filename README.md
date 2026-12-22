# RUGGEDSYNC FIELD LAYER

**Cloud Dynasty Architecture**  
*Beyond Boundaries. Beyond Time.*

Offline-to-Online Reliability Layer for Field Service Management (FSM) apps.

Sits **alongside** existing FSM mobile/web applications as a durable sidecar so technicians stop losing media, notes, and invoice drafts when connectivity is intermittent.

---

## What it solves

| Pain | RUGGEDSYNC capability |
|------|------------------------|
| Photos / videos not saving offline | **Media Queue** — durable enqueue, retry, checksum, concurrent upload |
| Notes overwritten or lost on conflict | **Conflict-Proof Notes** — vector-clock versioning, concurrent detection, explicit resolve |
| Retyping invoices / estimates after crash or offline | **Never-Retype Drafts** — auto-persist, version + checksum, recover across restarts |

---

## Quick start

```bash
# Run verified test suite (Node 18+)
node --test tests-js/ruggedsync.test.js

# Open interactive demo
# (open demo/index.html in any modern browser)
```

### Library usage (Node / bundler)

```js
const { RuggedSync } = require("./src-js");

const rs = new RuggedSync({
  deviceId: "tablet-field-07",
  techId: "tech_4421",
  maxRetries: 5,
  mediaConcurrency: 2,
});

rs.setConnection("offline");

// Media
await rs.media.enqueue("JOB-8842", "file:///photo.jpg", "image/jpeg", 245000);

// Notes
const note = await rs.notes.createNote("JOB-8842", "Inspection", "Compressor noisy…");
await rs.notes.updateNote(note.id, "Filter replaced. Airflow OK.");

// Invoice draft — never retype
const inv = await rs.invoices.createDraft("JOB-8842", "invoice", "Acme Corp", [
  { description: "Labor 2h", quantity: 2, unitPrice: 95 },
]);
await rs.invoices.addLineItem(inv.id, "Filter kit", 1, 42.5, 0.08);

rs.setConnection("online");
await rs.syncAll();
console.log(await rs.getHealth());
```

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                 Existing FSM App                     │
│          (ServiceTitan / Jobber / custom)            │
└───────────────────────┬─────────────────────────────┘
                        │ thin adapter / hooks
┌───────────────────────▼─────────────────────────────┐
│              RUGGEDSYNC FIELD LAYER                  │
│  ┌─────────────┐ ┌─────────────┐ ┌────────────────┐ │
│  │ Media Queue │ │ Note Engine │ │ Invoice Engine │ │
│  │ (retry+chk) │ │ (vec clock) │ │ (draft+chk)    │ │
│  └──────┬──────┘ └──────┬──────┘ └───────┬────────┘ │
│         └───────────────┼────────────────┘          │
│                   Sync Orchestrator                  │
│              (online/offline + health)               │
│                         │                            │
│                   Storage Adapter                    │
│            (Memory / IndexedDB / SQLite)             │
└─────────────────────────────────────────────────────┘
```

---

## Branding — Cloud Dynasty

- **Palette**: Infinite Black `#030509`, Midnight Navy `#080F1D`, Dynasty Gold `#C8A96B`, Cloud Silver `#D9E0E8`
- **Typography**: Cormorant Garamond (headings), Manrope (body), IBM Plex Mono (labels)
- **Tagline**: Beyond Boundaries. Beyond Time.

---

## Verification status

```
✔ Media Queue          — enqueue offline, upload online, retry failed
✔ Conflict-Proof Notes — vector clocks, concurrent detection, resolve
✔ Never-Retype Invoices— draft persist, checksum, restart recovery
✔ Orchestrator         — health, offline queue → online drain
✔ Vector Clock Utils   — compare + merge
───────────────────────────────────────
10/10 tests passed
```

---

## Project layout

```
ruggedsync/
├── src-js/               # Pure JS library (no build step)
│   ├── index.js
│   ├── sync-orchestrator.js
│   ├── media-queue.js
│   ├── note-engine.js
│   ├── invoice-engine.js
│   ├── storage.js
│   └── utils.js
├── src/                  # TypeScript sources (reference)
├── tests-js/             # Node test runner suite
├── demo/                 # Browser interactive demo
│   └── index.html
├── docs/                 # Deliverable documentation
└── README.md
```

---

## Integration notes

1. Replace `MemoryStorageAdapter` with IndexedDB (web) or SQLite / WatermelonDB / Realm (React Native).
2. Wire `uploadFn` in `MediaQueue` to your real media CDN / FSM attachment API.
3. On note/invoice sync, call your backend; use `applyRemoteVersion` / `applyRemote` when receiving server state.
4. Detect connectivity via `navigator.onLine` + heartbeat, then `rs.setConnection(...)`.

---

**CLOUD DYNASTY · RUGGEDSYNC FIELD LAYER**  
Built on Vision. United by Purpose. Defined by Infinity.
