import { initializeApp, type FirebaseApp } from 'firebase/app';
import { CustomProvider, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { fetchAndActivate, getRemoteConfig, getValue, type RemoteConfig } from 'firebase/remote-config';

/** True when this build runs as the Chrome extension side panel. */
export const IS_EXTENSION = import.meta.env.MODE === 'extension';

const env = import.meta.env;

const config = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
};

export const firebaseConfigured = Boolean(config.apiKey && config.projectId && config.appId);

/** Settings that can be changed from the Firebase console without a release. */
export interface RuntimeSettings {
  cloudModel: string;
  entropyThreshold: number;
  payloadMaxBytes: number;
  extraRules: Array<{ label: string; pattern: string }>;
}

export const DEFAULT_SETTINGS: RuntimeSettings = {
  cloudModel: env.VITE_CLOUD_MODEL || 'gemini-3.1-flash-lite',
  entropyThreshold: 4.2,
  payloadMaxBytes: 12_000,
  extraRules: [],
};

let app: FirebaseApp | null = null;
let remoteConfig: RemoteConfig | null = null;

declare global {
  // eslint-disable-next-line no-var
  var FIREBASE_APPCHECK_DEBUG_TOKEN: string | boolean | undefined;
}

export function getFirebaseApp(): FirebaseApp | null {
  if (!firebaseConfigured) return null;
  if (app) return app;

  app = initializeApp(config);

  // Firebase AI Logic requires App Check. reCAPTCHA cannot run inside an
  // extension page, so the extension (and local development) use a debug
  // token registered in the Firebase console instead.
  const siteKey = env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
  const useDebugToken = IS_EXTENSION || env.DEV || !siteKey;
  if (useDebugToken) {
    globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN = env.VITE_APPCHECK_DEBUG_TOKEN || true;
  }
  initializeAppCheck(app, {
    // With a debug token the provider is never asked for a token, so a no-op
    // provider avoids loading Google's reCAPTCHA script on a privacy tool.
    provider: useDebugToken
      ? new CustomProvider({ getToken: () => Promise.reject(new Error('Debug App Check only')) })
      : new ReCaptchaEnterpriseProvider(siteKey),
    isTokenAutoRefreshEnabled: true,
  });

  return app;
}

function parseRules(raw: string): RuntimeSettings['extraRules'] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is { label: string; pattern: string } =>
        !!r && typeof r === 'object' && typeof r.label === 'string' && typeof r.pattern === 'string',
    );
  } catch {
    return [];
  }
}

/**
 * Remote Config lets new secret formats ship the day they are seen, without
 * a new release. Any failure falls back to the built-in defaults.
 */
export async function loadSettings(): Promise<RuntimeSettings> {
  const firebase = getFirebaseApp();
  if (!firebase) return DEFAULT_SETTINGS;
  try {
    remoteConfig ??= getRemoteConfig(firebase);
    remoteConfig.settings.minimumFetchIntervalMillis = 60 * 60 * 1000;
    remoteConfig.defaultConfig = {
      cloud_model: DEFAULT_SETTINGS.cloudModel,
      entropy_threshold: DEFAULT_SETTINGS.entropyThreshold,
      payload_max_bytes: DEFAULT_SETTINGS.payloadMaxBytes,
      extra_secret_rules: '[]',
    };
    await fetchAndActivate(remoteConfig);
    const threshold = getValue(remoteConfig, 'entropy_threshold').asNumber();
    const maxBytes = getValue(remoteConfig, 'payload_max_bytes').asNumber();
    return {
      cloudModel: getValue(remoteConfig, 'cloud_model').asString() || DEFAULT_SETTINGS.cloudModel,
      entropyThreshold: threshold >= 3 && threshold <= 6 ? threshold : DEFAULT_SETTINGS.entropyThreshold,
      payloadMaxBytes: maxBytes >= 2_000 && maxBytes <= 60_000 ? maxBytes : DEFAULT_SETTINGS.payloadMaxBytes,
      extraRules: parseRules(getValue(remoteConfig, 'extra_secret_rules').asString()),
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}
