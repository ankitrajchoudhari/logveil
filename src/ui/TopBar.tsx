import type { User } from 'firebase/auth';
import type { DeviceModelState } from '../ai/hybrid';

interface Props {
  device: DeviceModelState;
  downloadShare: number | null;
  onDownload: () => void;
  online: boolean;
  user: User | null;
  showAccount: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenHistory: () => void;
}

function DeviceStatus({ device, downloadShare, onDownload }: Pick<Props, 'device' | 'downloadShare' | 'onDownload'>) {
  if (device === 'ready') {
    return (
      <p className="status status-ready">
        <span className="dot" aria-hidden />
        Gemini Nano is ready on this device
      </p>
    );
  }
  if (device === 'downloadable') {
    return (
      <p className="status">
        <span className="dot dot-idle" aria-hidden />
        The on-device model isn't downloaded yet
        <button type="button" className="link-button" onClick={onDownload}>
          Download it
        </button>
      </p>
    );
  }
  if (device === 'downloading') {
    return (
      <p className="status">
        <span className="dot dot-busy" aria-hidden />
        Downloading the on-device model
        {downloadShare !== null ? ` (${Math.round(downloadShare * 100)}%)` : ''}
      </p>
    );
  }
  if (device === 'checking') {
    return <p className="status">Checking for an on-device model</p>;
  }
  return (
    <p className="status" title="Chrome's built-in model needs desktop Chrome on a capable machine.">
      <span className="dot dot-off" aria-hidden />
      No on-device model in this browser. Rules still mask everything.
    </p>
  );
}

export function TopBar(props: Props) {
  return (
    <header className="topbar">
      <a className="wordmark" href="/" aria-label="LogVeil home">
        <svg viewBox="0 0 28 20" width="28" height="20" aria-hidden>
          <rect x="0" y="0" width="12" height="20" rx="2" className="mark-local" />
          <rect x="16" y="6" width="12" height="8" rx="2" className="mark-cloud" />
        </svg>
        LogVeil
      </a>

      <div className="topbar-right">
        {!props.online && <p className="status status-offline">You're offline</p>}
        <DeviceStatus device={props.device} downloadShare={props.downloadShare} onDownload={props.onDownload} />
        {props.showAccount &&
          (props.user ? (
            <div className="account">
              <button type="button" className="link-button" onClick={props.onOpenHistory}>
                History
              </button>
              <button type="button" className="link-button quiet" onClick={props.onSignOut}>
                Sign out
              </button>
            </div>
          ) : (
            <button type="button" className="link-button" onClick={props.onSignIn}>
              Sign in to keep history
            </button>
          ))}
      </div>
    </header>
  );
}
