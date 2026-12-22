/**
 * RUGGEDSYNC — Storage Adapter (Pure JS, v2.0.0)
 * Deep-cloned MemoryStorageAdapter + LocalStorageAdapter with bounded events.
 */
const { deepClone } = require("./utils");

const SCHEMA_VERSION = 2;

class MemoryStorageAdapter {
  constructor(maxEvents = 2000) {
    this.media = new Map();
    this.notes = new Map();
    this.invoices = new Map();
    this.jobs = new Map();
    this.operations = new Map();
    this.events = [];
    this.maxEvents = maxEvents;
  }

  getSchemaVersion() {
    return SCHEMA_VERSION;
  }

  async getMedia(id) {
    const item = this.media.get(id);
    return item ? deepClone(item) : null;
  }
  async setMedia(item) {
    this.media.set(item.id, deepClone(item));
  }
  async getAllMedia(jobId) {
    const all = Array.from(this.media.values()).map(deepClone);
    return jobId ? all.filter((m) => m.jobId === jobId) : all;
  }
  async deleteMedia(id) {
    this.media.delete(id);
  }

  async getNote(id) {
    const note = this.notes.get(id);
    return note ? deepClone(note) : null;
  }
  async setNote(note) {
    this.notes.set(note.id, deepClone(note));
  }
  async getAllNotes(jobId) {
    const all = Array.from(this.notes.values()).map(deepClone);
    return jobId ? all.filter((n) => n.jobId === jobId) : all;
  }
  async deleteNote(id) {
    this.notes.delete(id);
  }

  async getInvoice(id) {
    const inv = this.invoices.get(id);
    return inv ? deepClone(inv) : null;
  }
  async setInvoice(invoice) {
    this.invoices.set(invoice.id, deepClone(invoice));
  }
  async getAllInvoices(jobId) {
    const all = Array.from(this.invoices.values()).map(deepClone);
    return jobId ? all.filter((i) => i.jobId === jobId) : all;
  }
  async deleteInvoice(id) {
    this.invoices.delete(id);
  }

  async getJob(id) {
    const job = this.jobs.get(id);
    return job ? deepClone(job) : null;
  }
  async setJob(job) {
    this.jobs.set(job.id, deepClone(job));
  }
  async getAllJobs() {
    return Array.from(this.jobs.values()).map(deepClone);
  }

  async getOperation(id) {
    const op = this.operations.get(id);
    return op ? deepClone(op) : null;
  }
  async setOperation(op) {
    this.operations.set(op.id, deepClone(op));
  }
  async getAllOperations() {
    return Array.from(this.operations.values()).map(deepClone);
  }

  async appendEvent(event) {
    this.events.push(deepClone(event));
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
  }
  async getEvents(limit = 100) {
    return this.events.slice(-limit).map(deepClone);
  }

  async clearAll() {
    this.media.clear();
    this.notes.clear();
    this.invoices.clear();
    this.jobs.clear();
    this.operations.clear();
    this.events = [];
  }
}

module.exports = { MemoryStorageAdapter, SCHEMA_VERSION };
