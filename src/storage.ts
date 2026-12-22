/**
 * RUGGEDSYNC — Persistent Local Storage Adapter
 * Uses in-memory + optional localStorage / IndexedDB simulation for Node + Browser.
 * Designed for offline-first durability.
 */

import { MediaItem, Note, InvoiceDraft, SyncEvent } from "./types";

export interface StorageAdapter {
  getMedia(id: string): Promise<MediaItem | null>;
  setMedia(item: MediaItem): Promise<void>;
  getAllMedia(jobId?: string): Promise<MediaItem[]>;
  deleteMedia(id: string): Promise<void>;

  getNote(id: string): Promise<Note | null>;
  setNote(note: Note): Promise<void>;
  getAllNotes(jobId?: string): Promise<Note[]>;
  deleteNote(id: string): Promise<void>;

  getInvoice(id: string): Promise<InvoiceDraft | null>;
  setInvoice(invoice: InvoiceDraft): Promise<void>;
  getAllInvoices(jobId?: string): Promise<InvoiceDraft[]>;
  deleteInvoice(id: string): Promise<void>;

  appendEvent(event: SyncEvent): Promise<void>;
  getEvents(limit?: number): Promise<SyncEvent[]>;

  clearAll(): Promise<void>;
}

/**
 * Simple durable store that works in Node (Map) and Browser (localStorage fallback).
 * Production deployments should swap for SQLite / IndexedDB / Realm.
 */
export class MemoryStorageAdapter implements StorageAdapter {
  private media = new Map<string, MediaItem>();
  private notes = new Map<string, Note>();
  private invoices = new Map<string, InvoiceDraft>();
  private events: SyncEvent[] = [];

  async getMedia(id: string) {
    return this.media.get(id) ?? null;
  }
  async setMedia(item: MediaItem) {
    this.media.set(item.id, { ...item });
  }
  async getAllMedia(jobId?: string) {
    const all = Array.from(this.media.values());
    return jobId ? all.filter((m) => m.jobId === jobId) : all;
  }
  async deleteMedia(id: string) {
    this.media.delete(id);
  }

  async getNote(id: string) {
    return this.notes.get(id) ?? null;
  }
  async setNote(note: Note) {
    this.notes.set(note.id, { ...note, versions: [...note.versions] });
  }
  async getAllNotes(jobId?: string) {
    const all = Array.from(this.notes.values());
    return jobId ? all.filter((n) => n.jobId === jobId) : all;
  }
  async deleteNote(id: string) {
    this.notes.delete(id);
  }

  async getInvoice(id: string) {
    return this.invoices.get(id) ?? null;
  }
  async setInvoice(invoice: InvoiceDraft) {
    this.invoices.set(invoice.id, {
      ...invoice,
      lineItems: invoice.lineItems.map((l) => ({ ...l })),
    });
  }
  async getAllInvoices(jobId?: string) {
    const all = Array.from(this.invoices.values());
    return jobId ? all.filter((i) => i.jobId === jobId) : all;
  }
  async deleteInvoice(id: string) {
    this.invoices.delete(id);
  }

  async appendEvent(event: SyncEvent) {
    this.events.push(event);
    if (this.events.length > 1000) this.events.shift();
  }
  async getEvents(limit = 100) {
    return this.events.slice(-limit);
  }

  async clearAll() {
    this.media.clear();
    this.notes.clear();
    this.invoices.clear();
    this.events = [];
  }
}

/** Browser-friendly localStorage adapter (demo / web fallback) */
export class LocalStorageAdapter implements StorageAdapter {
  private prefix: string;
  private memory = new MemoryStorageAdapter();

  constructor(prefix = "ruggedsync:") {
    this.prefix = prefix;
  }

  private key(kind: string, id?: string) {
    return id ? `${this.prefix}${kind}:${id}` : `${this.prefix}${kind}`;
  }

  private loadMap<T>(kind: string): Map<string, T> {
    if (typeof localStorage === "undefined") return new Map();
    try {
      const raw = localStorage.getItem(this.key(kind));
      if (!raw) return new Map();
      const obj = JSON.parse(raw) as Record<string, T>;
      return new Map(Object.entries(obj));
    } catch {
      return new Map();
    }
  }

  private saveMap<T>(kind: string, map: Map<string, T>) {
    if (typeof localStorage === "undefined") return;
    const obj: Record<string, T> = {};
    map.forEach((v, k) => (obj[k] = v));
    localStorage.setItem(this.key(kind), JSON.stringify(obj));
  }

  async getMedia(id: string) {
    return this.loadMap<MediaItem>("media").get(id) ?? null;
  }
  async setMedia(item: MediaItem) {
    const m = this.loadMap<MediaItem>("media");
    m.set(item.id, item);
    this.saveMap("media", m);
  }
  async getAllMedia(jobId?: string) {
    const all = Array.from(this.loadMap<MediaItem>("media").values());
    return jobId ? all.filter((m) => m.jobId === jobId) : all;
  }
  async deleteMedia(id: string) {
    const m = this.loadMap<MediaItem>("media");
    m.delete(id);
    this.saveMap("media", m);
  }

  async getNote(id: string) {
    return this.loadMap<Note>("notes").get(id) ?? null;
  }
  async setNote(note: Note) {
    const m = this.loadMap<Note>("notes");
    m.set(note.id, note);
    this.saveMap("notes", m);
  }
  async getAllNotes(jobId?: string) {
    const all = Array.from(this.loadMap<Note>("notes").values());
    return jobId ? all.filter((n) => n.jobId === jobId) : all;
  }
  async deleteNote(id: string) {
    const m = this.loadMap<Note>("notes");
    m.delete(id);
    this.saveMap("notes", m);
  }

  async getInvoice(id: string) {
    return this.loadMap<InvoiceDraft>("invoices").get(id) ?? null;
  }
  async setInvoice(invoice: InvoiceDraft) {
    const m = this.loadMap<InvoiceDraft>("invoices");
    m.set(invoice.id, invoice);
    this.saveMap("invoices", m);
  }
  async getAllInvoices(jobId?: string) {
    const all = Array.from(this.loadMap<InvoiceDraft>("invoices").values());
    return jobId ? all.filter((i) => i.jobId === jobId) : all;
  }
  async deleteInvoice(id: string) {
    const m = this.loadMap<InvoiceDraft>("invoices");
    m.delete(id);
    this.saveMap("invoices", m);
  }

  async appendEvent(event: SyncEvent) {
    const events = this.loadMap<SyncEvent>("events");
    events.set(event.id, event);
    this.saveMap("events", events);
  }
  async getEvents(limit = 100) {
    const all = Array.from(this.loadMap<SyncEvent>("events").values());
    return all.sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
  }

  async clearAll() {
    if (typeof localStorage === "undefined") return;
    const keys = Object.keys(localStorage).filter((k) =>
      k.startsWith(this.prefix)
    );
    keys.forEach((k) => localStorage.removeItem(k));
  }
}
