import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

// Import the real Express 5 app after TypeScript compilation (dist/)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { app } = require("../server.js") as {
  app: import("express").Express;
};

let server: http.Server;
let baseUrl: string;

async function req(
  path: string,
  options: RequestInit = {}
): Promise<{ status: number; headers: Headers; body: string }> {
  const res = await fetch(`${baseUrl}${path}`, options);
  const body = await res.text();
  return { status: res.status, headers: res.headers, body };
}

describe("HTTP API Integration Tests (server.js)", () => {
  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  });

  it("GET /api/health returns 200 with security headers and no X-Frame-Options", async () => {
    const res = await req("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("x-powered-by")).toBeNull();
    expect(res.headers.get("x-ratelimit-remaining")).toBeTruthy();

    const data = JSON.parse(res.body);
    expect(data.status).toBe("ok");
    expect(data.version).toBe("2.0.0");
    expect(typeof data.healthScore).toBe("number");
  });

  it("GET /api/ai/status reports offline fallback availability without leaking secrets", async () => {
    const res = await req("/api/ai/status");
    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.offlineFallbackAvailable).toBe(true);
    expect(typeof data.configured).toBe("boolean");
    expect(res.body).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
  });

  it("POST /api/sync/media validates unsafe URIs and unsupported MIME types", async () => {
    const badUri = await req("/api/sync/media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: "JOB-API-1",
        localUri: "javascript:alert(1)",
        mimeType: "image/jpeg",
        sizeBytes: 1024,
      }),
    });
    expect(badUri.status).toBe(400);

    const badMime = await req("/api/sync/media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: "JOB-API-1",
        localUri: "local://photo.exe",
        mimeType: "application/x-msdownload",
        sizeBytes: 2048,
      }),
    });
    expect(badMime.status).toBe(400);

    const ok = await req("/api/sync/media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: "JOB-API-1",
        localUri: "local://panel_front.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 4096,
        priority: "high",
      }),
    });
    expect(ok.status).toBe(201);
    const data = JSON.parse(ok.body);
    expect(data.item.jobId).toBe("JOB-API-1");
    expect(data.mode).toBe("simulated");
  });

  it("POST /api/sync/notes creates a note discoverable via GET /api/sync/search", async () => {
    const created = await req("/api/sync/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: "JOB-API-2",
        title: "Chiller Valve Pressure Check",
        content: "Inspected manifold pressure at 142 PSI; nominal operation.",
        authorId: "tech_api_01",
      }),
    });
    expect(created.status).toBe(201);

    const searchRes = await req("/api/sync/search?q=manifold");
    expect(searchRes.status).toBe(200);
    const data = JSON.parse(searchRes.body);
    expect(data.total).toBeGreaterThanOrEqual(1);
    expect(data.items.some((it: { title: string }) => it.title.includes("Chiller Valve"))).toBe(true);
  });

  it("POST /api/sync/invoices computes exact totals and PDF endpoint validates input", async () => {
    const created = await req("/api/sync/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jobId: "JOB-API-3",
        type: "invoice",
        customerName: "Apex Cold Storage",
        currency: "USD",
        lineItems: [
          { description: "Service Call", quantity: 1, unitPrice: 125.1, taxRate: 0.08 },
          { description: "Capacitor Replacement", quantity: 2, unitPrice: 19.2, taxRate: 0.08 },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const { invoice, totals } = JSON.parse(created.body);
    expect(totals.subtotal).toBe(163.5);
    expect(totals.cents.subtotal).toBe(16350);

    // Invalid PDF payload must be rejected with HTTP 400
    const badPdf = await req("/api/sync/invoices/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invoice: {
          type: "invalid_type",
          jobId: "JOB-API-3",
          customerName: "Apex",
          lineItems: [],
        },
      }),
    });
    expect(badPdf.status).toBe(400);

    const invalidLineItem = await req("/api/sync/invoices/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invoice: {
          type: "invoice",
          jobId: "JOB-API-3",
          customerName: "Apex",
          lineItems: [{ description: "Bad Item", quantity: -2, unitPrice: 10 }],
        },
      }),
    });
    expect(invalidLineItem.status).toBe(400);

    // Valid invoice generates real binary %PDF-1.4 document
    const pdfRes = await fetch(`${baseUrl}/api/sync/invoices/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invoice }),
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type")).toContain("application/pdf");
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    expect(pdfBuf.subarray(0, 8).toString("utf8")).toBe("%PDF-1.4");
    expect(pdfBuf.toString("utf8")).toContain("%%EOF");
  });

  it("POST /api/reliability/recover returns structured recovery summary", async () => {
    const res = await req("/api/reliability/recover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ includeDeadLetter: false }),
    });
    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(typeof data.stuckMediaRecovered).toBe("number");
    expect(typeof data.stuckOpsRecovered).toBe("number");
  });

  it("GET /api/sync/status exposes sync health snapshot", async () => {
    const res = await req("/api/sync/status");
    expect(res.status).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.syncMode).toBe("local-simulation");
    expect(data.media).toBeDefined();
    expect(data.notes).toBeDefined();
    expect(data.invoices).toBeDefined();
  });
});
