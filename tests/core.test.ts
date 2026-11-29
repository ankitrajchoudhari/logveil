import { describe, expect, it } from 'vitest';
import { buildDetectors, looksLikeSecret, passesLuhn, shannonEntropy } from '../src/core/detectors';
import { mineGroups, templateOf, tokenize, WILDCARD } from '../src/core/drain';
import { Masker } from '../src/core/mask';
import { parseLog } from '../src/core/parse';
import { buildPayload, relativeTime, utf8Bytes } from '../src/core/payload';
import { analyzeLocally } from '../src/core/pipeline';
import { generateCheckoutIncident } from '../src/samples/checkoutIncident';

// Test secrets are assembled from parts so the repository never contains a
// string that secret scanners would flag as a real credential.
const fake = {
  aws: 'AK' + 'IA' + 'Q7RZ4MNB2XK5PL3W',
  github: 'gh' + 'p_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
  google: 'AI' + 'za' + 'Sy' + 'D3x9Lm2Qv8Rt5Wz1Yb7Nc4Hk6Jp0Fg2As8',
  stripe: 'sk' + '_live_' + '4eC39HqLyjWDarjtT1zdp7dc',
  jwt: 'ey' + 'JhbGciOiJIUzI1NiJ9.' + 'ey' + 'JzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
};

const masker = () => new Masker(buildDetectors());

describe('detectors', () => {
  it('validates card numbers with Luhn and rejects near misses', () => {
    expect(passesLuhn('4111 1111 1111 1111')).toBe(true);
    expect(passesLuhn('4111 1111 1111 1112')).toBe(false);
  });

  it('separates random secrets from hashes and words', () => {
    expect(looksLikeSecret('Zq8mT2vL9xR4kP7nB1wC6yH3', 4.2)).toBe(true);
    expect(looksLikeSecret('9f86d081884c7d659a2feaa0c55ad015a3bf4f1b', 4.2)).toBe(false);
    expect(looksLikeSecret('AbstractSingletonProxyFactoryBean', 4.2)).toBe(false);
    expect(shannonEntropy('aaaa')).toBe(0);
  });

  it('ignores loopback addresses but masks routable ones', () => {
    const m = masker();
    expect(m.mask('bind 127.0.0.1 peer 10.0.3.12')).toBe('bind 127.0.0.1 peer [IP_1]');
  });

  it('skips broken remote rules instead of failing', () => {
    const detectors = buildDetectors({ extraRules: [{ label: 'bad', pattern: '([' }, { label: 'acme', pattern: 'ACME-\\d{4}' }] });
    const m = new Masker(detectors);
    expect(m.mask('ticket ACME-1234')).toBe('ticket [SECRET_1]');
  });
});

describe('Masker', () => {
  it('masks each known credential format', () => {
    const m = masker();
    const out = m.mask(
      [`aws=${fake.aws}`, `token ${fake.github}`, `key ${fake.google}`, `stripe ${fake.stripe}`, `jwt ${fake.jwt}`].join('\n'),
    );
    for (const value of Object.values(fake)) expect(out).not.toContain(value);
    expect(m.uniqueCount).toBe(5);
  });

  it('gives the same value the same placeholder everywhere', () => {
    const m = masker();
    const out = m.mask('from a.b@example.com to c@example.org cc a.b@example.com');
    expect(out).toBe('from [EMAIL_1] to [EMAIL_2] cc [EMAIL_1]');
    expect(m.summary()[0]).toMatchObject({ kind: 'email', unique: 2, occurrences: 3 });
  });

  it('masks only the password inside a connection string', () => {
    const m = masker();
    const out = m.mask('url=postgres://svc:pa55-Word!@db.internal:5432/orders');
    expect(out).toBe('url=postgres://svc:[SECRET_1]@db.internal:5432/orders');
  });

  it('masks key=value and JSON credentials without breaking JSON', () => {
    const m = masker();
    const json = m.mask('{"user":"x","password":"hunter2hunter2"}');
    expect(JSON.parse(json).password).toBe('[SECRET_1]');
    expect(m.mask('api_key=abcd1234efgh')).toBe('api_key=[SECRET_2]');
  });

  it('masks bearer tokens but keeps the word Bearer', () => {
    const m = masker();
    expect(m.mask(`Authorization: Bearer ${fake.jwt}`)).toBe('Authorization: Bearer [JWT_1]');
  });

  it('masks Indian and international phone numbers, not durations', () => {
    const m = masker();
    expect(m.mask('otp to +91 98450 12873 took 9123456780ms? no')).toContain('[PHONE_1]');
    expect(m.mask('latency 1732874563123 elapsed 30000ms')).toBe('latency 1732874563123 elapsed 30000ms');
  });

  it('lets your own terms win over generic rules', () => {
    const m = new Masker(buildDetectors(), ['acme-prod']);
    expect(m.mask('deploy to acme-prod failed')).toBe('deploy to [HIDDEN_1] failed');
  });

  it('restores real values locally and detects leaks', () => {
    const m = masker();
    const masked = m.mask(`user ops@example.com key ${fake.aws}`);
    expect(m.restore(masked)).toBe(`user ops@example.com key ${fake.aws}`);
    expect(m.findLeaks(masked)).toEqual([]);
    expect(m.findLeaks(`oops ${fake.aws}`)).toEqual(['[KEY_1]']);
  });

  it('never re-masks its own placeholders', () => {
    const m = masker();
    const once = m.mask('mail a@example.com');
    expect(m.mask(once)).toBe(once);
  });
});

describe('parseLog', () => {
  it('attaches Java stack traces to the event above', () => {
    const log = [
      '2026-11-27T08:30:00.123+00:00 ERROR [main] c.e.Order - Checkout failed',
      'org.springframework.dao.DataAccessResourceFailureException: Unable to acquire JDBC Connection',
      '\tat com.example.Order.place(Order.java:118)',
      'Caused by: java.sql.SQLTransientConnectionException: timed out after 30000ms.',
      '\t... 87 common frames omitted',
      '2026-11-27T08:30:01.000+00:00 INFO  [main] c.e.Order - Order placed',
    ].join('\n');
    const { events, format } = parseLog(log);
    expect(format).toBe('text');
    expect(events).toHaveLength(2);
    expect(events[0].level).toBe('error');
    expect(events[0].detail).toHaveLength(4);
    expect(events[0].message).toBe('[main] c.e.Order - Checkout failed');
    expect(events[1].ts! - events[0].ts!).toBe(877);
  });

  it('attaches Python tracebacks including the final exception line', () => {
    const log = [
      '2026-11-27 08:30:00,500 ERROR worker crashed',
      'Traceback (most recent call last):',
      '  File "app.py", line 3, in <module>',
      'ValueError: bad input',
      '2026-11-27 08:30:02,000 INFO worker restarted',
    ].join('\n');
    const { events } = parseLog(log);
    expect(events).toHaveLength(2);
    expect(events[0].detail.at(-1)).toBe('ValueError: bad input');
  });

  it('reads JSON lines from pino-style loggers', () => {
    const log = [
      '{"level":50,"time":1795900000000,"msg":"payment failed","err":{"type":"TimeoutError","message":"upstream 504","stack":"TimeoutError: upstream 504\\n    at charge (pay.js:10:5)"}}',
      '{"level":"info","timestamp":"2026-11-27T08:30:00Z","message":"ok"}',
    ].join('\n');
    const { events, format } = parseLog(log);
    expect(format).toBe('json');
    expect(events[0]).toMatchObject({ level: 'error', message: 'payment failed | TimeoutError: upstream 504' });
    expect(events[0].detail).toEqual(['    at charge (pay.js:10:5)']);
    expect(events[1].level).toBe('info');
  });
});

describe('mineGroups', () => {
  it('generalizes variables but keeps words', () => {
    expect(tokenize('wait 2400ms active=5 req-8f3a21bc user=[EMAIL_3]')).toEqual([
      'wait', WILDCARD, `active=${WILDCARD}`, WILDCARD, `user=${WILDCARD}`,
    ]);
  });

  it('collapses lines that differ only in variables', () => {
    const { events } = parseLog(
      [
        'ERROR pool wait 2400ms waiting=14',
        'ERROR pool wait 3100ms waiting=20',
        'ERROR pool wait 999ms waiting=3',
        'INFO order placed for [EMAIL_1]',
        'INFO order placed for [EMAIL_2]',
      ].join('\n'),
    );
    const groups = mineGroups(events);
    expect(groups).toHaveLength(2);
    expect(templateOf(groups[0])).toBe(`pool wait ${WILDCARD} waiting=${WILDCARD}`);
    expect(groups[0].count).toBe(3);
    expect(groups[1].examples).toEqual(['order placed for [EMAIL_1]', 'order placed for [EMAIL_2]']);
  });
});

describe('buildPayload', () => {
  it('stays inside the byte budget', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `ERROR stage${i}x worker${i}y failed while saving`);
    const { events } = parseLog(lines.join('\n'));
    const groups = mineGroups(events);
    const payload = buildPayload(groups, { format: 'text', events: events.length, lines: 400 }, { maxBytes: 2000 });
    expect(payload.bytes).toBeLessThanOrEqual(2000);
    expect(utf8Bytes(payload.text)).toBe(payload.bytes);
    expect(payload.omittedGroups).toBeGreaterThan(0);
  });

  it('formats times relative to the first event', () => {
    expect(relativeTime(65_000, 0)).toBe('+01:05');
    expect(relativeTime(3_725_000, 0)).toBe('+1:02:05');
    expect(relativeTime(undefined, 0)).toBe('?');
  });
});

describe('analyzeLocally on the sample incident', () => {
  const raw = generateCheckoutIncident();
  const result = analyzeLocally(raw);

  it('sends no original secret or personal value', () => {
    expect(result.masker.findLeaks(result.payload.text)).toEqual([]);
    expect(result.masker.findLeaks(result.maskedText)).toEqual([]);
    expect(result.payload.text).not.toMatch(/@gmail\.com|AKIA|ghp_|sk_live_/);
  });

  it('shrinks the log by more than 99%', () => {
    expect(result.stats.reduction).toBeGreaterThan(0.99);
    expect(result.payload.bytes).toBeLessThanOrEqual(12_000);
  });

  it('keeps the evidence that explains the incident', () => {
    expect(result.payload.text).toContain('DB_POOL_MAX overridden');
    expect(result.payload.text).toContain('Connection is not available');
    expect(result.payload.text).toMatch(/maxPoolSize=5\b/);
  });

  it('is deterministic for a given seed', () => {
    expect(generateCheckoutIncident()).toBe(raw);
  });
});

describe('model output parsing', async () => {
  const { parseLabelLines, parseReport } = await import('../src/ai/hybrid');

  it('reads label lines even when the small model formats them loosely', () => {
    const labels = parseLabelLines(
      ['16 | DB pool exhausted on checkout | database', '#17: payment gateway timeouts | dependency', '99 | ignored | network', 'junk'].join('\n'),
      [16, 17],
    );
    expect(labels.get(16)).toEqual({ label: 'DB pool exhausted on checkout', category: 'database' });
    expect(labels.get(17)?.category).toBe('dependency');
    expect(labels.has(99)).toBe(false);
  });

  it('accepts fenced JSON and fills safe defaults', () => {
    const report = parseReport('```json\n{"headline":"Pool shrank","confidence":"certain","evidence":[{"groupId":14,"why":"x"},{"why":"no id"}]}\n```');
    expect(report.headline).toBe('Pool shrank');
    expect(report.confidence).toBe('low');
    expect(report.evidence).toEqual([{ groupId: 14, why: 'x' }]);
    expect(report.fixes).toEqual([]);
  });
});
