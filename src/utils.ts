/**
 * RUGGEDSYNC — Core Utilities (v2.0.0)
 * Cryptographic IDs, integrity checksums, vector clocks, backoff math,
 * exact currency arithmetic, validation, and log sanitization.
 */

import { createHash, randomBytes, randomUUID } from "crypto";
import { ErrorCategory, MediaCategory, SyncPriority } from "./types";

export const PRIORITY_ORDER: Record<SyncPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export const ALLOWED_MEDIA_MIME_TYPES = new Set([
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

export function generateId(prefix = "rs"): string {
  const ts = Date.now().toString(36);
  try {
    if (typeof randomUUID === "function") {
      return `${prefix}_${ts}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    }
    return `${prefix}_${ts}_${randomBytes(6).toString("hex")}`;
  } catch {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return `${prefix}_${ts}_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    }
    const rand = Math.random().toString(36).slice(2, 10);
    return `${prefix}_${ts}_${rand}`;
  }
}

export function generateIdempotencyKey(
  entityType: string,
  entityId: string,
  action: string,
  versionOrChecksum: string | number
): string {
  return `idem_${nodeChecksum(`${entityType}:${entityId}:${action}:${versionOrChecksum}`)}`;
}

export function simpleChecksum(data: string): string {
  let hash = 0;
  for (let i = 0; i < data.length; i++) {
    const char = data.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return `c${Math.abs(hash).toString(16)}`;
}

export function nodeChecksum(data: string | Buffer): string {
  try {
    return createHash("sha256").update(data).digest("hex").slice(0, 24);
  } catch {
    return simpleChecksum(String(data));
  }
}

export function sha256Full(data: string | Buffer): string {
  try {
    return createHash("sha256").update(data).digest("hex");
  } catch {
    return simpleChecksum(String(data));
  }
}

export function now(): number {
  return Date.now();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function mergeVectorClocks(
  a: Record<string, number>,
  b: Record<string, number>
): Record<string, number> {
  const result = { ...a };
  for (const [k, v] of Object.entries(b)) {
    result[k] = Math.max(result[k] ?? 0, v);
  }
  return result;
}

export function mergeAllVectorClocks(
  clocks: Array<Record<string, number> | undefined>
): Record<string, number> {
  let merged: Record<string, number> = {};
  for (const c of clocks) {
    if (c) merged = mergeVectorClocks(merged, c);
  }
  return merged;
}

export function incrementVectorClock(
  clock: Record<string, number>,
  deviceId: string
): Record<string, number> {
  return {
    ...clock,
    [deviceId]: (clock[deviceId] ?? 0) + 1,
  };
}

export function vectorClockCompare(
  a: Record<string, number>,
  b: Record<string, number>
): "before" | "after" | "concurrent" | "equal" {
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

/** Exponential backoff with bounded jitter to avoid retry storms. */
export function calculateBackoffMs(
  attempt: number,
  baseDelayMs = 250,
  maxDelayMs = 30000,
  jitterRatio = 0.3
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = exp * jitterRatio * Math.random();
  return Math.round(Math.min(maxDelayMs, exp * (1 - jitterRatio * 0.5) + jitter));
}

/** Exact minor-unit (cents) conversion to avoid floating-point drift. */
export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new Error(`Invalid monetary amount: ${amount}`);
  }
  return Math.round((amount + Number.EPSILON) * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export function validateMimeType(mimeType: string): boolean {
  if (!mimeType || typeof mimeType !== "string") return false;
  const normalized = mimeType.split(";")[0].trim().toLowerCase();
  return ALLOWED_MEDIA_MIME_TYPES.has(normalized);
}

export function inferMediaCategory(mimeType: string): MediaCategory {
  const m = (mimeType || "").toLowerCase();
  if (m.startsWith("image/")) return "photo";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf" || m === "text/plain" || m === "application/json") {
    return "document";
  }
  return "other";
}

export function validateSafeUri(uri: string): boolean {
  if (!uri || typeof uri !== "string") return false;
  const trimmed = uri.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.includes("\0")
  ) {
    return false;
  }
  return trimmed.length > 0 && trimmed.length <= 2048;
}

export function sanitizeString(value: unknown, maxLength = 2000): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\0/g, "").slice(0, maxLength);
}

export function classifyError(message?: string): ErrorCategory {
  if (!message) return "unknown";
  const m = message.toLowerCase();
  if (m.includes("timeout") || m.includes("timed out") || m.includes("etimedout")) {
    return "timeout";
  }
  if (
    m.includes("401") ||
    m.includes("403") ||
    m.includes("unauthorized") ||
    m.includes("forbidden") ||
    m.includes("permission") ||
    m.includes("token")
  ) {
    return "auth";
  }
  if (m.includes("quota") || m.includes("storage full") || m.includes("507")) {
    return "quota";
  }
  if (m.includes("checksum") || m.includes("integrity") || m.includes("corrupt")) {
    return "integrity";
  }
  if (m.includes("conflict") || m.includes("409") || m.includes("version mismatch")) {
    return "conflict";
  }
  if (
    m.includes("invalid") ||
    m.includes("unsupported") ||
    m.includes("400") ||
    m.includes("validation")
  ) {
    return "validation";
  }
  if (
    m.includes("network") ||
    m.includes("offline") ||
    m.includes("fetch") ||
    m.includes("econn") ||
    m.includes("503") ||
    m.includes("502") ||
    m.includes("forced")
  ) {
    return "network";
  }
  return "unknown";
}

const SENSITIVE_KEY_PATTERN =
  /password|secret|token|authorization|apikey|api_key|card|cvv|ssn|email|phone|address/i;

export function redactSensitiveText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL_REDACTED]")
    .replace(/\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, "[PHONE_REDACTED]")
    .replace(/\b(sk|pk|AIza|ghp)[A-Za-z0-9_\-]{12,}\b/g, "[KEY_REDACTED]");
}

export function redactLogObject(
  data: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!data) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = "[REDACTED]";
    } else if (typeof v === "string") {
      out[k] = redactSensitiveText(v);
    } else if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = redactLogObject(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Neutralizes spreadsheet formula injection in CSV exports. */
export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function deepClone<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fallback below
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function compareByPriorityAndAge(
  a: { priority?: SyncPriority; createdAt: number },
  b: { priority?: SyncPriority; createdAt: number }
): number {
  const pa = PRIORITY_ORDER[a.priority ?? "normal"];
  const pb = PRIORITY_ORDER[b.priority ?? "normal"];
  if (pa !== pb) return pa - pb;
  return a.createdAt - b.createdAt;
}
