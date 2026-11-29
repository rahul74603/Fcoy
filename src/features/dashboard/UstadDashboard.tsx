// H10 — Ustad dashboard (was a 20-line placeholder). Real dashboard built
// only from data the Ustad role can already read, reusing the existing
// ustad APIs (same patterns as ClerkDashboard / QuarterMasterDashboard):
// today's duties, this week's training schedule, pending test records,
// pending staff leave, and batch progress for the selected batch.
// Loading / error (with retry) / empty states included. No alert().
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Shield, CalendarDays, ClipboardList, Clock, RefreshCw,
  AlertTriangle, CheckCircle2, Users, TrendingUp, Loader2,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useBatch } from '../../contexts/BatchContext';
import { getDutiesByDate } from '../ustad/api/duty.api';
import type { StaffDuty } from '../ustad/types/duty.types';
import { getSchedulesByDateRange } from '../ustad/api/schedule.api';
import type { TrainingSchedule } from '../ustad/types/schedule.types';
import { getTestsByBatch } from '../ustad/api/testRecord.api';
import type { TestRecord } from '../ustad/types/testRecord.types';
import { getPendingLeaves } from '../ustad/api/leave.api';
import type { StaffLeave } from '../ustad/types/leave.types';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../config/firebase';
import { localDateISOString } from '../../utils/localDate';
import { canManageStaff } from '../../config/permissions'; // duty/test screens are CC+Clerk only — Ustad must not get dead links

interface BatchProgressRow {
  overallPercent: number;
  daysElapsed: number;
  totalDays: number;
  daysRemaining: number;
  subjectProgress: { subjectName: string; percentComplete?: number; progressPercent?: number }[];
}

const todayISO = () => localDateISOString();
const fmtDate = (d: Date | null | undefined) =>
  d ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : '—';
const fmtTime = (s: TrainingSchedule) => `${s.startTime || ''}${s.endTime ? `–${s.endTime}` : ''}`;

const StatCard: React.FC<{ icon: React.ReactNode; label: string; value: React.ReactNode; hint?: string; onClick?: () => void }> =
  ({ icon, label, value, hint, onClick }) => (
    <button type="button" onClick={onClick} aria-label={label}
      className="bg-white border border-slate-200 rounded-xl p-4 text-left shadow-sm hover:shadow-md transition-shadow">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</span>
        <span className="p-1.5 rounded-lg bg-slate-100">{icon}</span>
      </div>
      <p className="text-2xl font-black text-slate-900 mt-1">{value}</p>
      {hint && <p className="text-[10px] text-slate-400 mt-0.5">{hint}</p>}
    </button>
  );

const Section: React.FC<{ title: string; actionLabel?: string; onAction?: () => void; children: React.ReactNode }> =
  ({ title, actionLabel, onAction, children }) => (
    <section className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
      <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100">
        <h2 className="text-sm font-black uppercase tracking-wide text-slate-700">{title}</h2>
        {actionLabel && onAction && (
          <button type="button" onClick={onAction} className="text-xs font-bold text-indigo-700 hover:text-indigo-900">{actionLabel} →</button>
        )}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );

const Empty: React.FC<{ text: string }> = ({ text }) => (
  <p className="py-6 text-center text-sm text-slate-400">{text}</p>
);

export const UstadDashboard = () => {
  const { user } = useAuth();
  const { currentBatch } = useBatch();
  const navigate = useNavigate();

  const [duties, setDuties] = useState<StaffDuty[]>([]);
  const [weekSchedule, setWeekSchedule] = useState<TrainingSchedule[]>([]);
  const [tests, setTests] = useState<TestRecord[]>([]);
  const [pendingLeaves, setPendingLeaves] = useState<StaffLeave[]>([]);
  const [progress, setProgress] = useState<BatchProgressRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!currentBatch) { setLoading(false); return; }
    setLoading(true);
    setError('');
    try {
      const today = new Date();
      const day = today.getDay();
      const monday = new Date(today); monday.setDate(today.getDate() - ((day + 6) % 7));
      const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
      const iso = (d: Date) => d.toISOString().split('T')[0];

      const [dutyList, schedList, testList, leaveList] = await Promise.all([
        getDutiesByDate(todayISO(), currentBatch.id),
        getSchedulesByDateRange(currentBatch.id, iso(monday), iso(sunday)),
        getTestsByBatch(currentBatch.id),
        getPendingLeaves(),
      ]);
      setDuties(dutyList);
      setWeekSchedule([...schedList].sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0) || a.startTime.localeCompare(b.startTime)));
      setTests(testList);
      setPendingLeaves(leaveList);

      // Batch progress is a read-only summary here (no getOrCreate — a
      // dashboard view must not create documents as a side effect).
      try {
        const snap = await getDocs(query(collection(db, 'batch_progress'), where('batchId', '==', currentBatch.id)));
        if (!snap.empty) {
          const d = snap.docs[0].data() as Record<string, unknown>;
          setProgress({
            overallPercent: Number(d.overallPercent ?? 0),
            daysElapsed: Number(d.daysElapsed ?? 0),
            totalDays: Number(d.totalDays ?? 0),
            daysRemaining: Number(d.daysRemaining ?? 0),
            subjectProgress: (d.subjectProgress as BatchProgressRow['subjectProgress']) ?? [],
          });
        } else {
          setProgress(null);
        }
      } catch {
        setProgress(null); // progress is supplementary; other sections still render
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Dashboard data load nahi hua. Retry karein.');
    } finally {
      setLoading(false);
    }
  }, [currentBatch?.id]);

  useEffect(() => { load(); }, [load]);

  const myDuties = useMemo(
    () => duties.filter((d) => !user?.uid || d.staffId === user.uid || d.staffName === user.name),
    [duties, user?.uid, user?.name],
  );
  const pendingTests = useMemo(() => tests.filter((t) => t.status === 'scheduled' || t.status === 'in_progress'), [tests]);
  const todaySchedule = useMemo(
    () => weekSchedule.filter((s) => s.date && s.date.toISOString().split('T')[0] === todayISO()),
    [weekSchedule],
  );

  if (!currentBatch) {
    return (
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 text-center">
          <p className="font-bold text-amber-800">Koi batch selected nahi hai.</p>
          <p className="text-sm text-amber-700 mt-1">Header ke batch switcher se ek batch chunein — phir duties, schedule aur test records yahan dikhenge.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex justify-between items-end border-b-2 border-military-800 pb-2 flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold text-military-900 uppercase tracking-wider">Ustad Command</h1>
          <p className="text-sm text-slate-500 font-semibold mt-1">
            Training Deployment &amp; Field Operations · {currentBatch.batchNumber} — {currentBatch.batchName}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={load} aria-label="Refresh dashboard" className="flex items-center gap-1 bg-white border border-slate-300 px-3 py-1.5 text-xs font-bold rounded hover:bg-slate-50">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          <span className="bg-military-100 text-military-800 px-3 py-1 text-[10px] border border-military-300 font-bold uppercase rounded-sm flex items-center">
            <Shield size={14} className="mr-1" /> Ustad Access
          </span>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-center gap-3 text-sm text-red-700" role="alert">
          <AlertTriangle size={16} className="shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={load} className="font-bold underline">Retry</button>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-20" aria-label="Loading dashboard"><Loader2 className="animate-spin text-military-700" size={28} /></div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard icon={<Clock size={16} className="text-amber-600" />} label="Today's Duties" value={duties.length} hint={myDuties.length ? `${myDuties.length} assigned to you` : 'all staff duties today'} onClick={canManageStaff(user?.role ?? '') ? () => navigate('/duty-management') : undefined} />
            <StatCard icon={<CalendarDays size={16} className="text-blue-600" />} label="This Week's Sessions" value={weekSchedule.length} hint={`${todaySchedule.length} today`} onClick={() => navigate('/training-schedule')} />
            <StatCard icon={<ClipboardList size={16} className="text-purple-600" />} label="Pending Tests" value={pendingTests.length} hint="scheduled / in progress" onClick={canManageStaff(user?.role ?? '') ? () => navigate('/test-records') : undefined} />
            <StatCard icon={<Users size={16} className="text-red-600" />} label="Staff Leave Pending" value={pendingLeaves.length} hint="awaiting approval" onClick={() => navigate('/staff-leave')} />
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <Section title="Today's Duties" actionLabel={canManageStaff(user?.role ?? '') ? 'Duty Management' : undefined} onAction={canManageStaff(user?.role ?? '') ? () => navigate('/duty-management') : undefined}>
              {duties.length === 0 ? <Empty text="Aaj ki koi duty assigned nahi hai." /> : (
                <ul className="space-y-2">
                  {duties.slice(0, 8).map((d) => (
                    <li key={d.id} className="flex items-center justify-between border border-slate-200 rounded-lg px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 truncate">{d.dutyTypeName || 'Duty'} — {d.staffName}</p>
                        <p className="text-[11px] text-slate-500">{d.venue || '—'} · {d.startTime}{d.endTime ? `–${d.endTime}` : ''}</p>
                      </div>
                      <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${d.status === 'completed' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>{d.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Today's Training Schedule" actionLabel="Full Schedule" onAction={() => navigate('/training-schedule')}>
              {todaySchedule.length === 0 ? <Empty text="Aaj ka koi training session scheduled nahi hai." /> : (
                <ul className="space-y-2">
                  {todaySchedule.map((s) => (
                    <li key={s.id} className="flex items-center justify-between border border-slate-200 rounded-lg px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 truncate">{s.subjectName} {s.subjectCode ? `(${s.subjectCode})` : ''}</p>
                        <p className="text-[11px] text-slate-500">{s.ustadName || '—'}{s.platoon ? ` · ${s.platoon}` : ''}{s.venue ? ` · ${s.venue}` : ''}</p>
                      </div>
                      <span className="text-xs font-bold text-slate-700 shrink-0">{fmtTime(s)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <Section title="This Week's Training Schedule" actionLabel="Full Schedule" onAction={() => navigate('/training-schedule')}>
              {weekSchedule.length === 0 ? <Empty text="Is hafte ka koi schedule nahi bana hai." /> : (
                <ul className="space-y-2">
                  {weekSchedule.slice(0, 10).map((s) => (
                    <li key={s.id} className="flex items-center justify-between border border-slate-200 rounded-lg px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 truncate">{s.subjectName}</p>
                        <p className="text-[11px] text-slate-500">{s.ustadName || '—'}{s.platoon ? ` · ${s.platoon}` : ''}</p>
                      </div>
                      <span className="text-xs font-bold text-slate-700 shrink-0">{fmtDate(s.date)} · {fmtTime(s)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <Section title="Pending Test Records" actionLabel={canManageStaff(user?.role ?? '') ? 'Test Records' : undefined} onAction={canManageStaff(user?.role ?? '') ? () => navigate('/test-records') : undefined}>
              {pendingTests.length === 0 ? <Empty text="Koi pending test nahi hai — sab tests complete hain." /> : (
                <ul className="space-y-2">
                  {pendingTests.slice(0, 8).map((t) => (
                    <li key={t.id} className="flex items-center justify-between border border-slate-200 rounded-lg px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 truncate">{t.testName}</p>
                        <p className="text-[11px] text-slate-500">{t.testType} · {fmtDate(t.testDate)}</p>
                      </div>
                      <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${t.status === 'in_progress' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'}`}>{t.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <Section title="Batch Progress Summary" actionLabel="Batch Progress" onAction={() => navigate('/batch-progress')}>
              {!progress ? <Empty text="Is batch ka progress record abhi nahi bana hai." /> : (
                <div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-bold text-slate-700 flex items-center gap-1"><TrendingUp size={14} /> Overall progress</span>
                    <span className="font-black text-slate-900">{progress.overallPercent}%</span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full mt-2 overflow-hidden" role="progressbar" aria-valuenow={progress.overallPercent} aria-valuemin={0} aria-valuemax={100} aria-label="Batch overall progress">
                    <div className="h-full bg-green-600" style={{ width: `${Math.min(100, Math.max(0, progress.overallPercent))}%` }} />
                  </div>
                  <p className="text-xs text-slate-500 mt-2">Day {progress.daysElapsed} of {progress.totalDays} · {progress.daysRemaining} days remaining</p>
                  {progress.subjectProgress.length > 0 && (
                    <ul className="mt-3 space-y-1.5">
                      {progress.subjectProgress.slice(0, 6).map((sp, i) => (
                        <li key={i} className="flex justify-between text-xs text-slate-600">
                          <span>{sp.subjectName}</span>
                          <span className="font-bold">{sp.percentComplete ?? sp.progressPercent ?? 0}%</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </Section>

            <Section title="Staff Leave Pending Approval" actionLabel="Staff Leave" onAction={() => navigate('/staff-leave')}>
              {pendingLeaves.length === 0 ? <Empty text="Koi staff leave pending nahi hai." /> : (
                <ul className="space-y-2">
                  {pendingLeaves.slice(0, 8).map((l) => (
                    <li key={l.id} className="flex items-center justify-between border border-slate-200 rounded-lg px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-900 truncate">{l.staffName || l.staffId}</p>
                        <p className="text-[11px] text-slate-500">{l.leaveTypeName || l.leaveTypeId || 'Leave'} · {fmtDate(l.fromDate)} – {fmtDate(l.toDate)}</p>
                      </div>
                      <CheckCircle2 size={16} className="text-amber-500 shrink-0" />
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </>
      )}
    </div>
  );
};
