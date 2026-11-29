// Minimal toast system (H11). No external dependency.
// ToastProvider must wrap the app (wired in main.tsx). useToast() gives
// success/error/info toasts; ConfirmDialog is the inline replacement for
// window.confirm() on destructive actions in owned screens.
import React, { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

export type ToastKind = 'success' | 'error' | 'info';
export interface ToastItem { id: number; kind: ToastKind; message: string; }

interface ToastApi {
  toast: (kind: ToastKind, message: string) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export const useToast = (): ToastApi => {
  const ctx = useContext(ToastContext);
  // Screens rendered outside the provider (tests / orphan renders) still
  // get a no-op API instead of crashing.
  if (!ctx) {
    return {
      toast: () => undefined,
      success: () => undefined,
      error: () => undefined,
      info: () => undefined,
    };
  }
  return ctx;
};

const TONE: Record<ToastKind, string> = {
  success: 'bg-green-700 border-green-800',
  error: 'bg-red-700 border-red-800',
  info: 'bg-slate-800 border-slate-900',
};

export const ToastProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const idRef = useRef(0);

  const toast = useCallback((kind: ToastKind, message: string) => {
    const id = ++idRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4500);
  }, []);

  const api: ToastApi = {
    toast,
    success: (m) => toast('success', m),
    error: (m) => toast('error', m),
    info: (m) => toast('info', m),
  };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div aria-live="polite" className="fixed bottom-4 right-4 z-[100] flex w-[min(92vw,360px)] flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} role="status" className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm font-semibold text-white shadow-lg ${TONE[t.kind]}`}>
            <span>{t.message}</span>
            <button type="button" aria-label="Dismiss notification" onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))} className="shrink-0 font-black leading-none">×</button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};

/** Inline confirm dialog — use instead of window.confirm() for deletes. */
export const ConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ open, title, message, confirmLabel = 'Delete', onConfirm, onCancel }) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-2xl">
        <h2 className="text-base font-black text-slate-900">{title}</h2>
        <p className="mt-2 text-sm text-slate-600">{message}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={onConfirm} autoFocus className="rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white hover:bg-red-700">{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
};
