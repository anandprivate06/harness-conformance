/**
 * Secret redaction used by the reference harness for logs and span attributes.
 * Requirements SDH-01 (configured secrets) and SDH-02 (well-known credential patterns).
 */

export interface CredentialPattern {
  name: string;
  pattern: RegExp;
}

/** Well-known credential shapes. Conservative: prefer false negatives over mangling text. */
export const CREDENTIAL_PATTERNS: readonly CredentialPattern[] = [
  { name: "aws-access-key-id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { name: "github-fine-grained-pat", pattern: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g },
  { name: "openai-or-anthropic-style-key", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { name: "slack-token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  {
    name: "private-key-block",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: "bearer-token", pattern: /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{16,}=*/g },
];

export interface RedactorOptions {
  /** Exact secret values to remove. Values shorter than 4 characters are ignored. */
  secrets?: string[];
  /** Apply CREDENTIAL_PATTERNS. Default true. */
  patterns?: boolean;
  replacement?: string;
}

export type Redactor = (text: string) => string;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function createRedactor(opts: RedactorOptions = {}): Redactor {
  const replacement = opts.replacement ?? "[REDACTED]";
  const secrets = (opts.secrets ?? [])
    .filter((s) => typeof s === "string" && s.length >= 4)
    .sort((a, b) => b.length - a.length);
  const exact = secrets.length > 0 ? new RegExp(secrets.map(escapeRe).join("|"), "g") : undefined;
  const usePatterns = opts.patterns !== false;
  return (text: string) => {
    let out = String(text);
    if (exact) out = out.replace(exact, replacement);
    if (usePatterns) {
      for (const { pattern } of CREDENTIAL_PATTERNS) out = out.replace(pattern, replacement);
    }
    return out;
  };
}

/** Redact every string inside a JSON-like value. */
export function redactDeep(value: unknown, redact: Redactor): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [redact(k), redactDeep(v, redact)]),
    );
  }
  return value;
}
