// ═══════════════════════════════════════════════════════════════════════
// AI BACKEND CLIENT (callable functions)
// ───────────────────────────────────────────────────────────────────────
// In PRODUCTION the browser calls Firebase Callable Functions that hold
// the cloud-AI secrets server-side. The browser never sends or receives a
// Groq/Gemini/Pinecone key. Authorization (signed-in + Company Commander +
// active account) is enforced inside the function.
//
// `backendReady()` is false when the functions emulator / deployed functions
// are not reachable; callers then fall back to the local ERP engine. Browser
// bundled keys (VITE_*) are used ONLY as an explicit, dev-only opt-in and are
// never required in production.
// ═══════════════════════════════════════════════════════════════════════

import {
  getFunctions, httpsCallable, connectFunctionsEmulator, type Functions,
} from 'firebase/functions';
import { app } from '../../../config/firebase';
import { AI_CONFIG } from '../config/ai.config';

let functionsInstance: Functions | null = null;
function functions(): Functions | null {
  if (functionsInstance) return functionsInstance;
  try {
    // Region must match the deployed function region (default us-central1).
    const region = (import.meta.env.VITE_FUNCTIONS_REGION as string | undefined) || 'us-central1';
    functionsInstance = getFunctions(app, region);
    // Local emulator wiring (dev only): set VITE_USE_FUNCTIONS_EMULATOR=true.
    if (import.meta.env.VITE_USE_FUNCTIONS_EMULATOR === 'true') {
      connectFunctionsEmulator(functionsInstance, 'localhost', 5001);
    }
    return functionsInstance;
  } catch {
    return null;
  }
}

export interface BackendAvailability {
  available: boolean;
  reason?: string;
}

/**
 * Whether the server proxy should be used. This is the PRIMARY path in
 * production; it does not depend on any browser secret.
 */
export function shouldUseBackend(): boolean {
  // An explicit proxy URL or callable functions support.
  return functions() !== null;
}

export async function callGroq(payload: {
  messages: Array<{ role: string; content: string; tool_calls?: any; tool_call_id?: string; name?: string }>;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: unknown;
  tools?: unknown;
  toolChoice?: unknown;
  model?: string;
}): Promise<{ content: string; message: { role: string; content: string; tool_calls?: any[] }; finishReason: string | null; model: string }> {
  const fn = httpsCallable<typeof payload, any>(functions()!, 'aiGroq');
  const res = await fn(payload);
  // Server returns { message, finishReason, model, content } (content kept for
  // back-compat). Normalize so callers can run the tool loop.
  const message = res.data?.message ?? { role: 'assistant', content: res.data?.content ?? '' };
  return {
    content: res.data?.content ?? message.content ?? '',
    message,
    finishReason: res.data?.finishReason ?? null,
    model: res.data?.model ?? '',
  };
}

export async function callGemini(payload: {
  contents: unknown;
  generationConfig?: unknown;
  systemInstruction?: unknown;
  /**
   * Gemini functionDeclarations shape: [{ functionDeclarations: [...] }].
   * The server (functions/index.js aiGemini) forwards `tools` verbatim to
   * Gemini — the client MUST send the Gemini shape, not OpenAI's.
   */
  tools?: unknown;
}): Promise<Record<string, unknown>> {
  const fn = httpsCallable<typeof payload, Record<string, unknown>>(
    functions()!, 'aiGemini',
  );
  const res = await fn(payload);
  return res.data as Record<string, unknown>;
}

export async function callPineconeQuery(payload: {
  vector: number[];
  topK?: number;
}): Promise<{ matches: Array<{ id: string; score: number; metadata: Record<string, unknown> }> }> {
  const fn = httpsCallable<typeof payload, { matches: any[] }>(
    functions()!, 'aiPineconeQuery',
  );
  const res = await fn(payload);
  return { matches: res.data?.matches ?? [] };
}

export async function callPineconeUpsert(payload: {
  vectors: Array<{ id: string; values: number[]; metadata: Record<string, unknown> }>;
}): Promise<{ upserted: number }> {
  const fn = httpsCallable<typeof payload, { upserted: number }>(
    functions()!, 'aiPineconeUpsert',
  );
  const res = await fn(payload);
  return { upserted: res.data?.upserted ?? 0 };
}

/** True only when a non-production dev build explicitly opts into browser keys. */
export function browserKeysAllowed(): boolean {
  // Production builds never use bundled secrets. Local dev may opt in.
  return import.meta.env.DEV === true
    && import.meta.env.VITE_AI_ALLOW_BROWSER_KEYS === 'true';
}

/**
 * Lightweight cloud-AI availability probe (C8): one minimal aiGroq call
 * (1 output token) through the existing callable path, with a short
 * timeout. The callable itself enforces auth + CC-only role server-side,
 * so the outcome is per-user and honest:
 *   • success → cloud AI is really reachable for this user.
 *   • permission-denied / unauthenticated → the backend is up but this
 *     user may not use cloud AI (only the Company Commander can).
 *   • failed-precondition → functions deployed but no AI key configured.
 *   • anything else / timeout → functions unreachable or down.
 * Callers cache the result (see ai.config probeCloudAI) — never probe
 * on every message.
 */
export async function probeBackendAI(timeoutMs = 5000): Promise<{ available: boolean; reason: string }> {
  try {
    const r = await Promise.race([
      callGroq({ messages: [{ role: 'user', content: 'ping' }], temperature: 0, maxTokens: 1 }),
      new Promise<never>((_res, rej) => setTimeout(() => rej(new Error('probe-timeout')), timeoutMs)),
    ]);
    void r;
    return { available: true, reason: 'backend-ok' };
  } catch (e: any) {
    const code = String(e?.code ?? '');
    const msg = String(e?.message ?? e ?? '');
    if (/probe-timeout|deadline-exceeded|unavailable|network|fetch|failed to fetch/i.test(code + msg)) {
      return { available: false, reason: 'backend-unreachable' };
    }
    if (/permission-denied|unauthenticated/i.test(code + msg)) {
      return { available: false, reason: 'not-authorized' };
    }
    if (/failed-precondition|not configured/i.test(code + msg)) {
      // Groq not configured — Gemini alone may still be the live path.
      // One minimal Gemini probe before declaring cloud AI unavailable.
      try {
        await Promise.race([
          callGemini({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { temperature: 0, maxOutputTokens: 1 } }),
          new Promise<never>((_res, rej) => setTimeout(() => rej(new Error('probe-timeout')), timeoutMs)),
        ]);
        return { available: true, reason: 'backend-ok-gemini-only' };
      } catch {
        return { available: false, reason: 'not-configured' };
      }
    }
    return { available: false, reason: 'backend-error' };
  }
}

export { AI_CONFIG };
