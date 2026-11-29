import type { SavedReport } from '../ai/history';
import { formatBytes } from './format';

interface Props {
  reports: SavedReport[] | null;
  error: string | null;
  onOpen: (report: SavedReport) => void;
  onClose: () => void;
}

export function HistoryPanel({ reports, error, onOpen, onClose }: Props) {
  return (
    <div className="history" role="dialog" aria-modal="true" aria-labelledby="history-title">
      <div className="history-sheet">
        <div className="history-head">
          <h2 id="history-title">Your past reports</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="fine">Reports are stored with masked values. Raw logs are never stored.</p>
        {error && <p className="notice notice-error">{error}</p>}
        {reports === null && !error && <p className="fine">Loading</p>}
        {reports?.length === 0 && <p className="fine">No saved reports yet. Save one after an analysis.</p>}
        <ul className="history-list">
          {reports?.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onOpen(r)}>
                <span className="history-headline">{r.report.headline}</span>
                <span className="fine">
                  {r.sourceName}, {r.createdAt ? r.createdAt.toLocaleString() : 'just now'},{' '}
                  {formatBytes(r.stats.rawBytes)} reduced to {formatBytes(r.stats.payloadBytes)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
