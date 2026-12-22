/**
 * RUGGEDSYNC — Security, RBAC, Session, Rate Limiting & Audit Layer
 * Zero hardcoded secrets. In-memory sessions with expiration.
 */

import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { AuditLogEntry, Permission, UserRole } from "./types";
import { generateId, now, redactSensitiveText } from "./utils";

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlyArray<Permission>> = {
  admin: [
    "media:read",
    "media:write",
    "media:delete",
    "notes:read",
    "notes:write",
    "notes:resolve",
    "notes:delete",
    "invoices:read",
    "invoices:write",
    "invoices:finalize",
    "invoices:export",
    "jobs:read",
    "jobs:write",
    "sync:force",
    "reliability:recover",
    "search:read",
    "audit:read",
    "ai:use",
    "data:export",
    "data:delete",
  ],
  supervisor: [
    "media:read",
    "media:write",
    "media:delete",
    "notes:read",
    "notes:write",
    "notes:resolve",
    "notes:delete",
    "invoices:read",
    "invoices:write",
    "invoices:finalize",
    "invoices:export",
    "jobs:read",
    "jobs:write",
    "sync:force",
    "reliability:recover",
    "search:read",
    "audit:read",
    "ai:use",
    "data:export",
  ],
  technician: [
    "media:read",
    "media:write",
    "notes:read",
    "notes:write",
    "notes:resolve",
    "invoices:read",
    "invoices:write",
    "invoices:export",
    "jobs:read",
    "jobs:write",
    "sync:force",
    "search:read",
    "ai:use",
  ],
  billing: [
    "media:read",
    "notes:read",
    "invoices:read",
    "invoices:write",
    "invoices:finalize",
    "invoices:export",
    "jobs:read",
    "search:read",
    "audit:read",
    "data:export",
  ],
  viewer: [
    "media:read",
    "notes:read",
    "invoices:read",
    "jobs:read",
    "search:read",
  ],
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  const perms = ROLE_PERMISSIONS[role];
  return Array.isArray(perms) && perms.includes(permission);
}

export class AccessDeniedError extends Error {
  readonly role: UserRole;
  readonly permission: Permission;
  constructor(role: UserRole, permission: Permission, reason?: string) {
    super(
      reason ?? `Role '${role}' does not have permission '${permission}'`
    );
    this.name = "AccessDeniedError";
    this.role = role;
    this.permission = permission;
  }
}

export interface SessionRecord {
  userId: string;
  role: UserRole;
  deviceId: string;
  issuedAt: number;
  expiresAt: number;
  tokenHash: string;
}

/**
 * In-memory signed session manager with automatic expiry and revocation.
 * Never persists raw tokens to localStorage or logs.
 */
export class SessionManager {
  private secret: Buffer;
  private sessions = new Map<string, SessionRecord>();

  constructor(signingKey?: string) {
    this.secret = signingKey ? Buffer.from(signingKey, "utf8") : randomBytes(32);
  }

  private sign(payload: string): string {
    return createHmac("sha256", this.secret).update(payload).digest("base64url");
  }

  issueSession(
    userId: string,
    role: UserRole,
    deviceId: string,
    ttlMs = 8 * 60 * 60 * 1000
  ): { token: string; expiresAt: number } {
    const jti = generateId("ses");
    const issuedAt = now();
    const expiresAt = issuedAt + ttlMs;
    const rawPayload = Buffer.from(
      JSON.stringify({ jti, userId, role, deviceId, issuedAt, expiresAt })
    ).toString("base64url");
    const sig = this.sign(rawPayload);
    const token = `${rawPayload}.${sig}`;
    const tokenHash = this.sign(token);
    this.sessions.set(jti, {
      userId,
      role,
      deviceId,
      issuedAt,
      expiresAt,
      tokenHash,
    });
    return { token, expiresAt };
  }

  verifySession(token: string): SessionRecord | null {
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    const expectedSig = this.sign(payloadB64);
    try {
      const a = Buffer.from(sigB64);
      const b = Buffer.from(expectedSig);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const decoded = JSON.parse(
        Buffer.from(payloadB64, "base64url").toString("utf8")
      ) as { jti: string; expiresAt: number };
      const record = this.sessions.get(decoded.jti);
      if (!record) return null;
      if (record.expiresAt <= now()) {
        this.sessions.delete(decoded.jti);
        return null;
      }
      const tokenHash = this.sign(token);
      if (
        tokenHash.length !== record.tokenHash.length ||
        !timingSafeEqual(Buffer.from(tokenHash), Buffer.from(record.tokenHash))
      ) {
        return null;
      }
      return record;
    } catch {
      return null;
    }
  }

  revokeSession(token: string): boolean {
    if (!token || typeof token !== "string") return false;
    const parts = token.split(".");
    if (parts.length !== 2) return false;
    try {
      const decoded = JSON.parse(
        Buffer.from(parts[0], "base64url").toString("utf8")
      ) as { jti: string };
      return this.sessions.delete(decoded.jti);
    } catch {
      return false;
    }
  }

  pruneExpired(): number {
    const t = now();
    let count = 0;
    for (const [jti, s] of this.sessions.entries()) {
      if (s.expiresAt <= t) {
        this.sessions.delete(jti);
        count++;
      }
    }
    return count;
  }
}

/** Sliding-window in-memory rate limiter for backend integration points. */
export class RateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = 60, windowMs = 60_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  check(key: string): { allowed: boolean; remaining: number; resetAt: number } {
    const t = now();
    if (this.buckets.size > 1000) {
      this.pruneExpired(t);
    }
    const cutoff = t - this.windowMs;
    const existing = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (existing.length >= this.maxRequests) {
      this.buckets.set(key, existing);
      return {
        allowed: false,
        remaining: 0,
        resetAt: existing[0] + this.windowMs,
      };
    }
    existing.push(t);
    this.buckets.set(key, existing);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - existing.length),
      resetAt: existing[0] + this.windowMs,
    };
  }

  pruneExpired(referenceTime = now()): number {
    const cutoff = referenceTime - this.windowMs;
    let removed = 0;
    for (const [k, timestamps] of this.buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        this.buckets.delete(k);
        removed++;
      } else if (fresh.length !== timestamps.length) {
        this.buckets.set(k, fresh);
      }
    }
    return removed;
  }
}

/** Structured audit logger with automatic PII/token redaction. */
export class AuditLogger {
  private entries: AuditLogEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 1000) {
    this.maxEntries = maxEntries;
  }

  record(entry: Omit<AuditLogEntry, "id" | "timestamp">): AuditLogEntry {
    const record: AuditLogEntry = {
      ...entry,
      id: generateId("aud"),
      timestamp: now(),
      reason: entry.reason ? redactSensitiveText(entry.reason) : undefined,
    };
    this.entries.push(record);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    return record;
  }

  list(limit = 100): AuditLogEntry[] {
    return this.entries.slice(-limit);
  }

  clear(): void {
    this.entries = [];
  }
}

export class SecurityGuard {
  private role: UserRole;
  private actorId: string;
  private deviceId: string;
  private enforce: boolean;
  readonly audit: AuditLogger;

  constructor(options: {
    role?: UserRole;
    actorId: string;
    deviceId: string;
    enforce?: boolean;
    audit?: AuditLogger;
  }) {
    this.role = options.role ?? "technician";
    this.actorId = options.actorId;
    this.deviceId = options.deviceId;
    this.enforce = options.enforce ?? false;
    this.audit = options.audit ?? new AuditLogger();
  }

  setRole(role: UserRole): void {
    this.role = role;
  }

  getRole(): UserRole {
    return this.role;
  }

  setEnforcement(enforce: boolean): void {
    this.enforce = enforce;
  }

  assertPermission(
    permission: Permission,
    resourceType: string,
    resourceId: string
  ): void {
    const allowed = hasPermission(this.role, permission);
    this.audit.record({
      actorId: this.actorId,
      role: this.role,
      action: permission,
      resourceType,
      resourceId,
      outcome: allowed ? "allowed" : this.enforce ? "denied" : "allowed",
      reason: allowed
        ? undefined
        : this.enforce
          ? "Permission denied"
          : "Audit warning (RBAC enforcement disabled)",
      deviceId: this.deviceId,
    });
    if (!allowed && this.enforce) {
      throw new AccessDeniedError(this.role, permission);
    }
  }
}
