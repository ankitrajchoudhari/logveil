import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  Schema,
  type GenerativeModel,
  type InferenceSource,
} from 'firebase/ai';
import { CATEGORIES, type Category } from '../core/categorize';
import { templateOf, type LogGroup } from '../core/drain';
import type { Masker } from '../core/mask';
import { getFirebaseApp } from './firebase';

/* ------------------------------------------------------------------ */
/* On-device model status (Chrome's built-in Gemini Nano)              */
/* ------------------------------------------------------------------ */

export type DeviceModelState = 'checking' | 'ready' | 'downloadable' | 'downloading' | 'unavailable';

interface ChromeLanguageModel {
  availability(options?: unknown): Promise<'available' | 'downloadable' | 'downloading' | 'unavailable'>;
  create(options?: unknown): Promise<{ destroy(): void }>;
}

const LANGUAGE_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

function chromeModel(): ChromeLanguageModel | undefined {
  return (globalThis as unknown as { LanguageModel?: ChromeLanguageModel }).LanguageModel;
}

export async function checkDeviceModel(): Promise<DeviceModelState> {
  const lm = chromeModel();
  if (!lm) return 'unavailable';
  try {
    const status = await lm.availability(LANGUAGE_OPTIONS);
    return status === 'available' ? 'ready' : status;
  } catch {
    return 'unavailable';
  }
}

/** Must be called from a click: Chrome only downloads the model after user activation. */
export async function downloadDeviceModel(onProgress: (share: number) => void): Promise<DeviceModelState> {
  const lm = chromeModel();
  if (!lm) return 'unavailable';
  const session = await lm.create({
    ...LANGUAGE_OPTIONS,
    monitor(m: EventTarget) {
      m.addEventListener('downloadprogress', (e) => onProgress((e as unknown as { loaded: number }).loaded));
    },
  });
  session.destroy();
  return checkDeviceModel();
}

/* ------------------------------------------------------------------ */
/* Models through Firebase AI Logic hybrid inference                   */
/* ------------------------------------------------------------------ */

export const CLOUD_TIMEOUT_MS = 45_000;

/** Gemini Nano has a small input window; errors come first in the payload, so they survive the cut. */
export const ON_DEVICE_MAX_CHARS = 3_500;
export const onDeviceInput = (payload: string): string => payload.slice(0, ON_DEVICE_MAX_CHARS);

const ON_DEVICE_SYSTEM =
  'You label groups of server log lines. Values were replaced with <*> or [TYPE_n]; never guess them.';

let cache: { key: string; device: GenerativeModel; cloud: GenerativeModel } | null = null;

function models(cloudModel: string) {
  const app = getFirebaseApp();
  if (!app) throw new AiUnavailableError('Cloud analysis is not set up in this build.');
  if (cache?.key === cloudModel) return cache;

  const ai = getAI(app, { backend: new GoogleAIBackend() });

  // Labels never leave the machine: ONLY_ON_DEVICE throws instead of falling
  // back to the cloud, and that is exactly the behaviour we want here.
  const device = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        ...LANGUAGE_OPTIONS,
        initialPrompts: [{ role: 'system', content: ON_DEVICE_SYSTEM }],
      } as never,
    },
  });

  const cloud = getGenerativeModel(
    ai,
    {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: cloudModel,
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: REPORT_SCHEMA,
        },
        systemInstruction: CLOUD_SYSTEM,
      },
    },
    // The SDK default is three minutes; a stuck request should fail fast and
    // let the user retry instead of watching a spinner.
    { timeout: CLOUD_TIMEOUT_MS },
  );

  cache = { key: cloudModel, device, cloud };
  return cache;
}

export class AiUnavailableError extends Error {}
export class LeakBlockedError extends Error {
  constructor(readonly placeholders: string[]) {
    super(`Blocked: ${placeholders.length} original value(s) were still present in the outgoing text.`);
  }
}

/* ------------------------------------------------------------------ */
/* Step 1: label groups on this machine                                */
/* ------------------------------------------------------------------ */

export interface LabelResult {
  labels: Map<number, { label: string; category: Category }>;
  source: InferenceSource | 'rules';
}

/** Parse "id | label | category" lines; tolerant of the small model's formatting. */
export function parseLabelLines(text: string, ids: number[]): Map<number, { label: string; category: Category }> {
  const out = new Map<number, { label: string; category: Category }>();
  for (const line of text.split('\n')) {
    const m = line.match(/#?(\d+)\s*[|:.)-]\s*([^|]{3,80})\|\s*([a-z]+)/i);
    if (!m) continue;
    const id = Number(m[1]);
    if (!ids.includes(id)) continue;
    const category = m[3].toLowerCase();
    out.set(id, {
      label: m[2].trim().replace(/^["']|["']$/g, '').slice(0, 60),
      category: (CATEGORIES as readonly string[]).includes(category) ? (category as Category) : 'application',
    });
  }
  return out;
}

/**
 * Gives the most important groups a short plain-English label using Gemini
 * Nano. The input is already masked and generalized. Small batches keep
 * each prompt well inside the on-device model's input limit.
 */
export async function labelGroupsOnDevice(groups: LogGroup[], cloudModel: string): Promise<LabelResult> {
  const { device } = models(cloudModel);
  const labels = new Map<number, { label: string; category: Category }>();
  const targets = groups.slice(0, 12);

  for (let i = 0; i < targets.length; i += 4) {
    const batch = targets.slice(i, i + 4);
    const prompt = [
      'For each log group, write one line exactly as: id | label of at most six words | category',
      `category is one of: ${CATEGORIES.join(', ')}.`,
      '',
      ...batch.map((g) => `${g.id}: [${g.level}] ${templateOf(g).slice(0, 220)}${g.detail[0] ? ` / ${g.detail.find((d) => /Caused by|Error|Exception/.test(d))?.slice(0, 160) ?? ''}` : ''}`),
    ].join('\n');

    const result = await device.generateContent(prompt);
    for (const [id, value] of parseLabelLines(result.response.text(), batch.map((g) => g.id))) {
      labels.set(id, value);
    }
  }

  return { labels, source: 'on_device' };
}

/* ------------------------------------------------------------------ */
/* Step 2: root-cause analysis                                         */
/* ------------------------------------------------------------------ */

const CLOUD_SYSTEM = [
  'You are an experienced site reliability engineer reading a compressed incident log.',
  'Each group is "#id level xCount at +mm:ss: template". <*> marks a removed variable and [TYPE_n] a masked secret or personal value.',
  'Lines starting with "exact:" are real (masked) examples of rare events; they often hold the cause.',
  'Find the most likely root cause, citing group ids as evidence. Prefer the earliest change that explains later failures.',
  'Never invent values for <*> or [TYPE_n]. If the evidence is weak, say so and lower the confidence.',
].join(' ');

const REPORT_SCHEMA = Schema.object({
  properties: {
    headline: Schema.string({ description: 'One sentence a tired on-call engineer can act on.' }),
    rootCause: Schema.string({ description: 'Two to four sentences explaining the cause and the chain of effects.' }),
    confidence: Schema.enumString({ enum: ['high', 'medium', 'low'] }),
    evidence: Schema.array({
      items: Schema.object({
        properties: {
          groupId: Schema.integer(),
          why: Schema.string({ description: 'What this group shows, in one short sentence.' }),
        },
      }),
    }),
    timeline: Schema.array({
      items: Schema.object({
        properties: {
          at: Schema.string({ description: 'Relative time such as +10:00.' }),
          event: Schema.string(),
        },
      }),
    }),
    fixes: Schema.array({
      items: Schema.object({
        properties: {
          action: Schema.string({ description: 'An imperative, specific step.' }),
          why: Schema.string(),
        },
      }),
    }),
    checkNext: Schema.array({
      items: Schema.string({ description: 'Something to verify that the log alone cannot confirm.' }),
    }),
  },
});

export interface Report {
  headline: string;
  rootCause: string;
  confidence: 'high' | 'medium' | 'low';
  evidence: Array<{ groupId: number; why: string }>;
  timeline: Array<{ at: string; event: string }>;
  fixes: Array<{ action: string; why: string }>;
  checkNext: string[];
}

export interface AnalysisResult {
  report: Report;
  source: InferenceSource;
  model: string;
  elapsedMs: number;
}

export function parseReport(text: string): Report {
  const cleaned = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  const raw = JSON.parse(cleaned) as Partial<Report>;
  return {
    headline: String(raw.headline ?? '').trim() || 'No clear root cause found.',
    rootCause: String(raw.rootCause ?? '').trim(),
    confidence: raw.confidence === 'high' || raw.confidence === 'medium' ? raw.confidence : 'low',
    evidence: Array.isArray(raw.evidence) ? raw.evidence.filter((e) => Number.isFinite(e?.groupId)) : [],
    timeline: Array.isArray(raw.timeline) ? raw.timeline.filter((t) => t?.event) : [],
    fixes: Array.isArray(raw.fixes) ? raw.fixes.filter((f) => f?.action) : [],
    checkNext: Array.isArray(raw.checkNext) ? raw.checkNext.filter((c) => typeof c === 'string') : [],
  };
}

/**
 * Sends the minimized payload to Gemini in the cloud. The masker's leak
 * check runs immediately before the request: if any original value is
 * present the request is never made.
 */
export async function analyzeInCloud(payload: string, masker: Masker, cloudModel: string): Promise<AnalysisResult> {
  const leaks = masker.findLeaks(payload);
  if (leaks.length > 0) throw new LeakBlockedError(leaks);

  const { cloud } = models(cloudModel);
  const started = performance.now();
  const result = await cloud.generateContent(payload);
  return {
    report: parseReport(result.response.text()),
    source: result.response.inferenceSource ?? 'in_cloud',
    model: cloudModel,
    elapsedMs: Math.round(performance.now() - started),
  };
}

/**
 * Offline route: a shorter read by Gemini Nano. It cannot match the cloud
 * model's reasoning, and the interface says so, but nothing leaves the device.
 */
export async function analyzeOnDevice(payload: string, cloudModel: string): Promise<AnalysisResult> {
  const { device } = models(cloudModel);
  const started = performance.now();
  // Keep within the on-device input limit: errors come first in the payload.
  const trimmed = onDeviceInput(payload);
  const prompt = [
    'Read this compressed incident log and reply as JSON with keys:',
    'headline (one sentence), rootCause (two sentences), confidence (high|medium|low),',
    'evidence (array of {groupId, why}), fixes (array of {action, why}). Use only facts in the log.',
    '',
    trimmed,
  ].join('\n');
  const result = await device.generateContent(prompt);
  return {
    report: parseReport(result.response.text()),
    source: result.response.inferenceSource ?? 'on_device',
    model: 'Gemini Nano',
    elapsedMs: Math.round(performance.now() - started),
  };
}
