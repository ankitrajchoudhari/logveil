import { customTermDetector, type Detector, type FindingKind } from './detectors';

export interface Finding {
  kind: FindingKind;
  label: string;
  placeholder: string;
}

export interface MaskSummaryItem {
  kind: FindingKind;
  label: string;
  /** Distinct values hidden. */
  unique: number;
  /** Total occurrences replaced. */
  occurrences: number;
}

interface Span {
  start: number;
  end: number;
  detector: Detector;
  priority: number;
}

const PLACEHOLDER = /\[[A-Z_]+_\d+\]/g;

/**
 * Replaces sensitive values with stable placeholders and remembers the
 * mapping, so the same email is [EMAIL_1] everywhere and the cloud's answer
 * can be turned back into real values on this screen only.
 *
 * The mapping never leaves the Masker. Nothing in this class does I/O.
 */
export class Masker {
  private readonly valueToPlaceholder = new Map<string, string>();
  private readonly placeholderToValue = new Map<string, string>();
  private readonly placeholderInfo = new Map<string, Finding>();
  private readonly tagCounters = new Map<string, number>();
  private readonly occurrences = new Map<string, number>();
  private readonly detectors: Detector[];

  constructor(detectors: Detector[], customTerms: string[] = []) {
    const custom = customTermDetector(customTerms);
    // Your own terms are the most specific rule there is, so they go first.
    this.detectors = custom ? [custom, ...detectors] : [...detectors];
  }

  mask(text: string): string {
    const spans = this.collectSpans(text);
    if (spans.length === 0) return text;

    let out = '';
    let cursor = 0;
    for (const span of spans) {
      const value = text.slice(span.start, span.end);
      out += text.slice(cursor, span.start) + this.placeholderFor(value, span.detector);
      cursor = span.end;
    }
    return out + text.slice(cursor);
  }

  /** Put real values back. Used only for rendering on this device. */
  restore(text: string): string {
    return text.replace(PLACEHOLDER, (ph) => this.placeholderToValue.get(ph) ?? ph);
  }

  valueOf(placeholder: string): string | undefined {
    return this.placeholderToValue.get(placeholder);
  }

  infoOf(placeholder: string): Finding | undefined {
    return this.placeholderInfo.get(placeholder);
  }

  get uniqueCount(): number {
    return this.placeholderToValue.size;
  }

  get occurrenceCount(): number {
    let total = 0;
    for (const n of this.occurrences.values()) total += n;
    return total;
  }

  summary(): MaskSummaryItem[] {
    const byKind = new Map<FindingKind, MaskSummaryItem>();
    for (const [placeholder, info] of this.placeholderInfo) {
      const item = byKind.get(info.kind) ?? {
        kind: info.kind,
        label: info.label,
        unique: 0,
        occurrences: 0,
      };
      item.unique += 1;
      item.occurrences += this.occurrences.get(placeholder) ?? 0;
      byKind.set(info.kind, item);
    }
    return [...byKind.values()].sort((a, b) => b.occurrences - a.occurrences);
  }

  /**
   * Last line of defence before anything is sent: returns the placeholders
   * whose original value still appears in the outgoing text. An empty array
   * means the check passed.
   */
  findLeaks(outgoing: string): string[] {
    const leaks: string[] = [];
    for (const [placeholder, value] of this.placeholderToValue) {
      if (value.length >= 4 && outgoing.includes(value)) leaks.push(placeholder);
    }
    return leaks;
  }

  private placeholderFor(value: string, detector: Detector): string {
    let placeholder = this.valueToPlaceholder.get(value);
    if (!placeholder) {
      const n = (this.tagCounters.get(detector.tag) ?? 0) + 1;
      this.tagCounters.set(detector.tag, n);
      placeholder = `[${detector.tag}_${n}]`;
      this.valueToPlaceholder.set(value, placeholder);
      this.placeholderToValue.set(placeholder, value);
      this.placeholderInfo.set(placeholder, {
        kind: detector.kind,
        label: detector.label,
        placeholder,
      });
    }
    this.occurrences.set(placeholder, (this.occurrences.get(placeholder) ?? 0) + 1);
    return placeholder;
  }

  private collectSpans(text: string): Span[] {
    const candidates: Span[] = [];

    this.detectors.forEach((detector, priority) => {
      const flags = detector.pattern.flags.includes('g')
        ? detector.pattern.flags
        : detector.pattern.flags + 'g';
      const re = new RegExp(
        detector.pattern.source,
        detector.group !== undefined && !flags.includes('d') ? flags + 'd' : flags,
      );

      for (const match of text.matchAll(re)) {
        let start = match.index;
        let end = start + match[0].length;
        if (detector.group !== undefined) {
          const indices = match.indices?.[detector.group];
          if (!indices) continue;
          [start, end] = indices;
        }
        if (end <= start) continue;
        const value = text.slice(start, end);
        if (detector.validate && !detector.validate(value)) continue;
        candidates.push({ start, end, detector, priority });
      }
    });

    // Existing placeholders are already safe and must not be re-masked.
    for (const match of text.matchAll(PLACEHOLDER)) {
      candidates.push({
        start: match.index,
        end: match.index + match[0].length,
        detector: { kind: 'custom', label: '', tag: '', pattern: PLACEHOLDER },
        priority: -1,
      });
    }

    // Higher priority first, then longer match, then earlier position.
    candidates.sort(
      (a, b) => a.priority - b.priority || b.end - b.start - (a.end - a.start) || a.start - b.start,
    );

    // One byte per character keeps overlap checks linear even for logs with
    // tens of thousands of matches.
    const occupied = new Uint8Array(text.length);
    const taken: Span[] = [];
    for (const span of candidates) {
      let free = true;
      for (let i = span.start; i < span.end; i++) {
        if (occupied[i]) {
          free = false;
          break;
        }
      }
      if (!free) continue;
      occupied.fill(1, span.start, span.end);
      taken.push(span);
    }

    return taken.filter((s) => s.priority >= 0).sort((a, b) => a.start - b.start);
  }
}
