import { LEVEL_RANK, type Level, type LogEvent } from './parse';

/**
 * Log template mining, after Drain (He et al., ICWS 2017).
 *
 * Lines that differ only in their variables ("timeout after 3012ms" and
 * "timeout after 2981ms") collapse into one template ("timeout after <*>")
 * with a count. This is what turns thousands of lines into a few dozen
 * groups that a model can actually read.
 */

export const WILDCARD = '<*>';

export interface LogGroup {
  id: number;
  tokens: string[];
  count: number;
  /** Worst level seen in this group. */
  level: Level;
  levels: Partial<Record<Level, number>>;
  firstTs?: number;
  lastTs?: number;
  firstLine: number;
  /** Index of the first event, for jumping to an example. */
  firstEvent: number;
  /** The first matching message, already masked, for showing a real example. */
  example: string;
  /**
   * Up to three distinct masked messages. Rare groups are sent with their
   * real wording, because generalizing "pool size 50" and "pool size 5" into
   * one template would hide exactly the change that caused the incident.
   */
  examples: string[];
  /** Stack trace or continuation lines from the first occurrence. */
  detail: string[];
  /** Filled in later by the on-device model or the local fallback. */
  label?: string;
  category?: string;
}

export interface DrainOptions {
  /** Share of matching tokens needed to join a group, 0..1. */
  similarity?: number;
  /** Groups are bucketed by their first N tokens. */
  prefixDepth?: number;
}

const NUMBER = /^[-+]?\d+(?:[.,]\d+)?(?:ms|s|m|h|%|kb|mb|gb|b)?$/i;
const HEX = /^(?:0x)?[0-9a-f]{6,}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLACEHOLDER = /^\[[A-Z_]+_\d+\]$/;
const PUNCT_EDGES = /^([("'[{<]*)(.*?)([)"'\]}>,.;:]*)$/;

/** Replace obvious variables with the wildcard before grouping. */
export function generalizeToken(token: string): string {
  const eq = token.indexOf('=');
  if (eq > 0 && eq < token.length - 1) {
    const value = generalizeToken(token.slice(eq + 1));
    return value === WILDCARD ? `${token.slice(0, eq + 1)}${WILDCARD}` : token;
  }

  const edges = token.match(PUNCT_EDGES);
  const core = edges ? edges[2] : token;
  if (!core) return token;

  if (
    PLACEHOLDER.test(core) ||
    NUMBER.test(core) ||
    UUID.test(core) ||
    (HEX.test(core) && /\d/.test(core)) ||
    // Ids such as req-8f3a21 or order_10293: letters and digits mixed.
    (core.length >= 6 && /\d/.test(core) && /[a-z]/i.test(core) && /[-_:]/.test(core)) ||
    /^\/[\w/.-]*\d[\w/.-]*$/.test(core) // paths carrying ids
  ) {
    return WILDCARD;
  }
  return token;
}

export function tokenize(message: string): string[] {
  return message.split(/\s+/).filter(Boolean).slice(0, 64).map(generalizeToken);
}

function similarity(template: string[], tokens: string[]): number {
  let same = 0;
  for (let i = 0; i < template.length; i++) {
    if (template[i] === tokens[i] || template[i] === WILDCARD) same++;
  }
  return same / template.length;
}

export function mineGroups(events: LogEvent[], options: DrainOptions = {}): LogGroup[] {
  const threshold = options.similarity ?? 0.5;
  const depth = options.prefixDepth ?? 2;
  const buckets = new Map<string, LogGroup[]>();
  const groups: LogGroup[] = [];

  for (const event of events) {
    const tokens = tokenize(event.message);
    if (tokens.length === 0) continue;

    const prefix = tokens
      .slice(0, depth)
      .map((t) => (t === WILDCARD ? '*' : t))
      .join(' ');
    const key = `${tokens.length}|${prefix}`;
    const bucket = buckets.get(key) ?? [];

    let best: LogGroup | undefined;
    let bestScore = -1;
    for (const group of bucket) {
      const score = similarity(group.tokens, tokens);
      if (score > bestScore) {
        bestScore = score;
        best = group;
      }
    }

    if (best && bestScore >= threshold) {
      best.tokens = best.tokens.map((t, i) => (t === tokens[i] ? t : WILDCARD));
      absorb(best, event);
    } else {
      const group: LogGroup = {
        id: groups.length + 1,
        tokens,
        count: 0,
        level: event.level,
        levels: {},
        firstLine: event.line,
        firstEvent: event.index,
        example: event.message,
        examples: [],
        detail: event.detail.slice(0, 8),
      };
      absorb(group, event);
      bucket.push(group);
      buckets.set(key, bucket);
      groups.push(group);
    }
  }

  return groups;
}

function absorb(group: LogGroup, event: LogEvent): void {
  group.count++;
  if (group.examples.length < 3 && !group.examples.includes(event.message)) {
    group.examples.push(event.message);
  }
  group.levels[event.level] = (group.levels[event.level] ?? 0) + 1;
  if (LEVEL_RANK[event.level] > LEVEL_RANK[group.level]) group.level = event.level;
  if (event.ts !== undefined) {
    if (group.firstTs === undefined || event.ts < group.firstTs) group.firstTs = event.ts;
    if (group.lastTs === undefined || event.ts > group.lastTs) group.lastTs = event.ts;
  }
  // Keep the first stack trace we see; later ones are usually identical.
  if (group.detail.length === 0 && event.detail.length > 0) group.detail = event.detail.slice(0, 8);
}

export function templateOf(group: LogGroup): string {
  return group.tokens.join(' ');
}
