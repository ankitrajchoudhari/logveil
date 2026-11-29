# LogVeil

**Private log triage.** When production breaks, developers paste server logs into AI chatbots to find out why. Those logs are full of API keys, tokens, customer emails, phone numbers and internal IPs, and they are huge, so the paste is both a data leak and expensive.

LogVeil masks secrets and personal data **on your machine**, groups thousands of lines into a few dozen patterns, labels them with **Gemini Nano on the device**, and only then sends a small, minimized summary to **Gemini in the cloud** for root-cause analysis. The answer comes back with the real values restored on your screen only.

On the included sample incident, a 3.2 MB, 21,478-line log becomes a 3.9 KB summary: **99.9% of the log never leaves the machine**, and 31,764 values (24 distinct) are hidden before any AI runs.

It ships as a hosted web app and as a Chrome extension side panel, built from the same code.

## How it works

```
 On your machine                                       │  Cloud
                                                       │
 raw log ─▶ 1. mask (rules) ─▶ 2. parse ─▶ 3. group    │
            keys, tokens,       stack traces  Drain     │
            emails, phones,     JSON lines    templates │
            IPs, cards          levels, time            │
                                     │                  │
                    4. label groups ─┘                  │
                    Gemini Nano, ONLY_ON_DEVICE         │
                                     │                  │
                    5. build payload: worst groups,     │
                       relative times, byte budget      │
                                     │                  │
                    6. leak check ── blocked? stop ─────┼─▶ 7. root cause
                                                        │      Gemini, ONLY_IN_CLOUD
 8. restore real values on screen ◀─────────────────────┼──── structured JSON report
```

1. **Mask first.** Deterministic detectors run before anything else, so every later step, the on-device model included, only sees masked text. The same value always gets the same placeholder (`[EMAIL_3]`), so the cloud can still reason about "the same user failing repeatedly". Formats covered: private keys, JWTs, AWS, GitHub, Google, Stripe and Slack credentials, bearer tokens, passwords in connection strings and `key=value` pairs, Luhn-valid card numbers, emails, Indian and international phone numbers, routable IPv4 addresses, and unknown high-entropy strings. You can add your own terms (a customer or project name).
2. **Parse.** Plain text and JSON-lines logs. Java and Python stack traces are attached to the line that raised them.
3. **Group.** A Drain-style template miner (He et al., ICWS 2017) collapses lines that differ only in variables. Rare groups keep their exact masked wording, because generalizing `maxPoolSize=50` and `maxPoolSize=5` into one template would hide exactly the change that caused the incident.
4. **Label on device.** Gemini Nano writes a short label for the worst groups. This call uses `InferenceMode.ONLY_ON_DEVICE`, so it can never fall back to the cloud.
5. **Minimize.** Errors and warnings first, then rare routine events (deploys, restarts, config changes), then a short baseline of busy lines. Dates are dropped and times become relative. The payload has a hard byte budget.
6. **Leak check.** Immediately before the request, every original value is searched for in the outgoing text. If one is found, the request is never made.
7. **Analyze.** The cloud model returns a structured report (headline, root cause, evidence by group id, timeline, fixes, what to check next) through a response schema.
8. **Restore locally.** Placeholders in the answer are swapped for real values on screen. The mapping never leaves the browser tab.

The interface makes the boundary visible: the left side is everything on your machine, the right side is exactly the text that crosses to the cloud, and a receipt records what stayed, what left and which model answered.

## Hybrid inference with Firebase AI Logic

| Step | Mode | Why |
| --- | --- | --- |
| Group labels | `ONLY_ON_DEVICE` | Labels must never trigger a cloud call. Skipped if no on-device model. |
| Root cause, default | `ONLY_IN_CLOUD` | Long incidents need the cloud model's reasoning. Runs only after the user presses send. |
| Root cause, offline or private | `ONLY_ON_DEVICE` | "Analyze on this device only": a shorter read by Gemini Nano, nothing sent. |

Each response's `inferenceSource` is shown to the user, so "answered on this device" is reported by the SDK, not assumed. Code: [`src/ai/hybrid.ts`](src/ai/hybrid.ts).

**Without an on-device model** (most phones, older machines), masking still runs because it never depended on AI. The app then requires the user to tick "I have read it and it's safe to send" before the cloud button is enabled: nothing is sent silently.

Other Firebase products:

- **App Check** protects the AI endpoint (reCAPTCHA Enterprise on the web, a debug token in the extension). [`src/ai/firebase.ts`](src/ai/firebase.ts)
- **Remote Config** ships new secret-detection rules, the entropy threshold, the payload budget and the cloud model name without a release. New key formats appear constantly, and this is how a fix reaches every user the same day.
- **Authentication and Firestore** keep a history of reports. Only the masked report is stored, never the log and never restored values. [`src/ai/history.ts`](src/ai/history.ts), [`firestore.rules`](firestore.rules)

## Run it

```bash
npm install
cp .env.example .env    # fill in your Firebase web app config
npm run dev             # http://localhost:5173
npm test                # 26 tests for the masking, parsing, grouping and payload logic
```

Without a Firebase config the app still masks, groups and shows the exact payload; only the AI steps are disabled, and the interface says so.

### Firebase setup

1. Create a Firebase project and a web app; copy its config into `.env`.
2. **AI Logic**: open *AI Logic* in the console and enable the Gemini Developer API.
3. **App Check**: register the web app with reCAPTCHA Enterprise and put the site key in `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`. For local development and the extension, add a debug token in *App Check > Manage debug tokens* and set `VITE_APPCHECK_DEBUG_TOKEN`. Enforce App Check for AI Logic.
4. **Authentication**: enable the Google provider and add your hosting domain to the authorized domains.
5. **Firestore**: create a database and deploy [`firestore.rules`](firestore.rules).
6. **Remote Config** (optional): `cloud_model` (string), `entropy_threshold` (number, 3 to 6), `payload_max_bytes` (number), `extra_secret_rules` (JSON array of `{ "label": "...", "pattern": "..." }`).

### On-device model

Chrome's built-in Gemini Nano runs in desktop Chrome on Windows, macOS, Linux and Chromebook Plus, with enough free disk space and memory (see [Chrome's requirements](https://developer.chrome.com/docs/ai/get-started)). When the model can be downloaded, LogVeil shows a "Download it" link; Chrome requires that click before downloading.

### Chrome extension

```bash
npm run build:extension
```

Open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and select `dist-extension`. Click the toolbar icon to open the side panel, or select log text on any page and choose *Triage selected log lines with LogVeil*. Selected text is passed through `chrome.storage.session`, which is held in memory only.

### Deploy

The web app is a static Vite build (`vercel.json` included). Set the `VITE_*` variables in the hosting provider's environment settings.

## Project structure

```
src/core/       pure logic, no network, fully tested
  detectors.ts  secret and personal-data rules, entropy and Luhn checks
  mask.ts       stable placeholders, local restore, leak check
  parse.ts      text and JSON-lines parsing, stack-trace grouping
  drain.ts      template mining
  payload.ts    minimization and byte budget
  pipeline.ts   the local pipeline end to end
src/ai/         Firebase: hybrid inference, App Check, Remote Config, history
src/ui/         React interface
src/samples/    synthetic incident generator (fake credentials, built at runtime)
extension/      Chrome extension manifest and service worker
tests/          unit tests
```

## Honest limits

- **Detection can miss custom secret formats.** That is why the payload is always shown before sending, why you can hide extra terms, and why new rules can ship through Remote Config. LogVeil reduces exposure; it does not guarantee zero.
- **Masked logs still describe your system.** Service names, class names and endpoints remain visible, because the analysis needs them. Hide anything sensitive with "Something else to hide".
- **Gemini Nano is small.** It labels groups and gives a short offline read. The cloud model does the real reasoning, and the interface says which one answered.
- **Formats:** plain-text logs, JSON lines, and Java and Python stack traces. Other multi-line formats are grouped line by line.
- **English only** for on-device labels, matching Chrome's built-in model.

## License

[Apache License 2.0](LICENSE)
