/**
 * RUGGEDSYNC — Optional AI Intelligence Layer
 * Privacy-aware, independently configurable, and NEVER required for core offline sync.
 *
 * When no external AIProvider is configured, deterministic local heuristic helpers
 * are returned with `mode: "local-heuristic"` so the caller always knows whether
 * an output came from an external model or local rule-based analysis.
 */

import { Note, SyncEvent } from "./types";
import { classifyError, redactSensitiveText } from "./utils";

export interface AIProvider {
  readonly name: string;
  readonly configured: boolean;
  complete(prompt: string, systemInstruction?: string): Promise<string>;
}

export interface AIResponse<T> {
  mode: "external-ai" | "local-heuristic";
  provider: string;
  privacyRedacted: boolean;
  result: T;
}

export class AIIntelligenceLayer {
  private provider?: AIProvider;
  private enabled: boolean;

  constructor(options?: { provider?: AIProvider; enabled?: boolean }) {
    this.provider = options?.provider;
    this.enabled = options?.enabled ?? false;
  }

  setProvider(provider: AIProvider | undefined) {
    this.provider = provider;
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
  }

  getStatus() {
    return {
      enabled: this.enabled,
      providerConfigured: Boolean(this.provider?.configured),
      providerName: this.provider?.name ?? "none",
      offlineIndependent: true,
    };
  }

  async summarizeNote(note: Note): Promise<AIResponse<string>> {
    const safeText = redactSensitiveText(note.currentContent);
    if (this.enabled && this.provider?.configured) {
      const result = await this.provider.complete(
        `Summarize this field service note in 2 concise sentences:\n\nTitle: ${redactSensitiveText(note.title)}\nContent: ${safeText}`,
        "You summarize technician field notes accurately without inventing facts."
      );
      return {
        mode: "external-ai",
        provider: this.provider.name,
        privacyRedacted: true,
        result,
      };
    }

    // Honest deterministic fallback (not an LLM call)
    const sentences = safeText
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const summary =
      sentences.length > 0
        ? sentences.slice(0, 2).join(" ")
        : safeText.slice(0, 160);
    return {
      mode: "local-heuristic",
      provider: "offline-rules",
      privacyRedacted: true,
      result: summary || "Empty note.",
    };
  }

  async explainSyncError(eventOrMessage: SyncEvent | string): Promise<
    AIResponse<{ category: string; explanation: string; nextStep: string }>
  > {
    const rawMsg =
      typeof eventOrMessage === "string"
        ? eventOrMessage
        : `${eventOrMessage.action}: ${eventOrMessage.message ?? "Unknown failure"}`;
    const safeMsg = redactSensitiveText(rawMsg);
    const category = classifyError(safeMsg);

    if (this.enabled && this.provider?.configured) {
      const explanation = await this.provider.complete(
        `Explain this field-sync failure clearly and suggest one safe next step:\n${safeMsg}`,
        "Provide concise technical guidance for field operations engineers."
      );
      return {
        mode: "external-ai",
        provider: this.provider.name,
        privacyRedacted: true,
        result: {
          category,
          explanation,
          nextStep: "Apply the guidance above and verify via Safe Recovery.",
        },
      };
    }

    const guidanceMap: Record<string, { explanation: string; nextStep: string }> = {
      network: {
        explanation: "The upload or sync request could not reach the endpoint due to unstable or offline connectivity.",
        nextStep: "Keep items queued locally; sync will drain automatically once connectivity is verified.",
      },
      timeout: {
        explanation: "The operation took longer than the configured threshold and was interrupted.",
        nextStep: "Run safe recovery to requeue interrupted uploads without losing local files.",
      },
      auth: {
        explanation: "The server rejected the request due to missing, expired, or unauthorized credentials.",
        nextStep: "Renew the session token or check RUGGEDSYNC_API_KEY configuration.",
      },
      quota: {
        explanation: "Local or remote storage capacity limits prevented persisting the asset.",
        nextStep: "Confirm already-uploaded files or reduce media resolution/quality before retrying.",
      },
      integrity: {
        explanation: "A checksum mismatch detected corrupted or altered data during transfer.",
        nextStep: "Do not overwrite good data; re-enqueue from the original local source.",
      },
      conflict: {
        explanation: "Multiple devices modified the same record concurrently.",
        nextStep: "Use three-way merge (notes) or side-by-side selection (invoices) to resolve safely.",
      },
      validation: {
        explanation: "Input fields or MIME type failed client or server validation rules.",
        nextStep: "Inspect required fields, numeric values, and supported file types.",
      },
      unknown: {
        explanation: "An unclassified error occurred during synchronization.",
        nextStep: "Check recent events and retry after confirming backend reachability.",
      },
    };

    return {
      mode: "local-heuristic",
      provider: "offline-rules",
      privacyRedacted: true,
      result: { category, ...(guidanceMap[category] ?? guidanceMap.unknown) },
    };
  }
}
