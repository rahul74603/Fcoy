// 👑 PENDING PAYMENTS PANEL — OWNER approve / reject karta hai
//
// Owner-confirms flow (2026-11-29): CC ki 'pending' payment claims yahan
// dikhti hain. Owner bank/UPI app me UTR check kare, phir Approve ya
// Reject kare:
//   • Approve → server plan catalog se activate/renew karta hai aur
//     payment 'approved' mark karta hai (dobara approve nahi ho sakta).
//   • Reject → wajah likhni hoti hai; subscription nahi badalti.
// Sirf SubscriptionScreen (developer-only) me use hota hai.
import React, { useState, useEffect, useCallback } from 'react';
import { Hourglass, Loader2, CheckCircle2, AlertTriangle, RefreshCw, X, ShieldCheck } from 'lucide-react';
import { fetchPayments, confirmPayment, rejectPayment } from '../api/subscription.api';
import { formatINR, formatDate, type SubscriptionPayment } from '../types/subscription.types';

interface Props {
  /** Approve/reject ke baad parent data reload kare (status card + history) */
  onChanged?: () => void;
}

const PendingPaymentsPanel: React.FC<Props> = ({ onChanged }) => {
  const [pending, setPending] = useState<SubscriptionPayment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [okMsg, setOkMsg] = useState('');
  const [rejectFor, setRejectFor] = useState<SubscriptionPayment | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      setPending(await fetchPayments('pending', 50));
    } catch (e: unknown) {
      setErr((e as Error).message ?? 'Payments load nahi hue');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleApprove = async (p: SubscriptionPayment) => {
    setErr(''); setOkMsg('');
    setBusyId(p.id);
    try {
      const res = await confirmPayment(p.id);
      setOkMsg(`✓ ${p.planName} activate ho gaya! Valid till ${res.endDate ? formatDate(res.endDate) : '—'} (UTR ${p.paymentRef})`);
      await load();
      onChanged?.();
    } catch (e: unknown) {
      setErr((e as Error).message ?? 'Approve fail ho gaya');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async () => {
    if (!rejectFor) return;
    if (!rejectReason.trim()) { setErr('Reject karne ki wajah likhna zaroori hai.'); return; }
    setErr(''); setOkMsg('');
    setBusyId(rejectFor.id);
    try {
      await rejectPayment(rejectFor.id, rejectReason.trim());
      setOkMsg(`Payment reject kar diya (UTR ${rejectFor.paymentRef}).`);
      setRejectFor(null); setRejectReason('');
      await load();
      onChanged?.();
    } catch (e: unknown) {
      setErr((e as Error).message ?? 'Reject fail ho gaya');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-blue-50 border border-blue-200 rounded p-3 flex items-start gap-2">
        <ShieldCheck size={13} className="text-blue-700 flex-shrink-0 mt-0.5" />
        <p className="text-[10px] text-blue-700 font-semibold leading-relaxed">
          Approve karne se pehle UTR apne bank / UPI app me check karo — approve hote hi
          subscription turant activate ho jati hai. Ek payment sirf ek baar approve ho sakti hai.
        </p>
      </div>

      {okMsg && (
        <div className="bg-green-50 border border-green-300 text-green-800 px-4 py-2.5 rounded text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 size={14} /> {okMsg}
          <button onClick={() => setOkMsg('')} className="ml-auto"><X size={13} /></button>
        </div>
      )}
      {err && (
        <div className="bg-red-50 border border-red-300 text-red-700 px-4 py-2.5 rounded text-xs font-semibold flex items-center gap-2">
          <AlertTriangle size={14} /> {err}
          <button onClick={() => setErr('')} className="ml-auto"><X size={13} /></button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
        <div className="bg-slate-50 px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Hourglass size={14} className="text-military-700" />
            <h3 className="text-xs font-black text-slate-800 uppercase">Pending Payments</h3>
            <span className="text-[9px] font-bold text-slate-500 bg-white px-2 py-0.5 rounded-full border">
              {pending.length} pending
            </span>
          </div>
          <button
            onClick={load}
            className="text-[10px] font-bold text-military-700 flex items-center gap-1 hover:text-military-900"
          >
            <RefreshCw size={11} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>

        {loading ? (
          <div className="p-8 text-center">
            <Loader2 size={24} className="animate-spin text-military-700 mx-auto mb-2" />
            <p className="text-xs text-slate-500">Payments load ho rahe hain...</p>
          </div>
        ) : pending.length === 0 ? (
          <div className="p-8 text-center text-slate-400">
            <Hourglass size={32} className="mx-auto mb-2 text-slate-200" />
            <p className="text-xs font-bold">Koi pending payment nahi — sab clear hai ✓</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {pending.map(p => (
              <div key={p.id} className="p-4 flex flex-col md:flex-row md:items-center gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-black text-slate-800">{p.planName}</span>
                    <span className="text-sm font-black text-military-900">{formatINR(p.amount)}</span>
                    <span className="text-[9px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                      ⏳ PENDING
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-600 font-semibold mt-1">
                    {p.paymentMode} · UTR <span className="font-black text-slate-800">{p.paymentRef}</span>
                    {' · '}{new Date(p.submittedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </p>
                  {p.remarks && (
                    <p className="text-[11px] text-slate-500 mt-0.5">“{p.remarks}”</p>
                  )}
                  <p className="text-[10px] text-slate-400 font-semibold mt-0.5">
                    {p.continueFromCurrentEnd ? 'Renew — bache hue din add honge' : 'Fresh activation'} · {p.durationMonths} mahine
                  </p>
                </div>
                <div className="flex gap-2 flex-shrink-0">
                  <button
                    onClick={() => handleApprove(p)}
                    disabled={busyId === p.id}
                    className="bg-green-700 text-white px-4 py-2 text-[11px] font-black uppercase hover:bg-green-800 rounded disabled:opacity-50 flex items-center gap-1.5"
                  >
                    {busyId === p.id
                      ? <Loader2 size={12} className="animate-spin" />
                      : <CheckCircle2 size={12} />}
                    Approve
                  </button>
                  <button
                    onClick={() => { setRejectFor(p); setRejectReason(''); setErr(''); }}
                    disabled={busyId === p.id}
                    className="bg-red-50 border border-red-300 text-red-700 px-4 py-2 text-[11px] font-black uppercase hover:bg-red-100 rounded disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {rejectFor && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
            <div className="bg-red-700 px-4 py-3 flex items-center justify-between">
              <h3 className="text-xs font-black text-white uppercase">Reject Payment — {rejectFor.planName}</h3>
              <button onClick={() => setRejectFor(null)} className="text-red-200 hover:text-white">
                <X size={16} />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600 font-semibold">
                UTR <strong className="text-slate-800">{rejectFor.paymentRef}</strong> ({formatINR(rejectFor.amount)}) reject
                ho jayega. CC ko wajah dikhegi — saaf likho (jaise: "UTR bank me nahi mila").
              </p>
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Reject ki wajah *</label>
                <input
                  type="text"
                  value={rejectReason}
                  onChange={e => setRejectReason(e.target.value)}
                  placeholder="jaise: UTR bank me nahi mila"
                  className="w-full border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:border-red-500 bg-white rounded"
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={handleReject}
                  disabled={busyId === rejectFor.id}
                  className="flex-1 bg-red-700 text-white py-2.5 text-xs font-black uppercase hover:bg-red-800 disabled:opacity-50 rounded flex items-center justify-center gap-2"
                >
                  {busyId === rejectFor.id ? <Loader2 size={13} className="animate-spin" /> : 'Reject Karo'}
                </button>
                <button
                  onClick={() => setRejectFor(null)}
                  className="px-4 py-2.5 text-xs font-black text-slate-600 border border-slate-300 rounded hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PendingPaymentsPanel;
