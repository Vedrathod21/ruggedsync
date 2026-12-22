/**
 * RUGGEDSYNC — Utilities (Pure JS, v2.0.0)
 * Aligned with src/utils.ts
 */
const { createHash, randomUUID } = require("node:crypto");

const PRIORITY_ORDER = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

const ALLOWED_MEDIA_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/gif",
  "image/svg+xml",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "audio/mpeg",
  "audio/wav",
  "audio/mp4",
  "audio/webm",
  "application/pdf",
  "text/plain",
  "application/json",
]);

function generateId(prefix = "rs") {
  const ts = Date.now().toString(36);
  try {
    return `${prefix}_${ts}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  } catch {
    const rand = Math.random().toString(36).slice(2, 10);
    return `${prefix}_${ts}_${rand}`;
  }
}

function simpleChecksum(data) {
  let hash = 0;
  const str = String(data);
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return `c${Math.abs(hash).toString(16)}`;
}

function nodeChecksum(data) {
  try {
    return createHash("sha256").update(data).digest("hex").slice(0, 24);
  } catch {
    return simpleChecksum(String(data));
  }
}

function now() {
  return Date.now();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mergeVectorClocks(a, b) {
  const result = { ...a };
  for (const [k, v] of Object.entries(b)) {
    result[k] = Math.max(result[k] ?? 0, v);
  }
  return result;
}

function mergeAllVectorClocks(clocks) {
  let merged = {};
  for (const c of clocks) {
    if (c) merged = mergeVectorClocks(merged, c);
  }
  return merged;
}

function incrementVectorClock(clock, deviceId) {
  return { ...clock, [deviceId]: (clock[deviceId] ?? 0) + 1 };
}

function vectorClockCompare(a, b) {
  let aGreater = false;
  let bGreater = false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const av = a[k] ?? 0;
    const bv = b[k] ?? 0;
    if (av > bv) aGreater = true;
    if (bv > av) bGreater = true;
  }
  if (aGreater && bGreater) return "concurrent";
  if (aGreater) return "after";
  if (bGreater) return "before";
  return "equal";
}

function calculateBackoffMs(attempt, baseDelayMs = 250, maxDelayMs = 30000, jitterRatio = 0.3) {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = exp * jitterRatio * Math.random();
  return Math.round(Math.min(maxDelayMs, exp * (1 - jitterRatio * 0.5) + jitter));
}

function toCents(amount) {
  if (!Number.isFinite(amount)) {
    throw new Error(`Invalid monetary amount: ${amount}`);
  }
  return Math.round((amount + Number.EPSILON) * 100);
}

function fromCents(cents) {
  return Math.round(cents) / 100;
}

function validateMimeType(mimeType) {
  if (!mimeType || typeof mimeType !== "string") return false;
  return ALLOWED_MEDIA_MIME_TYPES.has(mimeType.split(";")[0].trim().toLowerCase());
}

function validateSafeUri(uri) {
  if (!uri || typeof uri !== "string") return false;
  const trimmed = uri.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:") || lower.includes("\0")) {
    return false;
  }
  return trimmed.length > 0 && trimmed.length <= 2048;
}

function classifyError(message) {
  if (!message) return "unknown";
  const m = String(message).toLowerCase();
  if (m.includes("timeout") || m.includes("timed out")) return "timeout";
  if (m.includes("401") || m.includes("403") || m.includes("unauthorized") || m.includes("forbidden")) return "auth";
  if (m.includes("quota") || m.includes("storage full")) return "quota";
  if (m.includes("checksum") || m.includes("integrity")) return "integrity";
  if (m.includes("conflict") || m.includes("409")) return "conflict";
  if (m.includes("invalid") || m.includes("unsupported") || m.includes("validation")) return "validation";
  if (m.includes("network") || m.includes("offline") || m.includes("forced") || m.includes("503")) return "network";
  return "unknown";
}

function deepClone(value) {
  if (value === null || typeof value !== "object") return value;
  return JSON.parse(JSON.stringify(value));
}

function compareByPriorityAndAge(a, b) {
  const pa = PRIORITY_ORDER[a.priority || "normal"] ?? 2;
  const pb = PRIORITY_ORDER[b.priority || "normal"] ?? 2;
  if (pa !== pb) return pa - pb;
  return a.createdAt - b.createdAt;
}

module.exports = {
  PRIORITY_ORDER,
  ALLOWED_MEDIA_MIME_TYPES,
  generateId,
  simpleChecksum,
  nodeChecksum,
  now,
  sleep,
  mergeVectorClocks,
  mergeAllVectorClocks,
  incrementVectorClock,
  vectorClockCompare,
  calculateBackoffMs,
  toCents,
  fromCents,
  validateMimeType,
  validateSafeUri,
  classifyError,
  deepClone,
  compareByPriorityAndAge,
};
