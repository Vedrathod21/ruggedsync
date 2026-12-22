/**
 * RUGGEDSYNC — Storage Adapter (Pure JS)
 */

class MemoryStorageAdapter {
  constructor() {
    this.media = new Map();
    this.notes = new Map();
    this.invoices = new Map();
    this.events = [];
  }

  async getMedia(id) {
    return this.media.get(id) ?? null;
  }
  async setMedia(item) {
    this.media.set(item.id, { ...item });
  }
  async getAllMedia(jobId) {
    const all = Array.from(this.media.values());
    return jobId ? all.filter((m) => m.jobId === jobId) : all;
  }
  async deleteMedia(id) {
    this.media.delete(id);
  }

  async getNote(id) {
    return this.notes.get(id) ?? null;
  }
  async setNote(note) {
    this.notes.set(note.id, { ...note, versions: [...note.versions] });
  }
  async getAllNotes(jobId) {
    const all = Array.from(this.notes.values());
    return jobId ? all.filter((n) => n.jobId === jobId) : all;
  }
  async deleteNote(id) {
    this.notes.delete(id);
  }

  async getInvoice(id) {
    return this.invoices.get(id) ?? null;
  }
  async setInvoice(invoice) {
    this.invoices.set(invoice.id, {
      ...invoice,
      lineItems: invoice.lineItems.map((l) => ({ ...l })),
    });
  }
  async getAllInvoices(jobId) {
    const all = Array.from(this.invoices.values());
    return jobId ? all.filter((i) => i.jobId === jobId) : all;
  }
  async deleteInvoice(id) {
    this.invoices.delete(id);
  }

  async appendEvent(event) {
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

module.exports = { MemoryStorageAdapter };
