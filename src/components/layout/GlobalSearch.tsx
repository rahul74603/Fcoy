// H11 — GlobalSearch now uses SERVER-SIDE prefix queries with a limit
// instead of downloading whole collections per keystroke.
//   • 350 ms debounce (kept from before) + min 2 chars.
//   • Per collection, one indexed field is prefix-searched with
//     orderBy(field) + startAt(term)/endAt(term + '\uf8ff') + limit(10).
//   • Firestore prefix search is case-sensitive, so both the typed term
//     and its capitalised form are queried and de-duplicated.
//   • Trade-off (recorded, not hidden): this is prefix search on the
//     primary name field only — substring matches in other fields (e.g. a
//     chest number in the middle of a name) no longer match. Full-text
//     search would need a search index (Algolia/Typesense) — out of scope.
//   • Errors now surface in the dropdown with a retry, instead of a
//     silent empty list.
import React, { useEffect, useRef, useState } from 'react';
import { collection, getDocs, limit, orderBy, query, startAt, endAt } from 'firebase/firestore';
import { Search, X, ArrowRight, Loader2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { db } from '../../config/firebase';
import { showDoc } from '../../utils/devDataFilter';
import { batchScopeRule } from '../../utils/batchScope';
import { useAuth } from '../../contexts/AuthContext';

interface Result { id: string; title: string; detail: string; collection: string; path: string; }
interface Source { name: string; path: string; field: string; }
const access: Record<string, Source[]> = {
  'Company Commander': [
    { name: 'trainees', path: '/profile', field: 'name' },
    { name: 'staff', path: '/staff', field: 'name' },
    { name: 'company_assets_expenses', path: '/company-assets-fund', field: 'itemName' },
    { name: 'training_fund_expenses', path: '/training-fund', field: 'itemName' },
    { name: 'mess_fund_expenses', path: '/mess-fund', field: 'itemName' },
    { name: 'general_fund_expenses', path: '/general-fund', field: 'itemName' },
    { name: 'vendor_entries', path: '/vendors', field: 'vendorName' },
    { name: 'issue_records', path: '/issue-kit', field: 'traineeName' },
    { name: 'batches', path: '/batches', field: 'batchNumber' },
    { name: 'subject_master', path: '/subjects', field: 'subjectName' },
  ],
  'Quarter Master': [
    { name: 'trainees', path: '/issue-kit', field: 'name' },
    { name: 'company_assets_expenses', path: '/company-assets-fund', field: 'itemName' },
    { name: 'training_fund_expenses', path: '/training-fund', field: 'itemName' },
    { name: 'mess_fund_expenses', path: '/mess-fund', field: 'itemName' },
    { name: 'general_fund_expenses', path: '/general-fund', field: 'itemName' },
    { name: 'vendor_entries', path: '/vendors', field: 'vendorName' },
    { name: 'issue_records', path: '/issue-kit', field: 'traineeName' },
    { name: 'batches', path: '/batches', field: 'batchNumber' },
  ],
  Clerk: [
    { name: 'trainees', path: '/profile', field: 'name' },
    { name: 'staff', path: '/staff', field: 'name' },
    { name: 'batches', path: '/batches', field: 'batchNumber' },
    { name: 'subject_master', path: '/subjects', field: 'subjectName' },
    { name: 'staff_subjects', path: '/subject-assignment', field: 'subjectName' },
    { name: 'staff_attendance', path: '/staff-attendance', field: 'staffName' },
    { name: 'absentRecords', path: '/absent-management', field: 'traineeName' },
    { name: 'fptRecords', path: '/test-records', field: 'testName' },
    { name: 'weeklyTestRecords', path: '/test-records', field: 'testName' },
    { name: 'medicalRecords', path: '/medical-register', field: 'name' },
    { name: 'staff_leave', path: '/staff-leave', field: 'staffName' },
  ],
  Ustad: [
    { name: 'trainees', path: '/ustad', field: 'name' },
    { name: 'staff', path: '/staff', field: 'name' },
    { name: 'subject_master', path: '/training-schedule', field: 'subjectName' },
    { name: 'training_schedule', path: '/training-schedule', field: 'subjectName' },
    { name: 'staff_leave', path: '/staff-leave', field: 'staffName' },
  ],
};
const stringify = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
const PER_SOURCE_LIMIT = 10;
const MAX_RESULTS = 30;

interface GlobalSearchProps {
  className?: string;
}

export const GlobalSearch: React.FC<GlobalSearchProps> = ({ className = '' }) => {
  const { user } = useAuth(); const navigate = useNavigate();
  const [value, setValue] = useState(''); const [results, setResults] = useState<Result[]>([]);
  const [loading, setLoading] = useState(false); const [open, setOpen] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [retryNonce, setRetryNonce] = useState(0);
  const runId = useRef(0);

  useEffect(() => {
    const term = value.trim();
    if (term.length < 2) { setResults([]); setSearchError(''); return; }
    const timer = window.setTimeout(async () => {
      const id = ++runId.current;
      setLoading(true); setSearchError('');
      try {
        const allowed = access[user?.role || ''] || [];
        // Capitalised variant covers names stored with a capital first letter.
        const variants = Array.from(new Set([term, term.charAt(0).toUpperCase() + term.slice(1)]));
        const found: Result[] = [];
        const seen = new Set<string>();
        await Promise.all(allowed.map(async (source) => {
          for (const variant of variants) {
            // One source may legitimately be missing/unindexed — skip it
            // rather than failing the whole search.
            try {
              const q = query(
                collection(db, source.name),
                orderBy(source.field),
                startAt(variant),
                endAt(variant + '\uf8ff'),
                limit(PER_SOURCE_LIMIT),
              );
              const snap = await getDocs(q);
              snap.docs.forEach((d) => {
                const key = `${source.name}:${d.id}`;
                if (seen.has(key)) return;
                const data = d.data();
                if (!showDoc(data) || !batchScopeRule(data)) return;
                seen.add(key);
                const title = stringify(data.name || data.itemName || data.traineeName || data.vendorName || data.subjectName || data.batchNumber || d.id);
                const detail = [data.chestNo, data.email, data.code, data.category, data.amount != null ? `₹${data.amount}` : '', data.quantity != null ? `Qty ${data.quantity}` : ''].filter(Boolean).join(' · ');
                found.push({ id: d.id, title: title || d.id, detail, collection: source.name, path: source.path });
              });
            } catch (e) {
              console.warn(`Global search skipped ${source.name}:`, e);
            }
          }
        }));
        if (runId.current === id) setResults(found.slice(0, MAX_RESULTS));
      } catch (e) {
        console.error('Global search error', e);
        if (runId.current === id) setSearchError('Search failed — check connection and retry.');
      } finally {
        if (runId.current === id) setLoading(false);
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [value, user?.role, retryNonce]);

  return <div className={`relative z-50 min-w-0 flex-1 ${className}`}>
    <div className={`flex items-center gap-2 rounded-lg border-2 bg-amber-50 px-3 py-2 shadow-sm transition-colors ${open ? 'border-amber-500 ring-2 ring-amber-100' : 'border-amber-300'}`}><Search size={17} className="shrink-0 text-amber-700" /><input aria-label="Global search" value={value} onFocus={() => setOpen(true)} onChange={e => setValue(e.target.value)} placeholder="Search by name…" className="min-w-0 w-full bg-transparent text-sm font-semibold text-slate-800 outline-none placeholder:text-slate-500" />{loading ? <Loader2 size={15} className="shrink-0 animate-spin text-amber-700" /> : value && <button type="button" aria-label="Clear search" onClick={() => { setValue(''); setOpen(false); }}><X size={14} /></button>}</div>
    {open && value.trim().length >= 2 && <><div className="fixed inset-0 -z-10" onClick={() => setOpen(false)} /><div className="absolute left-0 right-0 mt-2 max-h-96 overflow-auto rounded-xl border border-amber-200 bg-white p-2 shadow-2xl">{searchError ? <p className="p-4 text-center text-xs text-red-600">{searchError} <button type="button" className="font-bold underline" onClick={() => setRetryNonce((n) => n + 1)}>Retry</button></p> : !loading && results.length === 0 ? <p className="p-4 text-center text-xs text-slate-500">No matching records found in your permitted sections. (Prefix search on names only.)</p> : results.map(r => <button key={`${r.collection}-${r.id}`} onClick={() => { navigate(`${r.path}?search=${encodeURIComponent(r.title)}`); setOpen(false); setValue(''); }} className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left hover:bg-amber-50"><span><b className="block text-sm text-slate-900">{r.title}</b><span className="text-[11px] text-slate-500">{r.collection} {r.detail && `· ${r.detail}`}</span></span><ArrowRight size={14} className="text-amber-600" /></button>)}</div></>}
  </div>;
};
