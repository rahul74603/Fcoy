// ═══════════════════════════════════════════════════════════════════════
// FCOY ERP — SERVER-SIDE AI PROXY (Firebase Cloud Functions)
// ───────────────────────────────────────────────────────────────────────
// SECURITY MODEL
//   Browser  →  Firebase Callable Function (this code, trusted)  →  Groq/Gemini/Pinecone
//
//   • Cloud AI secrets live ONLY here (Firebase Secret Manager) — they are
//     never shipped to the browser and never returned in any response.
//   • Every call requires a signed-in Firebase user.
//   • The user's Firestore profile is read SERVER-SIDE with Admin SDK and the
//     role/active state is verified here. This is independent of (and
//     stronger than) any React-side check.
//   • These functions ONLY forward requests to the external AI providers.
//     They are NOT a Firestore/database proxy — clients cannot use them to
//     read or write arbitrary database data. All Firestore access stays
//     governed by firestore.rules (the client SDK uses the user's token).
//
// DEPLOYMENT (run once, from a machine with firebase-tools logged in):
//   firebase functions:secrets:set GROQ_API_KEY
//   firebase functions:secrets:set GEMINI_API_KEY      (optional)
//   firebase functions:secrets:set PINECONE_API_KEY    (optional RAG)
//   firebase functions:secrets:set PINECONE_HOST       (optional RAG)
//   firebase deploy --only functions
//   Optional non-secret config:
//     firebase functions:config:set ai.groq_model=llama-3.3-70b-versatile
//       ai.gemini_model=gemini-flash-latest
// ═══════════════════════════════════════════════════════════════════════

import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import * as logger from 'firebase-functions/logger';
import {
  runGroqFailover, runGeminiFailover, geminiModelLadder,
  groqModelLadder, runGroqModelFailover,
} from './aiFailover.mjs';
import {
  assertCallerIsCommander, normalizeStaffInput, provisionStaff, ProvisioningError,
  repairStaffAccount, auditStaffAccounts,
} from './staffProvisioning.mjs';
import {
  assertSubscriptionAllows, normalizeRenewInput, renewSubscriptionServerSide,
  evaluateSubscription, SubscriptionError, backfillEndMillis,
} from './subscriptionAuth.mjs';

// ───────────────────────────────────────────────────────────────────────
// LAZY firebase-admin initialization.
//
// The Functions emulator ANALYZES this module (imports it) to discover the
// callable definitions. Doing initializeApp()/getFirestore() at top level
// forces Application Default Credentials (ADC) discovery at import time.
// ADC probes the Google metadata endpoint (169.254.169.254); on a developer
// machine outside GCP that probe can hang on a black-holed route instead of
// failing fast, blowing past the emulator's 10s analysis timeout
// ("Cannot determine backend specification").
//
// Deferring init until the first actual invocation keeps module analysis
// lightweight and makes NO outbound calls (no ADC probe, no Firestore, no
// Groq/Gemini/Pinecone) during import. In production the runtime provides
// the same automatic credentials as before — nothing about auth changes.
// ───────────────────────────────────────────────────────────────────────
let _db = null;
let _auth = null;

// Single place that guarantees the default app exists. Every entry point
// calls this before touching firebase-admin.
//
// WHY THIS IS NOT JUST `if (!getApps().length)` INSIDE getDb():
// getApps() is read from the firebase-admin/app module instance. Callers that
// reach a different admin surface (or a race between two concurrent cold
// invocations) could still hit
//   "The default Firebase app does not exist."
// which is exactly what the production logs showed for createStaffAccount on
// 2026-09-02 and 2026-09-04. Initialising through one idempotent, exception
// tolerant helper removes that whole class of failure.
let _app = null;

// Returns the admin App INSTANCE, which is then passed explicitly to
// getFirestore(app) / getAuth(app).
//
// WHY EXPLICIT AND NOT THE DEFAULT APP:
// Production kept failing with "The default Firebase app does not exist"
// even after initializeApp() was guaranteed to run. With firebase-admin v12
// under ESM ("type": "module"), the subpath entry points
// (firebase-admin/app, firebase-admin/firestore, firebase-admin/auth) can
// resolve to separate module instances, each with its own default-app
// registry. So an app created via firebase-admin/app was invisible to
// getFirestore() looking up the default app in firebase-admin/firestore —
// and no getApps() guard can fix that, because getApps() reads the same
// registry that already looks empty.
//
// Passing the App object removes the lookup entirely.
function adminApp() {
  if (_app) return _app;
  const existing = getApps();
  _app = existing.length ? existing[0] : initializeApp();
  return _app;
}

function getDb() {
  if (_db) return _db;
  _db = getFirestore(adminApp());
  return _db;
}
function getAdminAuth() {
  if (_auth) return _auth;
  _auth = getAuth(adminApp());
  return _auth;
}

// ── Secrets (values live in Google Secret Manager, never in the repo) ──
// Multiple Groq/Gemini keys are supported for bounded server-side failover:
//   firebase functions:secrets:set GROQ_API_KEY      (primary)
//   firebase functions:secrets:set GROQ_API_KEY_2    (failover)
//   firebase functions:secrets:set GROQ_API_KEY_3    (failover)
//   firebase functions:secrets:set GEMINI_API_KEY    (Gemini fallback)
//   firebase functions:secrets:set GEMINI_API_KEY_2  (optional)
const GROQ_API_KEY      = defineSecret('GROQ_API_KEY');
const GROQ_API_KEY_2    = defineSecret('GROQ_API_KEY_2');
const GROQ_API_KEY_3    = defineSecret('GROQ_API_KEY_3');
const GEMINI_API_KEY    = defineSecret('GEMINI_API_KEY');
const GEMINI_API_KEY_2  = defineSecret('GEMINI_API_KEY_2');
const PINECONE_API_KEY  = defineSecret('PINECONE_API_KEY');
const PINECONE_HOST     = defineSecret('PINECONE_HOST');

// Non-secret runtime config (defaults are safe).
// Verified live by scripts/check-ai-keys.mjs. llama-3.3-70b-versatile is
// RETIRED on Groq and 404s on every key; as the ladder's first entry it cost
// a wasted round trip per request.
const GROQ_MODEL   = process.env.GROQ_MODEL   || 'openai/gpt-oss-120b';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';
// AI assistant is the Commander's tool. Keep server policy explicit.
const AI_ROLE = (process.env.AI_ALLOWED_ROLE || 'Company Commander').trim();

// Only bind secrets that are actually declared/available; extra *_2/_3 keys
// are optional — the function still deploys if they are not set.
const GROQ_SECRETS    = [GROQ_API_KEY, GROQ_API_KEY_2, GROQ_API_KEY_3];
const GEMINI_SECRETS  = [GEMINI_API_KEY, GEMINI_API_KEY_2];
const PINECONE_SECRETS = [PINECONE_API_KEY, PINECONE_HOST];

// A deploy resolves EVERY declared secret, even when only unrelated functions
// are being deployed. On a project that never used AI there is nothing to
// resolve, and the deploy stops with:
//   "Cloud Secret Manager has no latest version of the secret defined by
//    param GROQ_API_KEY"
// The documented workaround is to store a placeholder value. Treat those
// placeholders as NOT configured, so a placeholder can never be sent to a
// provider as if it were a real key — the callable returns a clean
// "not configured" error instead.
const AI_KEY_PLACEHOLDERS = new Set([
  'unused', 'disabled', 'none', 'placeholder', 'not-set', 'notset', 'x', '-',
]);
const isRealKey = (k) => {
  const v = (k || '').trim();
  return v.length > 0 && !AI_KEY_PLACEHOLDERS.has(v.toLowerCase());
};

/** Collect every configured Groq key (env values are '' when unset). */
function groqKeys() {
  return [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2, process.env.GROQ_API_KEY_3]
    .map((k) => (k || '').trim())
    .filter(isRealKey);
}
/** Collect every configured Gemini key. */
function geminiKeys() {
  return [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEY_2]
    .map((k) => (k || '').trim())
    .filter(isRealKey);
}

// ───────────────────────────────────────────────────────────────────────
// AUTHORIZATION — server-trusted role verification
// ───────────────────────────────────────────────────────────────────────
async function assertAiAuthorized(request) {
  if (!request?.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Sign-in required.');
  }
  const uid = request.auth.uid;
  let snap;
  try {
    snap = await getDb().collection('users').doc(uid).get();
  } catch (err) {
    // Include the real reason. A bare "Authorization check failed" hid a
    // genuine infrastructure fault ("The default Firebase app does not
    // exist") for days, and sent the investigation down two wrong paths
    // (licence expiry, then IAM). This is an operator-facing cause only:
    // no keys, tokens or credentials are ever included.
    const detail = String(err?.message ?? err ?? '').slice(0, 200);
    logger.error('Role lookup failed', { uid, err: String(err) });
    throw new HttpsError('internal',
      detail ? `Authorization check failed — ${detail}` : 'Authorization check failed.');
  }
  if (!snap.exists) {
    throw new HttpsError('permission-denied', 'User profile not found.');
  }
  const data = snap.data() || {};
  if (data.isActive === false) {
    throw new HttpsError('permission-denied', 'Account is deactivated.');
  }
  if (String(data.role || '').trim() !== AI_ROLE) {
    // Do not leak role internals; a clear denial is enough.
    logger.warn('AI proxy denied: role not authorized', { uid, role: data.role });
    throw new HttpsError(
      'permission-denied',
      'Only the Company Commander may use the AI assistant.',
    );
  }
  return { uid, email: request.auth.token?.email || data.email || '' };
}

/**
 * AI callables ke liye: role check + LICENCE check.
 *
 * AI har call par paise kharch karta hai (Groq/Gemini/Pinecone). Expired
 * licence wali company ko ye kharcha nahi karne dena chahiye.
 *
 * Ye jaan-boojhkar assertAiAuthorized() ke andar NAHI daala gaya —
 * renewSubscription bhi wahi helper use karta hai, aur agar wahan licence
 * check lag jaata to expired company kabhi renew hi nahi kar paati
 * (permanent lockout).
 */
async function assertAiAuthorizedAndLicensed(request) {
  const caller = await assertAiAuthorized(request);
  try {
    await assertSubscriptionAllows(getDb());
  } catch (err) {
    if (err instanceof SubscriptionError) throw new HttpsError(err.code, err.message);
    throw new HttpsError('permission-denied', 'Licence verify nahi ho paayi.');
  }
  return caller;
}

// Never echo a secret into an error/response.
function safeError(status, message, err) {
  if (err) logger.warn(message, { detail: String(err?.message || err).slice(0, 300) });
  return new HttpsError(status, message);
}

// ───────────────────────────────────────────────────────────────────────
// 1) GROQ CHAT COMPLETIONS
//    data: { messages: [{role, content}], temperature?, maxTokens?, responseFormat? }
// ───────────────────────────────────────────────────────────────────────
// A single Groq attempt with one key. Returns the raw provider JSON.
async function callGroqOnce(key, body) {
  const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  if (resp.status === 429) { const e = new Error('rate-limit'); e.retryable = true; e.status = 429; throw e; }
  if (resp.status === 401 || resp.status === 403) { const e = new Error('bad-key'); e.status = resp.status; throw e; }
  if (resp.status >= 500) { const e = new Error('server-error'); e.retryable = true; e.status = resp.status; throw e; }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    const e = new Error(`groq-${resp.status}`); e.status = resp.status; e.detail = txt.slice(0, 160); throw e;
  }
  return resp.json();
}

export const aiGroq = onCall(
  { secrets: GROQ_SECRETS, timeoutSeconds: 90, memory: '512MiB' },
  async (request) => {
    await assertAiAuthorizedAndLicensed(request);

    const { messages, temperature = 0.1, maxTokens = 3000, responseFormat, tools, toolChoice, model } =
      request.data || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new HttpsError('invalid-argument', 'messages[] is required.');
    }

    const keys = groqKeys();
    if (!keys.length) throw safeError('failed-precondition', 'Groq is not configured on the server.');

    const body = {
      messages,
      temperature: Number(temperature) || 0.1,
      max_tokens: Number(maxTokens) || 3000,
      ...(responseFormat ? { response_format: responseFormat } : {}),
      // Function-calling fields are forwarded verbatim (the client builds
      // the tool schemas). This is what makes the agent tool-loop work in
      // production — previously these were stripped.
      ...(Array.isArray(tools) && tools.length ? { tools } : {}),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
    };

    // Bounded failover across MODELS x KEYS.
    //
    // Previously this walked keys only, with the model pinned. Groq retires
    // model names without notice, so a 404 on the pinned model failed the
    // whole request while every key was fine — the key checker showed
    // exactly that: three valid keys, all reporting
    // 404 "llama-3.3-70b-versatile not available".
    // 404/400 now advances to the next MODEL; 429/5xx advances to the next KEY.
    const models = groqModelLadder(model || GROQ_MODEL);
    const outcome = await runGroqModelFailover(models, keys, (m, key) =>
      callGroqOnce(key, { ...body, model: m }));
    if (!outcome.ok) {
      logger.warn('Groq all attempts failed', { attempts: outcome.attempts });
      throw safeError('unavailable', 'All Groq providers failed.');
    }
    const data = outcome.data;
    const msg = data?.choices?.[0]?.message ?? {};
    // Reasoning models (the gpt-oss-* family the ladder now falls back to)
    // can put their answer in `reasoning` and leave `content` empty. Without
    // this the agent would render a blank reply and look broken while the
    // call actually succeeded. Prefer content, fall back to reasoning.
    const text = (msg.content && msg.content.trim())
      ? msg.content
      : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
    return {
      message: {
        role: 'assistant',
        content: text,
        ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
      },
      finishReason: data?.choices?.[0]?.finish_reason ?? null,
      model: data?.model || model || GROQ_MODEL,
      // Back-compat: older clients read .content directly.
      content: text,
    };
  },
);

// ───────────────────────────────────────────────────────────────────────
// 2) GEMINI GENERATE CONTENT
//    data: { contents: [...], generationConfig?, systemInstruction? }
//    (The frontend builds the Gemini REST body; we forward the whitelisted
//     parts and inject the server-side key.)
// ───────────────────────────────────────────────────────────────────────
export const aiGemini = onCall(
  { secrets: GEMINI_SECRETS, timeoutSeconds: 60, memory: '256MiB' },
  async (request) => {
    await assertAiAuthorizedAndLicensed(request);

    const { contents, generationConfig, systemInstruction } = request.data || {};
    if (!contents || (Array.isArray(contents) ? contents.length === 0 : !contents)) {
      throw new HttpsError('invalid-argument', 'contents is required.');
    }

    const keys = geminiKeys();
    if (!keys.length) throw safeError('failed-precondition', 'Gemini is not configured on the server.');

    const { tools } = request.data || {};

    // Model ladder: pinned model first, then fallbacks for retirements.
    const models = geminiModelLadder(GEMINI_MODEL);

    const reqBodyBase = {
      contents,
      ...(generationConfig ? { generationConfig } : {}),
      ...(systemInstruction ? { systemInstruction } : {}),
      // Forward function-calling tool declarations (converted to
      // Gemini's functionDeclarations shape by the caller).
      ...(Array.isArray(tools) && tools.length ? { tools } : {}),
    };

    const outcome = await runGeminiFailover(models, keys, async (model, key) => {
      const url =
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
        `:generateContent?key=${encodeURIComponent(key)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reqBodyBase),
      });
      if (resp.status === 429) { const e = new Error('rate-limit'); e.status = 429; throw e; }
      if (resp.status === 404 || resp.status === 400) {
        const e = new Error(`gemini-${resp.status}`); e.status = resp.status; throw e;
      }
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        const e = new Error(`gemini-${resp.status}`); e.status = resp.status; e.detail = txt.slice(0, 160); throw e;
      }
      // Return the provider JSON body (it contains no secret — the key
      // was only in the URL).
      return resp.json();
    });

    if (!outcome.ok) {
      logger.warn('Gemini all attempts failed', { attempts: outcome.attempts });
      throw safeError('unavailable', 'All Gemini providers failed.');
    }
    return outcome.data;
  },
);

// ───────────────────────────────────────────────────────────────────────
// 3) PINECONE VECTOR QUERY (RAG retrieval)
//    data: { vector: number[], topK?: number }  →  { matches: [{metadata}] }
//    Embeddings are computed in the browser (TF USE); only the vector is
//    sent. We return match metadata text only.
// ───────────────────────────────────────────────────────────────────────
export const aiPineconeQuery = onCall(
  { secrets: PINECONE_SECRETS, timeoutSeconds: 30, memory: '256MiB' },
  async (request) => {
    await assertAiAuthorizedAndLicensed(request);
    const { vector, topK = 5 } = request.data || {};
    if (!Array.isArray(vector) || vector.length === 0) {
      throw new HttpsError('invalid-argument', 'vector[] is required.');
    }
    const key = process.env.PINECONE_API_KEY;
    const host = (process.env.PINECONE_HOST || '').replace(/\/$/, '');
    if (!key || !host) throw safeError('failed-precondition', 'RAG search is not configured on the server.');

    try {
      const resp = await fetch(`${host}/query`, {
        method: 'POST',
        headers: { 'Api-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ vector, topK: Number(topK) || 5, includeMetadata: true }),
      });
      if (!resp.ok) throw safeError('unavailable', `Pinecone error (${resp.status}).`, new Error(String(resp.status)));
      const data = await resp.json();
      // Return only match metadata — no key/host.
      const matches = Array.isArray(data?.matches)
        ? data.matches.map((m) => ({ id: m.id, score: m.score, metadata: m.metadata || {} }))
        : [];
      return { matches };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      throw safeError('unavailable', 'RAG query failed.', err);
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// 4) PINECONE UPSERT (admin sync of embeddings)
//    data: { vectors: [{id, values, metadata}] }
// ───────────────────────────────────────────────────────────────────────
export const aiPineconeUpsert = onCall(
  { secrets: PINECONE_SECRETS, timeoutSeconds: 120, memory: '512MiB' },
  async (request) => {
    await assertAiAuthorizedAndLicensed(request);
    const { vectors } = request.data || {};
    if (!Array.isArray(vectors) || vectors.length === 0) {
      throw new HttpsError('invalid-argument', 'vectors[] is required.');
    }
    const key = process.env.PINECONE_API_KEY;
    const host = (process.env.PINECONE_HOST || '').replace(/\/$/, '');
    if (!key || !host) throw safeError('failed-precondition', 'RAG is not configured on the server.');

    try {
      const resp = await fetch(`${host}/vectors/upsert`, {
        method: 'POST',
        headers: { 'Api-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ vectors }),
      });
      if (!resp.ok) throw safeError('unavailable', `Pinecone upsert error (${resp.status}).`, new Error(String(resp.status)));
      return { upserted: vectors.length };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      throw safeError('unavailable', 'RAG upsert failed.', err);
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// 5) STAFF ACCOUNT PROVISIONING (CC-only, server-side Admin SDK)
//    data: { name, email, password, role, phone?, designation?,
//            assignedBatchIds?: string[] }
//
// Replaces client-side createUserWithEmailAndPassword: only a Company
// Commander (active) can mint staff logins. The callable creates BOTH the
// Auth account and the Firestore profile with Admin SDK, forces
// isDeveloper=false, never trusts role/customerId from the client, and rolls
// back the Auth user if the profile write fails. Operates only inside this
// Firebase project (the company boundary).
// ───────────────────────────────────────────────────────────────────────
export const createStaffAccount = onCall(
  { timeoutSeconds: 60, memory: '256MiB' },
  async (request) => {
    // assertAiAuthorized already enforces signed-in + active + CC and returns
    // the caller identity; re-assert against the fetched profile.
    const caller = await assertAiAuthorized(request);

    try {
      const callerSnap = await getDb().collection('users').doc(request.auth.uid).get();
      assertCallerIsCommander(callerSnap.exists ? callerSnap.data() : null);

      // Expired licence par naye user accounts nahi ban sakte. Ye callable
      // client-side gate ko bypass karne ka seedha raasta tha.
      await assertSubscriptionAllows(getDb());

      const input = normalizeStaffInput(request.data || {});
      const result = await provisionStaff(getAdminAuth(), getDb(), { uid: caller.uid }, input);
      // Only non-sensitive identity fields are returned — never password,
      // tokens, customerId or internal flags.
      return { uid: result.uid, email: result.email, role: result.role };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (err instanceof SubscriptionError) throw new HttpsError(err.code, err.message);
      if (err instanceof ProvisioningError) {
        // Map the domain error code to the matching callable status.
        const statusByCode = {
          'permission-denied': 'permission-denied',
          'invalid-argument': 'invalid-argument',
          'already-exists':    'already-exists',
          'internal':          'internal',
        };
        throw new HttpsError(statusByCode[err.code] || 'internal', err.message);
      }
      logger.error('Staff provisioning failed', { uid: request.auth?.uid, err: String(err) });
      throw new HttpsError('internal', 'Staff account create nahi ho paya.');
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// auditStaffLogins — READ ONLY. Kaunsa profile login kar sakta hai?
//    data: {}  →  [{ profileId, name, email, role, authExists,
//                    idMatchesAuth, canLogin, isActive }]
//
// Purane accounts sirf Firestore me bane the, Firebase Auth me nahi —
// unse login kabhi nahi hota tha (auth/invalid-credential). Ye callable
// bas batata hai kaun toota hua hai. Kuch badalta nahi.
// ───────────────────────────────────────────────────────────────────────
export const auditStaffLogins = onCall(
  { timeoutSeconds: 120, memory: '256MiB' },
  async (request) => {
    await assertAiAuthorized(request);
    try {
      const callerSnap = await getDb().collection('users').doc(request.auth.uid).get();
      assertCallerIsCommander(callerSnap.exists ? callerSnap.data() : null);
      return { rows: await auditStaffAccounts(getAdminAuth(), getDb()) };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (err instanceof ProvisioningError) {
        throw new HttpsError(err.code === 'permission-denied' ? 'permission-denied' : 'internal', err.message);
      }
      logger.error('Staff login audit failed', { uid: request.auth?.uid, err: String(err) });
      throw new HttpsError('internal', 'Audit nahi ho paya.');
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// repairStaffLogin — ek toote hue profile ko login-capable banata hai.
//    data: { profileId: string, password: string }
//
// Auth account nahi hai to banata hai; hai to password reset karta hai.
// Agar profile ka doc id auth uid se alag hai to profile ko sahi id par
// move karta hai aur purane ko deactivate kar deta hai (delete NAHI —
// history bachi rehni chahiye). Role/name/phone/assignedBatchIds preserve
// hote hain; isDeveloper hamesha false.
// ───────────────────────────────────────────────────────────────────────
export const repairStaffLogin = onCall(
  { timeoutSeconds: 60, memory: '256MiB' },
  async (request) => {
    const caller = await assertAiAuthorized(request);
    try {
      const callerSnap = await getDb().collection('users').doc(request.auth.uid).get();
      assertCallerIsCommander(callerSnap.exists ? callerSnap.data() : null);

      const result = await repairStaffAccount(
        getAdminAuth(), getDb(), { uid: caller.uid }, request.data || {},
      );
      return result;
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (err instanceof ProvisioningError) {
        const statusByCode = {
          'permission-denied': 'permission-denied',
          'invalid-argument': 'invalid-argument',
          'already-exists':    'already-exists',
          'internal':          'internal',
        };
        throw new HttpsError(statusByCode[err.code] || 'internal', err.message);
      }
      logger.error('Staff login repair failed', { uid: request.auth?.uid, err: String(err) });
      throw new HttpsError('internal', 'Repair nahi ho paya.');
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// SUBSCRIPTION — SERVER-SIDE ENFORCEMENT
// ───────────────────────────────────────────────────────────────────────
// firestore.rules ab har client write mana karte hain, isliye renewal ka
// ek hi raasta bacha hai: ye callable. Ye Admin SDK par chalta hai (rules
// bypass), isliye saari validation yahan hoti hai — owner key server par
// verify hoti hai aur dates/amount server plan doc se aate hain.
// ───────────────────────────────────────────────────────────────────────
export const renewSubscription = onCall(
  { timeoutSeconds: 60, memory: '256MiB' },
  async (request) => {
    const caller = await assertAiAuthorized(request);
    try {
      const callerSnap = await getDb().collection('users').doc(request.auth.uid).get();
      assertCallerIsCommander(callerSnap.exists ? callerSnap.data() : null);

      const input = normalizeRenewInput(request.data || {});
      return await renewSubscriptionServerSide(getDb(), { uid: caller.uid }, input);
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (err instanceof SubscriptionError) throw new HttpsError(err.code, err.message);
      if (err instanceof ProvisioningError) {
        throw new HttpsError(
          err.code === 'permission-denied' ? 'permission-denied' : 'internal', err.message);
      }
      logger.error('Subscription renewal failed', { uid: request.auth?.uid, err: String(err) });
      throw new HttpsError('internal', 'Renewal nahi ho paya.');
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// getSubscriptionStatus — server ka faisla, client ki ganit nahi.
// UI apna gate isse cross-check kar sakta hai. Read-only.
// ───────────────────────────────────────────────────────────────────────
export const getSubscriptionStatus = onCall(
  { timeoutSeconds: 30, memory: '256MiB' },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login karo.');
    try {
      const snap = await getDb().collection('subscription').doc('current').get();
      const verdict = evaluateSubscription(snap.exists ? snap.data() : null);
      // Sirf faisla — koi owner key / hash / salt kabhi bahar nahi jaata.
      return { allowed: verdict.allowed, status: verdict.status, reason: verdict.reason };
    } catch {
      // FAIL CLOSED — pata nahi chala to allow mat karo.
      return {
        allowed: false,
        status: 'unknown',
        reason: 'Licence verify nahi ho paayi.',
      };
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// backfillSubscriptionEndMillis — one-shot maintenance, CC only.
// Adds endMillis to a licence written before read-only degradation existed,
// so the Firestore rules can evaluate it. Idempotent and safe to re-run.
// ───────────────────────────────────────────────────────────────────────
export const backfillSubscriptionEndMillis = onCall(
  { timeoutSeconds: 60, memory: '256MiB' },
  async (request) => {
    await assertAiAuthorized(request);
    try {
      const callerSnap = await getDb().collection('users').doc(request.auth.uid).get();
      assertCallerIsCommander(callerSnap.exists ? callerSnap.data() : null);
      return await backfillEndMillis(getDb());
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      if (err instanceof ProvisioningError) {
        throw new HttpsError(
          err.code === 'permission-denied' ? 'permission-denied' : 'internal', err.message);
      }
      logger.error('endMillis backfill failed', { uid: request.auth?.uid, err: String(err) });
      throw new HttpsError('internal', 'Backfill nahi ho paya.');
    }
  },
);

// ───────────────────────────────────────────────────────────────────────
// BACKUP / BATCH LIFECYCLE  (functions/backup.mjs)
// ───────────────────────────────────────────────────────────────────────
// These three were DEPLOYED on the master but never re-exported here, so
// every `firebase deploy --only functions` reported them as "found in your
// project but do not exist in your local source code" and offered to DELETE
// them. Interactively that was survivable (answer No); with
// --non-interactive the deploy simply aborts — which is why the master's
// function deploy failed three times in a row while A Coy succeeded.
//
// scheduledBackup is the 2 AM daily Firestore backup. Had anyone answered
// "Yes" to that prompt, backups would have silently stopped.
//
// Re-exporting them makes the local source match the project, so the prompt
// disappears and they deploy and stay deployed like everything else.
export { onBatchCreated, onBatchClosed, scheduledBackup } from './backup.mjs';
