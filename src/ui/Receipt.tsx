import type { LocalAnalysis } from '../core/pipeline';
import { formatBytes, formatCount, formatPercent, formatTokens } from './format';
import type { SendState } from './CloudPane';

interface Props {
  analysis: LocalAnalysis;
  sendState: SendState;
}

/** A plain record of what stayed and what left, for this run only. */
export function Receipt({ analysis, sendState }: Props) {
  const { stats, masker } = analysis;
  const done = sendState.kind === 'done' ? sendState.result : null;
  const leaks = masker.findLeaks(analysis.payload.text);

  let route = 'Not sent yet';
  if (done) route = done.source === 'on_device' ? 'Gemini Nano, on this device' : `${done.model}, in the cloud`;

  return (
    <section className="receipt" aria-label="Receipt for this run">
      <dl>
        <div>
          <dt>Your log</dt>
          <dd>
            {formatBytes(stats.rawBytes)}
            <span className="fine"> {formatCount(stats.lines)} lines, about {formatTokens(stats.rawTokens)} tokens</span>
          </dd>
        </div>
        <div className="receipt-out">
          <dt>{done?.source === 'on_device' ? 'Read on device' : done ? 'Sent' : 'Would be sent'}</dt>
          <dd>
            {formatBytes(stats.payloadBytes)}
            <span className="fine"> about {formatTokens(stats.payloadTokens)} tokens</span>
          </dd>
        </div>
        <div>
          <dt>Never leaves this machine</dt>
          <dd>{formatPercent(stats.reduction)}</dd>
        </div>
        <div>
          <dt>Values hidden</dt>
          <dd>
            {formatCount(masker.occurrenceCount)}
            <span className="fine"> {formatCount(masker.uniqueCount)} distinct</span>
          </dd>
        </div>
        <div>
          <dt>Leak check</dt>
          <dd className={leaks.length ? 'bad' : undefined}>
            {leaks.length ? `Blocked, ${leaks.length} found` : 'Passed'}
          </dd>
        </div>
        <div>
          <dt>Answered by</dt>
          <dd>{route}</dd>
        </div>
      </dl>
    </section>
  );
}
