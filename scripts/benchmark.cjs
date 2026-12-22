/**
 * RUGGEDSYNC v2.0.0 — Reproducible Local Performance Benchmark Suite
 * Measures real execution timings on this host machine for core offline engines.
 * Outputs JSON to stdout and optionally writes docs/benchmark-results.json when --write is passed.
 */
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const os = require("node:os");

const {
  RuggedSync,
  MemoryStorageAdapter,
  threeWayMerge,
  generateInvoicePdf,
  RateLimiter,
} = require("../dist/index.js");

function ms(start) {
  return Number((performance.now() - start).toFixed(3));
}

async function run() {
  const heapStart = process.memoryUsage().heapUsed;
  const rs = new RuggedSync(
    { deviceId: "bench-device", techId: "bench-tech", mediaConcurrency: 8 },
    new MemoryStorageAdapter(),
    async (item) => ({
      remoteUrl: `https://cdn.example.invalid/${item.id}`,
      serverChecksum: item.checksum,
      success: true,
    })
  );

  // 1. Media enqueue + drain (500 items)
  const mediaCount = 500;
  let t0 = performance.now();
  for (let i = 0; i < mediaCount; i++) {
    await rs.media.enqueue(
      `JOB-B-${i % 50}`,
      `local://photo_${i}.jpg`,
      "image/jpeg",
      250_000 + (i % 10_000),
      {},
      { priority: i % 10 === 0 ? "critical" : "normal", contentHash: `bench_chk_${i}` }
    );
  }
  const mediaEnqueueMs = ms(t0);

  t0 = performance.now();
  await rs.media.processQueue();
  const mediaDrainMs = ms(t0);
  const mediaStatus = await rs.media.getQueueStatus();

  // 2. Seed 500 notes + 500 invoices for 1,500-record search corpus
  const noteCount = 500;
  t0 = performance.now();
  for (let i = 0; i < noteCount; i++) {
    await rs.notes.createNote(
      `JOB-B-${i % 50}`,
      `Inspection Note #${i} - Compressor ${i % 12}`,
      `Observed thermal reading ${60 + (i % 35)}C on manifold loop ${i % 8}. Technician verified pressure valve and gasket seal.`,
      `tech_${i % 5}`
    );
  }
  const noteCreateMs = ms(t0);

  const invoiceCount = 500;
  const sampleItems = [
    { description: "Service Call Diagnostic", quantity: 1, unitPrice: 125.1, taxRate: 0.08 },
    { description: "Thermal Manifold Valve", quantity: 2, unitPrice: 48.25, taxRate: 0.08 },
    { description: "Gasket Seal Kit", quantity: 3, unitPrice: 12.99, taxRate: 0.08 },
  ];
  let sampleInvoice;
  t0 = performance.now();
  for (let i = 0; i < invoiceCount; i++) {
    const inv = await rs.invoices.createDraft(
      `JOB-B-${i % 50}`,
      i % 3 === 0 ? "estimate" : "invoice",
      `Facility Customer ${i % 40}`,
      sampleItems,
      "Routine preventive maintenance"
    );
    if (i === 0) sampleInvoice = inv;
  }
  const invoiceCreateMs = ms(t0);

  // 3. Offline Search Engine latency across 1,500 records (50 repeated queries)
  const queries = ["thermal", "manifold", "Compressor", "Facility", "gasket valve", "JOB-B-12"];
  const searchIterations = 50;
  t0 = performance.now();
  let lastSearchTotal = 0;
  for (let i = 0; i < searchIterations; i++) {
    const res = await rs.search.search({ query: queries[i % queries.length], page: 1, pageSize: 20 });
    lastSearchTotal = res.total;
  }
  const searchTotalMs = ms(t0);
  const searchAvgMs = Number((searchTotalMs / searchIterations).toFixed(3));

  // 4. Exact-cent invoice totals calculation throughput (10,000 iterations)
  const calcIterations = 10_000;
  t0 = performance.now();
  for (let i = 0; i < calcIterations; i++) {
    rs.invoices.calculateTotals(sampleInvoice);
  }
  const calcTotalMs = ms(t0);

  // 5. Three-way merge latency (1,000 merges on 40-line field notes)
  const baseText = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: baseline inspection measurement`).join("\n");
  const localText = baseText.replace("Line 4: baseline inspection measurement", "Line 4: replaced gasket local tech");
  const remoteText = baseText.replace("Line 28: baseline inspection measurement", "Line 28: tightened flange supervisor");
  const mergeIterations = 1000;
  t0 = performance.now();
  let mergeClean = true;
  for (let i = 0; i < mergeIterations; i++) {
    const m = threeWayMerge(baseText, localText, remoteText);
    mergeClean = mergeClean && !m.hasConflicts;
  }
  const mergeTotalMs = ms(t0);

  // 6. PDF invoice generation latency & size (200 iterations)
  const pdfIterations = 200;
  const sampleTotals = rs.invoices.calculateTotals(sampleInvoice);
  t0 = performance.now();
  let pdfBytes = 0;
  for (let i = 0; i < pdfIterations; i++) {
    const buf = generateInvoicePdf(sampleInvoice, sampleTotals);
    pdfBytes = buf.length;
  }
  const pdfTotalMs = ms(t0);

  // 7. Rate limiter pruning check (1,500 distinct keys)
  const rl = new RateLimiter(60, 1000);
  t0 = performance.now();
  for (let i = 0; i < 1500; i++) {
    rl.check(`client-${i}`);
  }
  const rateLimiterMs = ms(t0);
  const prunedNow = rl.pruneExpired(Date.now() + 5000);

  // 8. Reliability health score evaluation over 1,500 entities
  t0 = performance.now();
  const health = await rs.reliability.evaluateHealth("online");
  const healthEvalMs = ms(t0);

  const heapEnd = process.memoryUsage().heapUsed;

  const results = {
    timestamp: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model || "unknown",
      cpuCount: os.cpus().length,
      totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
    },
    corpus: {
      mediaItems: mediaCount,
      notes: noteCount,
      invoices: invoiceCount,
      totalRecords: mediaCount + noteCount + invoiceCount,
    },
    timings: {
      mediaEnqueue500Ms: mediaEnqueueMs,
      mediaDrain500Ms: mediaDrainMs,
      mediaUploaded: mediaStatus.uploaded,
      mediaFailed: mediaStatus.failed,
      mediaDeadLetter: mediaStatus.deadLetter,
      mediaThroughputPerSec: Math.round((mediaCount / Math.max(mediaDrainMs, 0.1)) * 1000),
      noteCreate500Ms: noteCreateMs,
      invoiceCreate500Ms: invoiceCreateMs,
      search50QueriesTotalMs: searchTotalMs,
      searchAvgMs,
      lastSearchTotal,
      invoiceCalc10kMs: calcTotalMs,
      invoiceCalcPerSec: Math.round((calcIterations / Math.max(calcTotalMs, 0.1)) * 1000),
      threeWayMerge1kMs: mergeTotalMs,
      threeWayMergeClean: mergeClean,
      pdfGen200Ms: pdfTotalMs,
      pdfAvgMs: Number((pdfTotalMs / pdfIterations).toFixed(3)),
      pdfSizeBytes: pdfBytes,
      rateLimiter1500KeysMs: rateLimiterMs,
      rateLimiterPrunedAfterExpiry: prunedNow,
      healthEval1500EntitiesMs: healthEvalMs,
      healthScore: health.score,
    },
    memory: {
      heapStartMB: Number((heapStart / (1024 * 1024)).toFixed(2)),
      heapEndMB: Number((heapEnd / (1024 * 1024)).toFixed(2)),
      heapDeltaMB: Number(((heapEnd - heapStart) / (1024 * 1024)).toFixed(2)),
    },
    disclaimer: "Measured in-process on Node.js with MemoryStorageAdapter and stubbed uploadFn (no real network or disk I/O).",
  };

  if (process.argv.includes("--write")) {
    const outPath = path.join(__dirname, "..", "docs", "benchmark-results.json");
    fs.writeFileSync(outPath, JSON.stringify(results, null, 2), "utf8");
  }

  console.log(JSON.stringify(results, null, 2));
}

run().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
