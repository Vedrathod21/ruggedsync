/**
 * RUGGEDSYNC — Offline-Capable Global Search & Operational Analytics Engine
 * Indexes local jobs, notes, media, and invoices for fast offline search,
 * pagination, safe CSV/JSON export, and operational analytics.
 */

import {
  SearchQuery,
  SearchResultItem,
  SearchResultPage,
} from "./types";
import { StorageAdapter } from "./storage";
import { InvoiceEngine } from "./invoice-engine";
import { escapeCsvCell, now } from "./utils";

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\-_]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export class SearchEngine {
  private storage: StorageAdapter;
  private invoices: InvoiceEngine;

  constructor(storage: StorageAdapter, invoices: InvoiceEngine) {
    this.storage = storage;
    this.invoices = invoices;
  }

  async search(params: SearchQuery = {}): Promise<SearchResultPage> {
    const start = now();
    const types = params.types?.length
      ? new Set(params.types)
      : new Set<"media" | "note" | "invoice" | "job">([
          "media",
          "note",
          "invoice",
          "job",
        ]);

    const [media, notes, invoices, jobs] = await Promise.all([
      types.has("media") ? this.storage.getAllMedia(params.jobId) : Promise.resolve([]),
      types.has("note") ? this.storage.getAllNotes(params.jobId) : Promise.resolve([]),
      types.has("invoice") ? this.storage.getAllInvoices(params.jobId) : Promise.resolve([]),
      types.has("job") && this.storage.getAllJobs
        ? this.storage.getAllJobs()
        : Promise.resolve([]),
    ]);

    const candidates: Array<{ item: SearchResultItem; corpus: string }> = [];

    for (const m of media) {
      candidates.push({
        item: {
          id: m.id,
          type: "media",
          jobId: m.jobId,
          title: m.localUri,
          snippet: `${m.category ?? "media"} · ${m.mimeType} · ${Math.round(m.sizeBytes / 1024)} KB`,
          status: m.status,
          updatedAt: m.updatedAt,
          score: 1,
        },
        corpus: `${m.id} ${m.jobId} ${m.localUri} ${m.mimeType} ${m.category ?? ""} ${m.status} ${m.lastError ?? ""}`,
      });
    }

    for (const n of notes) {
      if (n.status === "deleted" && params.status !== "deleted") continue;
      candidates.push({
        item: {
          id: n.id,
          type: "note",
          jobId: n.jobId,
          title: n.title,
          snippet: n.currentContent.slice(0, 140),
          status: n.status,
          updatedAt: n.updatedAt,
          score: 1,
        },
        corpus: `${n.id} ${n.jobId} ${n.title} ${n.currentContent} ${(n.tags ?? []).join(" ")} ${n.status}`,
      });
    }

    for (const inv of invoices) {
      const totals = this.invoices.calculateTotals(inv);
      candidates.push({
        item: {
          id: inv.id,
          type: "invoice",
          jobId: inv.jobId,
          title: `${inv.type.toUpperCase()} — ${inv.customerName}`,
          snippet: `${inv.lineItems.length} line(s) · ${totals.currency} ${totals.total.toFixed(2)}`,
          status: inv.status,
          customerName: inv.customerName,
          updatedAt: inv.updatedAt,
          score: 1,
        },
        corpus: `${inv.id} ${inv.jobId} ${inv.type} ${inv.customerName} ${inv.customer?.email ?? ""} ${inv.notes ?? ""} ${inv.lineItems.map((l) => l.description).join(" ")} ${inv.status}`,
      });
    }

    for (const j of jobs) {
      if (params.jobId && j.id !== params.jobId) continue;
      candidates.push({
        item: {
          id: j.id,
          type: "job",
          jobId: j.id,
          title: j.title,
          snippet: `${j.customerName} · ${j.status} · ${j.checklist.filter((c) => c.completed).length}/${j.checklist.length} tasks`,
          status: j.status,
          customerName: j.customerName,
          updatedAt: j.updatedAt,
          score: 1,
        },
        corpus: `${j.id} ${j.title} ${j.customerName} ${j.siteAddress ?? ""} ${(j.tags ?? []).join(" ")} ${j.status}`,
      });
    }

    const tokens = params.query ? tokenize(params.query) : [];
    const customerFilter = params.customer?.trim().toLowerCase();

    const matched: SearchResultItem[] = [];
    for (const { item, corpus } of candidates) {
      if (params.status && item.status !== params.status) continue;
      if (params.fromTimestamp && item.updatedAt < params.fromTimestamp) continue;
      if (params.toTimestamp && item.updatedAt > params.toTimestamp) continue;
      if (customerFilter) {
        if (!(item.customerName ?? "").toLowerCase().includes(customerFilter)) {
          continue;
        }
      }

      if (tokens.length > 0) {
        const lowerCorpus = corpus.toLowerCase();
        const lowerTitle = item.title.toLowerCase();
        let score = 0;
        let allMatch = true;
        for (const t of tokens) {
          if (!lowerCorpus.includes(t)) {
            allMatch = false;
            break;
          }
          score += lowerTitle.includes(t) ? 5 : 2;
        }
        if (!allMatch) continue;
        item.score = score;
      }

      matched.push(item);
    }

    matched.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.updatedAt - a.updatedAt;
    });

    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
    const total = matched.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const startIdx = (page - 1) * pageSize;

    return {
      items: matched.slice(startIdx, startIdx + pageSize),
      total,
      page,
      pageSize,
      totalPages,
      queryTimeMs: now() - start,
    };
  }

  async getAnalytics() {
    const [media, notes, invoices, jobs] = await Promise.all([
      this.storage.getAllMedia(),
      this.storage.getAllNotes(),
      this.storage.getAllInvoices(),
      this.storage.getAllJobs ? this.storage.getAllJobs() : Promise.resolve([]),
    ]);

    const activeNotes = notes.filter((n) => n.status !== "deleted");
    const revenueByCurrency: Record<string, number> = {};
    const outstandingByCurrency: Record<string, number> = {};

    for (const inv of invoices) {
      if (inv.type !== "invoice") continue;
      const totals = this.invoices.calculateTotals(inv);
      revenueByCurrency[totals.currency] =
        Math.round(((revenueByCurrency[totals.currency] ?? 0) + totals.total) * 100) /
        100;
      outstandingByCurrency[totals.currency] =
        Math.round(
          ((outstandingByCurrency[totals.currency] ?? 0) + totals.balanceDue) * 100
        ) / 100;
    }

    return {
      totals: {
        jobs: jobs.length,
        media: media.length,
        notes: activeNotes.length,
        invoices: invoices.filter((i) => i.type === "invoice").length,
        estimates: invoices.filter((i) => i.type === "estimate").length,
      },
      mediaByStatus: {
        queued: media.filter((m) => m.status === "queued").length,
        uploading: media.filter((m) => m.status === "uploading").length,
        uploaded: media.filter((m) => m.status === "uploaded").length,
        failed: media.filter((m) => m.status === "failed").length,
        dead_letter: media.filter((m) => m.status === "dead_letter").length,
      },
      totalMediaBytes: media.reduce((s, m) => s + (m.sizeBytes || 0), 0),
      noteConflicts: activeNotes.filter((n) => n.status === "conflict").length,
      invoiceConflicts: invoices.filter((i) => i.status === "conflict").length,
      revenueByCurrency,
      outstandingByCurrency,
      generatedAt: now(),
    };
  }

  async exportData(format: "json" | "csv" = "json"): Promise<string> {
    const page = await this.search({ page: 1, pageSize: 10000 });
    if (format === "json") {
      return JSON.stringify(
        { exportedAt: now(), total: page.total, records: page.items },
        null,
        2
      );
    }
    const header = ["id", "type", "jobId", "title", "status", "customerName", "updatedAt", "snippet"]
      .map(escapeCsvCell)
      .join(",");
    const rows = page.items.map((r) =>
      [
        r.id,
        r.type,
        r.jobId,
        r.title,
        r.status,
        r.customerName ?? "",
        new Date(r.updatedAt).toISOString(),
        r.snippet,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
    return [header, ...rows].join("\n");
  }
}
