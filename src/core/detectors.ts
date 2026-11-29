/**
 * Secret and personal-data detectors.
 *
 * Every detector is deterministic. The on-device model is never trusted to
 * find secrets on its own: a missed key is a leak, so these rules run first
 * and the model only ever sees text that has already been masked.
 */

export type FindingKind =
  | 'private_key'
  | 'jwt'
  | 'aws_key'
  | 'github_token'
  | 'google_api_key'
  | 'stripe_key'
  | 'slack_token'
  | 'bearer_token'
  | 'credential'
  | 'conn_password'
  | 'card'
  | 'email'
  | 'phone'
  | 'ipv4'
  | 'high_entropy'
  | 'rule'
  | 'custom';

export interface Detector {
  kind: FindingKind;
  /** Human-readable name shown in the interface. */
  label: string;
  /** Placeholder prefix, e.g. KEY -> [KEY_3]. */
  tag: string;
  /** Must be global. Flag `d` is added automatically when `group` is set. */
  pattern: RegExp;
  /** Mask only this capture group instead of the whole match. */
  group?: number;
  /** Reject matches that look right but are not (checksums, loopback IPs). */
  validate?: (value: string) => boolean;
}

/** Shannon entropy in bits per character. */
export function shannonEntropy(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** Luhn checksum, used by payment card numbers. */
export function passesLuhn(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function isRoutableIPv4(value: string): boolean {
  if (value === '0.0.0.0' || value === '255.255.255.255') return false;
  if (value.startsWith('127.')) return false;
  return true;
}

/** A long token counts as a likely secret only if it is varied enough. */
export function looksLikeSecret(value: string, minEntropy: number): boolean {
  if (value.length < 24) return false;
  if (/^[0-9a-f]+$/i.test(value)) return false; // hashes and ids, not keys
  if (/^[A-Za-z]+$/.test(value)) return false; // long words, class names
  if (/^\d+$/.test(value)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(value)).length;
  if (classes < 2) return false;
  return shannonEntropy(value) >= minEntropy;
}

export interface DetectorOptions {
  /** Bits per character above which an unknown token is treated as a secret. */
  entropyThreshold?: number;
  /** Extra rules pushed through Remote Config: [{ label, pattern }]. */
  extraRules?: Array<{ label: string; pattern: string }>;
}

/**
 * Ordered by priority. When two matches overlap, the earlier detector wins,
 * so specific formats (a JWT) are named correctly before generic ones
 * (high-entropy string) claim the same text.
 */
export function buildDetectors(options: DetectorOptions = {}): Detector[] {
  const threshold = options.entropyThreshold ?? 4.2;

  const detectors: Detector[] = [
    {
      kind: 'private_key',
      label: 'Private key',
      tag: 'PRIVATE_KEY',
      pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    },
    {
      kind: 'jwt',
      label: 'JWT',
      tag: 'JWT',
      pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    },
    {
      kind: 'aws_key',
      label: 'AWS access key',
      tag: 'KEY',
      pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    },
    {
      kind: 'github_token',
      label: 'GitHub token',
      tag: 'TOKEN',
      pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,})\b/g,
    },
    {
      kind: 'google_api_key',
      label: 'Google API key',
      tag: 'KEY',
      pattern: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g,
    },
    {
      kind: 'stripe_key',
      label: 'Stripe key',
      tag: 'KEY',
      pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
    },
    {
      kind: 'slack_token',
      label: 'Slack token',
      tag: 'TOKEN',
      pattern: /\bxox[abposr]-[0-9A-Za-z-]{10,}\b/g,
    },
    {
      kind: 'bearer_token',
      label: 'Bearer token',
      tag: 'TOKEN',
      pattern: /\bBearer\s+([A-Za-z0-9._~+/-]{16,}=*)/g,
      group: 1,
    },
    {
      kind: 'conn_password',
      label: 'Password in connection string',
      tag: 'SECRET',
      pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:([^\s@/]+)@/gi,
      group: 1,
    },
    {
      kind: 'credential',
      label: 'Password or API secret',
      tag: 'SECRET',
      pattern:
        /\b(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key)\b["']?\s*[:=]\s*["']?([^\s"',;&}]{4,})/gi,
      group: 1,
      // Placeholders from an earlier rule are already safe.
      validate: (v) => !/^\[[A-Z_]+_\d+\]$/.test(v),
    },
    {
      kind: 'card',
      label: 'Card number',
      tag: 'CARD',
      // Card networks start with 2-6 or 8; this also skips epoch-millisecond
      // timestamps (they start with 1), which would otherwise pass Luhn 1 in 10.
      pattern: /\b[2-68](?:[ -]?\d){12,18}\b/g,
      validate: passesLuhn,
    },
    {
      kind: 'email',
      label: 'Email address',
      tag: 'EMAIL',
      pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    },
    {
      kind: 'phone',
      label: 'Phone number',
      tag: 'PHONE',
      // Indian mobile numbers with optional +91, and any number written in
      // international form. Bare digit runs are left alone: logs are full
      // of durations and ids that would otherwise be masked by mistake.
      pattern: /(?<![\w+])(?:\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}|[6-9]\d{9}|\+(?!91)\d{1,3}[\s-]\d{2,4}[\s-]\d{3,4}[\s-]?\d{3,4})(?![\w])/g,
    },
    {
      kind: 'ipv4',
      label: 'IP address',
      tag: 'IP',
      pattern: /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g,
      validate: isRoutableIPv4,
    },
  ];

  for (const rule of options.extraRules ?? []) {
    try {
      detectors.push({
        kind: 'rule',
        label: rule.label,
        tag: 'SECRET',
        pattern: new RegExp(rule.pattern, 'g'),
      });
    } catch {
      // A broken remote rule must never stop masking; skip it.
    }
  }

  detectors.push({
    kind: 'high_entropy',
    label: 'Unrecognised secret-like string',
    tag: 'SECRET',
    pattern: /[A-Za-z0-9+/_=-]{24,}/g,
    validate: (v) => looksLikeSecret(v.replace(/=+$/, ''), threshold),
  });

  return detectors;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A user-supplied term ("acme-prod", a customer name) becomes a literal rule. */
export function customTermDetector(terms: string[]): Detector | null {
  const clean = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2))];
  if (clean.length === 0) return null;
  // Longest first so "acme-prod-db" wins over "acme".
  clean.sort((a, b) => b.length - a.length);
  return {
    kind: 'custom',
    label: 'Your hidden term',
    tag: 'HIDDEN',
    pattern: new RegExp(clean.map(escapeRegExp).join('|'), 'g'),
  };
}
