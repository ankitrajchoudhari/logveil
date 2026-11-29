import { templateOf, type LogGroup } from './drain';
import { LEVEL_RANK, type Level } from './parse';

export interface PayloadOptions {
  /** Hard ceiling on what may leave the machine, in bytes (UTF-8). */
  maxBytes?: number;
  /** Most groups to include, worst first. */
  maxGroups?: number;
  /** Stack frames kept per group. */
  maxDetailLines?: number;
}

export interface Payload {
  text: string;
  bytes: number;
  includedGroupIds: number[];
  omittedGroups: number;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** A rough, model-agnostic estimate: about four characters per token. */
export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Only the time of day leaves the machine, relative to the first event, so
 * the cloud can order events without learning when the incident happened.
 */
export function relativeTime(ts: number | undefined, origin: number | undefined): string {
  if (ts === undefined || origin === undefined) return '?';
  const s = Math.max(0, Math.round((ts - origin) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `+${h}:${pad(m)}:${pad(sec)}` : `+${pad(m)}:${pad(sec)}`;
}

/** Worst problems first; among equals, the most frequent and then the earliest. */
export function rankGroups(groups: LogGroup[]): LogGroup[] {
  return [...groups].sort(
    (a, b) =>
      LEVEL_RANK[b.level] - LEVEL_RANK[a.level] ||
      b.count - a.count ||
      (a.firstTs ?? Infinity) - (b.firstTs ?? Infinity) ||
      a.id - b.id,
  );
}

function levelCounts(groups: LogGroup[]): string {
  const totals: Partial<Record<Level, number>> = {};
  for (const g of groups) {
    for (const [level, n] of Object.entries(g.levels) as Array<[Level, number]>) {
      totals[level] = (totals[level] ?? 0) + n;
    }
  }
  return (['fatal', 'error', 'warn', 'info', 'debug', 'unknown'] as Level[])
    .filter((l) => totals[l])
    .map((l) => `${l}=${totals[l]}`)
    .join(' ');
}

function groupBlock(g: LogGroup, origin: number | undefined, maxDetail: number): string {
  const when =
    g.firstTs === g.lastTs
      ? relativeTime(g.firstTs, origin)
      : `${relativeTime(g.firstTs, origin)}..${relativeTime(g.lastTs, origin)}`;
  const lines = [`#${g.id} ${g.level} x${g.count} at ${when}: ${templateOf(g)}`];
  if (g.label) lines.push(`  local label: ${g.label}`);
  // Rare lines keep their exact (masked) wording: config changes and deploys
  // are usually rare, and their numbers are the evidence.
  if (g.count <= 5) for (const ex of g.examples) lines.push(`  exact: ${ex}`);
  for (const d of g.detail.slice(0, maxDetail)) lines.push(`  | ${d.trim()}`);
  return lines.join('\n');
}

/**
 * Builds the only text that is ever sent to the cloud. Input groups must
 * already be masked; this function minimizes on top of that by dropping
 * dates, raw lines and low-value groups, and by enforcing a byte budget.
 */
export function buildPayload(
  groups: LogGroup[],
  meta: { format: string; events: number; lines: number },
  options: PayloadOptions = {},
): Payload {
  const maxBytes = options.maxBytes ?? 12_000;
  const maxGroups = options.maxGroups ?? 40;
  const maxDetail = options.maxDetailLines ?? 6;

  const origin = groups.reduce<number | undefined>(
    (min, g) => (g.firstTs !== undefined && (min === undefined || g.firstTs < min) ? g.firstTs : min),
    undefined,
  );
  const end = groups.reduce<number | undefined>(
    (max, g) => (g.lastTs !== undefined && (max === undefined || g.lastTs > max) ? g.lastTs : max),
    undefined,
  );

  const header = [
    `format=${meta.format} lines=${meta.lines} events=${meta.events} groups=${groups.length}`,
    `span=${relativeTime(end, origin)} levels: ${levelCounts(groups)}`,
    'Secrets and personal data are replaced with <*> or [TYPE_n]. Times are relative to the first event.',
    '',
  ].join('\n');

  // Selection order: every warning and error, then rare routine lines (deploys,
  // restarts and config changes are rare and usually explain an incident),
  // then a few of the busiest routine lines as a baseline.
  const severe = rankGroups(groups.filter((g) => LEVEL_RANK[g.level] >= LEVEL_RANK.warn));
  const routine = groups.filter((g) => LEVEL_RANK[g.level] < LEVEL_RANK.warn);
  const rare = routine
    .filter((g) => g.count <= 5)
    .sort((a, b) => (a.firstTs ?? Infinity) - (b.firstTs ?? Infinity) || a.id - b.id);
  const busy = routine
    .filter((g) => g.count > 5)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  let text = header;
  const included: number[] = [];

  for (const g of [...severe, ...rare, ...busy]) {
    if (included.length >= maxGroups) break;
    const block = groupBlock(g, origin, maxDetail) + '\n';
    if (utf8Bytes(text + block) > maxBytes) continue;
    text += block;
    included.push(g.id);
  }

  return {
    text,
    bytes: utf8Bytes(text),
    includedGroupIds: included,
    omittedGroups: groups.length - included.length,
  };
}
