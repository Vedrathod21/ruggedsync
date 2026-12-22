/**
 * RUGGEDSYNC FIELD LAYER
 * Offline-to-Online Reliability Layer for Field Service Management apps.
 *
 * Cloud Dynasty Architecture
 * Beyond Boundaries. Beyond Time.
 *
 * Sits alongside existing FSM apps as a durable sidecar:
 * - Media queueing with retry & checksum
 * - Conflict-proof vector-clock notes
 * - Never-retype invoice / estimate drafts
 */

export * from "./types";
export * from "./storage";
export * from "./utils";
export * from "./media-queue";
export * from "./note-engine";
export * from "./invoice-engine";
export * from "./sync-orchestrator";

export { RuggedSync as default } from "./sync-orchestrator";
