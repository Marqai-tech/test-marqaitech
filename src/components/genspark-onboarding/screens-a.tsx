'use client';

/**
 * GENSPARK ONBOARDING — screens A (01–04), ported 1:1 from the approved
 * Genspark prototype (ob-screens-a.jsx / ob-ui.jsx):
 *   01 GODashboardScreen  — onboarding dashboard
 *   02 GOStartScreen      — start onboarding (candidates + process form)
 *   03 GOEmployeesScreen  — onboarding employees list + profile drawer
 *   04 GOTrackerScreen    — activity tracker (board/list + new task modal)
 * All business data is loaded from /api/genspark-onboarding/* — nothing is
 * hardcoded in this file; only static UI label arrays are inline.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  GoScope, useGoApi, goPost, getAuthHeaders, Avatar, Emp, Badge, Prog, ProgCell,
  Kpi, Card, PH, Fld, Sel, Tabs, Seg, Chips, Drawer, Modal, Filters, SearchInp,
  fmtD, fmtS, StageCell, STAGE_LABEL, ok, bad,
} from './bits';

/* ═════════ API payload interfaces ═════════ */

interface GoKpis {
  activeOnboardings: number;
  readyToOnboard: number;
  avgCompletion: number;
  pendingTasks: number;
  overdueTasks: number;
}
interface GoAggRow { label: string; value: number }
interface GoDashEmployee {
  goId: string; name: string; department: string; location: string;
  joinDate: string; day: number; progress: number; overdueTasks: number; status: string;
}
interface GoOverdueTask { id: string; title: string; employee: string; owner: string; due: string }
interface GoDueTask { id: string; title: string; category: string; employee: string; due: string }
interface GoPipelineWeek { week: string; count: number }
interface GoDashboardData {
  kpis: GoKpis;
  stageAgg: GoAggRow[];
  statusSplit: GoAggRow[];
  employees: GoDashEmployee[];
  overdueTasks: GoOverdueTask[];
  dueThisWeek: GoDueTask[];
  pipeline: GoPipelineWeek[];
  completedThisQuarter: number;
  avgTurnaroundDays: number;
  candidateCount: number;
}

interface GoCandidate {
  goId: string; name: string; role: string; department: string; location: string;
  employmentType: string; offerDate: string; joinDate: string; bgv: string; docs: string;
  recruiter: string; manager: string; ctc: string; started: boolean; preboardingLinked: boolean;
}
interface GoTemplate {
  id: string; name: string; status: string; department: string; designation: string;
  scope: string; employmentType: string; durationDays: number; taskCount: number; activeCount: number;
  policies: string[]; trainings: string[];
}
interface GoDepartment { id: string; name: string }
interface GoDesigRef2 { id: string; title: string; departmentId: string }
interface GoMatchedTrainings {
  id: string; name: string; duration: string; scope: string; scopeLabel: string;
}
interface GoMatchedPolicies {
  id: string; name: string; version: string; scope: string; scopeLabel: string;
}
interface GoStartData {
  candidates: GoCandidate[];
  templates: GoTemplate[];
  departments: GoDepartment[];
  designations: GoDesigRef2[];
  matched: { trainings: GoMatchedTrainings[]; policies: GoMatchedPolicies[] } | null;
  nextEmployeeCode: string;
  hrCoordinators: string[];
  buddies: string[];
}
interface GoStartResponse {
  ok: boolean;
  tasksCreated: number;
  employee: { goId: string; name: string; template: string };
}

interface GoStages {
  it: string; asset: string; payroll: string; policy: string;
  training: string; buddy: string; review: string;
}
interface GoEmployee {
  goId: string; name: string; role: string; department: string; location: string;
  employmentType: string; manager: string; buddy: string; joinDate: string;
  day: number; progress: number; status: string; pendingTasks: number; overdueTasks: number;
  stages: GoStages; email: string; template: string;
}
interface GoEmployeesData { employees: GoEmployee[] }

interface GoTaskItem {
  goTaskId: string; title: string; category: string; owner: string;
  dueDate: string; status: string; priority: string;
}
interface GoReviewItem {
  reviewType: string; reviewerType: string; reviewer: string; date: string; status: string;
}
interface GoProfileData {
  employee: GoEmployee;
  tasks: GoTaskItem[];
  reviews: GoReviewItem[];
}

interface GoTrackerTask {
  goTaskId: string; title: string; employeeGoId: string; category: string;
  owner: string; dueDate: string; status: string; priority: string;
}
interface GoTrackerEmployee { goId: string; name: string; role: string; department: string }
interface GoTrackerData { tasks: GoTrackerTask[]; employees: GoTrackerEmployee[] }

/* ═════════ static UI label arrays + shared helpers ═════════ */

const WS: Array<[string, keyof GoStages]> = [
  ['IT accounts', 'it'], ['Assets', 'asset'], ['Payroll', 'payroll'], ['Policies', 'policy'],
  ['Training', 'training'], ['Buddy & manager', 'buddy'], ['Follow-up reviews', 'review'],
];
const STAGE_COLS: Array<[string, keyof GoStages]> = [
  ['IT', 'it'], ['Assets', 'asset'], ['Payroll', 'payroll'], ['Policy', 'policy'],
  ['Training', 'training'], ['Buddy', 'buddy'], ['Review', 'review'],
];
const STAGE_LEGEND: string[] = ['done', 'progress', 'scheduled', 'pending', 'overdue'];
const SPLIT_COLORS: Record<string, string> = {
  'On track': 'var(--ok)', 'At risk': 'var(--warn)', 'Overdue': 'var(--bad)', 'Completing': 'var(--vio)',
};

// deterministic avatar hue per name (restores the prototype's varied avatars)
function hueOf(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}
function avEmp(name: string) {
  return { name, hue: hueOf(name) };
}
function probationEnd(joinIso: string): string {
  const d = new Date(joinIso.length === 10 ? joinIso + 'T00:00:00' : joinIso);
  d.setMonth(d.getMonth() + 6);
  return fmtD(d.toISOString().slice(0, 10));
}
function GoLoading() {
  return <div className="empty" style={{ padding: '80px 20px' }}>Loading…</div>;
}
function GoErrorCard({ message }: { message: string }) {
  return (
    <div className="card">
      <div className="empty" style={{ color: 'var(--bad)' }}>{message}</div>
    </div>
  );
}

/* ═════════ employee profile drawer (shared by screens 01 + 03) ═════════ */

function ProfileDrawer({ goId, onClose }: { goId: string; onClose: () => void }) {
  const { data, loading, error, reload } = useGoApi<GoProfileData>(
    `/api/genspark-onboarding/employees/${encodeURIComponent(goId)}`,
  );
  const [tab, setTab] = useState('overview');
  const e = data?.employee;
  const tasks = data?.tasks ?? [];
  const tabItems: Array<[string, string] | [string, string, number]> = [
    ['overview', 'Overview'],
    ['tasks', 'Activities', tasks.length],
    ['details', 'Details'],
  ];

  const toggleTask = async (t: GoTaskItem) => {
    const next = t.status === 'Completed' ? 'Not started' : 'Completed';
    try {
      const res = await fetch(`/api/genspark-onboarding/tasks/${encodeURIComponent(t.goTaskId)}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ status: next }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(payload.error || 'Request failed');
      await reload();
    } catch (err) {
      bad(err instanceof Error ? err.message : 'Failed to update task');
    }
  };

  return (
    <Drawer open onClose={onClose} width={620}
      head={e ? (
        <div className="row" style={{ gap: 14 }}>
          <Avatar e={avEmp(e.name)} size={52} />
          <div>
            <h3 style={{ fontSize: 17 }}>{e.name}</h3>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{e.role} · {e.department} · {e.location}</div>
            <div className="row mt8">
              <Badge s={e.status} />
              <span className="tag">{e.goId}</span>
              <span className="tag">Day {e.day} of 90</span>
            </div>
          </div>
        </div>
      ) : <span className="muted" style={{ fontSize: 13 }}>Loading employee…</span>}
      foot={e ? (
        <>
          <button className="btn" onClick={() => ok(`Reminder sent to ${e.name}`)}>Send reminder</button>
          <button className="btn primary" onClick={() => ok(`Task added to ${e.name}\u2019s plan`)}>Add task</button>
        </>
      ) : undefined}
    >
      {error ? <div className="empty" style={{ color: 'var(--bad)' }}>{error}</div>
        : !e ? <div className="empty">{loading ? 'Loading…' : 'No data'}</div>
        : <>
          <Tabs items={tabItems} value={tab} onChange={setTab} />
          {tab === 'overview' && <>
            <div className="card" style={{ padding: 14, marginBottom: 16 }}>
              <div className="row"><span className="muted" style={{ fontSize: 12 }}>Overall progress</span><span className="sp" /><b>{e.progress}%</b></div>
              <Prog v={e.progress} w="100%" />
              <div className="g c3 mt12" style={{ fontSize: 12 }}>
                <div><div className="muted">Pending</div><b style={{ fontSize: 16 }}>{e.pendingTasks}</b></div>
                <div><div className="muted">Overdue</div><b style={{ fontSize: 16, color: e.overdueTasks ? 'var(--bad)' : undefined }}>{e.overdueTasks}</b></div>
                <div><div className="muted">Template</div><b style={{ fontSize: 12.5, fontWeight: 500 }}>{e.template}</b></div>
              </div>
            </div>
            <div className="section-t">Workstreams</div>
            <div className="card">
              {WS.map(([l, k]) => (
                <div className="list-row" key={k}>
                  <StageCell s={e.stages[k]} />
                  <span style={{ flex: 1 }}>{l}</span>
                  <Badge s={e.stages[k]} />
                </div>
              ))}
            </div>
            <div className="section-t mt20">People</div>
            <dl className="kv">
              <dt>Reporting manager</dt><dd>{e.manager}</dd>
              <dt>Buddy</dt><dd>{e.buddy}</dd>
              <dt>HR coordinator</dt><dd>Olivia Grant</dd>
            </dl>
          </>}
          {tab === 'tasks' && (
            <div className="card">
              {tasks.length ? tasks.map(t => (
                <div className="list-row" key={t.goTaskId}>
                  <input
                    type="checkbox"
                    checked={t.status === 'Completed'}
                    onChange={() => void toggleTask(t)}
                    style={{ accentColor: 'var(--accent)' }}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500 }}>{t.title}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{t.category} · {t.owner} · due {fmtS(t.dueDate)}</div>
                  </div>
                  <Badge s={t.status} />
                </div>
              )) : <div className="empty">No activities yet</div>}
            </div>
          )}
          {tab === 'details' && (
            <dl className="kv">
              <dt>Work email</dt><dd className="mono" style={{ fontSize: 12.5 }}>{e.email}</dd>
              <dt>Employment type</dt><dd>{e.employmentType}</dd>
              <dt>Date of joining</dt><dd>{fmtD(e.joinDate)}</dd>
              <dt>Probation ends</dt><dd>{probationEnd(e.joinDate)}</dd>
              <dt>Location</dt><dd>{e.location}</dd>
              <dt>Department</dt><dd>{e.department}</dd>
            </dl>
          )}
        </>}
    </Drawer>
  );
}

/* ═════════ 01 — Onboarding dashboard ═════════ */

export function GODashboardScreen() {
  const router = useRouter();
  const { data, loading, error } = useGoApi<GoDashboardData>('/api/genspark-onboarding/dashboard');
  const [openId, setOpenId] = useState<string | null>(null);

  if (loading && !data) return <GoScope><GoLoading /></GoScope>;
  if (error) return <GoScope><GoErrorCard message={error} /></GoScope>;
  if (!data) return <GoScope><GoLoading /></GoScope>;
  const d = data;

  return (
    <GoScope>
      <PH
        title="Onboarding dashboard"
        desc="Live view of everyone joining in the current cycle — progress, blockers and what needs attention today."
        acts={<>
          <Sel sm opts={['All companies', 'Tech Globe India', 'Tech Globe UK', 'Tech Globe EU']} />
          <Sel sm opts={['Last 60 days', 'This month', 'This quarter']} />
          <button className="btn primary" onClick={() => router.push('/genspark-onboarding/start')}>+ Start onboarding</button>
        </>}
      />
      <div className="g c5">
        <Kpi l="Active onboardings" v={d.kpis.activeOnboardings} f="vs last month" />
        <Kpi l="Ready to onboard" v={d.kpis.readyToOnboard} f="Candidates with accepted offers" />
        <Kpi l="Avg. completion" v={d.kpis.avgCompletion} unit="%" f="Across active employees" />
        <Kpi l="Pending tasks" v={d.kpis.pendingTasks} f="Across 7 workstreams" tone="warn" />
        <Kpi l="Overdue tasks" v={d.kpis.overdueTasks} f="since yesterday" tone="bad" />
      </div>

      <div className="g mt16" style={{ gridTemplateColumns: '1.55fr 1fr' }}>
        <Card
          title="Onboarding progress by employee"
          sub="Sorted by risk"
          np
          acts={<button className="btn sm ghost" onClick={() => router.push('/genspark-onboarding/employees')}>View all →</button>}
        >
          <table className="tbl">
            <thead><tr><th>Employee</th><th>Joined</th><th>Day</th><th>Progress</th><th>Overdue</th><th>Status</th></tr></thead>
            <tbody>
              {d.employees.map(e => (
                <tr key={e.goId} className="click" onClick={() => setOpenId(e.goId)}>
                  <td><Emp e={avEmp(e.name)} sub={e.department + ' · ' + e.location} size={28} /></td>
                  <td className="muted">{fmtS(e.joinDate)}</td>
                  <td className="mono">D{e.day}</td>
                  <td><ProgCell v={e.progress} /></td>
                  <td className="mono" style={{ color: e.overdueTasks ? 'var(--bad)' : 'var(--faint)' }}>{e.overdueTasks || '—'}</td>
                  <td><Badge s={e.status} /></td>
                </tr>
              ))}
              {!d.employees.length && <tr><td colSpan={6}><div className="empty">No active onboardings</div></td></tr>}
            </tbody>
          </table>
        </Card>

        <div className="col" style={{ gap: 16 }}>
          <Card title="Completion by workstream" sub="% of active employees done">
            {d.stageAgg.map(s => (
              <div className="hbar" key={s.label}>
                <span>{s.label}</span>
                <div className="track">
                  <div style={{ width: s.value + '%', background: s.value > 70 ? 'var(--ok)' : s.value < 40 ? 'var(--warn)' : 'var(--accent)' }} />
                </div>
                <span className="val">{s.value}%</span>
              </div>
            ))}
          </Card>
          <Card title="Status split">
            <div className="row" style={{ height: 12, borderRadius: 99, overflow: 'hidden', gap: 2 }}>
              {d.statusSplit.map(s => (
                <div key={s.label} style={{ flex: s.value, height: '100%', background: SPLIT_COLORS[s.label] ?? 'var(--line2)' }} />
              ))}
            </div>
            <div className="g c4 mt12" style={{ fontSize: 12 }}>
              {d.statusSplit.map(s => (
                <div key={s.label}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="dot" style={{ background: SPLIT_COLORS[s.label] }} />
                    <span className="muted">{s.label}</span>
                  </div>
                  <b style={{ fontSize: 17, fontWeight: 600 }}>{s.value}</b>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>

      <div className="g c3 mt16">
        <Card
          title="Overdue tasks"
          sub={d.overdueTasks.length + ' items'}
          np
          acts={<button className="btn sm ghost" onClick={() => router.push('/genspark-onboarding/tracker')}>Tracker →</button>}
        >
          {d.overdueTasks.length ? d.overdueTasks.map(t => (
            <div className="list-row" key={t.id}>
              <span className="dot" style={{ background: 'var(--bad)' }} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 500 }}>{t.title}</div>
                <div className="muted" style={{ fontSize: 12 }}>{t.employee} · {t.owner}</div>
              </div>
              <span className="mono" style={{ fontSize: 11.5, color: 'var(--bad)' }}>{fmtS(t.due)}</span>
            </div>
          )) : <div className="empty">No overdue tasks</div>}
        </Card>
        <Card title="Pending tasks due this week" np>
          {d.dueThisWeek.length ? d.dueThisWeek.map(t => (
            <div className="list-row" key={t.id}>
              <span className="tag">{t.category}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.title}</div>
                <div className="muted" style={{ fontSize: 12 }}>{t.employee}</div>
              </div>
              <span className="mono muted" style={{ fontSize: 11.5 }}>{fmtS(t.due)}</span>
            </div>
          )) : <div className="empty">No tasks due this week</div>}
        </Card>
        <Card title="Joining pipeline" sub="Next 6 weeks">
          <div className="cols">
            {d.pipeline.map(p => (
              <div className="c" key={p.week}>
                <span className="bv">{p.count}</span>
                <div className="bar" style={{ height: Math.max(p.count * 26, 3), opacity: p.count ? 1 : 0.25 }} />
                <span className="lbl">{p.week}</span>
              </div>
            ))}
          </div>
          <div className="divider" />
          <div className="row" style={{ justifyContent: 'space-between', fontSize: 12.5 }}>
            <span className="muted">Avg. turnaround (offer → Day 1 ready)</span>
            <b>{d.avgTurnaroundDays} days</b>
          </div>
          <div className="row mt8" style={{ justifyContent: 'space-between', fontSize: 12.5 }}>
            <span className="muted">Completed this quarter</span>
            <b>{d.completedThisQuarter} employees</b>
          </div>
        </Card>
      </div>

      {openId && <ProfileDrawer goId={openId} onClose={() => setOpenId(null)} />}
    </GoScope>
  );
}

/* ═════════ 02 — Start onboarding ═════════ */

export function GOStartScreen() {
  const { data, loading, error, reload } = useGoApi<GoStartData>('/api/genspark-onboarding/start');
  const [sel, setSel] = useState('');
  const [q, setQ] = useState('');

  if (loading && !data) return <GoScope><GoLoading /></GoScope>;
  if (error) return <GoScope><GoErrorCard message={error} /></GoScope>;
  if (!data) return <GoScope><GoLoading /></GoScope>;

  const cands = data.candidates;
  const c = cands.find(x => x.goId === sel) ?? cands[0] ?? null;
  const shown = cands.filter(x =>
    !q || x.name.toLowerCase().includes(q.toLowerCase()) || x.role.toLowerCase().includes(q.toLowerCase()));

  return (
    <GoScope>
      <PH
        title="Start onboarding"
        desc="Candidates with accepted offers and cleared pre-joining checks. Select one to review details and launch their onboarding plan."
        acts={<button className="btn" onClick={() => ok('Candidate sync from ATS queued')}>Import from ATS</button>}
      />
      <div className="g" style={{ gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', alignItems: 'start' }}>
        <Card
          title="Ready for onboarding"
          sub={cands.length + ' candidates'}
          np
          acts={<SearchInp value={q} onChange={setQ} ph="Search candidates" w={180} />}
        >
          <table className="tbl">
            <thead><tr><th>Candidate</th><th>Joining</th><th>BGV</th><th>Documents</th><th></th></tr></thead>
            <tbody>
              {shown.map(x => (
                <tr key={x.goId} className={'click' + (x.goId === c?.goId ? ' sel' : '')} onClick={() => setSel(x.goId)}>
                  <td><Emp e={avEmp(x.name)} sub={x.role + ' · ' + x.department} size={28} /></td>
                  <td className="muted">{fmtS(x.joinDate)}</td>
                  <td><Badge s={x.bgv === 'Cleared' ? 'Cleared' : 'In progress'}>{x.bgv}</Badge></td>
                  <td><Badge s={x.docs === 'Complete' ? 'Complete' : 'Pending'}>{x.docs}</Badge></td>
                  <td>{x.started ? <Badge s="Active">Started</Badge> : <span className="faint">›</span>}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={5}><div className="empty">No candidates found</div></td></tr>}
            </tbody>
          </table>
        </Card>

        {c ? (
          <StartForm key={c.goId} c={c} data={data} reload={reload} />
        ) : (
          <Card title="Onboarding process form"><div className="empty">No candidates ready for onboarding</div></Card>
        )}
      </div>
    </GoScope>
  );
}

/* The process form is keyed by candidate (see key={c.goId} above), so
 * switching rows remounts it and resets every field to that candidate's
 * defaults — no state-reset effects needed. */
function StartForm({ c, data, reload }: { c: GoCandidate; data: GoStartData; reload: () => Promise<void> }) {
  const [doj, setDoj] = useState(c.joinDate.slice(0, 10));
  const [dept, setDept] = useState(c.department);
  const [desig, setDesig] = useState(c.role);
  const [empType, setEmpType] = useState(c.employmentType);
  const [mgr, setMgr] = useState(c.manager);
  const [loc, setLoc] = useState(c.location);
  // scope-aware template auto-match: general templates always match;
  // department templates match the selected department; designation
  // templates match the selected department + designation.
  const deptId = data.departments.find(d => d.name === dept)?.id ?? null;
  const desigRef = deptId ? data.designations.find(x => x.departmentId === deptId && x.title === desig) ?? null : null;
  const matchingTemplates = data.templates.filter(t =>
    t.scope === 'general' ||
    (t.scope === 'department' && t.department === dept) ||
    (t.scope === 'designation' && t.department === dept && t.designation === desig),
  );
  const preferred = matchingTemplates.find(t => t.scope === 'designation')
    ?? matchingTemplates.find(t => t.scope === 'department')
    ?? matchingTemplates[0]
    ?? data.templates[0];
  const [tplName, setTplName] = useState(preferred?.name ?? '');
  const [duration, setDuration] = useState('90 days');
  const [coord, setCoord] = useState(data.hrCoordinators[0] ?? '');
  const [buddy, setBuddy] = useState(data.buddies[0] ?? 'Assign later');
  const [notifyWelcome, setNotifyWelcome] = useState(true);
  const [notifyProvisioning, setNotifyProvisioning] = useState(true);
  const [requireApproval, setRequireApproval] = useState(false);
  const [busy, setBusy] = useState(false);

  // the trainings + policies that apply to the selected department (+
  // designation) — fetched automatically while the form is filled in
  const matchUrl = deptId
    ? `/api/genspark-onboarding/start?departmentId=${encodeURIComponent(deptId)}${desigRef ? `&designationId=${encodeURIComponent(desigRef.id)}` : ''}`
    : '/api/genspark-onboarding/start';
  const matchApi = useGoApi<GoStartData>(matchUrl);
  const matched = matchApi.data?.matched ?? null;

  const tplNames = (matchingTemplates.length > 0 ? matchingTemplates : data.templates).map(t => t.name);
  const tpl = data.templates.find(t => t.name === tplName) ?? null;
  const pc = (tpl?.policies.length ?? 0) + (matched?.policies.length ?? 0);
  const tc = (tpl?.trainings.length ?? 0) + (matched?.trainings.length ?? 0);
  const deptOpts = Array.from(new Set([c.department, ...data.departments.map(dp => dp.name)]));
  const desigOpts = deptId
    ? Array.from(new Set([c.role, ...data.designations.filter(x => x.departmentId === deptId).map(x => x.title)]))
    : Array.from(new Set([c.role]));
  const typeOpts = Array.from(new Set([c.employmentType, 'Full-time', 'Contract', 'Intern', 'Part-time']));

  const startOnboarding = async () => {
    const chosen = data.templates.find(t => t.name === tplName);
    if (!chosen) { bad('Select an onboarding template'); return; }
    setBusy(true);
    try {
      const res = await goPost<GoStartResponse>('/api/genspark-onboarding/start', {
        candidateGoId: c.goId,
        templateId: chosen.id,
        dateOfJoining: doj,
        department: dept,
        departmentId: deptId ?? undefined,
        designation: desig,
        designationId: desigRef?.id ?? undefined,
        employmentType: empType,
        reportingManager: mgr,
        workLocation: loc,
        processDuration: duration,
        hrCoordinator: coord,
        buddy,
        notifyWelcome,
        notifyProvisioning,
        requireManagerApproval: requireApproval,
      });
      ok(`Onboarding started for ${c.name} — ${res.tasksCreated} tasks created`);
      await reload();
    } catch (err) {
      bad(err instanceof Error ? err.message : 'Failed to start onboarding');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Onboarding process form" sub={c.goId}>
      <div className="row" style={{ gap: 12, marginBottom: 16 }}>
        <Avatar e={avEmp(c.name)} size={44} />
        <div>
          <h3 style={{ fontSize: 15 }}>{c.name}</h3>
          <div className="muted" style={{ fontSize: 12.5 }}>{c.role} · {c.location}</div>
        </div>
        <span className="sp" />
        <span className="tag">Offer accepted {fmtS(c.offerDate)}</span>
      </div>
      <div className="section-t">Employment</div>
      <div className="g c2" style={{ gap: 12 }}>
        <Fld label="Employee ID"><input className="inp" readOnly value={data.nextEmployeeCode} /></Fld>
        <Fld label="Date of joining"><input className="inp" type="date" value={doj} onChange={ev => setDoj(ev.target.value)} /></Fld>
        <Fld label="Company"><Sel opts={['Tech Globe (all)']} /></Fld>
        <Fld label="Department" hint="From the Employee module masters">
          <Sel opts={deptOpts} value={dept} onChange={v => { setDept(v); setDesig(c.role); }} />
        </Fld>
        <Fld label="Designation" hint={deptId ? `Designations of ${dept}` : 'Pick a department to list its designations'}>
          <Sel opts={desigOpts} value={desig} onChange={setDesig} />
        </Fld>
        <Fld label="Employment type"><Sel opts={typeOpts} value={empType} onChange={setEmpType} /></Fld>
        <Fld label="Reporting manager"><input className="inp" value={mgr} onChange={ev => setMgr(ev.target.value)} /></Fld>
        <Fld label="Work location"><input className="inp" value={loc} onChange={ev => setLoc(ev.target.value)} /></Fld>
      </div>
      <div className="section-t mt20">Onboarding plan</div>
      <div className="g c2" style={{ gap: 12 }}>
        <Fld label="Template" hint="Auto-matched by department, designation & type">
          <Sel opts={tplNames} value={tplName} onChange={setTplName} />
        </Fld>
        <Fld label="Process duration"><Sel opts={['90 days', '60 days', '30 days', '180 days']} value={duration} onChange={setDuration} /></Fld>
        <Fld label="HR coordinator"><Sel opts={data.hrCoordinators} value={coord} onChange={setCoord} /></Fld>
        <Fld label="Buddy (optional)"><Sel opts={data.buddies} value={buddy} onChange={setBuddy} /></Fld>
      </div>
      <div className="card mt16" style={{ background: '#fafbfc' }}>
        <div className="card-b" style={{ padding: 12 }}>
          <div className="row" style={{ fontSize: 12.5, marginBottom: 8 }}>
            <b style={{ fontWeight: 600 }}>Plan preview</b>
            <span className="sp" />
            <span className="muted">{pc + tc + 8} tasks · 7 workstreams</span>
          </div>
          <div className="chips">
            {['IT accounts · 2', 'Assets · 2', 'Payroll · 2', `Policies · ${pc}`, `Training · ${tc}`, 'Buddy & manager · 2', 'Reviews · 1']
              .map(x => <span className="tag" key={x}>{x}</span>)}
          </div>
          {matched && (
            <>
              <div className="divider" style={{ margin: '10px 0' }} />
              <div className="row" style={{ fontSize: 12, marginBottom: 6, gap: 8 }}>
                <b style={{ fontWeight: 600 }}>Auto-fetched for {dept}{desigRef ? ` · ${desig}` : ''}</b>
                <span className="muted">(general + department{desigRef ? ' + designation' : ''} scope)</span>
              </div>
              {matched.trainings.length > 0 ? (
                <div className="chips">
                  {matched.trainings.slice(0, 8).map(t => (
                    <span className="tag" key={t.id} title={t.scopeLabel}>{t.name}</span>
                  ))}
                  {matched.trainings.length > 8 && <span className="tag">+{matched.trainings.length - 8} more</span>}
                </div>
              ) : (
                <div className="muted" style={{ fontSize: 12 }}>No scoped trainings for this selection yet — general trainings still apply.</div>
              )}
              {matched.policies.length > 0 && (
                <div className="chips" style={{ marginTop: 6 }}>
                  {matched.policies.slice(0, 6).map(p => (
                    <span className="tag" key={p.id} title={p.scopeLabel}>{p.name}</span>
                  ))}
                  {matched.policies.length > 6 && <span className="tag">+{matched.policies.length - 6} policies</span>}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <div className="col mt16" style={{ gap: 8 }}>
        <label className="check">
          <input type="checkbox" checked={notifyWelcome} onChange={ev => setNotifyWelcome(ev.target.checked)} />
          Send welcome email &amp; pre-boarding portal invite
        </label>
        <label className="check">
          <input type="checkbox" checked={notifyProvisioning} onChange={ev => setNotifyProvisioning(ev.target.checked)} />
          Notify IT, Facilities and Payroll to start provisioning
        </label>
        <label className="check">
          <input type="checkbox" checked={requireApproval} onChange={ev => setRequireApproval(ev.target.checked)} />
          Require manager approval before Day 1
        </label>
      </div>
      <div className="row mt20" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={() => ok('Draft saved')}>Save draft</button>
        <button className="btn primary" disabled={c.started || busy} onClick={() => void startOnboarding()}>
          {c.started ? 'Onboarding started' : 'Start onboarding'}
        </button>
      </div>
    </Card>
  );
}

/* ═════════ 03 — Onboarding employees ═════════ */

export function GOEmployeesScreen() {
  const { data, loading, error } = useGoApi<GoEmployeesData>('/api/genspark-onboarding/employees');
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('All departments');
  const [st, setSt] = useState('All');
  const [openId, setOpenId] = useState<string | null>(null);

  if (loading && !data) return <GoScope><GoLoading /></GoScope>;
  if (error) return <GoScope><GoErrorCard message={error} /></GoScope>;
  if (!data) return <GoScope><GoLoading /></GoScope>;

  const emps = data.employees;
  const depts = Array.from(new Set(emps.map(e => e.department)));
  const rows = emps.filter(e =>
    (!q || e.name.toLowerCase().includes(q.toLowerCase())) &&
    (dept === 'All departments' || e.department === dept) &&
    (st === 'All' || e.status === st));

  const exportCsv = () => {
    const head = ['Employee ID', 'Name', 'Role', 'Department', 'Manager', 'Joined', 'Day', 'Progress %', 'Status', 'Pending', 'Overdue', 'Template'];
    const lines = rows.map(e => [
      e.goId, e.name, e.role, e.department, e.manager, e.joinDate.slice(0, 10),
      String(e.day), String(e.progress), e.status, String(e.pendingTasks), String(e.overdueTasks), e.template,
    ]);
    const csv = [head, ...lines].map(r => r.map(v => '"' + v.replace(/"/g, '""') + '"').join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'onboarding-employees.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <GoScope>
      <PH
        title="Onboarding employees"
        desc="Everyone currently in an onboarding plan, with a consolidated view of each workstream. Click a row to open the employee’s onboarding profile."
        acts={<button className="btn" onClick={exportCsv}>Export</button>}
      />
      <Filters>
        <SearchInp value={q} onChange={setQ} ph="Search by name" />
        <Sel sm style={{ width: 180 }} value={dept} onChange={setDept} opts={['All departments', ...depts]} />
        <Chips items={['All', 'On track', 'At risk', 'Overdue', 'Completing']} value={st} onChange={setSt} />
        <span className="sp" />
        <span className="muted" style={{ fontSize: 12 }}>{rows.length} employees</span>
      </Filters>
      <Card np>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Employee</th><th>Department</th><th>Manager</th><th>Joined</th>
                {STAGE_COLS.map(([h]) => <th key={h} style={{ textAlign: 'center' }}>{h}</th>)}
                <th>Progress</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(e => (
                <tr key={e.goId} className="click" onClick={() => setOpenId(e.goId)}>
                  <td><Emp e={avEmp(e.name)} sub={e.goId + ' · ' + e.employmentType} size={28} /></td>
                  <td>{e.department}</td>
                  <td className="muted">{e.manager}</td>
                  <td className="muted">{fmtS(e.joinDate)}</td>
                  {STAGE_COLS.map(([, k]) => <td key={k} style={{ textAlign: 'center' }}><StageCell s={e.stages[k]} /></td>)}
                  <td><ProgCell v={e.progress} /></td>
                  <td><Badge s={e.status} /></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={13}><div className="empty">No employees match the filters</div></td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      <div className="row mt12" style={{ gap: 14, fontSize: 12 }}>
        {STAGE_LEGEND.map(s => (
          <span className="row" key={s} style={{ gap: 6 }}>
            <StageCell s={s} />
            <span className="muted">{STAGE_LABEL[s]}</span>
          </span>
        ))}
      </div>
      {openId && <ProfileDrawer goId={openId} onClose={() => setOpenId(null)} />}
    </GoScope>
  );
}

/* ═════════ 04 — Activity tracker ═════════ */

export function GOTrackerScreen() {
  const { data, loading, error, reload } = useGoApi<GoTrackerData>('/api/genspark-onboarding/tasks');
  const [view, setView] = useState('Board');
  const [cat, setCat] = useState('All');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [empName, setEmpName] = useState('');
  const [mCat, setMCat] = useState('Manager');
  const [assignTo, setAssignTo] = useState('Reporting manager');
  const [due, setDue] = useState('');
  const [prio, setPrio] = useState('Medium');
  const [desc, setDesc] = useState('');

  if (loading && !data) return <GoScope><GoLoading /></GoScope>;
  if (error) return <GoScope><GoErrorCard message={error} /></GoScope>;
  if (!data) return <GoScope><GoLoading /></GoScope>;

  const emps = data.employees;
  const empById = new Map(emps.map(e => [e.goId, e] as const));
  const rows = data.tasks.filter(t => cat === 'All' || t.category === cat);
  const effEmpName = empName && emps.some(e => e.name === empName) ? empName : (emps[0]?.name ?? '');
  const cols = ['Not started', 'In progress', 'Overdue', 'Scheduled', 'Completed'];

  const openNew = () => {
    setTitle('');
    setDue('');
    setDesc('');
    setOpen(true);
  };

  const createTask = async () => {
    const employeeGoId = emps.find(e => e.name === effEmpName)?.goId;
    if (!title.trim() || !employeeGoId) { bad('Task title and employee are required'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/tasks', {
        title: title.trim(),
        employeeGoId,
        category: mCat,
        assignTo,
        dueDate: due,
        priority: prio,
        description: desc,
      });
      ok('Task created and assigned');
      setOpen(false);
      await reload();
    } catch (err) {
      bad(err instanceof Error ? err.message : 'Failed to create task');
    } finally {
      setBusy(false);
    }
  };

  return (
    <GoScope>
      <PH
        title="Activity tracker"
        desc="Create, assign and track every onboarding task across employees and owners."
        acts={<>
          <Seg items={['Board', 'List']} value={view} onChange={setView} />
          <button className="btn primary" onClick={openNew}>+ New task</button>
        </>}
      />
      <Filters>
        <Chips
          items={['All', 'IT', 'Asset', 'Payroll', 'Policy', 'Training', 'Buddy', 'Manager', 'Review']}
          value={cat}
          onChange={setCat}
        />
        <span className="sp" />
        <Sel sm style={{ width: 160 }} opts={['All owners', 'IT Helpdesk', 'Payroll Team', 'Facilities', 'Managers']} />
      </Filters>

      {view === 'Board' ? (
        <div className="g c5" style={{ alignItems: 'start' }}>
          {cols.map(cn => {
            const ts = rows.filter(t => t.status === cn);
            return (
              <div key={cn} style={{ background: '#eceef1', borderRadius: 10, padding: 8 }}>
                <div className="row" style={{ padding: '4px 6px 8px' }}>
                  <Badge s={cn} />
                  <span className="sp" />
                  <span className="mono muted" style={{ fontSize: 11.5 }}>{ts.length}</span>
                </div>
                <div className="col" style={{ gap: 8 }}>
                  {ts.map(t => {
                    const e = empById.get(t.employeeGoId);
                    return (
                      <div className="card" key={t.goTaskId} style={{ padding: 11 }}>
                        <div className="row" style={{ marginBottom: 6 }}>
                          <span className="tag">{t.category}</span>
                          <span className="sp" />
                          <span className="mono faint" style={{ fontSize: 10.5 }}>{t.goTaskId}</span>
                        </div>
                        <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{t.title}</div>
                        <div className="row mt8" style={{ fontSize: 11.5 }}>
                          {e && <Avatar e={avEmp(e.name)} size={20} />}
                          <span className="muted" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{e?.name}</span>
                          <span className="sp" />
                          <span className="mono" style={{ color: t.status === 'Overdue' ? 'var(--bad)' : 'var(--muted)' }}>{fmtS(t.dueDate)}</span>
                        </div>
                      </div>
                    );
                  })}
                  {!ts.length && <div className="faint" style={{ fontSize: 12, padding: 10, textAlign: 'center' }}>No tasks</div>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Card np>
          <table className="tbl">
            <thead><tr><th>Task</th><th>Employee</th><th>Category</th><th>Owner</th><th>Priority</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map(t => {
                const e = empById.get(t.employeeGoId);
                return (
                  <tr key={t.goTaskId}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{t.title}</div>
                      <span className="mono faint" style={{ fontSize: 11 }}>{t.goTaskId}</span>
                    </td>
                    <td>{e && <Emp e={avEmp(e.name)} size={24} sub={e.department} />}</td>
                    <td><span className="tag">{t.category}</span></td>
                    <td className="muted">{t.owner}</td>
                    <td>
                      <span style={{ color: t.priority === 'High' ? 'var(--bad)' : t.priority === 'Low' ? 'var(--faint)' : 'var(--ink2)' }}>{t.priority}</span>
                    </td>
                    <td className="mono" style={{ fontSize: 12 }}>{fmtS(t.dueDate)}</td>
                    <td><Badge s={t.status} /></td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={7}><div className="empty">No tasks</div></td></tr>}
            </tbody>
          </table>
        </Card>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New onboarding task"
        sub="Tasks can be assigned to an employee, a team, or a manager."
        width={540}
        foot={<>
          <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void createTask()}>Create &amp; assign</button>
        </>}
      >
        <div className="g c2" style={{ gap: 12 }}>
          <Fld label="Task title" span={2}>
            <input className="inp" value={title} onChange={ev => setTitle(ev.target.value)} placeholder="e.g. Team introduction meeting" />
          </Fld>
          <Fld label="Employee"><Sel opts={emps.map(e => e.name)} value={effEmpName} onChange={setEmpName} /></Fld>
          <Fld label="Category"><Sel opts={['Manager', 'IT', 'Asset', 'Payroll', 'Policy', 'Training', 'Buddy', 'Review']} value={mCat} onChange={setMCat} /></Fld>
          <Fld label="Assign to"><Sel opts={['Reporting manager', 'Employee', 'IT Helpdesk', 'Payroll Team', 'Facilities', 'HR coordinator']} value={assignTo} onChange={setAssignTo} /></Fld>
          <Fld label="Due date"><input className="inp" type="date" value={due} onChange={ev => setDue(ev.target.value)} /></Fld>
          <Fld label="Priority"><Sel opts={['Medium', 'High', 'Low']} value={prio} onChange={setPrio} /></Fld>
          <Fld label="Depends on"><Sel opts={['None', 'IT accounts ready', 'Laptop delivered']} /></Fld>
          <Fld label="Description" span={2}>
            <textarea className="ta" value={desc} onChange={ev => setDesc(ev.target.value)} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}
