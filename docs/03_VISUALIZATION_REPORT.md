# Document 3 — Visualization Report
## RUGGEDSYNC FIELD LAYER v2.0.0 · Architecture, State, Sequence & Benchmark Visuals

All diagrams below are expressed in portable **Mermaid** syntax and derived directly from the verified v2.0.0 source code. Numeric charts reflect real measured data from `docs/benchmark-results.json`.

---

## 1. System Architecture Diagram

```mermaid
flowchart TB
  subgraph Client["Field Client / Browser Dashboard (/demo/)"]
    UI["7-View Cloud Dynasty Dashboard<br/>Overview · Media · Notes · Invoices · Jobs · Search · Reliability"]
    LS["localStorage Mirror<br/>ruggedsync_dashboard_v2"]
    UI <--> LS
  end

  subgraph Server["Express 5 Reference Server (server.js :3000)"]
    MW["Security Headers · RateLimiter (120/min, auto-prune)<br/>Optional Bearer Auth (timingSafeEqual)"]
    API["/api/health · /api/ai/status · /api/sync/* · /api/reliability/recover"]
    MW --> API
  end

  subgraph Core["RuggedSync v2.0.0 Engine (dist/index.js)"]
    Orch["SyncOrchestrator<br/>(Connectivity · Idempotent Ops · Progress)"]
    Media["MediaQueue<br/>(Single-flight · Quota · Dedup · Backoff)"]
    Notes["NoteEngine<br/>(Vector Clocks · Three-Way Merge)"]
    Inv["InvoiceEngine + invoice-pdf.ts<br/>(Exact Cents · SHA-256 · PDF 1.4)"]
    Jobs["JobEngine<br/>(Checklists · Dossiers)"]
    Rel["ReliabilityEngine<br/>(0–100 Health Score · Safe Recovery)"]
    Search["SearchEngine<br/>(Scoring · Pagination · CSV Safe)"]
    Sec["SecurityGuard<br/>(RBAC · Sessions · Audit Redaction)"]
    AI["AIIntelligenceLayer<br/>(Local Heuristic / AIProvider)"]

    Orch --> Media & Notes & Inv & Jobs & Rel & Search & Sec & AI
  end

  subgraph Storage["Pluggable StorageAdapter (SCHEMA_VERSION = 2)"]
    Mem["MemoryStorageAdapter"]
    Enc["EncryptedStorageAdapter (AES-256-GCM)"]
    Web["LocalStorage / IndexedDB Adapters"]
  end

  subgraph External["External Integration Boundaries (PENDING)"]
    CDN["Object Storage / CDN Uploader"]
    FSM["Remote FSM API (RemoteSyncAdapter)"]
    DB["Persistent DB (Postgres / Firestore)"]
    PSP["Payment Service Provider"]
  end

  UI -- "HTTP JSON / PDF Download" --> MW
  API --> Orch
  Core --> Storage
  Media -. "uploadFn / multipartUploadFn" .-> CDN
  Orch -. "pushNote / pushInvoice / pushOperation" .-> FSM
  Storage -. "Future Adapter" .-> DB
  Inv -. "Not Connected (local ledger only)" .-> PSP
```

---

## 2. Knowledge Graph — Core Reliability Entities

```mermaid
graph LR
  Job["JobRecord (FSM Sidecar)"] --> Checklist["Required Checklist Items"]
  Job --> Media["MediaItem"]
  Job --> Note["Note"]
  Job --> Invoice["InvoiceDraft / Estimate"]

  Media --> Hash["SHA-256 Content Hash"]
  Media --> Status["queued → uploading → uploaded / dead_letter"]
  Note --> VC["VectorClock"]
  VC --> Merge["threeWayMerge (clean / conflict markers)"]
  Invoice --> Cents["Exact Integer Cents Math"]
  Invoice --> Seal["SHA-256 Draft Checksum"]
  Invoice --> PDF["Binary %PDF-1.4"]
  Invoice --> Ledger["PaymentRecord (externalVerified: false)"]

  Op["SyncOperation (Idempotency Key)"] --> Adapter["RemoteSyncAdapter.pushOperation"]
  Health["ReliabilityEngine Health Score"] --> Media & Note & Invoice & Op
```

---

## 3. Media Queue State Machine

```mermaid
stateDiagram-v2
  [*] --> queued : enqueue() [MIME/URI/quota/dedup]
  queued --> uploading : processQueue() [single-flight]
  queued --> cancelled : cancel()
  uploading --> uploaded : success && checksum ok
  uploading --> failed : transient error / checksum mismatch
  uploading --> queued : recoverStuckUploads() [crash recovery]
  failed --> uploading : retry after exponential backoff + jitter
  failed --> dead_letter : attempts >= maxRetries
  dead_letter --> queued : runSafeRecovery({ includeDeadLetter: true })
  uploaded --> [*]
  cancelled --> [*]
```

---

## 4. Concurrent Note Conflict & Three-Way Merge Sequence

```mermaid
sequenceDiagram
  participant Tech as Field Device A
  participant Engine as NoteEngine
  participant Remote as Supervisor / Remote FSM

  Tech->>Engine: createNote("Panel check", base) [VC: {A:1}]
  Tech->>Engine: updateNote(localEdit) [VC: {A:2}]
  Remote->>Engine: applyRemoteVersion(remoteEdit) [VC: {B:1}]
  Engine->>Engine: vectorClockCompare({A:2}, {B:1}) == "concurrent"
  Engine-->>Tech: status = "conflict" (both versions preserved)
  Tech->>Engine: computeThreeWayMerge(noteId)
  Engine->>Engine: threeWayMerge(base, localEdit, remoteEdit)
  alt Disjoint lines
    Engine-->>Tech: clean = true (auto-merged content)
  else Overlapping lines
    Engine-->>Tech: clean = false (<<<<<<< LOCAL / REMOTE >>>>>>> markers)
  end
  Tech->>Engine: resolveConflict(chosenText)
  Engine->>Engine: mergeAllVectorClocks(all versions + conflicts)
  Engine-->>Tech: status = "resolved" [monotonic merged VC]
```

---

## 5. Generic Idempotent Operation Sync Flow (Post-Audit Hardening)

```mermaid
flowchart TD
  Start["Pending SyncOperation"] --> CheckAdapter{"remoteAdapter configured?"}
  CheckAdapter -- "No (local-simulation)" --> Sim["Execute local simulation<br/>mark completed"]
  CheckAdapter -- "Yes" --> HasHandler{"typeof pushOperation === 'function'?"}
  HasHandler -- "No" --> Skip["Leave status = 'pending'<br/>append 'operation_skipped' event<br/>(no silent fake completion)"]
  HasHandler -- "Yes" --> InFlight["Set status = 'in_flight', attempts++"]
  InFlight --> Call["await remoteAdapter.pushOperation(op, idempotencyKey)"]
  Call -- "res.ok === true" --> Done["status = 'completed'"]
  Call -- "res.ok === false / throw" --> Retry{"attempts >= maxRetries?"}
  Retry -- "No" --> Backoff["status = 'failed'<br/>nextRetryAt = now + backoff(jitter)"]
  Retry -- "Yes" --> DL["status = 'dead_letter'"]
```

---

## 6. Module Dependency & Layering Diagram

```mermaid
flowchart BT
  Types["src/types.ts"]
  Utils["src/utils.ts"]
  Pdf["src/invoice-pdf.ts"]
  Sec["src/security.ts"]
  Storage["src/storage.ts"]
  AI["src/ai-adapter.ts"]
  Media["src/media-queue.ts"]
  Notes["src/note-engine.ts"]
  Inv["src/invoice-engine.ts"]
  Jobs["src/job-engine.ts"]
  Rel["src/reliability.ts"]
  Search["src/search-engine.ts"]
  Orch["src/sync-orchestrator.ts"]
  Server["server.js (Express 5)"]

  Utils --> Types
  Pdf --> Types
  Sec --> Types & Utils
  Storage --> Types & Utils
  AI --> Types & Utils
  Media --> Storage & Utils & Types
  Notes --> Storage & Utils & Types
  Inv --> Storage & Utils & Pdf & Types
  Jobs --> Storage & Utils & Types
  Rel --> Storage & Media & Utils & Types
  Search --> Storage & Inv & Utils & Types
  Orch --> Media & Notes & Inv & Jobs & Rel & Search & Sec & AI & Storage & Utils
  Server --> Orch
```

---

## 7. Measured Benchmark Visual Summary (`docs/benchmark-results.json`)

**Host:** Node.js `v22.24.0`, `linux/x64`, 4 CPUs, 4,096 MB RAM  
**Corpus:** 500 Media + 500 Notes + 500 Invoices (**1,500 records total**)

| Benchmark Workload | Before Single-Scan Opt | After Single-Scan Opt | Delta / Throughput |
|---|---|---|---|
| Enqueue 500 Media Items | `2,158.478 ms` | `1,398.206 ms` | **-35.2% latency** (eliminated duplicate `getAllMedia()` scan) |
| Drain 500 Media Items (stubbed `uploadFn`) | `3.670 ms` | `3.275 ms` | 500 uploaded, 0 failed, 0 dead-letter |
| Create 500 Notes | `18.759 ms` | `12.679 ms` | ~39,435 notes/sec in-memory |
| Create 500 Invoices (3 line items each) | `30.752 ms` | `24.026 ms` | ~20,811 invoices/sec in-memory |
| 50 Offline Search Queries (1,500 records) | `767.622 ms` (`15.35 ms/q`) | `816.765 ms` (`16.34 ms/q`) | Full-scan tokenized ranking |
| 10,000 Exact-Cent Invoice Calculations | `10.884 ms` | `13.242 ms` | ~755,173 calcs/sec |
| 1,000 Three-Way Merges (40-line notes) | `9.926 ms` | `10.042 ms` | ~99,582 merges/sec |
| 200 Binary PDF Generations (1,700 B each) | `4.832 ms` | `4.915 ms` | `0.025 ms` per PDF |
| RateLimiter 1,500 Distinct Keys + Prune | `35.248 ms` | `32.095 ms` | 1,500 / 1,500 expired keys reclaimed |
| Health Score Eval (1,500 entities) | `15.304 ms` | `16.560 ms` | Final Score: **100 / 100** |
| Heap Delta (start → end) | `+17.99 MB` | `+18.87 MB` | `4.74 MB → 23.61 MB` |

```text
Latency Comparison (ms, lower is better) — After Optimization:
Media Enqueue (500)      |████████████████████████████████████████| 1398.2 ms  [O(n²) clone scan target for P1]
Search (50q / 1500 rec)  |███████████████████████                 |  816.8 ms  (16.3 ms avg/query)
RateLimiter (1500 keys)  |█                                       |   32.1 ms
Invoice Create (500)     |█                                       |   24.0 ms
Health Eval (1500 ent)   |▏                                       |   16.6 ms
Invoice Calc (10,000)    |▏                                       |   13.2 ms
Note Create (500)        |▏                                       |   12.7 ms
Three-Way Merge (1,000)  |▏                                       |   10.0 ms
PDF Gen (200)            |▏                                       |    4.9 ms
Media Drain (500 stub)   |▏                                       |    3.3 ms
```

*Disclaimer:* Measured in-process on Node.js with `MemoryStorageAdapter` and stubbed `uploadFn` (no real network, S3/CDN, or disk I/O latency included).

---

## 8. P0–P3 Delivery Dependency Roadmap

```mermaid
flowchart LR
  P0["P0 (DONE): Core v2.0.0<br/>Single-flight queue · Three-way merge<br/>Exact cents · Express 5 · Security hardening"]
  P1["P1 (NEXT): Persistence & Scale<br/>Postgres/Firestore StorageAdapter<br/>O(1) checksum index · Web Crypto browser core"]
  P2["P2 (LATER): Live External Integrations<br/>S3/GCS multipart uploader · Remote FSM Adapter<br/>Server-side Gemini summarization route"]
  P3["P3 (SCALE): Enterprise Operations<br/>Multi-tenant RBAC · Live PSP reconciliation<br/>Observability / OTel tracing"]

  P0 --> P1 --> P2 --> P3
```
