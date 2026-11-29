import { useRef, useState, type DragEvent } from 'react';
import { templateOf, type LogGroup } from '../core/drain';
import type { LocalAnalysis } from '../core/pipeline';
import { formatCount, formatDuration } from './format';
import { MaskedText } from './MaskedText';

const MAX_FILE_BYTES = 25 * 1024 * 1024;

interface InputProps {
  onLoad: (name: string, text: string) => void;
  onSample: () => void;
  busy: boolean;
}

export function InputPane({ onLoad, onSample, busy }: InputProps) {
  const [pasted, setPasted] = useState('');
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  async function readFile(file: File) {
    setError(null);
    if (file.size > MAX_FILE_BYTES) {
      setError(`${file.name} is larger than 25 MB. Trim it to the incident window and try again.`);
      return;
    }
    const text = await file.text();
    if (text.includes('\u0000')) {
      setError(`${file.name} looks like a binary file. Choose a plain-text or JSON-lines log.`);
      return;
    }
    onLoad(file.name, text);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void readFile(file);
  }

  return (
    <div
      className={dragging ? 'intake intake-drag' : 'intake'}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <h1 className="intake-title">Drop a log file here, or paste it below.</h1>
      <p className="intake-lede">
        Secrets and personal data are masked and the log is grouped in this browser. Nothing is uploaded
        until you choose to send a summary.
      </p>

      <div className="intake-actions">
        <button type="button" className="button" onClick={() => fileInput.current?.click()} disabled={busy}>
          Choose a file
        </button>
        <button type="button" className="button button-quiet" onClick={onSample} disabled={busy}>
          Try a sample incident
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".log,.txt,.jsonl,.json,.out,text/plain"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void readFile(file);
            e.target.value = '';
          }}
        />
      </div>

      <label className="paste-label" htmlFor="paste">
        Paste log lines
      </label>
      <textarea
        id="paste"
        className="paste"
        value={pasted}
        spellCheck={false}
        placeholder="2026-11-27T08:30:00Z ERROR payment failed: upstream 504 …"
        onChange={(e) => setPasted(e.target.value)}
      />
      <button
        type="button"
        className="button"
        disabled={busy || pasted.trim().length === 0}
        onClick={() => onLoad('Pasted log', pasted)}
      >
        Mask and group
      </button>

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function LevelMark({ level }: { level: LogGroup['level'] }) {
  return <span className={`level level-${level}`} title={level} aria-label={level} />;
}

interface GroupRowProps {
  group: LogGroup;
  analysis: LocalAnalysis;
  sent: boolean;
  highlighted: boolean;
}

function GroupRow({ group, analysis, sent, highlighted }: GroupRowProps) {
  const [open, setOpen] = useState(false);
  const fromNano = group.label !== undefined;

  return (
    <li id={`group-${group.id}`} className={highlighted ? 'group group-highlight' : 'group'}>
      <button type="button" className="group-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <LevelMark level={group.level} />
        <span className="group-count">{formatCount(group.count)}</span>
        <span className="group-template">
          <MaskedText text={templateOf(group)} masker={analysis.masker} mode="local" />
        </span>
        <span className={sent ? 'crossing crossing-sent' : 'crossing'}>{sent ? 'In summary' : 'Kept here'}</span>
      </button>

      <p className="group-meta">
        <span className="group-id">#{group.id}</span>
        {fromNano ? (
          <span className="label-nano" title="Labelled by Gemini Nano on this device">
            {group.label}
          </span>
        ) : (
          <span className="label-rules" title="Category from local keyword rules">
            {group.category}
          </span>
        )}
      </p>

      {open && (
        <div className="group-body">
          <p className="mono">
            <MaskedText text={group.example} masker={analysis.masker} mode="local" />
          </p>
          {group.detail.length > 0 && (
            <pre className="mono trace">
              {group.detail.map((line, i) => (
                <span key={i}>
                  <MaskedText text={line} masker={analysis.masker} mode="local" />
                  {'\n'}
                </span>
              ))}
            </pre>
          )}
          <p className="fine">First seen on line {formatCount(group.firstLine)}.</p>
        </div>
      )}
    </li>
  );
}

interface LocalProps {
  name: string;
  analysis: LocalAnalysis;
  labelState: 'idle' | 'running' | 'done' | 'skipped' | 'failed';
  highlightGroup: number | null;
  customTerms: string[];
  onHideTerm: (term: string) => void;
  onRemoveTerm: (term: string) => void;
  onReset: () => void;
}

export function LocalPane({
  name,
  analysis,
  labelState,
  highlightGroup,
  customTerms,
  onHideTerm,
  onRemoveTerm,
  onReset,
}: LocalProps) {
  const [term, setTerm] = useState('');
  const [showLog, setShowLog] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const summary = analysis.masker.summary();
  // Log scale: one leaked key matters as much to see as sixteen thousand emails.
  const maxLog = Math.log10((summary[0]?.occurrences ?? 1) + 1);
  const sent = new Set(analysis.payload.includedGroupIds);
  const groups = showAll ? analysis.ranked : analysis.ranked.slice(0, 30);
  const preview = showLog ? analysis.maskedText.split('\n').slice(0, 400) : [];

  return (
    <div className="local">
      <div className="source">
        <div>
          <h2 className="source-name">{name}</h2>
          <p className="fine">
            {formatCount(analysis.stats.lines)} lines, {analysis.format === 'json' ? 'JSON lines' : 'plain text'}.
            Masked and grouped in {formatDuration(analysis.stats.elapsedMs)} on this machine.
          </p>
        </div>
        <button type="button" className="link-button" onClick={onReset}>
          Use another log
        </button>
      </div>

      <section aria-labelledby="hidden-title" className="block">
        <h3 id="hidden-title" className="block-title">
          Hidden before anything else ran
        </h3>
        {summary.length === 0 ? (
          <p className="fine">No secrets or personal data were found. Check the summary before sending anyway.</p>
        ) : (
          <ul className="findings">
            {summary.map((s) => (
              <li key={s.kind}>
                <span className="finding-track" aria-hidden>
                  <span
                    className="finding-bar"
                    style={{ width: `${Math.max(12, (Math.log10(s.occurrences + 1) / maxLog) * 100)}%` }}
                  />
                </span>
                <span className="finding-label">{s.label}</span>
                <span className="finding-count">
                  {formatCount(s.occurrences)}
                  {s.unique !== s.occurrences && <span className="fine"> ({s.unique} distinct)</span>}
                </span>
              </li>
            ))}
          </ul>
        )}

        <form
          className="hide-term"
          onSubmit={(e) => {
            e.preventDefault();
            if (term.trim().length >= 2) {
              onHideTerm(term.trim());
              setTerm('');
            }
          }}
        >
          <label htmlFor="term" className="fine">
            Something else to hide, like a customer or project name
          </label>
          <div className="hide-term-row">
            <input id="term" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="acme-prod" />
            <button type="submit" className="button button-small" disabled={term.trim().length < 2}>
              Hide
            </button>
          </div>
          {customTerms.length > 0 && (
            <p className="terms">
              {customTerms.map((t) => (
                <button key={t} type="button" className="term" onClick={() => onRemoveTerm(t)} title="Stop hiding this">
                  {t} <span aria-hidden>×</span>
                </button>
              ))}
            </p>
          )}
        </form>
      </section>

      <section aria-labelledby="groups-title" className="block">
        <h3 id="groups-title" className="block-title">
          {formatCount(analysis.stats.events)} events in {formatCount(analysis.groups.length)} groups
        </h3>
        <p className="fine">
          {labelState === 'running' && 'Gemini Nano is labelling the worst groups on this device.'}
          {labelState === 'done' && 'Labels were written by Gemini Nano on this device.'}
          {labelState === 'skipped' && 'Categories come from local keyword rules because no on-device model is available.'}
          {labelState === 'failed' && 'The on-device model could not label these groups; local rules are shown instead.'}
        </p>
        <ul className="groups">
          {groups.map((g) => (
            <GroupRow key={g.id} group={g} analysis={analysis} sent={sent.has(g.id)} highlighted={highlightGroup === g.id} />
          ))}
        </ul>
        {analysis.ranked.length > 30 && (
          <button type="button" className="link-button" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show the worst 30 only' : `Show all ${analysis.ranked.length} groups`}
          </button>
        )}
      </section>

      <section className="block">
        <button type="button" className="link-button" aria-expanded={showLog} onClick={() => setShowLog(!showLog)}>
          {showLog ? 'Hide the masked log' : 'Read the masked log'}
        </button>
        {showLog && (
          <pre className="mono masked-log">
            {preview.map((line, i) => (
              <span key={i}>
                <MaskedText text={line} masker={analysis.masker} mode="local" />
                {'\n'}
              </span>
            ))}
            {analysis.stats.lines > 400 && `\n… first 400 of ${formatCount(analysis.stats.lines)} lines`}
          </pre>
        )}
      </section>
    </div>
  );
}
