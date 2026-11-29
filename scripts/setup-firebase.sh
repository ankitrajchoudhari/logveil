#!/usr/bin/env bash
# Sets up the Firebase project LogVeil needs, from your own machine.
#
# Requirements: Node.js 18+, the Google Cloud CLI (gcloud), and one Google
# account signed in to both:  npx firebase-tools login   and   gcloud auth login
#
# Usage:  bash scripts/setup-firebase.sh [project-id]
#
# What it does:
#   1. creates a Firebase project (or reuses an existing one you name)
#   2. registers a web app and writes its config to .env
#   3. enables the APIs that AI Logic, App Check, Firestore and Remote Config use
#   4. creates the Firestore database in Mumbai and deploys firestore.rules
#   5. registers an App Check debug token (accepted in #BuildHybridAI submissions)
# Two steps stay in the console because Google offers no CLI for them; the
# script prints them at the end.

set -euo pipefail

FIREBASE="npx --yes firebase-tools@latest"
PROJECT_ID="${1:-logveil-$(date +%m%d)-$RANDOM}"
APP_NAME="LogVeil Web"
LOCATION="asia-south1"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

command -v node >/dev/null || fail "Node.js is required."
command -v gcloud >/dev/null || fail "The Google Cloud CLI (gcloud) is required: https://cloud.google.com/sdk/docs/install"
gcloud auth print-access-token >/dev/null 2>&1 || fail "Run 'gcloud auth login' first."
$FIREBASE projects:list >/dev/null 2>&1 || fail "Run 'npx firebase-tools login' first."

cd "$(dirname "$0")/.."

say "1/5 Project: $PROJECT_ID"
if $FIREBASE projects:list --json | node -e '
  const id = process.argv[1];
  const list = JSON.parse(require("fs").readFileSync(0, "utf8")).result || [];
  process.exit(list.some((p) => p.projectId === id) ? 0 : 1);
' "$PROJECT_ID"; then
  echo "Using the existing project."
else
  $FIREBASE projects:create "$PROJECT_ID" --display-name "LogVeil"
fi

say "2/5 Web app and config"
APP_ID=$($FIREBASE apps:list WEB --project "$PROJECT_ID" --json | node -e '
  const name = process.argv[1];
  const apps = JSON.parse(require("fs").readFileSync(0, "utf8")).result || [];
  const app = apps.find((a) => a.displayName === name);
  process.stdout.write(app ? app.appId : "");
' "$APP_NAME")
if [ -z "$APP_ID" ]; then
  APP_ID=$($FIREBASE apps:create WEB "$APP_NAME" --project "$PROJECT_ID" --json | node -e '
    const out = JSON.parse(require("fs").readFileSync(0, "utf8"));
    process.stdout.write(out.result.appId);
  ')
fi
echo "App ID: $APP_ID"

SDK_JSON=$($FIREBASE apps:sdkconfig WEB "$APP_ID" --project "$PROJECT_ID" --json)

say "3/5 Enabling APIs"
gcloud services enable \
  firebasevertexai.googleapis.com \
  generativelanguage.googleapis.com \
  firebaseappcheck.googleapis.com \
  firestore.googleapis.com \
  firebaseremoteconfig.googleapis.com \
  identitytoolkit.googleapis.com \
  --project "$PROJECT_ID"

say "4/5 Firestore ($LOCATION) and security rules"
$FIREBASE firestore:databases:create "(default)" --location "$LOCATION" --project "$PROJECT_ID" \
  || echo "The database already exists; keeping it."
$FIREBASE deploy --only firestore:rules --project "$PROJECT_ID"

say "5/5 App Check debug token"
DEBUG_TOKEN=$(node -e 'process.stdout.write(require("crypto").randomUUID())')
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
curl -sf -X POST \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "Content-Type: application/json" \
  -H "x-goog-user-project: $PROJECT_ID" \
  -d "{\"displayName\":\"LogVeil hosted and extension\",\"token\":\"$DEBUG_TOKEN\"}" \
  "https://firebaseappcheck.googleapis.com/v1/projects/$PROJECT_NUMBER/apps/$APP_ID/debugTokens" >/dev/null \
  || fail "Could not register the App Check debug token. Add it by hand in App Check > Apps > Manage debug tokens: $DEBUG_TOKEN"

# Write .env from the SDK config. Keeps any existing .env as .env.bak.
[ -f .env ] && cp .env .env.bak
echo "$SDK_JSON" | node -e '
  const out = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const c = out.result.sdkConfig || out.result;
  const lines = [
    ["VITE_FIREBASE_API_KEY", c.apiKey],
    ["VITE_FIREBASE_AUTH_DOMAIN", c.authDomain],
    ["VITE_FIREBASE_PROJECT_ID", c.projectId],
    ["VITE_FIREBASE_APP_ID", c.appId],
    ["VITE_FIREBASE_MESSAGING_SENDER_ID", c.messagingSenderId],
    ["VITE_FIREBASE_STORAGE_BUCKET", c.storageBucket || ""],
    ["VITE_APPCHECK_DEBUG_TOKEN", process.argv[1]],
    ["VITE_CLOUD_MODEL", "gemini-3.1-flash-lite"],
  ].map(([k, v]) => `${k}=${v}`);
  require("fs").writeFileSync(".env", lines.join("\n") + "\n");
' "$DEBUG_TOKEN"

say "Done. .env is written."
cat <<EOF

Two steps left in the Firebase console (https://console.firebase.google.com/project/$PROJECT_ID):

  1. AI Logic > Get started > choose "Gemini Developer API" > Enable.
  2. Authentication > Get started > Sign-in method > Google > Enable.
     Then Settings > Authorized domains > Add domain: logveil-nu.vercel.app

Then send these lines to Claude to set them on Vercel and redeploy
(Firebase web config values are not secret; the debug token is accepted
by the hackathon rules, but rotate it after judging):

EOF
cat .env
