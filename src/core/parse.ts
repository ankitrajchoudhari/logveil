export type Level = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'unknown';
export type LogFormat = 'json' | 'text';

export interface LogEvent {
  /** Position of the event in the log, starting at 0. */
  index: number;
  /** 1-based line number of the event's first line. */
  line: number;
  level: Level;
  /** Milliseconds since epoch, when a timestamp could be read. */
  ts?: number;
  /** The message with timestamp and level stripped; used for grouping. */
  message: string;
  /** Continuation lines: stack frames, "Caused by", wrapped output. */
  detail: string[];
}

export interface ParsedLog {
  format: LogFormat;
  events: LogEvent[];
  lineCount: number;
}

export const LEVEL_RANK: Record<Level, number> = {
  fatal: 5,
  error: 4,
  warn: 3,
  info: 2,
  debug: 1,
  unknown: 0,
};

const LEVEL_WORD =
  /(?:^|[\s[|(])(FATAL|CRITICAL|CRIT|EMERG|ALERT|SEVERE|ERROR|ERR|WARNING|WARN|INFO|NOTICE|DEBUG|TRACE)(?=$|[\s\]|):])/i;

const TIMESTAMP =
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:\s?(?:Z|[+-]\d{2}:?\d{2}))?/;

const CONTINUATION =
  /^(?:\s+\S|Caused by:|Traceback \(most recent call last\):|\.\.\. \d+ (?:more|common frames omitted)|[\w$.]+(?:Exception|Error)(?::|$))/;

export function normalizeLevel(raw: string | undefined | null): Level {
  if (!raw) return 'unknown';
  const v = String(raw).toLowerCase();
  if (['fatal', 'critical', 'crit', 'emerg', 'alert', 'severe', 'panic'].includes(v)) return 'fatal';
  if (['error', 'err'].includes(v)) return 'error';
  if (['warn', 'warning'].includes(v)) return 'warn';
  if (['info', 'notice', 'information'].includes(v)) return 'info';
  if (['debug', 'trace', 'verbose'].includes(v)) return 'debug';
  // Numeric levels used by pino/bunyan.
  const n = Number(v);
  if (Number.isFinite(n)) {
    if (n >= 60) return 'fatal';
    if (n >= 50) return 'error';
    if (n >= 40) return 'warn';
    if (n >= 30) return 'info';
    return 'debug';
  }
  return 'unknown';
}

export function parseTimestamp(raw: string): number | undefined {
  const iso = raw.replace(',', '.').replace(' ', 'T').replace(/\s(?=[Z+-])/, '');
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

function readJsonTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number') {
    // Seconds or milliseconds since epoch.
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const m = value.match(TIMESTAMP);
    return m ? parseTimestamp(m[0]) : parseTimestamp(value);
  }
  return undefined;
}

function pick(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key];
  }
  return undefined;
}

export function detectFormat(lines: string[]): LogFormat {
  const sample = lines.filter((l) => l.trim()).slice(0, 50);
  if (sample.length === 0) return 'text';
  let json = 0;
  for (const line of sample) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      if (typeof JSON.parse(t) === 'object') json++;
    } catch {
      /* not JSON */
    }
  }
  return json / sample.length >= 0.6 ? 'json' : 'text';
}

function parseJsonLine(line: string): Omit<LogEvent, 'index' | 'line'> | null {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;

  const message = String(pick(o, ['msg', 'message', 'log', 'text', 'event']) ?? '');
  const err = (o.err ?? o.error ?? o.exception) as unknown;
  const detail: string[] = [];
  let errorText = '';
  if (typeof err === 'string') errorText = err;
  else if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    errorText = [e.type ?? e.name, e.message].filter(Boolean).join(': ');
    if (typeof e.stack === 'string') {
      detail.push(...e.stack.split('\n').slice(1).map((s) => s.trimEnd()).filter(Boolean));
    }
  }
  if (typeof o.stack === 'string') {
    detail.push(...o.stack.split('\n').slice(1).map((s) => s.trimEnd()).filter(Boolean));
  }

  return {
    level: normalizeLevel(pick(o, ['level', 'severity', 'lvl', 'levelname', 'log.level']) as string),
    ts: readJsonTimestamp(pick(o, ['time', 'timestamp', 'ts', '@timestamp', 'datetime'])),
    message: [message, errorText].filter(Boolean).join(' | ') || line,
    detail,
  };
}

function parseTextHead(line: string): Omit<LogEvent, 'index' | 'line' | 'detail'> {
  let rest = line;
  let ts: number | undefined;

  const tsMatch = rest.match(TIMESTAMP);
  if (tsMatch && tsMatch.index !== undefined && tsMatch.index < 40) {
    ts = parseTimestamp(tsMatch[0]);
    rest = rest.slice(0, tsMatch.index) + rest.slice(tsMatch.index + tsMatch[0].length);
  }

  let level: Level = 'unknown';
  const lvMatch = rest.match(LEVEL_WORD);
  if (lvMatch && lvMatch.index !== undefined && lvMatch.index < 60) {
    level = normalizeLevel(lvMatch[1]);
    const at = lvMatch.index + lvMatch[0].indexOf(lvMatch[1]);
    rest = rest.slice(0, at) + rest.slice(at + lvMatch[1].length);
  }

  // Drop the punctuation left behind: "[]", "-", ":" at the start.
  const message = rest.replace(/\[\s*\]/g, '').replace(/^[\s\-:|]+/, '').trim();
  return { level, ts, message: message || line.trim() };
}

function startsWithTimestamp(line: string): boolean {
  const m = line.match(TIMESTAMP);
  return !!m && m.index !== undefined && m.index < 40;
}

/**
 * Splits a log into events. Stack traces and wrapped lines are attached to
 * the event above them, so one Java exception is one event, not forty.
 */
export function parseLog(text: string): ParsedLog {
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const format = detectFormat(lines);
  const events: LogEvent[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    if (format === 'json' && line.trim().startsWith('{')) {
      const parsed = parseJsonLine(line.trim());
      if (parsed) {
        events.push({ ...parsed, index: events.length, line: i + 1 });
        continue;
      }
    }

    const prev = events[events.length - 1];
    if (prev && !startsWithTimestamp(line) && CONTINUATION.test(line)) {
      // Keep traces readable but bounded; very long ones add noise, not signal.
      if (prev.detail.length < 60) prev.detail.push(line.trimEnd());
      continue;
    }

    events.push({ ...parseTextHead(line), detail: [], index: events.length, line: i + 1 });
  }

  return { format, events, lineCount: lines.length };
}
