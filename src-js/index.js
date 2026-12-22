/**
 * RUGGEDSYNC FIELD LAYER (Pure JS, v2.0.0)
 * Offline-to-Online Reliability Layer for FSM apps.
 * Cloud Dynasty Architecture — Beyond Boundaries. Beyond Time.
 */
const { RuggedSync } = require("./sync-orchestrator");
const { MemoryStorageAdapter, SCHEMA_VERSION } = require("./storage");
const { MediaQueue } = require("./media-queue");
const { NoteEngine, threeWayMerge } = require("./note-engine");
const { InvoiceEngine } = require("./invoice-engine");
const utils = require("./utils");

module.exports = {
  RuggedSync,
  MemoryStorageAdapter,
  MediaQueue,
  NoteEngine,
  InvoiceEngine,
  threeWayMerge,
  SCHEMA_VERSION,
  ...utils,
  default: RuggedSync,
};
