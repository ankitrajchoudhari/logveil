import { templateOf, type LogGroup } from './drain';

export const CATEGORIES = [
  'database',
  'network',
  'auth',
  'dependency',
  'resource',
  'config',
  'application',
] as const;

export type Category = (typeof CATEGORIES)[number];

const RULES: Array<[Category, RegExp]> = [
  ['database', /\b(sql|postgres|psql|mysql|mongo|redis|jdbc|hikari|pool|deadlock|query|transaction|connection is not available)\b/i],
  ['auth', /\b(unauthori[sz]ed|forbidden|401|403|token expired|invalid token|permission denied|auth)\b/i],
  ['resource', /\b(out ?of ?memory|oom|heap|gc overhead|disk full|no space|too many open files|cpu|throttl)/i],
  ['network', /\b(timeout|timed out|econnrefused|econnreset|connection refused|connection reset|dns|socket|unreachable|tls|ssl)\b/i],
  ['dependency', /\b(5\d\d|upstream|downstream|circuit|retry|retrying|bad gateway|service unavailable)\b/i],
  ['config', /\b(config|env|missing (?:variable|property|setting)|not set|invalid value|feature flag|deploy|rolled out|version)\b/i],
];

/**
 * Keyword fallback used when the on-device model is not available. It is
 * deliberately simple and is shown to the user as "rules", never as AI.
 */
export function categorizeLocally(group: LogGroup): Category {
  const text = `${templateOf(group)} ${group.detail.join(' ')}`;
  for (const [category, re] of RULES) if (re.test(text)) return category;
  return 'application';
}
