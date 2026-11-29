// 💳 SUBMIT PAYMENT PANEL — CC apni payment ka proof bhejta hai
//
// Owner-confirms flow (2026-11-29): CC UPI/bank transfer se BAHAR payment
// karta hai, phir yahan plan + payment mode + UTR (txn id) submit karta
// hai. Server sirf 'pending' record banata hai — subscription tab bhi
// nahi badalti jab tak owner confirm na kare. Approve hote hi app unlock
// ho jati hai; reject par owner ki wajah yahin dikhti hai.
//
// Lock screen (SubscriptionGate) pe dikhta hai — CC ka renewal ka rasta.
import React, { useState, useEffect, useCallback } from 'react';
import { BadgeIndianRupee, Loader2, CheckCircle2, AlertTriangle, Send, Clock3 } from 'lucide-react';
import { fetchPlans, submitPayment, fetchPayments } from '../api/subscription.api';
import { PAYMENT_MODES, formatINR, type SubscriptionPlan, type SubscriptionPayment } from '../types/subscription.types';

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800 border-amber-300',
  approved: 'bg-green-100 text-green-800 border-green-300',
  rejected: 'bg-red-100 text-red-800 border-red-300',
};
const STATUS_LABEL: Record<string, string> = {
  pending: '⏳ OWNER REVIEW ME',
  approved: '✓ APPROVED',
  rejected: '✕ REJECTED',
};

const SubmitPaymentPanel: React.FC = () => {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [planId, setPlanId] = useState('');
  const [payMode, setPayMode] = useState(PAYMENT_MODES[1] ?? 'UPI');
  const [payRef, setPayRef] = useState('');
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [okMsg, setOkMsg] = useState('');
  const [mine, setMine] = useState<SubscriptionPayment[]>([]);

  const loadMine = useCallback(async () => {
    try {
      const all = await fetchPayments(undefined, 10);
      setMine(all.slice(0, 5));
    } catch { /* silent — list optional hai */ }
  }, []);

  useEffect(() => {
    let live = true;
    fetchPlans()
      .then(ps => {
        if (!live) return;
        setPlans(ps);
        const monthly = ps.find(p => p.durationMonths === 1) ?? ps[0];
        if (monthly) setPlanId(monthly.id);
      })
      .catch(() => { /* silent */ });
    loadMine();
    return () => { live = false; };
  }, [loadMine]);

  const selected = plans.find(p => p.id === planId);

  const handleSubmit = async () => {
    setErr(''); setOkMsg('');
    if (!selected) { setErr('Plan choose karo.'); return; }
    if (payRef.trim().length < 4) { setErr('UTR / txn id likhna zaroori hai (kam se kam 4 characters).'); return; }
    setBusy(true);
    try {
      await submitPayment(selected, {
        paymentMode: payMode,
        paymentRef: payRef.trim(),
        remarks: remarks.trim(),
        continueFromCurrentEnd: true,
      });
      setOkMsg(`✓ Payment submit ho gaya! Owner verify karke approve karega — approve hote hi app unlock ho jayega. UTR: ${payRef.trim()}`);
      setPayRef(''); setRemarks('');
      await loadMine();
    } catch (e: unknown) {
      setErr((e as Error).message ?? 'Submit nahi ho paya');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-slate-800 border border-slate-600 rounded-lg p-4 space-y-3 text-left">
      <div className="flex items-center gap-2">
        <BadgeIndianRupee size={15} className="text-green-400" />
        <h4 className="text-[11px] font-black uppercase text-green-300 tracking-wider">Payment Submit Karo (UTR ke saath)</h4>
      </div>

      <p className="text-[10px] text-slate-400 font-semibold leading-relaxed">
        Pehle UPI / bank transfer se payment karo, phir uska UTR yahan submit karo.
        Owner payment verify karke approve karega — approve hote hi subscription activate ho jayegi.
      </p>

      {okMsg && (
        <div className="bg-green-900/60 border border-green-600 text-green-200 text-xs font-bold px-3 py-2 rounded flex items-start gap-2">
          <CheckCircle2 size={13} className="flex-shrink-0 mt-0.5" /> {okMsg}
        </div>
      )}
      {err && (
        <div className="bg-red-900/60 border border-red-600 text-red-200 text-xs font-bold px-3 py-2 rounded flex items-start gap-2">
          <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" /> {err}
        </div>
      )}

      <div className="space-y-2">
        <div>
          <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">Plan</label>
          <select
            value={planId}
            onChange={e => setPlanId(e.target.value)}
            className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-2 text-xs font-bold text-slate-200 focus:outline-none focus:border-green-500"
          >
            {plans.map(p => (
              <option key={p.id} value={p.id}>{p.name} — {formatINR(p.price)} / {p.durationMonths} mahine</option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">Payment Mode</label>
            <select
              value={payMode}
              onChange={e => setPayMode(e.target.value)}
              className="w-full bg-slate-900 border border-slate-600 rounded px-2 py-2 text-xs font-bold text-slate-200 focus:outline-none focus:border-green-500"
            >
              {PAYMENT_MODES.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">UTR / Txn ID *</label>
            <input
              value={payRef}
              onChange={e => setPayRef(e.target.value)}
              placeholder="jaise: 456789XXXXXX"
              className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-xs font-semibold text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-green-500"
            />
          </div>
        </div>
        <div>
          <label className="text-[9px] font-bold text-slate-400 uppercase block mb-1">Remarks (optional)</label>
          <input
            value={remarks}
            onChange={e => setRemarks(e.target.value)}
            placeholder="jaise: UPI se bheja, screenshot WhatsApp pe bheja"
            className="w-full bg-slate-900 border border-slate-600 rounded px-3 py-2 text-xs font-semibold text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-green-500"
          />
        </div>
      </div>

      <button
        onClick={handleSubmit}
        disabled={busy}
        className="w-full bg-green-600 hover:bg-green-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-black uppercase py-2.5 rounded transition-colors flex items-center justify-center gap-2"
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
        {busy ? 'Submitting...' : `Payment Submit Karo${selected ? ` · ${formatINR(selected.price)}` : ''}`}
      </button>

      {mine.length > 0 && (
        <div className="pt-1 border-t border-slate-700">
          <p className="text-[9px] font-black text-slate-400 uppercase flex items-center gap-1 py-1.5">
            <Clock3 size={11} /> Meri recent submissions
          </p>
          <div className="space-y-1.5">
            {mine.map(p => (
              <div key={p.id} className="bg-slate-900/70 border border-slate-700 rounded px-2.5 py-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-200">{p.planName} · {formatINR(p.amount)}</span>
                  <span className={`text-[8px] font-black px-1.5 py-0.5 rounded-full border ${STATUS_STYLE[p.status]}`}>
                    {STATUS_LABEL[p.status]}
                  </span>
                </div>
                <p className="text-slate-400 font-semibold mt-0.5">
                  {p.paymentMode} · {p.paymentRef} · {new Date(p.submittedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                </p>
                {p.status === 'rejected' && p.rejectReason && (
                  <p className="text-red-400 font-bold mt-0.5">Wajah: {p.rejectReason}</p>
                )}
                {p.status === 'approved' && p.activatedEndDate && (
                  <p className="text-green-400 font-bold mt-0.5">
                    Valid till {new Date(p.activatedEndDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default SubmitPaymentPanel;
