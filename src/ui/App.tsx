import type { User } from 'firebase/auth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, firebaseConfigured, IS_EXTENSION, loadSettings, type RuntimeSettings } from '../ai/firebase';
import { historyAvailable, listReports, saveReport, signIn, signOutUser, watchUser, type SavedReport } from '../ai/history';
import {
  analyzeInCloud,
  analyzeOnDevice,
  checkDeviceModel,
  downloadDeviceModel,
  labelGroupsOnDevice,
  LeakBlockedError,
  type DeviceModelState,
  type Report,
} from '../ai/hybrid';
import { LEVEL_RANK } from '../core/parse';
import { analyzeLocally, rebuildPayload, type LocalAnalysis } from '../core/pipeline';
import { generateCheckoutIncident } from '../samples/checkoutIncident';
import { CloudPane, type SendState } from './CloudPane';
import { HistoryPanel } from './History';
import { InputPane, LocalPane } from './LocalPane';
import { Receipt } from './Receipt';
import { TopBar } from './TopBar';

type LabelState = 'idle' | 'running' | 'done' | 'skipped' | 'failed';

/** Let the browser paint a busy state before a long synchronous step. */
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 30));

function describeError(err: unknown): string {
  if (err instanceof LeakBlockedError) {
    return `${err.message} Nothing was sent. Hide the value with "Something else to hide" and try again.`;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/app-check|appcheck|attestation/i.test(message)) {
    return 'App Check rejected this request. Register this site or debug token in the Firebase console.';
  }
  if (/quota|429|resource.exhausted/i.test(message)) {
    return 'The cloud model is rate limited right now. Wait a minute and try again.';
  }
  if (/timed? ?out|deadline|abort/i.test(message)) {
    return 'Gemini did not answer within 45 seconds. Nothing was lost; press "Find the root cause" to try again.';
  }
  if (/failed to fetch|network/i.test(message)) {
    return 'The request could not reach Google. Check your connection and try again.';
  }
  if (/JSON|Unexpected token/i.test(message)) {
    return 'The model replied in a format LogVeil could not read. Try again; the cloud route is more reliable than the on-device one.';
  }
  return `The analysis failed: ${message}`;
}

export function App() {
  const [settings, setSettings] = useState<RuntimeSettings>(DEFAULT_SETTINGS);
  const [device, setDevice] = useState<DeviceModelState>('checking');
  const [downloadShare, setDownloadShare] = useState<number | null>(null);
  const [online, setOnline] = useState(navigator.onLine);

  const [source, setSource] = useState<{ name: string; text: string } | null>(null);
  const [customTerms, setCustomTerms] = useState<string[]>([]);
  const [analysis, setAnalysis] = useState<LocalAnalysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [labelState, setLabelState] = useState<LabelState>('idle');
  const [sendState, setSendState] = useState<SendState>({ kind: 'idle' });
  const [highlight, setHighlight] = useState<number | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<SavedReport[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyReport, setHistoryReport] = useState<{ report: Report; label: string } | null>(null);

  const run = useRef(0);

  useEffect(() => {
    void loadSettings().then(setSettings);
    void checkDeviceModel().then(setDevice);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    const unwatch = watchUser(setUser);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      unwatch();
    };
  }, []);

  const process = useCallback(
    async (text: string, terms: string[]) => {
      const id = ++run.current;
      setBusy(true);
      setSendState({ kind: 'idle' });
      setSaved(false);
      setHistoryReport(null);
      await nextFrame();

      const local = analyzeLocally(text, {
        customTerms: terms,
        entropyThreshold: settings.entropyThreshold,
        extraRules: settings.extraRules,
        maxBytes: settings.payloadMaxBytes,
      });
      if (id !== run.current) return;
      setAnalysis(local);
      setBusy(false);

      // Labels are a bonus: they need the on-device model and never block anything.
      if (device !== 'ready' || !firebaseConfigured) {
        setLabelState('skipped');
        return;
      }
      setLabelState('running');
      try {
        const targets = local.ranked.filter((g) => LEVEL_RANK[g.level] >= LEVEL_RANK.warn);
        const { labels } = await labelGroupsOnDevice(targets, settings.cloudModel);
        if (id !== run.current) return;
        for (const g of local.groups) {
          const l = labels.get(g.id);
          if (l) {
            g.label = l.label;
            g.category = l.category;
          }
        }
        setAnalysis(rebuildPayload(local, { maxBytes: settings.payloadMaxBytes }));
        setLabelState(labels.size > 0 ? 'done' : 'failed');
      } catch {
        if (id === run.current) setLabelState('failed');
      }
    },
    [device, settings],
  );

  const load = useCallback(
    (name: string, text: string) => {
      setSource({ name, text });
      setCustomTerms([]);
      void process(text, []);
    },
    [process],
  );

  // The extension's context menu hands selected text over through session storage.
  useEffect(() => {
    if (!IS_EXTENSION || typeof chrome === 'undefined' || !chrome.storage?.session) return;
    const take = async () => {
      const { pendingLog } = await chrome.storage.session.get('pendingLog');
      if (typeof pendingLog === 'string' && pendingLog.trim()) {
        await chrome.storage.session.remove('pendingLog');
        load('Selected text', pendingLog);
      }
    };
    void take();
    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes.pendingLog?.newValue) void take();
    };
    chrome.storage.session.onChanged.addListener(listener);
    return () => chrome.storage.session.onChanged.removeListener(listener);
  }, [load]);

  function updateTerms(terms: string[]) {
    if (!source) return;
    setCustomTerms(terms);
    void process(source.text, terms);
  }

  async function send(route: 'cloud' | 'device') {
    if (!analysis) return;
    setSendState({ kind: 'sending', route });
    try {
      const result =
        route === 'cloud'
          ? await analyzeInCloud(analysis.payload.text, analysis.masker, settings.cloudModel)
          : await analyzeOnDevice(analysis.payload.text, settings.cloudModel);
      setSendState({ kind: 'done', result });
    } catch (err) {
      setSendState({ kind: 'error', message: describeError(err) });
    }
  }

  async function save() {
    if (!user || !analysis || !source || sendState.kind !== 'done') return;
    try {
      await saveReport(user, {
        sourceName: source.name,
        report: sendState.result.report,
        route: sendState.result.source,
        stats: {
          rawBytes: analysis.stats.rawBytes,
          payloadBytes: analysis.stats.payloadBytes,
          hidden: analysis.masker.occurrenceCount,
          lines: analysis.stats.lines,
        },
      });
      setSaved(true);
    } catch (err) {
      setSendState({ kind: 'error', message: `Saving failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  async function handleSignIn() {
    setAuthError(null);
    try {
      await signIn();
    } catch (err) {
      const code = (err as { code?: string }).code ?? '';
      // Closing the window is a choice, not an error.
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      if (code === 'auth/popup-blocked') {
        setAuthError('Your browser blocked the sign-in window. Allow pop-ups for this site, then sign in again.');
      } else if (code === 'auth/unauthorized-domain') {
        setAuthError('Sign-in is not enabled for this address. Use the main site address instead.');
      } else if (code === 'auth/network-request-failed') {
        setAuthError('Sign-in could not reach Google. Check your connection and try again.');
      } else {
        setAuthError(`Sign-in failed${code ? ` (${code})` : ''}. Try again.`);
      }
    }
  }

  async function openHistory() {
    if (!user) return;
    setHistoryOpen(true);
    setHistory(null);
    setHistoryError(null);
    try {
      setHistory(await listReports(user));
    } catch (err) {
      setHistoryError(`History could not be loaded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function jumpToGroup(id: number) {
    setHighlight(id);
    document.getElementById(`group-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => setHighlight((h) => (h === id ? null : h)), 2400);
  }

  function reset() {
    run.current++;
    setSource(null);
    setAnalysis(null);
    setCustomTerms([]);
    setLabelState('idle');
    setSendState({ kind: 'idle' });
    setSaved(false);
  }

  // Development-only hook for checking the report layout without a Firebase project.
  if (import.meta.env.DEV) {
    (window as unknown as { __showReport?: (r: Report) => void }).__showReport = (report: Report) =>
      setSendState({ kind: 'done', result: { report, source: 'in_cloud', model: 'gemini-3.1-flash-lite', elapsedMs: 4210 } });
  }

  const sending = sendState.kind === 'sending' && sendState.route === 'cloud';

  return (
    <div className={IS_EXTENSION ? 'app app-extension' : 'app'}>
      <TopBar
        device={device}
        downloadShare={downloadShare}
        online={online}
        onDownload={async () => {
          setDevice('downloading');
          try {
            setDevice(await downloadDeviceModel(setDownloadShare));
          } catch {
            setDevice(await checkDeviceModel());
          }
        }}
        user={user}
        showAccount={historyAvailable()}
        onSignIn={() => void handleSignIn()}
        onSignOut={() => void signOutUser()}
        onOpenHistory={() => void openHistory()}
      />

      {authError && (
        <div className="banner" role="alert">
          <p>{authError}</p>
          <button type="button" className="link-button" onClick={() => setAuthError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <main className="split">
        <section className="side side-local" aria-labelledby="local-heading">
          <h2 id="local-heading" className="side-heading">
            On your machine
          </h2>
          {analysis && source ? (
            <LocalPane
              name={source.name}
              analysis={analysis}
              labelState={labelState}
              highlightGroup={highlight}
              customTerms={customTerms}
              onHideTerm={(t) => updateTerms([...customTerms, t])}
              onRemoveTerm={(t) => updateTerms(customTerms.filter((x) => x !== t))}
              onReset={reset}
            />
          ) : (
            <InputPane
              busy={busy}
              onLoad={load}
              onSample={async () => {
                setBusy(true);
                await nextFrame();
                load('checkout-service.log (sample)', generateCheckoutIncident());
              }}
            />
          )}
          {busy && <p className="fine working">Masking and grouping on this machine</p>}
        </section>

        <div className={sending ? 'veil veil-crossing' : 'veil'} aria-hidden />

        <section className="side side-cloud" aria-labelledby="cloud-heading">
          <h2 id="cloud-heading" className="side-heading">
            Sent to the cloud
          </h2>
          <CloudPane
            analysis={analysis}
            sendState={sendState}
            cloudReady={firebaseConfigured}
            deviceReady={device === 'ready'}
            online={online}
            canSave={!!user && historyAvailable()}
            saved={saved}
            onSend={(route) => void send(route)}
            onSave={() => void save()}
            onJumpToGroup={jumpToGroup}
            historyReport={historyReport}
            onCloseHistory={() => setHistoryReport(null)}
          />
        </section>
      </main>

      {analysis && <Receipt analysis={analysis} sendState={sendState} />}

      {historyOpen && (
        <HistoryPanel
          reports={history}
          error={historyError}
          onClose={() => setHistoryOpen(false)}
          onOpen={(r) => {
            setHistoryReport({
              report: r.report,
              label: `Saved report from ${r.sourceName}. Values stay masked because the original log is not stored.`,
            });
            setHistoryOpen(false);
          }}
        />
      )}
    </div>
  );
}
