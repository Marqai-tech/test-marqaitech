'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 1 — DASHBOARD (mock)
// ─────────────────────────────────────────────────────────────

import { FiUsers, FiClock, FiCheckCircle, FiXCircle, FiKey, FiLock, FiArrowRight, FiAlertTriangle, FiInbox, FiRefreshCw, FiFileText, FiUserPlus, FiActivity } from 'react-icons/fi';
import { CANDIDATES, ACTIVITY, PIPELINE_COUNTS, currentStage, STAGE_LABEL, type StageKey, type ActivityItem } from './data';
import { Card, KpiCard, Badge, TableShell, Th, Td, Tr, CandidateCell, StageStepper, DaysChip, cx } from './ui';

const KIND_STYLE: Record<ActivityItem['kind'], { dot: string; icon: string }> = {
  success: { dot: 'bg-emerald-500', icon: 'bg-emerald-50 text-emerald-600' },
  info: { dot: 'bg-indigo-500', icon: 'bg-indigo-50 text-indigo-600' },
  warning: { dot: 'bg-amber-500', icon: 'bg-amber-50 text-amber-600' },
  danger: { dot: 'bg-rose-500', icon: 'bg-rose-50 text-rose-600' },
};

const STAGE_META: Record<StageKey, { label: string; width: string; tone: string }> = {
  invitation: { label: 'Invitation', width: '30%', tone: 'bg-slate-400' },
  documents: { label: 'Documents', width: '30%', tone: 'bg-sky-500' },
  bgv: { label: 'BGV', width: '20%', tone: 'bg-amber-500' },
  employee: { label: 'Create Employee', width: '15%', tone: 'bg-violet-500' },
  done: { label: 'Completed', width: '5%', tone: 'bg-emerald-500' },
};

export function DashboardScreen({ onNavigate, onSelectCandidate }: { onNavigate: (tab: string) => void; onSelectCandidate: (id: string, tab: string) => void }) {
  const total = CANDIDATES.length;
  const bgvInProcess = CANDIDATES.filter((c) => c.bgv.status === 'in_process').length;
  const bgvPassed = CANDIDATES.filter((c) => c.bgv.status === 'passed').length;
  const bgvFailed = CANDIDATES.filter((c) => c.bgv.status === 'failed').length;
  const fullAccess = CANDIDATES.filter((c) => c.employee.fullAccess).length;
  const notFullAccess = CANDIDATES.filter((c) => c.employee.status === 'created' && !c.employee.fullAccess).length;

  const attention = [
    { name: 'Karan Patel', issue: 'BGV failed — employment discrepancy', action: 'View report', tab: 'bgv', id: 'c-08', tone: 'rose' as const },
    { name: 'Ananya Iyer', issue: 'PAN Card rejected 3 days ago', action: 'Check re-upload', tab: 'documents', id: 'c-07', tone: 'amber' as const },
    { name: 'Vikram Singh', issue: 'Invitation expired — no response', action: 'Resend invite', tab: 'invitation', id: 'c-09', tone: 'amber' as const },
    { name: 'Rohan Mehta', issue: '4 documents awaiting your review', action: 'Review now', tab: 'documents', id: 'c-04', tone: 'indigo' as const },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      {/* KPI row — the 6 approved metrics */}
      <div className="grid shrink-0 grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard label="Hired" value={total} sub={<span>in preboarding pipeline</span>} icon={<FiUsers className="h-4 w-4" />} tone="indigo" onClick={() => onNavigate('invitation')} />
        <KpiCard label="BGV In Process" value={bgvInProcess} sub={<span>avg turnaround 5–7 days</span>} icon={<FiClock className="h-4 w-4" />} tone="amber" onClick={() => onNavigate('bgv')} />
        <KpiCard label="BGV Passed" value={bgvPassed} sub={<span>cleared all checks</span>} icon={<FiCheckCircle className="h-4 w-4" />} tone="emerald" onClick={() => onNavigate('bgv')} />
        <KpiCard label="BGV Failed" value={bgvFailed} sub={<span>needs HR decision</span>} icon={<FiXCircle className="h-4 w-4" />} tone="rose" onClick={() => onNavigate('bgv')} />
        <KpiCard label="Full Access" value={fullAccess} sub={<span>employee + BGV passed</span>} icon={<FiKey className="h-4 w-4" />} tone="emerald" onClick={() => onNavigate('employee')} />
        <KpiCard label="Not Full Access" value={notFullAccess} sub={<span>restricted — BGV pending</span>} icon={<FiLock className="h-4 w-4" />} tone="amber" onClick={() => onNavigate('employee')} />
      </div>

      <div className="grid min-h-0 flex-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left column */}
        <div className="flex min-h-0 flex-col gap-4">
          {/* Pipeline funnel */}
          <Card className="shrink-0 p-5">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold tracking-tight text-slate-900">Pipeline overview</h3>
                <p className="mt-0.5 text-xs text-slate-500">Where all {total} hired candidates currently stand</p>
              </div>
              <button onClick={() => onNavigate('reports')} className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700">
                Full report <FiArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="space-y-2.5">
              {(Object.keys(STAGE_META) as StageKey[]).map((k) => {
                const count = PIPELINE_COUNTS[k];
                const pct = Math.max((count / total) * 100, 4);
                return (
                  <div key={k} className="group flex cursor-pointer items-center gap-3" onClick={() => onNavigate(k === 'done' ? 'employee' : k)}>
                    <span className="w-28 shrink-0 text-right text-xs font-medium text-slate-500 group-hover:text-slate-700">{STAGE_META[k].label}</span>
                    <div className="h-7 flex-1 overflow-hidden rounded-lg bg-slate-100/80">
                      <div className={cx('flex h-full items-center justify-end rounded-lg px-2.5 transition-all duration-500', STAGE_META[k].tone)} style={{ width: `${pct}%` }}>
                        <span className="text-[11px] font-bold text-white">{count}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* All candidates table */}
          <Card className="flex min-h-0 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center justify-between px-5 py-4">
              <div>
                <h3 className="text-sm font-bold tracking-tight text-slate-900">Candidates in pipeline</h3>
                <p className="mt-0.5 text-xs text-slate-500">Every hired candidate · click a row to open their step</p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-500">{total} total</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto preboarding-scroll border-t border-slate-100">
              <TableShell minWidth={820}>
                <thead className="sticky top-0 z-10">
                  <tr>
                    <Th>Candidate</Th>
                    <Th>Joining</Th>
                    <Th>Step Progress</Th>
                    <Th>Current Step</Th>
                    <Th>Access</Th>
                  </tr>
                </thead>
                <tbody>
                  {CANDIDATES.map((c) => {
                    const stage = currentStage(c);
                    return (
                      <Tr key={c.id} onClick={() => onSelectCandidate(c.id, stage === 'done' ? 'employee' : stage)}>
                        <Td>
                          <CandidateCell candidate={c} />
                        </Td>
                        <Td>
                          <div className="flex items-center gap-2">
                            <span className="text-[13px] text-slate-600">{c.joiningDate}</span>
                            <DaysChip days={c.joiningInDays} />
                          </div>
                        </Td>
                        <Td>
                          <StageStepper stage={stage} failed={c.bgv.status === 'failed'} />
                        </Td>
                        <Td>
                          {stage === 'done' ? (
                            <Badge tone="emerald">Completed</Badge>
                          ) : (
                            <Badge tone={c.bgv.status === 'failed' ? 'rose' : 'indigo'}>{STAGE_LABEL[stage]}</Badge>
                          )}
                        </Td>
                        <Td>
                          {c.employee.status === 'created' ? (
                            c.employee.fullAccess ? (
                              <Badge tone="emerald">Full Access</Badge>
                            ) : (
                              <Badge tone="amber">Not Full Access</Badge>
                            )
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </TableShell>
            </div>
          </Card>
        </div>

        {/* Right column */}
        <div className="flex min-h-0 flex-col gap-4">
          {/* Attention needed */}
          <Card className="shrink-0 p-5">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
                <FiAlertTriangle className="h-3.5 w-3.5" />
              </span>
              <h3 className="text-sm font-bold tracking-tight text-slate-900">Needs your attention</h3>
            </div>
            <div className="space-y-2">
              {attention.map((a) => (
                <button
                  key={a.id}
                  onClick={() => onSelectCandidate(a.id, a.tab)}
                  className="group flex w-full items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/50 px-3 py-2.5 text-left transition-all hover:border-indigo-200 hover:bg-indigo-50/50"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-slate-800">{a.name}</div>
                    <div className="truncate text-xs text-slate-500">{a.issue}</div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-indigo-600 opacity-0 transition-opacity group-hover:opacity-100">
                    {a.action} <FiArrowRight className="h-3 w-3" />
                  </span>
                </button>
              ))}
            </div>
          </Card>

          {/* Recent activity */}
          <Card className="flex min-h-0 flex-1 flex-col p-5">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
                <FiActivity className="h-3.5 w-3.5" />
              </span>
              <h3 className="text-sm font-bold tracking-tight text-slate-900">Recent activity</h3>
            </div>
            <div className="-mr-2 min-h-0 flex-1 space-y-0 overflow-y-auto pr-2 preboarding-scroll">
              {ACTIVITY.map((a, i) => (
                <div key={i} className="relative flex gap-3 pb-4 last:pb-0">
                  {i < ACTIVITY.length - 1 && <div className="absolute left-[15px] top-8 h-full w-px bg-slate-100" />}
                  <span className={cx('z-[1] flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-4 ring-white', KIND_STYLE[a.kind].icon)}>
                    {a.kind === 'success' ? <FiUserPlus className="h-3.5 w-3.5" /> : a.kind === 'danger' ? <FiXCircle className="h-3.5 w-3.5" /> : a.kind === 'warning' ? <FiAlertTriangle className="h-3.5 w-3.5" /> : a.kind === 'info' && a.what.includes('BGV') ? <FiRefreshCw className="h-3.5 w-3.5" /> : <FiFileText className="h-3.5 w-3.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] leading-snug text-slate-700">
                      <span className="font-semibold text-slate-900">{a.who}</span> {a.what}
                    </div>
                    {a.detail && <div className="mt-0.5 text-xs text-slate-500">{a.detail}</div>}
                    <div className="mt-1 text-[11px] font-medium text-slate-400">{a.when}</div>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
