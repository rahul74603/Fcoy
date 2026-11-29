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
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { defineSecret } from 'firebase-functions/params';
import * as logger from 'firebase-functions/logger';
import { createHash, pbkdf2Sync, timingSafeEqual } from 'node:crypto';
import {
  runGroqFailover, runGeminiFailover, geminiModelLadder,
} from './aiFailover.mjs';
import {
  assertCallerIsCommander, normalizeStaffInput, provisionStaff, ProvisioningError,
} from './staffProvisioning.mjs';
// Owner-confirms payment flow (pure helpers — validated in
// test/subscriptionPayments.test.mjs). The payment modes list lives there
// so client, function and rules can never drift apart.
import {
  SUBSCRIPTION_PAYMENT_MODES, validatePaymentClaim,
  computeActivationWindow, assertPaymentApprovable, PaymentError,
} from './subscriptionPayments.mjs';
// C3: backup triggers + restore live here (backup.mjs); re-exported so they
// deploy with this entrypoint. Never ran before — dead code until now.
export {
  onBatchCreated, onBatchClosed, scheduledBackup, restoreBackup,
} from './backup.mjs';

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
function getDb() {
  if (_db) return _db;
  if (!getApps().length) initializeApp();
  _db = getFirestore();
  return _db;
}
function getAdminAuth() {
  if (_auth) return _auth;
  if (!getApps().length) initializeApp();
  _auth = getAuth();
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
const GROQ_MODEL   = process.env.GROQ_MODEL   || 'llama-3.3-70b-versatile';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';
// AI assistant is the Commander's tool. Keep server policy explicit.
const AI_ROLE = (process.env.AI_ALLOWED_ROLE || 'Company Commander').trim();

// ───────────────────────────────────────────────────────────────────────
// H6 — RATE LIMITS + INPUT CAPS (AI callables)
//   • Per-user: 20 calls / 10 min per function (AI_RATE_LIMIT below).
//     Enforced with a Firestore-backed counter (`ai_rate_limits` docs,
//     one transaction per call) so the limit survives across function
//     instances; an in-memory Map is the fallback if Firestore is
//     unreachable. The counter doc is bookkeeping only — never a secret.
//   • Hard caps (rejected with invalid-argument, never silently clamped
//     except temperature/maxTokens which are validated, not clamped):
//     messages ≤ 20, maxTokens ≤ 4096, temperature 0–1, contents ≤ 20,
//     topK ≤ 20, vectors ≤ 100, tools ≤ 30.
//   • Client model overrides are stripped to an allow-list: the
//     server-configured model plus the models used in code. Anything else
//     is ignored (server default is used) and logged.
//   • App Check: NOT enforced in this project (no App Check configured —
//     see L9). TODO: enable App Check in the Firebase console + add
//     `enforceAppCheck: true` to the onCall options once the web app
//     ships an App Check provider. Until then every callable logs a
//     warning when no App Check token arrives, and relies on the
//     server-side role check below. Do NOT claim App Check is enforced.
// ───────────────────────────────────────────────────────────────────────
const AI_RATE_LIMIT = {
  maxCalls: Number(process.env.AI_RATE_LIMIT_MAX || 20),
  windowMs: Number(process.env.AI_RATE_LIMIT_WINDOW_MS || 10 * 60 * 1000),
};
const _rateMem = new Map(); // key `${uid}:${fn}` -> { count, windowStartMs }
function rateLimitKey(uid, fnName) {
  return `${String(uid)}:${String(fnName)}`.replace(/[^A-Za-z0-9_:-]/g, '_');
}
function checkRateLimitMemory(uid, fnName) {
  const key = rateLimitKey(uid, fnName);
  const now = Date.now();
  const entry = _rateMem.get(key);
  if (!entry || now - entry.windowStartMs >= AI_RATE_LIMIT.windowMs) {
    _rateMem.set(key, { count: 1, windowStartMs: now });
    return;
  }
  if (entry.count >= AI_RATE_LIMIT.maxCalls) {
    throw new HttpsError('resource-exhausted',
      `Rate limit: ${AI_RATE_LIMIT.maxCalls} calls per ${Math.round(AI_RATE_LIMIT.windowMs / 60000)} min for ${fnName}. Thoda ruk ke try karo.`);
  }
  entry.count += 1;
}
async function checkAiRateLimit(uid, fnName) {
  // Firestore-backed counter first (survives instance restarts).
  try {
    const ref = getDb().collection('ai_rate_limits').doc(rateLimitKey(uid, fnName));
    const outcome = await getDb().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? (snap.data() || {}) : {};
      const now = Date.now();
      const windowStart = typeof data.windowStartMs === 'number' ? data.windowStartMs : 0;
      let count = typeof data.count === 'number' ? data.count : 0;
      let start = windowStart;
      if (now - windowStart >= AI_RATE_LIMIT.windowMs) { count = 0; start = now; }
      if (count >= AI_RATE_LIMIT.maxCalls) return { limited: true };
      tx.set(ref, {
        count: count + 1, windowStartMs: start, fn: fnName, uid,
        updatedAt: new Date().toISOString(),
      }, { merge: true });
      return { limited: false };
    });
    if (outcome.limited) {
      throw new HttpsError('resource-exhausted',
        `Rate limit: ${AI_RATE_LIMIT.maxCalls} calls per ${Math.round(AI_RATE_LIMIT.windowMs / 60000)} min for ${fnName}. Thoda ruk ke try karo.`);
    }
    return;
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    // Firestore unreachable/contention — fall back to the in-memory counter
    // (per-instance only) rather than failing the AI call outright.
    logger.warn('AI rate-limit Firestore check failed, using memory fallback', { fn: fnName, err: String(err) });
    checkRateLimitMemory(uid, fnName);
  }
}
function noteAppCheck(request, fnName) {
  // request.app is present only when the caller sent an App Check token.
  // NOT enforced (see TODO above) — log only.
  if (!request?.app) {
    logger.warn('AI call without App Check token (not enforced)', { fn: fnName, uid: request?.auth?.uid });
  }
}
const GROQ_MODEL_ALLOW = ['llama-3.3-70b-versatile'];
const GEMINI_MODEL_ALLOW = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
function pickGroqModel(requested) {
  const allowed = [...new Set([GROQ_MODEL, ...GROQ_MODEL_ALLOW])];
  if (typeof requested === 'string' && allowed.includes(requested)) return requested;
  if (typeof requested === 'string' && requested !== GROQ_MODEL) {
    logger.warn('Groq model override rejected (not in allow-list)', { requested });
  }
  return GROQ_MODEL;
}
function pickGeminiModels() {
  const ladder = geminiModelLadder(GEMINI_MODEL)
    .filter((m) => GEMINI_MODEL_ALLOW.includes(m));
  return ladder.length ? ladder : ['gemini-flash-latest'];
}
function requireIntInRange(value, name, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpsError('invalid-argument', `${name} must be an integer between ${min} and ${max}.`);
  }
  return n;
}
function requireNumberInRange(value, name, min, max, def) {
  if (value === undefined || value === null) return def;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new HttpsError('invalid-argument', `${name} must be a number between ${min} and ${max}.`);
  }
  return n;
}

// Only bind secrets that are actually declared/available; extra *_2/_3 keys
// are optional — the function still deploys if they are not set.
const GROQ_SECRETS    = [GROQ_API_KEY, GROQ_API_KEY_2, GROQ_API_KEY_3];
const GEMINI_SECRETS  = [GEMINI_API_KEY, GEMINI_API_KEY_2];
const PINECONE_SECRETS = [PINECONE_API_KEY, PINECONE_HOST];

/** Collect every configured Groq key (env values are '' when unset). */
function groqKeys() {
  return [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2, process.env.GROQ_API_KEY_3]
    .map((k) => (k || '').trim())
    .filter(Boolean);
}
/** Collect every configured Gemini key. */
function geminiKeys() {
  return [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEY_2]
    .map((k) => (k || '').trim())
    .filter(Boolean);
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
    logger.error('AI proxy role lookup failed', { uid, err: String(err) });
    throw new HttpsError('internal', 'Authorization check failed.');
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
    const caller = await assertAiAuthorized(request);
    await checkAiRateLimit(caller.uid, 'aiGroq');
    noteAppCheck(request, 'aiGroq');

    const { messages, temperature = 0.1, maxTokens = 1000, responseFormat, tools, toolChoice, model } =
      request.data || {};
    // H6 hard caps: messages ≤ 20, maxTokens ≤ 4096, temperature 0–1, tools ≤ 30.
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > 20) {
      throw new HttpsError('invalid-argument', 'messages[] is required (1–20 items).');
    }
    for (const m of messages) {
      if (!m || typeof m !== 'object' || typeof m.role !== 'string'
        || (m.content !== undefined && m.content !== null && typeof m.content !== 'string'
          && !Array.isArray(m.content))) {
        throw new HttpsError('invalid-argument', 'Each message needs a string role and string/array content.');
      }
    }
    const safeTemperature = requireNumberInRange(temperature, 'temperature', 0, 1, 0.1);
    const safeMaxTokens = requireIntInRange(maxTokens, 'maxTokens', 1, 4096);
    if (tools !== undefined && (!Array.isArray(tools) || tools.length > 30)) {
      throw new HttpsError('invalid-argument', 'tools[] must have at most 30 entries.');
    }
    // responseFormat: only the JSON-object shape is forwarded; anything
    // else is dropped rather than passed to the provider verbatim.
    const safeResponseFormat = responseFormat
      && typeof responseFormat === 'object'
      && (responseFormat.type === 'json_object' || responseFormat.type === 'text')
      ? { type: responseFormat.type } : undefined;

    const keys = groqKeys();
    if (!keys.length) throw safeError('failed-precondition', 'Groq is not configured on the server.');

    const body = {
      model: pickGroqModel(model),
      messages,
      temperature: safeTemperature,
      max_tokens: safeMaxTokens,
      ...(safeResponseFormat ? { response_format: safeResponseFormat } : {}),
      // Function-calling fields are forwarded verbatim (the client builds
      // the tool schemas). This is what makes the agent tool-loop work in
      // production — previously these were stripped.
      ...(Array.isArray(tools) && tools.length ? { tools } : {}),
      ...(toolChoice ? { tool_choice: toolChoice } : {}),
    };

    // Bounded failover across every configured Groq key: try each once;
    // on a retryable error (429/5xx/network) move to the next key. Never
    // loop forever, never log a key.
    const outcome = await runGroqFailover(keys, body, callGroqOnce);
    if (!outcome.ok) {
      logger.warn('Groq all attempts failed', { attempts: outcome.attempts });
      throw safeError('unavailable', 'All Groq providers failed.');
    }
    const data = outcome.data;
    const msg = data?.choices?.[0]?.message ?? {};
    // Return the FULL assistant message (content + tool_calls) plus
    // finish reason so the client agent loop can run tools.
    return {
      message: {
        role: 'assistant',
        content: msg.content ?? '',
        ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
      },
      finishReason: data?.choices?.[0]?.finish_reason ?? null,
      model: data?.model || GROQ_MODEL,
      // Back-compat: older clients read .content directly.
      content: msg.content ?? '',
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
    const caller = await assertAiAuthorized(request);
    await checkAiRateLimit(caller.uid, 'aiGemini');
    noteAppCheck(request, 'aiGemini');

    const { contents, generationConfig, systemInstruction } = request.data || {};
    // H6 hard caps: contents ≤ 20, temperature 0–1, maxOutputTokens ≤ 4096, tools ≤ 30.
    if (!contents || (Array.isArray(contents) ? contents.length === 0 || contents.length > 20 : false)) {
      throw new HttpsError('invalid-argument', 'contents is required (1–20 items).');
    }
    const { tools } = request.data || {};
    if (tools !== undefined && (!Array.isArray(tools) || tools.length > 30)) {
      throw new HttpsError('invalid-argument', 'tools[] must have at most 30 entries.');
    }
    // generationConfig: whitelist + validate only; everything else dropped.
    let safeGenerationConfig;
    if (generationConfig && typeof generationConfig === 'object') {
      safeGenerationConfig = {
        ...(generationConfig.temperature !== undefined
          ? { temperature: requireNumberInRange(generationConfig.temperature, 'generationConfig.temperature', 0, 1, 0.1) } : {}),
        ...(generationConfig.maxOutputTokens !== undefined
          ? { maxOutputTokens: requireIntInRange(generationConfig.maxOutputTokens, 'generationConfig.maxOutputTokens', 1, 4096) } : {}),
        ...(generationConfig.topP !== undefined
          ? { topP: requireNumberInRange(generationConfig.topP, 'generationConfig.topP', 0, 1, 0.95) } : {}),
        ...(generationConfig.topK !== undefined
          ? { topK: requireIntInRange(generationConfig.topK, 'generationConfig.topK', 1, 40) } : {}),
      };
    }

    const keys = geminiKeys();
    if (!keys.length) throw safeError('failed-precondition', 'Gemini is not configured on the server.');

    // Model ladder: pinned model first, then fallbacks for retirements.
    // Client-supplied model overrides do not exist for Gemini (the server
    // ladder is the only source) — allow-list enforced in pickGeminiModels.
    const models = pickGeminiModels();

    const reqBodyBase = {
      contents,
      ...(safeGenerationConfig ? { generationConfig: safeGenerationConfig } : {}),
      ...(systemInstruction ? { systemInstruction } : {}),
      // Forward function-calling tool declarations (converted to
      // Gemini's functionDeclarations shape by the caller).
      ...(Array.isArray(tools) && tools.length ? { tools } : {}),
    };

    const outcome = await runGeminiFailover(models, keys, async (model, key) => {
      // H6: the Gemini API key is NEVER in the URL query string (it lands
      // in logs). It is sent as an Authorization header instead.
      // NOTE (verify live): Google's documented header for an API key is
      // `x-goog-api-key`; a Bearer API key is accepted by the
      // Generative Language API in practice, but this was NOT verified
      // against live Gemini here (no live Firebase) — if live calls fail
      // with 401, switch this header to `x-goog-api-key` first.
      const url =
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}` +
        ':generateContent';
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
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
      // travelled only in the Authorization header, never in the URL).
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
    const caller = await assertAiAuthorized(request);
    await checkAiRateLimit(caller.uid, 'aiPineconeQuery');
    noteAppCheck(request, 'aiPineconeQuery');
    const { vector, topK = 5 } = request.data || {};
    // H6 caps: vector must be numbers only, topK ≤ 20.
    if (!Array.isArray(vector) || vector.length === 0 || vector.length > 4096
      || !vector.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new HttpsError('invalid-argument', 'vector[] is required (finite numbers only, max 4096 dims).');
    }
    const safeTopK = requireIntInRange(topK, 'topK', 1, 20);
    const key = process.env.PINECONE_API_KEY;
    const host = (process.env.PINECONE_HOST || '').replace(/\/$/, '');
    if (!key || !host) throw safeError('failed-precondition', 'RAG search is not configured on the server.');

    try {
      const resp = await fetch(`${host}/query`, {
        method: 'POST',
        headers: { 'Api-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ vector, topK: safeTopK, includeMetadata: true }),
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
    const caller = await assertAiAuthorized(request);
    await checkAiRateLimit(caller.uid, 'aiPineconeUpsert');
    noteAppCheck(request, 'aiPineconeUpsert');
    const { vectors } = request.data || {};
    // H6 cap: at most 100 vectors per call, each with a string id and a
    // finite-number values array.
    if (!Array.isArray(vectors) || vectors.length === 0 || vectors.length > 100) {
      throw new HttpsError('invalid-argument', 'vectors[] is required (1–100 items).');
    }
    for (const v of vectors) {
      if (!v || typeof v !== 'object' || typeof v.id !== 'string' || !v.id
        || !Array.isArray(v.values) || v.values.length === 0
        || !v.values.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        throw new HttpsError('invalid-argument', 'Each vector needs a string id and finite-number values[].');
      }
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
// SUBSCRIPTION — SERVER-SIDE ENFORCEMENT (C1 / C2)
//    data: { action, planId?, months?, paymentMode?, paymentRef?,
//            remarks?, continueFromCurrentEnd?, startDate?, ownerKey?,
//            ownerKeyHash?, ownerKeySalt?, ownerKeyAlgo?, ownerKeyIterations? }
//
//    Firestore rules deny ALL direct client writes to
//    `subscription/current` and to `subscription/ownerKey` — only this
//    function (Admin SDK, bypasses rules) writes them. The caller must be
//    an active Company Commander or a developer (`isDeveloper`).
//    The function validates the plan against the server-side catalog and
//    computes amount + dates itself; client-supplied endDate/amount are
//    NEVER trusted (there is no endDate/amount input at all).
//
//    ⚠️ PAYMENT IS STILL NOT VERIFIED (REMAINING — needs Sunil's decision):
//    there is no payment provider. The function records the paymentMode /
//    paymentRef the caller claims; it cannot prove money arrived. Until a
//    provider (or an owner-confirms-payment step) exists, a CC can activate
//    a plan by claiming a payment. What IS closed: arbitrary endDate,
//    arbitrary amount, and free self-issue by any signed-in user.
//
//    Actions:
//      activate         — planId + paymentMode + paymentRef; start = now,
//                         or previous endDate when continueFromCurrentEnd.
//      extend           — months (1–12); endDate += months.
//      cancel           — endDate = now.
//      initPending      — first-run only: plan-less pending state.
//      setOwnerKey      — first-run window only: store the owner-key hash
//                         (hash computed client-side in the wizard; the
//                         plaintext key never reaches Firestore).
//      renewWithOwnerKey— ownerKey + months (1/3/12) + payment refs; the
//                         key is verified SERVER-SIDE against
//                         `subscription/ownerKey` (legacy: hash fields on
//                         `subscription/current`, migrated on success).
//      syncFromMaster   — master → company bridge push: planId + startDate;
//                         endDate/amount recomputed from the catalog.
// ───────────────────────────────────────────────────────────────────────
const SUBSCRIPTION_OWNER_KEY_ALGOS = ['pbkdf2-sha256-100k', 'sha256-x100k'];
// SUBSCRIPTION_PAYMENT_MODES lives in subscriptionPayments.mjs (single source).

/** Server-side subscription status — the same states the client computes. */
export function getSubscriptionStatus(sub, now = new Date()) {
  if (!sub || !sub.endDate || !sub.planId) return { status: 'none', daysLeft: 0 };
  const start = new Date(sub.startDate);
  const end = new Date(sub.endDate);
  const graceEnd = new Date(end);
  graceEnd.setDate(graceEnd.getDate() + 30); // GRACE_DAYS, mirrors client
  const msDay = 1000 * 60 * 60 * 24;
  const daysLeft = Math.ceil((end.getTime() - now.getTime()) / msDay);
  if (now <= end) return { status: daysLeft <= 30 ? 'expiring' : 'active', daysLeft };
  if (now <= graceEnd) return { status: 'grace', daysLeft: 0 };
  return { status: 'expired', daysLeft: 0 };
}

async function assertSubscriptionManager(request) {
  if (!request?.auth?.uid) {
    throw new HttpsError('unauthenticated', 'Sign-in required.');
  }
  const uid = request.auth.uid;
  let snap;
  try {
    snap = await getDb().collection('users').doc(uid).get();
  } catch (err) {
    logger.error('Subscription role lookup failed', { uid, err: String(err) });
    throw new HttpsError('internal', 'Authorization check failed.');
  }
  if (!snap.exists) throw new HttpsError('permission-denied', 'User profile not found.');
  const data = snap.data() || {};
  if (data.isActive === false) throw new HttpsError('permission-denied', 'Account is deactivated.');
  const role = String(data.role || '').trim();
  if (role !== 'Company Commander' && data.isDeveloper !== true) {
    logger.warn('Subscription denied: not CC/developer', { uid, role });
    throw new HttpsError('permission-denied', 'Only an active Company Commander or developer may manage subscriptions.');
  }
  return { uid, role, isDeveloper: data.isDeveloper === true };
}

/** Owner/developer only — payment confirm/reject aur direct activate/extend. */
async function assertDeveloper(request) {
  const caller = await assertSubscriptionManager(request);
  if (!caller.isDeveloper) {
    throw new HttpsError('permission-denied', 'Sirf owner/developer ye kar sakta hai.');
  }
  return caller;
}

/** First-run window: config/firstRun abhi tak bana hi nahi (setup wizard chal raha hai). */
async function isFirstRunWindow() {
  const firstRun = await getDb().collection('config').doc('firstRun').get();
  return !firstRun.exists;
}

/** Pure-helper PaymentError → callable HttpsError (invalid-argument). */
function asHttpsError(err) {
  if (err instanceof PaymentError) return new HttpsError('invalid-argument', err.message);
  return err;
}

function addMonthsServer(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

function requireNonEmptyString(value, name) {
  const s = String(value ?? '').trim();
  if (!s) throw new HttpsError('invalid-argument', `${name} is required.`);
  return s;
}

async function getPlanOrThrow(planId) {
  const id = requireNonEmptyString(planId, 'planId');
  const snap = await getDb().collection('subscriptionPlans').doc(id).get();
  if (!snap.exists) throw new HttpsError('invalid-argument', `Plan "${id}" nahi mila.`);
  const p = snap.data() || {};
  const durationMonths = Number(p.durationMonths);
  const price = Number(p.price);
  if (![1, 3, 12].includes(durationMonths) || !Number.isFinite(price) || price < 0) {
    throw new HttpsError('failed-precondition', `Plan "${id}" ka data galat hai (duration/price check karo).`);
  }
  if (p.isActive === false) throw new HttpsError('invalid-argument', `Plan "${id}" active nahi hai.`);
  return { ...p, id: snap.id, durationMonths, price };
}

async function getPlanByMonthsOrThrow(months) {
  const snap = await getDb().collection('subscriptionPlans')
    .where('durationMonths', '==', months).limit(1).get();
  if (snap.empty) throw new HttpsError('failed-precondition', `Koi ${months}-month plan define nahi hai.`);
  return getPlanOrThrow(snap.docs[0].id);
}

async function readCurrentSub() {
  const ref = getDb().collection('subscription').doc('current');
  const snap = await ref.get();
  return { ref, data: snap.exists ? snap.data() : null };
}

async function writeCurrentSub(sub, historyAction) {
  const db = getDb();
  const batch = db.batch();
  batch.set(db.collection('subscription').doc('current'), sub);
  if (historyAction) {
    batch.set(db.collection('subscriptionHistory').doc(), {
      action: historyAction,
      planId: sub.planId, planName: sub.planName, amount: sub.amount,
      startDate: sub.startDate, endDate: sub.endDate,
      remarks: sub.remarks || '', by: sub.updatedBy, at: new Date().toISOString(),
    });
  }
  await batch.commit();
  return sub;
}

/** Verify a presented owner key against a stored hash record (Node crypto). */
function verifyOwnerKeyServer(presented, stored) {
  const candidate = String(presented ?? '').trim().toUpperCase();
  if (!candidate || !stored?.ownerKeyHash || !stored?.ownerKeySalt) return false;
  const storedHash = String(stored.ownerKeyHash);
  if (!/^[0-9a-fA-F]{64}$/.test(storedHash)) return false;
  const iterations = typeof stored.ownerKeyIterations === 'number' && stored.ownerKeyIterations > 0
    ? Math.min(stored.ownerKeyIterations, 500_000) : 100_000;
  let hash;
  try {
    if (stored.ownerKeyAlgo === 'pbkdf2-sha256-100k') {
      hash = pbkdf2Sync(candidate, Buffer.from(String(stored.ownerKeySalt), 'hex'), iterations, 32, 'sha256').toString('hex');
    } else if (stored.ownerKeyAlgo === 'sha256-x100k') {
      let buf = Buffer.from(`fcoy-owner:${stored.ownerKeySalt}:${candidate}`, 'utf8');
      for (let i = 0; i < iterations; i += 1) buf = createHash('sha256').update(buf).digest();
      hash = buf.toString('hex');
    } else {
      // Legacy pre-C2 format: single SHA-256 (algo absent). Still accepted
      // so existing keys keep working; re-hashed to PBKDF2 on success.
      hash = createHash('sha256').update(`fcoy-owner:${stored.ownerKeySalt}:${candidate}`).digest('hex');
    }
  } catch {
    return false;
  }
  try {
    return timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(storedHash, 'hex'));
  } catch {
    return false;
  }
}

export const manageSubscription = onCall(
  { timeoutSeconds: 60, memory: '256MiB' },
  async (request) => {
    const caller = await assertSubscriptionManager(request);
    const data = request.data || {};
    const action = String(data.action || '');
    const now = new Date();
    const nowIso = now.toISOString();
    const db = getDb();

    // ── setOwnerKey: first-run window only (config/firstRun absent) ──
    if (action === 'setOwnerKey') {
      const firstRun = await db.collection('config').doc('firstRun').get();
      if (firstRun.exists) {
        throw new HttpsError('failed-precondition', 'Owner key sirf first-run setup me set hoti hai.');
      }
      const ownerKeyHash = requireNonEmptyString(data.ownerKeyHash, 'ownerKeyHash');
      const ownerKeySalt = requireNonEmptyString(data.ownerKeySalt, 'ownerKeySalt');
      if (!/^[0-9a-fA-F]{64}$/.test(ownerKeyHash)) throw new HttpsError('invalid-argument', 'ownerKeyHash must be 64 hex chars.');
      if (!/^[0-9a-fA-F]{32}$/.test(ownerKeySalt)) throw new HttpsError('invalid-argument', 'ownerKeySalt must be 32 hex chars.');
      if (!SUBSCRIPTION_OWNER_KEY_ALGOS.includes(String(data.ownerKeyAlgo))) {
        throw new HttpsError('invalid-argument', 'ownerKeyAlgo not recognised.');
      }
      const iterations = requireIntInRange(data.ownerKeyIterations, 'ownerKeyIterations', 1, 500_000);
      await db.collection('subscription').doc('ownerKey').set({
        ownerKeyHash, ownerKeySalt,
        ownerKeyAlgo: String(data.ownerKeyAlgo), ownerKeyIterations: iterations,
        updatedAt: nowIso, updatedBy: caller.uid,
      });
      const { data: current } = await readCurrentSub();
      return { subscription: current ?? null };
    }

    // ── initPending: plan-less pending state (first-run wizard) ──
    if (action === 'initPending') {
      const sub = {
        planId: '', planName: '(Pending Activation)', durationMonths: 0, amount: 0,
        startDate: '', endDate: '', paymentMode: '', paymentRef: '',
        remarks: String(data.remarks || 'Pending owner activation - plan owner key se lagega (payment ke baad)'),
        updatedAt: nowIso, updatedBy: caller.uid,
      };
      await writeCurrentSub(sub, null);
      return { subscription: sub, endDate: '' };
    }

    // ── activate ──
    // OWNER-CONFIRMS: direct activate sirf developer kar sakta hai — ya
    // first-run window me setup wizard (config/firstRun abhi bana nahi).
    // Uske baad CC payment submit karta hai (submitPayment) aur owner
    // confirm karta hai (confirmPayment). CC yahan se self-activate nahi
    // kar sakta — claimed paymentRef se activation ka hole band hai.
    if (action === 'activate') {
      if (!caller.isDeveloper && !(await isFirstRunWindow())) {
        throw new HttpsError('permission-denied', 'Sirf owner/developer plan activate kar sakta hai. Payment submit karo — owner confirm karega.');
      }
      const plan = await getPlanOrThrow(data.planId);
      let claim;
      try {
        claim = validatePaymentClaim({
          paymentMode: data.paymentMode, paymentRef: data.paymentRef, remarks: data.remarks,
        });
      } catch (err) { throw asHttpsError(err); }
      const { data: current } = await readCurrentSub();
      const win = computeActivationWindow({
        durationMonths: plan.durationMonths,
        currentEndDate: current?.endDate,
        now, continueFromCurrentEnd: data.continueFromCurrentEnd === true,
      });
      const sub = {
        planId: plan.id, planName: plan.name, durationMonths: plan.durationMonths,
        amount: plan.price, // catalog price — client amount NEVER trusted
        startDate: win.start.toISOString(), endDate: win.end.toISOString(),
        paymentMode: claim.paymentMode, paymentRef: claim.paymentRef,
        remarks: claim.remarks,
        updatedAt: nowIso, updatedBy: caller.uid,
      };
      await writeCurrentSub(sub, win.historyAction);
      return { subscription: sub, endDate: sub.endDate };
    }

    // ── submitPayment: CC payment claim bhejta hai (UTR ke saath) ──
    // Sirf PENDING record banta hai — subscription bilkul nahi badalti.
    // Amount/plan catalog se aate hain; client ka amount kabhi nahi.
    if (action === 'submitPayment') {
      const plan = await getPlanOrThrow(data.planId);
      let claim;
      try {
        claim = validatePaymentClaim({
          paymentMode: data.paymentMode, paymentRef: data.paymentRef, remarks: data.remarks,
        });
      } catch (err) { throw asHttpsError(err); }
      const record = {
        planId: plan.id, planName: plan.name, durationMonths: plan.durationMonths,
        amount: plan.price,
        paymentMode: claim.paymentMode, paymentRef: claim.paymentRef, remarks: claim.remarks,
        status: 'pending',
        continueFromCurrentEnd: data.continueFromCurrentEnd === true,
        submittedBy: caller.uid, submittedAt: nowIso,
      };
      const ref = await db.collection('subscriptionPayments').add(record);
      return { payment: { id: ref.id, ...record } };
    }

    // ── confirmPayment: OWNER payment verify karke activate karta hai ──
    // Developer ONLY. Plan catalog se dobara padha jata hai (claim ka
    // amount/plan trust nahi hota), dates server compute karta hai, aur
    // record 'approved' mark hota hai — dobara confirm nahi ho sakta.
    if (action === 'confirmPayment') {
      const dev = await assertDeveloper(request);
      const paymentId = requireNonEmptyString(data.paymentId, 'paymentId');
      const payRef = db.collection('subscriptionPayments').doc(paymentId);
      const paySnap = await payRef.get();
      const payment = paySnap.exists ? paySnap.data() : null;
      try { assertPaymentApprovable(payment, paymentId); } catch (err) { throw asHttpsError(err); }
      const plan = await getPlanOrThrow(payment.planId);
      const { data: current } = await readCurrentSub();
      const win = computeActivationWindow({
        durationMonths: plan.durationMonths,
        currentEndDate: current?.endDate,
        now, continueFromCurrentEnd: payment.continueFromCurrentEnd === true,
      });
      const sub = {
        planId: plan.id, planName: plan.name, durationMonths: plan.durationMonths,
        amount: plan.price,
        startDate: win.start.toISOString(), endDate: win.end.toISOString(),
        paymentMode: payment.paymentMode, paymentRef: payment.paymentRef,
        remarks: `Owner-confirmed payment ${payment.paymentRef}${payment.remarks ? ` — ${payment.remarks}` : ''}`,
        updatedAt: nowIso, updatedBy: `OWNER-CONFIRM (${dev.uid})`,
      };
      await writeCurrentSub(sub, win.historyAction);
      const approved = {
        ...payment, status: 'approved',
        confirmedBy: dev.uid, confirmedAt: nowIso, activatedEndDate: sub.endDate,
      };
      await payRef.update({
        status: 'approved', confirmedBy: dev.uid, confirmedAt: nowIso, activatedEndDate: sub.endDate,
      });
      return { subscription: sub, endDate: sub.endDate, payment: { id: paymentId, ...approved } };
    }

    // ── rejectPayment: OWNER claim reject karta hai (reason ke saath) ──
    // Developer ONLY. Subscription nahi badalti — record hi 'rejected' hota hai.
    if (action === 'rejectPayment') {
      const dev = await assertDeveloper(request);
      const paymentId = requireNonEmptyString(data.paymentId, 'paymentId');
      const reason = requireNonEmptyString(data.reason, 'reason').slice(0, 200);
      const payRef = db.collection('subscriptionPayments').doc(paymentId);
      const paySnap = await payRef.get();
      const payment = paySnap.exists ? paySnap.data() : null;
      try { assertPaymentApprovable(payment, paymentId); } catch (err) { throw asHttpsError(err); }
      await payRef.update({
        status: 'rejected', rejectedBy: dev.uid, rejectedAt: nowIso, rejectReason: reason,
      });
      return { payment: { id: paymentId, ...payment, status: 'rejected', rejectedBy: dev.uid, rejectedAt: nowIso, rejectReason: reason } };
    }

    // ── extend ──
    // OWNER-CONFIRMS: bina payment ke extend sirf developer kar sakta hai
    // (CC yahan se free me mahine nahi jod sakta).
    if (action === 'extend') {
      if (!caller.isDeveloper) {
        throw new HttpsError('permission-denied', 'Extend sirf owner/developer kar sakta hai. Payment submit karo — owner confirm karega.');
      }
      const months = requireIntInRange(data.months, 'months', 1, 12);
      const { data: current } = await readCurrentSub();
      if (!current?.planId || !current?.endDate) {
        throw new HttpsError('failed-precondition', 'Pehle koi plan activate karo.');
      }
      const end = addMonthsServer(new Date(current.endDate), months);
      const sub = {
        ...current, endDate: end.toISOString(),
        remarks: String(data.remarks || current.remarks || ''),
        updatedAt: nowIso, updatedBy: caller.uid,
      };
      delete sub.ownerKeyHash; delete sub.ownerKeySalt; delete sub.ownerKey; // legacy fields never carried forward
      await writeCurrentSub(sub, 'EXTENDED');
      return { subscription: sub, endDate: sub.endDate };
    }

    // ── cancel ──
    if (action === 'cancel') {
      const { data: current } = await readCurrentSub();
      if (!current?.planId) throw new HttpsError('failed-precondition', 'Koi active subscription nahi hai.');
      const sub = {
        ...current, endDate: nowIso,
        remarks: String(data.remarks || 'Cancelled'),
        updatedAt: nowIso, updatedBy: caller.uid,
      };
      delete sub.ownerKeyHash; delete sub.ownerKeySalt; delete sub.ownerKey;
      await writeCurrentSub(sub, 'CANCELLED');
      return { subscription: sub, endDate: sub.endDate };
    }

    // ── syncFromMaster: master → company bridge push ──
    if (action === 'syncFromMaster') {
      const plan = await getPlanOrThrow(data.planId);
      const startRaw = requireNonEmptyString(data.startDate, 'startDate');
      const start = new Date(startRaw);
      if (Number.isNaN(start.getTime())) throw new HttpsError('invalid-argument', 'startDate must be an ISO date.');
      const paymentMode = requireNonEmptyString(data.paymentMode, 'paymentMode');
      const paymentRef = requireNonEmptyString(data.paymentRef, 'paymentRef');
      const end = addMonthsServer(start, plan.durationMonths); // recomputed — master endDate never trusted
      const { data: current } = await readCurrentSub();
      const sub = {
        planId: plan.id, planName: plan.name, durationMonths: plan.durationMonths,
        amount: plan.price,
        startDate: start.toISOString(), endDate: end.toISOString(),
        paymentMode, paymentRef, remarks: String(data.remarks || ''),
        updatedAt: nowIso, updatedBy: `MASTER-SYNC (${caller.uid})`,
      };
      await writeCurrentSub(sub, current?.planId ? 'RENEWED' : 'ACTIVATED');
      return { subscription: sub, endDate: sub.endDate };
    }

    // ── renewWithOwnerKey ──
    if (action === 'renewWithOwnerKey') {
      const ownerKey = requireNonEmptyString(data.ownerKey, 'ownerKey');
      const months = requireIntInRange(data.months, 'months', 1, 12);
      if (![1, 3, 12].includes(months)) throw new HttpsError('invalid-argument', 'months must be 1, 3 or 12.');
      const paymentMode = requireNonEmptyString(data.paymentMode, 'paymentMode');
      const paymentRef = requireNonEmptyString(data.paymentRef, 'paymentRef');
      // Read the hash from the dedicated doc; fall back to the legacy
      // location on subscription/current for pre-C2 deployments.
      let stored = null;
      let legacyLocation = false;
      const keySnap = await db.collection('subscription').doc('ownerKey').get();
      if (keySnap.exists) {
        stored = keySnap.data();
      } else {
        const { data: current } = await readCurrentSub();
        if (current?.ownerKeyHash && current?.ownerKeySalt) {
          stored = {
            ownerKeyHash: current.ownerKeyHash, ownerKeySalt: current.ownerKeySalt,
            ownerKeyAlgo: current.ownerKeyAlgo, ownerKeyIterations: current.ownerKeyIterations,
          };
          legacyLocation = true;
        }
      }
      if (!stored || !verifyOwnerKeyServer(ownerKey, stored)) {
        throw new HttpsError('permission-denied', 'Owner key GALAT hai.');
      }
      const plan = await getPlanByMonthsOrThrow(months);
      const { ref: currentRef, data: current } = await readCurrentSub();
      const expired = !current?.endDate || new Date(current.endDate) < now;
      const base = expired ? now : new Date(current.endDate);
      const start = expired ? now : (current.startDate ? new Date(current.startDate) : now);
      const end = addMonthsServer(base, plan.durationMonths);
      const firstActivation = !current?.planId;
      const sub = {
        ...(current && typeof current === 'object' ? current : {}),
        planId: plan.id, planName: plan.name, durationMonths: plan.durationMonths,
        amount: plan.price,
        startDate: start.toISOString(), endDate: end.toISOString(),
        paymentMode, paymentRef,
        remarks: firstActivation
          ? `Owner FIRST activation: ${paymentRef}`
          : `Owner renewal (+${months}m): ${paymentRef}`,
        updatedAt: nowIso, updatedBy: 'OWNER-RENEW',
      };
      delete sub.ownerKeyHash; delete sub.ownerKeySalt; delete sub.ownerKey;
      delete sub.ownerKeyAlgo; delete sub.ownerKeyIterations;
      await writeCurrentSub(sub, firstActivation ? 'ACTIVATED' : 'RENEWED');
      // Migrate the hash into the dedicated doc (PBKDF2) when it lived in
      // the legacy location or used the legacy single-SHA-256 format, and
      // strip any hash fields off subscription/current for good.
      if (legacyLocation || !stored.ownerKeyAlgo) {
        const freshHash = pbkdf2Sync(ownerKey.trim().toUpperCase(),
          Buffer.from(String(stored.ownerKeySalt), 'hex'), 100_000, 32, 'sha256').toString('hex');
        await db.collection('subscription').doc('ownerKey').set({
          ownerKeyHash: freshHash, ownerKeySalt: stored.ownerKeySalt,
          ownerKeyAlgo: 'pbkdf2-sha256-100k', ownerKeyIterations: 100_000,
          updatedAt: nowIso, updatedBy: 'OWNER-RENEW',
        });
      }
      if (legacyLocation) {
        await currentRef.set({
          ownerKeyHash: FieldValue.delete(), ownerKeySalt: FieldValue.delete(),
          ownerKey: FieldValue.delete(), ownerKeyAlgo: FieldValue.delete(),
          ownerKeyIterations: FieldValue.delete(),
        }, { merge: true });
      }
      return { subscription: sub, endDate: sub.endDate };
    }

    throw new HttpsError('invalid-argument', `Unknown subscription action "${action}".`);
  },
);

// ───────────────────────────────────────────────────────────────────────
// H1 — FIRST-RUN GUARD (best-effort, NOT a guarantee)
// Fires when a users/{uid} doc is created. Only during the first-run
// window (config/firstRun absent) AND only when another Company Commander
// profile already exists: the new CC doc + its Auth account are deleted.
// Why best-effort:
//   • Firestore rules cannot count users, so this trigger is the only
//     server-side check — but triggers run AFTER the write, and two
//     simultaneous wizards can race past each other.
//   • It keys off role == 'Company Commander' exactly; alias roles
//     ('cc', 'commander') are not caught here (rules normalize them, the
//     trigger does not).
//   • If an attacker claimed CC FIRST, the guard deletes the LEGITIMATE
//     wizard's later CC (it cannot tell which is legit) — the owner must
//     then delete the attacker's account from the Firebase console.
//   • After setup completes (config/firstRun exists) the guard does
//     nothing: a CC creating another CC via User Management is legitimate.
// ───────────────────────────────────────────────────────────────────────
export const onUserCreatedGuard = onDocumentCreated(
  'users/{uid}',
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const data = snap.data();
    if (!data || String(data.role || '').trim() !== 'Company Commander') return;
    const db = getDb();
    const firstRun = await db.collection('config').doc('firstRun').get();
    if (firstRun.exists) return; // setup complete — CC-created CCs are fine
    const others = await db.collection('users')
      .where('role', '==', 'Company Commander').limit(2).get();
    const otherCC = others.docs.find((d) => d.id !== event.params.uid);
    if (!otherCC) return; // first CC — legitimate wizard run
    logger.warn('First-run guard: second CC blocked during setup window', {
      blockedUid: event.params.uid, existingUid: otherCC.id,
    });
    try { await db.collection('users').doc(event.params.uid).delete(); } catch (err) {
      logger.error('First-run guard: profile delete failed', { err: String(err) });
    }
    try { await getAdminAuth().deleteUser(event.params.uid); } catch (err) {
      logger.error('First-run guard: auth delete failed', { err: String(err) });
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

      const input = normalizeStaffInput(request.data || {});
      const result = await provisionStaff(getAdminAuth(), getDb(), { uid: caller.uid }, input);
      // Only non-sensitive identity fields are returned — never password,
      // tokens, customerId or internal flags.
      return { uid: result.uid, email: result.email, role: result.role, traineeLinked: result.traineeLinked === true };
    } catch (err) {
      if (err instanceof HttpsError) throw err;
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
