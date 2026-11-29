import { categorizeLocally } from './categorize';
import { buildDetectors, type DetectorOptions } from './detectors';
import { mineGroups, type LogGroup } from './drain';
import { Masker } from './mask';
import { parseLog, type LogEvent, type LogFormat } from './parse';
import { approxTokens, buildPayload, rankGroups, utf8Bytes, type Payload, type PayloadOptions } from './payload';

export interface LocalAnalysis {
  masker: Masker;
  maskedText: string;
  format: LogFormat;
  events: LogEvent[];
  groups: LogGroup[];
  /** Groups sorted worst first, for display. */
  ranked: LogGroup[];
  payload: Payload;
  stats: {
    rawBytes: number;
    rawTokens: number;
    lines: number;
    events: number;
    payloadBytes: number;
    payloadTokens: number;
    /** Share of the original that never leaves the machine, 0..1. */
    reduction: number;
    elapsedMs: number;
  };
}

export interface AnalyzeOptions extends DetectorOptions, PayloadOptions {
  customTerms?: string[];
  similarity?: number;
}

/**
 * Everything in here runs on the user's machine and makes no network calls.
 * Order matters: mask first, so parsing, grouping and payload building only
 * ever handle text that is already safe.
 */
export function analyzeLocally(raw: string, options: AnalyzeOptions = {}): LocalAnalysis {
  const started = performance.now();

  const masker = new Masker(buildDetectors(options), options.customTerms ?? []);
  const maskedText = masker.mask(raw);
  const parsed = parseLog(maskedText);
  const groups = mineGroups(parsed.events, { similarity: options.similarity });
  for (const g of groups) g.category = categorizeLocally(g);

  const payload = buildPayload(
    groups,
    { format: parsed.format, events: parsed.events.length, lines: parsed.lineCount },
    options,
  );

  const rawBytes = utf8Bytes(raw);
  return {
    masker,
    maskedText,
    format: parsed.format,
    events: parsed.events,
    groups,
    ranked: rankGroups(groups),
    payload,
    stats: {
      rawBytes,
      rawTokens: approxTokens(raw),
      lines: parsed.lineCount,
      events: parsed.events.length,
      payloadBytes: payload.bytes,
      payloadTokens: approxTokens(payload.text),
      reduction: rawBytes === 0 ? 0 : 1 - payload.bytes / rawBytes,
      elapsedMs: Math.round(performance.now() - started),
    },
  };
}

/** Rebuild the payload after the on-device model has added labels. */
export function rebuildPayload(analysis: LocalAnalysis, options: PayloadOptions = {}): LocalAnalysis {
  const payload = buildPayload(
    analysis.groups,
    { format: analysis.format, events: analysis.events.length, lines: analysis.stats.lines },
    options,
  );
  return {
    ...analysis,
    payload,
    stats: {
      ...analysis.stats,
      payloadBytes: payload.bytes,
      payloadTokens: approxTokens(payload.text),
      reduction: analysis.stats.rawBytes === 0 ? 0 : 1 - payload.bytes / analysis.stats.rawBytes,
    },
  };
}
