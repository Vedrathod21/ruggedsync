/**
 * RUGGEDSYNC — Persistent Local Storage Adapters (v2.0.0)
 * Supports Memory (deep-cloned), LocalStorage (bounded + versioned),
 * IndexedDB (browser persistent), and EncryptedStorageAdapter (AES-256-GCM wrapper).
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import {
  AuditLogEntry,
  InvoiceDraft,
  InvoiceTemplate,
  JobRecord,
  MediaItem,
  Note,
  SyncEvent,
  SyncOperation,
} from "./types";
import { deepClone } from "./utils";

export const SCHEMA_VERSION = 2;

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

  // Extended v2 optional collections (backward compatible with v1 adapters)
  getJob?(id: string): Promise<JobRecord | null>;
  setJob?(job: JobRecord): Promise<void>;
  getAllJobs?(): Promise<JobRecord[]>;
  deleteJob?(id: string): Promise<void>;

  getOperation?(id: string): Promise<SyncOperation | null>;
  setOperation?(op: SyncOperation): Promise<void>;
  getAllOperations?(): Promise<SyncOperation[]>;
  deleteOperation?(id: string): Promise<void>;

  getTemplate?(id: string): Promise<InvoiceTemplate | null>;
  setTemplate?(tpl: InvoiceTemplate): Promise<void>;
  getAllTemplates?(): Promise<InvoiceTemplate[]>;

  appendAudit?(entry: AuditLogEntry): Promise<void>;
  getAuditLogs?(limit?: number): Promise<AuditLogEntry[]>;

  getStorageUsageBytes?(): Promise<number>;
  getSchemaVersion?(): number;
}

/** Deep-cloned durable in-memory adapter for Node, tests, and fast sidecar caches. */
export class MemoryStorageAdapter implements StorageAdapter {
  private media = new Map<string, MediaItem>();
  private notes = new Map<string, Note>();
  private invoices = new Map<string, InvoiceDraft>();
  private jobs = new Map<string, JobRecord>();
  private operations = new Map<string, SyncOperation>();
  private templates = new Map<string, InvoiceTemplate>();
  private events: SyncEvent[] = [];
  private auditLogs: AuditLogEntry[] = [];
  private readonly maxEvents: number;

  constructor(maxEvents = 2000) {
    this.maxEvents = maxEvents;
  }

  getSchemaVersion(): number {
    return SCHEMA_VERSION;
  }

  async getMedia(id: string): Promise<MediaItem | null> {
    const item = this.media.get(id);
    return item ? deepClone(item) : null;
  }
  async setMedia(item: MediaItem): Promise<void> {
    this.media.set(item.id, deepClone(item));
  }
  async getAllMedia(jobId?: string): Promise<MediaItem[]> {
    const all = Array.from(this.media.values()).map((m) => deepClone(m));
    return jobId ? all.filter((m) => m.jobId === jobId) : all;
  }
  async deleteMedia(id: string): Promise<void> {
    this.media.delete(id);
  }

  async getNote(id: string): Promise<Note | null> {
    const note = this.notes.get(id);
    return note ? deepClone(note) : null;
  }
  async setNote(note: Note): Promise<void> {
    this.notes.set(note.id, deepClone(note));
  }
  async getAllNotes(jobId?: string): Promise<Note[]> {
    const all = Array.from(this.notes.values()).map((n) => deepClone(n));
    return jobId ? all.filter((n) => n.jobId === jobId) : all;
  }
  async deleteNote(id: string): Promise<void> {
    this.notes.delete(id);
  }

  async getInvoice(id: string): Promise<InvoiceDraft | null> {
    const inv = this.invoices.get(id);
    return inv ? deepClone(inv) : null;
  }
  async setInvoice(invoice: InvoiceDraft): Promise<void> {
    this.invoices.set(invoice.id, deepClone(invoice));
  }
  async getAllInvoices(jobId?: string): Promise<InvoiceDraft[]> {
    const all = Array.from(this.invoices.values()).map((i) => deepClone(i));
    return jobId ? all.filter((i) => i.jobId === jobId) : all;
  }
  async deleteInvoice(id: string): Promise<void> {
    this.invoices.delete(id);
  }

  async getJob(id: string): Promise<JobRecord | null> {
    const job = this.jobs.get(id);
    return job ? deepClone(job) : null;
  }
  async setJob(job: JobRecord): Promise<void> {
    this.jobs.set(job.id, deepClone(job));
  }
  async getAllJobs(): Promise<JobRecord[]> {
    return Array.from(this.jobs.values()).map((j) => deepClone(j));
  }
  async deleteJob(id: string): Promise<void> {
    this.jobs.delete(id);
  }

  async getOperation(id: string): Promise<SyncOperation | null> {
    const op = this.operations.get(id);
    return op ? deepClone(op) : null;
  }
  async setOperation(op: SyncOperation): Promise<void> {
    this.operations.set(op.id, deepClone(op));
  }
  async getAllOperations(): Promise<SyncOperation[]> {
    return Array.from(this.operations.values()).map((o) => deepClone(o));
  }
  async deleteOperation(id: string): Promise<void> {
    this.operations.delete(id);
  }

  async getTemplate(id: string): Promise<InvoiceTemplate | null> {
    const tpl = this.templates.get(id);
    return tpl ? deepClone(tpl) : null;
  }
  async setTemplate(tpl: InvoiceTemplate): Promise<void> {
    this.templates.set(tpl.id, deepClone(tpl));
  }
  async getAllTemplates(): Promise<InvoiceTemplate[]> {
    return Array.from(this.templates.values()).map((t) => deepClone(t));
  }

  async appendEvent(event: SyncEvent): Promise<void> {
    this.events.push(deepClone(event));
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
  }
  async getEvents(limit = 100): Promise<SyncEvent[]> {
    return this.events.slice(-limit).map((e) => deepClone(e));
  }

  async appendAudit(entry: AuditLogEntry): Promise<void> {
    this.auditLogs.push(deepClone(entry));
    if (this.auditLogs.length > this.maxEvents) {
      this.auditLogs.splice(0, this.auditLogs.length - this.maxEvents);
    }
  }
  async getAuditLogs(limit = 100): Promise<AuditLogEntry[]> {
    return this.auditLogs.slice(-limit).map((a) => deepClone(a));
  }

  async getStorageUsageBytes(): Promise<number> {
    const mediaBytes = Array.from(this.media.values()).reduce(
      (sum, m) => sum + (m.sizeBytes || 0),
      0
    );
    const metaBytes = Buffer.byteLength(
      JSON.stringify({
        notes: Array.from(this.notes.values()),
        invoices: Array.from(this.invoices.values()),
        jobs: Array.from(this.jobs.values()),
        operations: Array.from(this.operations.values()),
        events: this.events,
      }),
      "utf8"
    );
    return mediaBytes + metaBytes;
  }

  async clearAll(): Promise<void> {
    this.media.clear();
    this.notes.clear();
    this.invoices.clear();
    this.jobs.clear();
    this.operations.clear();
    this.templates.clear();
    this.events = [];
    this.auditLogs = [];
  }
}

/** Browser localStorage adapter with schema versioning, bounded events, and quota safety. */
export class LocalStorageAdapter implements StorageAdapter {
  private prefix: string;
  private readonly maxEvents: number;

  constructor(prefix = "ruggedsync:", maxEvents = 500) {
    this.prefix = prefix;
    this.maxEvents = maxEvents;
    this.ensureSchemaVersion();
  }

  getSchemaVersion(): number {
    return SCHEMA_VERSION;
  }

  private ensureSchemaVersion(): void {
    if (typeof localStorage === "undefined") return;
    try {
      const k = `${this.prefix}__schema_version`;
      const current = Number(localStorage.getItem(k) ?? "1");
      if (current < SCHEMA_VERSION) {
        localStorage.setItem(k, String(SCHEMA_VERSION));
      }
    } catch {
      // Ignore storage unavailable
    }
  }

  private key(kind: string): string {
    return `${this.prefix}${kind}`;
  }

  private loadMap<T>(kind: string): Map<string, T> {
    if (typeof localStorage === "undefined") return new Map();
    try {
      const raw = localStorage.getItem(this.key(kind));
      if (!raw) return new Map();
      const obj = JSON.parse(raw) as Record<string, T>;
      if (!obj || typeof obj !== "object") return new Map();
      return new Map(Object.entries(obj));
    } catch {
      return new Map();
    }
  }

  private saveMap<T>(kind: string, map: Map<string, T>): void {
    if (typeof localStorage === "undefined") return;
    const obj: Record<string, T> = {};
    map.forEach((v, k) => {
      obj[k] = v;
    });
    try {
      localStorage.setItem(this.key(kind), JSON.stringify(obj));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Storage quota exceeded";
      throw new Error(`LocalStorage write failed (quota): ${msg}`);
    }
  }

  async getMedia(id: string) {
    return this.loadMap<MediaItem>("media").get(id) ?? null;
  }
  async setMedia(item: MediaItem) {
    const m = this.loadMap<MediaItem>("media");
    m.set(item.id, deepClone(item));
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
    m.set(note.id, deepClone(note));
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
    m.set(invoice.id, deepClone(invoice));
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

  async getJob(id: string) {
    return this.loadMap<JobRecord>("jobs").get(id) ?? null;
  }
  async setJob(job: JobRecord) {
    const m = this.loadMap<JobRecord>("jobs");
    m.set(job.id, deepClone(job));
    this.saveMap("jobs", m);
  }
  async getAllJobs() {
    return Array.from(this.loadMap<JobRecord>("jobs").values());
  }
  async deleteJob(id: string) {
    const m = this.loadMap<JobRecord>("jobs");
    m.delete(id);
    this.saveMap("jobs", m);
  }

  async getOperation(id: string) {
    return this.loadMap<SyncOperation>("operations").get(id) ?? null;
  }
  async setOperation(op: SyncOperation) {
    const m = this.loadMap<SyncOperation>("operations");
    m.set(op.id, deepClone(op));
    this.saveMap("operations", m);
  }
  async getAllOperations() {
    return Array.from(this.loadMap<SyncOperation>("operations").values());
  }
  async deleteOperation(id: string) {
    const m = this.loadMap<SyncOperation>("operations");
    m.delete(id);
    this.saveMap("operations", m);
  }

  async getTemplate(id: string) {
    return this.loadMap<InvoiceTemplate>("templates").get(id) ?? null;
  }
  async setTemplate(tpl: InvoiceTemplate) {
    const m = this.loadMap<InvoiceTemplate>("templates");
    m.set(tpl.id, deepClone(tpl));
    this.saveMap("templates", m);
  }
  async getAllTemplates() {
    return Array.from(this.loadMap<InvoiceTemplate>("templates").values());
  }

  async appendEvent(event: SyncEvent) {
    const events = this.loadMap<SyncEvent>("events");
    events.set(event.id, deepClone(event));
    if (events.size > this.maxEvents) {
      const sorted = Array.from(events.values()).sort(
        (a, b) => a.timestamp - b.timestamp
      );
      const keep = sorted.slice(-this.maxEvents);
      const pruned = new Map<string, SyncEvent>();
      for (const e of keep) pruned.set(e.id, e);
      this.saveMap("events", pruned);
      return;
    }
    this.saveMap("events", events);
  }
  async getEvents(limit = 100) {
    const all = Array.from(this.loadMap<SyncEvent>("events").values());
    return all.sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
  }

  async appendAudit(entry: AuditLogEntry) {
    const logs = this.loadMap<AuditLogEntry>("audit");
    logs.set(entry.id, deepClone(entry));
    if (logs.size > this.maxEvents) {
      const sorted = Array.from(logs.values()).sort(
        (a, b) => a.timestamp - b.timestamp
      );
      const pruned = new Map<string, AuditLogEntry>();
      for (const a of sorted.slice(-this.maxEvents)) pruned.set(a.id, a);
      this.saveMap("audit", pruned);
      return;
    }
    this.saveMap("audit", logs);
  }
  async getAuditLogs(limit = 100) {
    const all = Array.from(this.loadMap<AuditLogEntry>("audit").values());
    return all.sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
  }

  async getStorageUsageBytes(): Promise<number> {
    if (typeof localStorage === "undefined") return 0;
    let total = 0;
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(this.prefix)) {
        const val = localStorage.getItem(k) ?? "";
        total += (k.length + val.length) * 2;
      }
    }
    return total;
  }

  async clearAll() {
    if (typeof localStorage === "undefined") return;
    const keys = Object.keys(localStorage).filter((k) =>
      k.startsWith(this.prefix)
    );
    keys.forEach((k) => localStorage.removeItem(k));
  }
}

/**
 * Production browser IndexedDB adapter with schema migrations.
 * Gracefully checks availability via IndexedDBStorageAdapter.isSupported().
 */
export class IndexedDBStorageAdapter implements StorageAdapter {
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;
  private static readonly STORES = [
    "media",
    "notes",
    "invoices",
    "jobs",
    "operations",
    "templates",
    "events",
    "audit",
  ] as const;

  constructor(dbName = "ruggedsync_field_layer") {
    this.dbName = dbName;
  }

  static isSupported(): boolean {
    return typeof indexedDB !== "undefined";
  }

  getSchemaVersion(): number {
    return SCHEMA_VERSION;
  }

  private open(): Promise<IDBDatabase> {
    if (!IndexedDBStorageAdapter.isSupported()) {
      return Promise.reject(
        new Error("IndexedDB is not available in this runtime")
      );
    }
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.dbName, SCHEMA_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const store of IndexedDBStorageAdapter.STORES) {
          if (!db.objectStoreNames.contains(store)) {
            const os = db.createObjectStore(store, { keyPath: "id" });
            if (store === "media" || store === "notes" || store === "invoices") {
              os.createIndex("jobId", "jobId", { unique: false });
            }
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(req.error ?? new Error("Failed to open IndexedDB"));
    });
    return this.dbPromise;
  }

  private async getOne<T>(storeName: string, id: string): Promise<T | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(id);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  private async putOne<T>(storeName: string, value: T): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(deepClone(value));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  private async getAll<T>(storeName: string): Promise<T[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => reject(req.error);
    });
  }

  private async delOne(storeName: string, id: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getMedia(id: string) {
    return this.getOne<MediaItem>("media", id);
  }
  async setMedia(item: MediaItem) {
    return this.putOne("media", item);
  }
  async getAllMedia(jobId?: string) {
    const all = await this.getAll<MediaItem>("media");
    return jobId ? all.filter((m) => m.jobId === jobId) : all;
  }
  async deleteMedia(id: string) {
    return this.delOne("media", id);
  }

  async getNote(id: string) {
    return this.getOne<Note>("notes", id);
  }
  async setNote(note: Note) {
    return this.putOne("notes", note);
  }
  async getAllNotes(jobId?: string) {
    const all = await this.getAll<Note>("notes");
    return jobId ? all.filter((n) => n.jobId === jobId) : all;
  }
  async deleteNote(id: string) {
    return this.delOne("notes", id);
  }

  async getInvoice(id: string) {
    return this.getOne<InvoiceDraft>("invoices", id);
  }
  async setInvoice(invoice: InvoiceDraft) {
    return this.putOne("invoices", invoice);
  }
  async getAllInvoices(jobId?: string) {
    const all = await this.getAll<InvoiceDraft>("invoices");
    return jobId ? all.filter((i) => i.jobId === jobId) : all;
  }
  async deleteInvoice(id: string) {
    return this.delOne("invoices", id);
  }

  async getJob(id: string) {
    return this.getOne<JobRecord>("jobs", id);
  }
  async setJob(job: JobRecord) {
    return this.putOne("jobs", job);
  }
  async getAllJobs() {
    return this.getAll<JobRecord>("jobs");
  }
  async deleteJob(id: string) {
    return this.delOne("jobs", id);
  }

  async getOperation(id: string) {
    return this.getOne<SyncOperation>("operations", id);
  }
  async setOperation(op: SyncOperation) {
    return this.putOne("operations", op);
  }
  async getAllOperations() {
    return this.getAll<SyncOperation>("operations");
  }
  async deleteOperation(id: string) {
    return this.delOne("operations", id);
  }

  async getTemplate(id: string) {
    return this.getOne<InvoiceTemplate>("templates", id);
  }
  async setTemplate(tpl: InvoiceTemplate) {
    return this.putOne("templates", tpl);
  }
  async getAllTemplates() {
    return this.getAll<InvoiceTemplate>("templates");
  }

  async appendEvent(event: SyncEvent) {
    return this.putOne("events", event);
  }
  async getEvents(limit = 100) {
    const all = await this.getAll<SyncEvent>("events");
    return all.sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
  }

  async appendAudit(entry: AuditLogEntry) {
    return this.putOne("audit", entry);
  }
  async getAuditLogs(limit = 100) {
    const all = await this.getAll<AuditLogEntry>("audit");
    return all.sort((a, b) => a.timestamp - b.timestamp).slice(-limit);
  }

  async clearAll(): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([...IndexedDBStorageAdapter.STORES], "readwrite");
      for (const store of IndexedDBStorageAdapter.STORES) {
        tx.objectStore(store).clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

/**
 * Encryption-at-rest wrapper using AES-256-GCM (Node.js crypto).
 * Encrypts sensitive note content and invoice customer/notes fields before persisting.
 * Requires a caller-supplied key — never uses a hardcoded key.
 */
export class EncryptedStorageAdapter implements StorageAdapter {
  private readonly inner: StorageAdapter;
  private readonly key: Buffer;
  private static readonly PREFIX = "enc:v1:";

  constructor(inner: StorageAdapter, encryptionSecret: string) {
    if (!encryptionSecret || encryptionSecret.length < 16) {
      throw new Error(
        "EncryptedStorageAdapter requires an encryptionSecret of at least 16 characters"
      );
    }
    this.inner = inner;
    this.key = createHash("sha256").update(encryptionSecret).digest();
  }

  private encrypt(plaintext: string): string {
    if (plaintext.startsWith(EncryptedStorageAdapter.PREFIX)) return plaintext;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return `${EncryptedStorageAdapter.PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
  }

  private decrypt(ciphertext: string): string {
    if (!ciphertext.startsWith(EncryptedStorageAdapter.PREFIX)) return ciphertext;
    const raw = ciphertext.slice(EncryptedStorageAdapter.PREFIX.length);
    const [ivB64, tagB64, dataB64] = raw.split(":");
    if (!ivB64 || !tagB64 || !dataB64) {
      throw new Error("Corrupted encrypted record");
    }
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(ivB64, "base64")
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  }

  private decryptNote(n: Note | null): Note | null {
    if (!n) return null;
    const clone = deepClone(n);
    clone.currentContent = this.decrypt(clone.currentContent);
    clone.versions = clone.versions.map((v) => ({
      ...v,
      content: this.decrypt(v.content),
    }));
    if (clone.conflictVersions) {
      clone.conflictVersions = clone.conflictVersions.map((v) => ({
        ...v,
        content: this.decrypt(v.content),
      }));
    }
    return clone;
  }

  private encryptNote(n: Note): Note {
    const clone = deepClone(n);
    clone.currentContent = this.encrypt(clone.currentContent);
    clone.versions = clone.versions.map((v) => ({
      ...v,
      content: this.encrypt(v.content),
    }));
    if (clone.conflictVersions) {
      clone.conflictVersions = clone.conflictVersions.map((v) => ({
        ...v,
        content: this.encrypt(v.content),
      }));
    }
    return clone;
  }

  private encryptInvoice(inv: InvoiceDraft): InvoiceDraft {
    const clone = deepClone(inv);
    if (clone.notes) clone.notes = this.encrypt(clone.notes);
    if (clone.customer?.email) {
      clone.customer.email = this.encrypt(clone.customer.email);
    }
    if (clone.customer?.phone) {
      clone.customer.phone = this.encrypt(clone.customer.phone);
    }
    if (clone.customer?.address) {
      clone.customer.address = this.encrypt(clone.customer.address);
    }
    return clone;
  }

  private decryptInvoice(inv: InvoiceDraft | null): InvoiceDraft | null {
    if (!inv) return null;
    const clone = deepClone(inv);
    if (clone.notes) clone.notes = this.decrypt(clone.notes);
    if (clone.customer?.email) {
      clone.customer.email = this.decrypt(clone.customer.email);
    }
    if (clone.customer?.phone) {
      clone.customer.phone = this.decrypt(clone.customer.phone);
    }
    if (clone.customer?.address) {
      clone.customer.address = this.decrypt(clone.customer.address);
    }
    return clone;
  }

  getSchemaVersion() {
    return SCHEMA_VERSION;
  }
  getMedia(id: string) {
    return this.inner.getMedia(id);
  }
  setMedia(item: MediaItem) {
    return this.inner.setMedia(item);
  }
  getAllMedia(jobId?: string) {
    return this.inner.getAllMedia(jobId);
  }
  deleteMedia(id: string) {
    return this.inner.deleteMedia(id);
  }

  async getNote(id: string) {
    return this.decryptNote(await this.inner.getNote(id));
  }
  async setNote(note: Note) {
    return this.inner.setNote(this.encryptNote(note));
  }
  async getAllNotes(jobId?: string) {
    const all = await this.inner.getAllNotes(jobId);
    return all.map((n) => this.decryptNote(n)!);
  }
  deleteNote(id: string) {
    return this.inner.deleteNote(id);
  }

  async getInvoice(id: string) {
    return this.decryptInvoice(await this.inner.getInvoice(id));
  }
  async setInvoice(invoice: InvoiceDraft) {
    return this.inner.setInvoice(this.encryptInvoice(invoice));
  }
  async getAllInvoices(jobId?: string) {
    const all = await this.inner.getAllInvoices(jobId);
    return all.map((i) => this.decryptInvoice(i)!);
  }
  deleteInvoice(id: string) {
    return this.inner.deleteInvoice(id);
  }

  appendEvent(event: SyncEvent) {
    return this.inner.appendEvent(event);
  }
  getEvents(limit?: number) {
    return this.inner.getEvents(limit);
  }
  clearAll() {
    return this.inner.clearAll();
  }

  getJob(id: string) {
    return this.inner.getJob ? this.inner.getJob(id) : Promise.resolve(null);
  }
  setJob(job: JobRecord) {
    return this.inner.setJob ? this.inner.setJob(job) : Promise.resolve();
  }
  getAllJobs() {
    return this.inner.getAllJobs ? this.inner.getAllJobs() : Promise.resolve([]);
  }
  deleteJob(id: string) {
    return this.inner.deleteJob ? this.inner.deleteJob(id) : Promise.resolve();
  }
  getOperation(id: string) {
    return this.inner.getOperation
      ? this.inner.getOperation(id)
      : Promise.resolve(null);
  }
  setOperation(op: SyncOperation) {
    return this.inner.setOperation
      ? this.inner.setOperation(op)
      : Promise.resolve();
  }
  getAllOperations() {
    return this.inner.getAllOperations
      ? this.inner.getAllOperations()
      : Promise.resolve([]);
  }
  deleteOperation(id: string) {
    return this.inner.deleteOperation
      ? this.inner.deleteOperation(id)
      : Promise.resolve();
  }
  getTemplate(id: string) {
    return this.inner.getTemplate
      ? this.inner.getTemplate(id)
      : Promise.resolve(null);
  }
  setTemplate(tpl: InvoiceTemplate) {
    return this.inner.setTemplate
      ? this.inner.setTemplate(tpl)
      : Promise.resolve();
  }
  getAllTemplates() {
    return this.inner.getAllTemplates
      ? this.inner.getAllTemplates()
      : Promise.resolve([]);
  }
  appendAudit(entry: AuditLogEntry) {
    return this.inner.appendAudit
      ? this.inner.appendAudit(entry)
      : Promise.resolve();
  }
  getAuditLogs(limit?: number) {
    return this.inner.getAuditLogs
      ? this.inner.getAuditLogs(limit)
      : Promise.resolve([]);
  }
  getStorageUsageBytes() {
    return this.inner.getStorageUsageBytes
      ? this.inner.getStorageUsageBytes()
      : Promise.resolve(0);
  }
}
