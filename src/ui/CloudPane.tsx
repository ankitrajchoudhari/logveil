import { useEffect, useState } from 'react';
import { onDeviceInput, type AnalysisResult, type Report } from '../ai/hybrid';
import type { Masker } from '../core/mask';
import { utf8Bytes } from '../core/payload';
import type { LocalAnalysis } from '../core/pipeline';
import { formatBytes, formatDuration, formatTokens } from './format';
import { MaskedText } from './MaskedText';

export type SendState =
  | { kind: 'idle' }
  | { kind: 'sending'; route: 'cloud' | 'device' }
  | { kind: 'done'; result: AnalysisResult }
  | { kind: 'error'; message: string };

interface Props {
  analysis: LocalAnalysis | null;
  sendState: SendState;
  cloudReady: boolean;
  deviceReady: boolean;
  online: boolean;
  canSave: boolean;
  saved: boolean;
  onSend: (route: 'cloud' | 'device') => void;
  onSave: () => void;
  onJumpToGroup: (id: number) => void;
  /** A report opened from history, without the masker that made it. */
  historyReport: { report: Report; label: string } | null;
  onCloseHistory: () => void;
}

export function reportToMarkdown(report: Report, masker: Masker | null, restore: boolean): string {
  const r = (s: string) => (restore && masker ? masker.restore(s) : s);
  return [
    `# ${r(report.headline)}`,
    '',
    `Confidence: ${report.confidence}`,
    '',
    '## What happened',
    r(report.rootCause),
    '',
    '## Evidence',
    ...report.evidence.map((e) => `- Group #${e.groupId}: ${r(e.why)}`),
    '',
    '## Timeline',
    ...report.timeline.map((t) => `- ${t.at} ${r(t.event)}`),
    '',
    '## What to do',
    ...report.fixes.map((f) => `- ${r(f.action)} (${r(f.why)})`),
    ...(report.checkNext.length ? ['', '## Check next', ...report.checkNext.map((c) => `- ${r(c)}`)] : []),
    '',
    '_Triaged with LogVeil. Secrets were masked on the device before analysis._',
  ].join('\n');
}

function ReportView({
  report,
  masker,
  source,
  onJumpToGroup,
}: {
  report: Report;
  masker: Masker | null;
  source: string;
  onJumpToGroup?: (id: number) => void;
}) {
  const [restore, setRestore] = useState(true);
  const [copied, setCopied] = useState(false);
  const mode = restore && masker ? 'restored' : 'outgoing';
  const T = ({ text }: { text: string }) => <MaskedText text={text} masker={masker} mode={mode} />;

  return (
    <article className="report" aria-live="polite">
      <p className="report-source">{source}</p>
      <h2 className="report-headline">
        <T text={report.headline} />
      </h2>
      <p className={`confidence confidence-${report.confidence}`}>
        {report.confidence === 'high' && 'High confidence'}
        {report.confidence === 'medium' && 'Medium confidence'}
        {report.confidence === 'low' && 'Low confidence: treat this as a lead, not an answer'}
      </p>

      {report.rootCause && (
        <section className="report-section">
          <h3>What happened</h3>
          <p>
            <T text={report.rootCause} />
          </p>
        </section>
      )}

      {report.evidence.length > 0 && (
        <section className="report-section">
          <h3>Evidence</h3>
          <ul className="evidence">
            {report.evidence.map((e, i) => (
              <li key={i}>
                {onJumpToGroup ? (
                  <button type="button" className="group-link" onClick={() => onJumpToGroup(e.groupId)}>
                    #{e.groupId}
                  </button>
                ) : (
                  <span className="group-link">#{e.groupId}</span>
                )}
                <span>
                  <T text={e.why} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.timeline.length > 0 && (
        <section className="report-section">
          <h3>Timeline</h3>
          <ol className="timeline">
            {report.timeline.map((t, i) => (
              <li key={i}>
                <span className="timeline-at">{t.at}</span>
                <span>
                  <T text={t.event} />
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {report.fixes.length > 0 && (
        <section className="report-section">
          <h3>What to do</h3>
          <ul className="fixes">
            {report.fixes.map((f, i) => (
              <li key={i}>
                <strong>
                  <T text={f.action} />
                </strong>
                <span className="fine">
                  <T text={f.why} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report.checkNext.length > 0 && (
        <section className="report-section">
          <h3>Check next</h3>
          <ul className="plain">
            {report.checkNext.map((c, i) => (
              <li key={i}>
                <T text={c} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="report-actions">
        {masker && (
          <label className="switch">
            <input type="checkbox" checked={restore} onChange={(e) => setRestore(e.target.checked)} />
            <span>Show real values (restored on this screen only)</span>
          </label>
        )}
        <button
          type="button"
          className="button button-quiet button-small"
          onClick={async () => {
            await navigator.clipboard.writeText(reportToMarkdown(report, masker, restore));
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? 'Copied' : 'Copy as Markdown'}
        </button>
      </div>
    </article>
  );
}

export function CloudPane(props: Props) {
  const { analysis, sendState } = props;
  const [reviewed, setReviewed] = useState(false);
  const sending = sendState.kind === 'sending';
  const [elapsed, setElapsed] = useState(0);

  // A visible clock while waiting, so a slow answer never looks like a frozen app.
  useEffect(() => {
    if (!sending) return;
    const started = Date.now();
    setElapsed(0);
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(id);
  }, [sending]);

  if (props.historyReport) {
    return (
      <div className="cloud">
        <button type="button" className="link-button" onClick={props.onCloseHistory}>
          Back
        </button>
        <ReportView report={props.historyReport.report} masker={null} source={props.historyReport.label} />
      </div>
    );
  }

  if (!analysis) {
    return (
      <div className="cloud cloud-empty">
        <p className="nothing-left">Nothing has left this machine.</p>
        <p className="fine">
          When you send, this side shows the exact text that went to the cloud and the answer that came back.
        </p>
      </div>
    );
  }

  if (sendState.kind === 'done') {
    const { result } = sendState;
    // Show exactly what the model read: the on-device route reads a shorter prefix.
    const readText = result.source === 'on_device' ? onDeviceInput(analysis.payload.text) : analysis.payload.text;
    const source =
      result.source === 'on_device'
        ? `Answered on this device by Gemini Nano in ${formatDuration(result.elapsedMs)}. Nothing was sent.`
        : `Answered in the cloud by ${result.model} in ${formatDuration(result.elapsedMs)}.`;
    return (
      <div className="cloud">
        <ReportView report={result.report} masker={analysis.masker} source={source} onJumpToGroup={props.onJumpToGroup} />
        {props.canSave && (
          <button type="button" className="button button-quiet button-small" disabled={props.saved} onClick={props.onSave}>
            {props.saved ? 'Saved to your history' : 'Save to history'}
          </button>
        )}
        <details className="sent-details">
          <summary>
            {result.source === 'on_device' ? 'Text the on-device model read' : 'Text that was sent'} (
            {formatBytes(utf8Bytes(readText))})
          </summary>
          <pre className="mono payload">
            <MaskedText text={readText} masker={analysis.masker} mode="outgoing" />
          </pre>
        </details>
      </div>
    );
  }

  const mustReview = !props.deviceReady;
  const cloudBlocked = !props.cloudReady || !props.online || (mustReview && !reviewed);

  return (
    <div className="cloud">
      <h2 className="cloud-title">This is everything the cloud will see</h2>
      <p className="fine">
        {formatBytes(analysis.payload.bytes)}, about {formatTokens(analysis.stats.payloadTokens)} tokens.{' '}
        {analysis.payload.omittedGroups > 0 &&
          `${analysis.payload.omittedGroups} routine groups are left out. `}
        Dates are removed and times are relative.
      </p>

      <pre className={sending && sendState.route === 'cloud' ? 'mono payload payload-sending' : 'mono payload'}>
        <MaskedText text={analysis.payload.text} masker={analysis.masker} mode="outgoing" />
      </pre>

      {!props.cloudReady && (
        <p className="notice">
          Cloud analysis isn't set up in this build, so nothing can be sent. Masking, grouping and this preview still
          work. The README explains how to connect a Firebase project.
        </p>
      )}
      {props.cloudReady && !props.online && (
        <p className="notice">You're offline, so the cloud can't be reached. Analyze on this machine instead.</p>
      )}

      {mustReview && props.cloudReady && props.online && (
        <label className="review">
          <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
          <span>
            Only the masking rules have checked this text because no on-device model is available. I have read it and
            it's safe to send.
          </span>
        </label>
      )}

      <div className="send-actions">
        <button type="button" className="button button-send" disabled={cloudBlocked || sending} onClick={() => props.onSend('cloud')}>
          {sending && sendState.route === 'cloud'
            ? elapsed < 2
              ? `Sending ${formatBytes(analysis.payload.bytes)}`
              : `Waiting for Gemini, ${elapsed} s`
            : 'Find the root cause'}
        </button>
        {props.deviceReady && props.cloudReady && (
          <button type="button" className="button button-quiet" disabled={sending} onClick={() => props.onSend('device')}>
            {sending && sendState.route === 'device' ? 'Reading on this device' : 'Analyze on this device only'}
          </button>
        )}
      </div>
      {props.deviceReady && props.cloudReady && (
        <p className="fine">
          On this device, Gemini Nano gives a shorter read and works offline. The cloud model reasons better over long
          incidents.
        </p>
      )}

      {sending && elapsed >= 15 && (
        <p className="fine" role="status">
          Gemini is slower than usual right now. LogVeil stops waiting at 45 seconds so you can try again.
        </p>
      )}

      {sendState.kind === 'error' && (
        <p className="notice notice-error" role="alert">
          {sendState.message}
        </p>
      )}
    </div>
  );
}
