/**
 * RUGGEDSYNC — Utilities
 */

import { createHash } from "crypto";

export function generateId(prefix = "rs"): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${ts}_${rand}`;
}

export function simpleChecksum(data: string): string {
  // Lightweight checksum for Node + Browser compatibility in demo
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
    return createHash("sha256").update(data).digest("hex").slice(0, 16);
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
