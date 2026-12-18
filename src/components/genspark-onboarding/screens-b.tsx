'use client';

/**
 * GENSPARK ONBOARDING — screens B (ported 1:1 from the approved prototype
 * ob-screens-b.jsx). All business data comes from the
 * /api/genspark-onboarding/* endpoints; only static UI label arrays (option
 * lists, table headers, the Engineering default-account-bundle preview and
 * the static policy preview copy) are inline.
 *
 *  · GOAssetsITScreen — screen 05 "Assets & IT": IT account provisioning +
 *    asset allocation tabs, provisioning queue, allocate-asset modal.
 *  · GOPayrollScreen  — screen 06 "Payroll setup": new-joiner list, salary
 *    structure, bank + statutory details, submit for Finance approval.
 *  · GOPolicyScreen   — screen 07 "Policy acknowledgement": library,
 *    acknowledgement matrix, employee preview + acknowledge, publish.
 *  · GOTrainingScreen — screen 08 "Training & induction": induction session
 *    cards, role-specific training matrix, employee progress.
 *  · GOBuddyScreen    — screen 09 "Manager & buddy": pairings, available
 *    buddies, assign-buddy modal, manager-led 30-day checklist.
 *  · GOReviewsScreen  — screen 10 "Follow-up reviews": cadence plan, review
 *    table with Seg filter, schedule / reschedule modals.
 */
import { useMemo, useState } from 'react';
import {
  Badge, Card, Chips, Emp, Fld, GoScope, Kpi, Modal, PH, Prog, ProgCell,
  Sel, Seg, StageCell, Tabs, bad, fmtS, goPost, ok, useGoApi,
} from './bits';

// ─── payload contracts ─────────────────────────────────────────
export interface GoItProvision {
  goId: string; name: string; department: string; email: string; joinDate: string;
  emailStatus: string; ssoStatus: string; slackStatus: string; appsStatus: string; vpnStatus: string;
  applications: string;
}
export interface GoAssetAllocation {
  id: string; assetTag: string; assetType: string; assetDetails: string;
  employeeGoId: string; employee: string; employeeLocation: string;
  status: string; tracking: string;
}
export interface GoInventoryAsset {
  id: string; assetTag: string; name: string; category: string;
  brand: string | null; model: string | null; status: string;
}
export interface GoAssetsItPayload {
  itKpis: { accountsRequested: number; provisioned: number; awaitingIt: number; slaBreached: number };
  provisions: GoItProvision[];
  assetKpis: { allocated: number; inTransit: number; requested: number; delayed: number };
  allocations: GoAssetAllocation[];
  activity: Array<{ text: string; actor: string; tone: string; at: string }>;
  inventory: GoInventoryAsset[];
  employees: Array<{ goId: string; name: string }>;
}

export interface GoPayComponent { component: string; type: string; amount: string }
export interface GoPayBank { holder: string; account: string; ifsc: string; bank: string }
export interface GoStatutoryItem { item: string; value: string; status: string }
export interface GoPayrollRow {
  employeeGoId: string; name: string; location: string; joinDate: string; status: string;
  payGroup: string; currency: string; annualCtc: string; payFrequency: string;
  effectiveFrom: string | null; firstPayRun: string; costCentre: string; paymentMode: string;
  components: GoPayComponent[]; bank: GoPayBank | null; statutory: GoStatutoryItem[];
}
export interface GoPayrollPayload { rows: GoPayRow[]; nextPayRun: string }

export interface GoPolicyRow {
  id: string; name: string; version: string; appliesTo: string;
  totalAck: number; doneAck: number; sourceModule: string;
}
export interface GoPolicyMatrixRow {
  goId: string; name: string; department: string; cells: string[]; stagePolicy: string;
}
export interface GoPoliciesPayload {
  kpis: { policiesInPack: number; acknowledged: number; target: number; pending: number; pastDue: number };
  policies: GoPolicyRow[];
  matrix: GoPolicyMatrixRow[];
  employees: Array<{ goId: string; name: string }>;
}

export interface GoTrainingSession {
  id: string; title: string; host: string; date: string; time: string;
  location: string; enrolled: number; capacity: number; status: string;
}
export interface GoDeptTraining { id: string; name: string; category: string; duration: string; kind: string }
export interface GoRoleMatrixRow {
  departmentId: string; department: string; roleId: string; role: string;
  deptTrainings: GoDeptTraining[]; assigned: number; completed: number;
}
export interface GoTrainingProgress {
  goId: string; name: string; department: string;
  induction: number; roleTraining: number; compliance: number;
  nextItem: string | null; stage: string; tasksAssigned: number;
}
export interface GoTrainingPayload {
  kpis: { upcomingSessions: number; nextSession: string; inductionCompletion: number; roleTrainingCompletion: number; overdueModules: number };
  sessions: GoTrainingSession[];
  roleMatrix: GoRoleMatrixRow[];
  progress: GoTrainingProgress[];
  departments: Array<{ id: string; name: string }>;
}

export interface GoBuddyPairing {
  goId: string; name: string; department: string; buddy: string;
  joinDate: string; day: number; checkins: number | null;
}
export interface GoBuddyOption {
  id: string; name: string; title: string; current: number;
  capacity: number; rating: number; hue: number;
}
export interface GoManagerCheckRow {
  goId: string; name: string; manager: string; day: number;
  overdue: number; steps: string[]; status: string;
}
export interface GoBuddyPayload {
  pairings: GoBuddyPairing[];
  buddies: GoBuddyOption[];
  unassignedCount: number;
  unassigned: Array<{ goId: string; name: string }>;
  managerChecklist: GoManagerCheckRow[];
}

export interface GoReviewRow {
  id: string; employeeGoId: string; employee: string; day: number;
  reviewType: string; reviewerType: string; reviewer: string;
  date: string; status: string;
}
export interface GoReviewsPayload {
  kpis: { dueThisWeek: number; completed30: number; missed: number; avgSentiment: number };
  cadence: Array<{ day: string; type: string; who: string }>;
  reviews: GoReviewRow[];
}

/** Lite employee reference (from /api/genspark-onboarding/employees). */
export interface GoEmpRef { goId: string; name: string; department: string }
export interface GoEmpRefPayload { employees: GoEmpRef[] }

// ─── shared helpers ────────────────────────────────────────────
/** Loading / error gate rendered inside <GoScope> while the screen loads. */
function GoGate({ error, reload }: { error: string | null; reload: () => Promise<void> }) {
  if (error) {
    return (
      <div className="card">
        <div className="empty">
          {error}
          {' '}·{' '}
          <button className="link" type="button" onClick={() => void reload()}>Retry</button>
        </div>
      </div>
    );
  }
  return <div className="empty">Loading…</div>;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : 'Request failed';
}

/** Compact relative time for the IT activity feed ("2h ago", "1d ago"). */
function relTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 0) return 'just now';
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function withCurrent(cur: string, base: string[]): string[] {
  return [...new Set([cur, ...base].filter(Boolean))];
}

// ─── screen 05: Assets & IT ────────────────────────────────────
const IT_BUNDLE: Array<[string, string]> = [
  ['Google Workspace mailbox', 'Auto'],
  ['Okta SSO + MFA enrolment', 'Auto'],
  ['Slack, Zoom, Notion', 'Auto'],
  ['GitHub org membership', 'Manager approval'],
  ['AWS (read-only dev)', 'Manager approval'],
  ['Production access', 'Security approval'],
];
const PROVISION_VIEWS = ['All systems', 'Email & SSO', 'Collaboration', 'Business apps', 'VPN'];
const ASSET_TYPE_FILTERS = ['All', 'Laptop', 'Access card', 'Mobile', 'Monitor'];
const ASSET_TYPES = ['Laptop', 'Access card', 'Mobile', 'Monitor', 'Headset', 'Other'];
const DELIVERY_METHODS = ['Courier to home', 'Collect at office', 'Desk setup'];

function invLabel(a: GoInventoryAsset): string {
  return `${a.assetTag} · ${a.name}${a.model ? ' · ' + a.model : ''}`;
}

export function GOAssetsITScreen() {
  const { data, error, reload } = useGoApi<GoAssetsItPayload>('/api/genspark-onboarding/assets-it');
  const [tab, setTab] = useState('it');
  const [typeFilter, setTypeFilter] = useState('All');
  const [assignOpen, setAssignOpen] = useState(false);
  const [empName, setEmpName] = useState('');
  const [assetType, setAssetType] = useState(ASSET_TYPES[0]);
  const [assetLabel, setAssetLabel] = useState('');
  const [delivery, setDelivery] = useState(DELIVERY_METHODS[0]);
  const [handover, setHandover] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  if (error && !data) return <GoScope><GoGate error={error} reload={reload} /></GoScope>;
  if (!data) return <GoScope><GoGate error={null} reload={reload} /></GoScope>;

  const pendingTarget =
    data.provisions.find(p =>
      [p.emailStatus, p.ssoStatus, p.slackStatus, p.appsStatus, p.vpnStatus].some(s => s !== 'Active')) ??
    data.provisions[0] ?? data.employees[0];

  async function newAccessRequest() {
    if (!pendingTarget) { bad('No employees to provision'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/assets-it', {
        action: 'provision_request', employeeGoId: pendingTarget.goId,
      });
      ok('Provisioning request sent to IT Helpdesk');
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function manageCredentials(p: GoItProvision) {
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/assets-it', {
        action: 'manage_credentials', employeeGoId: p.goId,
      });
      ok(`Credentials sent securely to ${p.name}`);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  function openAssign() {
    setEmpName(data.employees[0]?.name ?? '');
    setAssetType(ASSET_TYPES[0]);
    setAssetLabel(data.inventory.length ? invLabel(data.inventory[0]) : '');
    setDelivery(DELIVERY_METHODS[0]);
    setHandover('');
    setNotes('');
    setAssignOpen(true);
  }

  async function submitAllocate() {
    const emp = data.employees.find(e => e.name === empName);
    const asset = data.inventory.find(i => invLabel(i) === assetLabel);
    if (!emp || !asset) { bad('Select an employee and an inventory asset'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/assets-it', {
        action: 'allocate_asset', employeeGoId: emp.goId, assetId: asset.id,
        deliveryMethod: delivery, notes,
      });
      ok('Asset allocated · handover form sent');
      setAssignOpen(false);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const filteredAllocations = data.allocations.filter(a => typeFilter === 'All' || a.assetType === typeFilter);
  const fulfilment = Math.round(data.itKpis.provisioned / Math.max(1, data.itKpis.accountsRequested) * 100);

  return (
    <GoScope>
      <PH
        title="Assets & IT"
        desc="Provision accounts and allocate equipment so new hires are productive from Day 1."
        acts={tab === 'it'
          ? <button className="btn primary" disabled={busy} onClick={() => void newAccessRequest()}>+ New access request</button>
          : <button className="btn primary" onClick={openAssign}>+ Allocate asset</button>}
      />
      <Tabs
        items={[
          ['it', 'IT account provisioning', data.provisions.length],
          ['asset', 'Asset allocation', data.allocations.length],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'it' ? (
        <>
          <div className="g c4">
            <Kpi l="Accounts requested" v={data.itKpis.accountsRequested} />
            <Kpi l="Provisioned" v={data.itKpis.provisioned} f={`${fulfilment}% fulfilment`} />
            <Kpi l="Awaiting IT" v={data.itKpis.awaitingIt} tone="warn" />
            <Kpi l="SLA breached" v={data.itKpis.slaBreached} tone="bad" f="SLA: 2 business days before joining" />
          </div>
          <Card np className="mt16" title="Provisioning queue" acts={<Sel sm opts={PROVISION_VIEWS} style={{ width: 160 }} />}>
            <table className="tbl">
              <thead><tr><th>Employee</th><th>Joining</th><th>Email</th><th>SSO / MFA</th><th>Slack & Zoom</th><th>Role apps</th><th>VPN</th><th>Applications</th><th></th></tr></thead>
              <tbody>
                {data.provisions.map(p => (
                  <tr key={p.goId}>
                    <td><Emp e={{ name: p.name }} sub={p.email} size={28} /></td>
                    <td className="muted">{fmtS(p.joinDate)}</td>
                    {[p.emailStatus, p.ssoStatus, p.slackStatus, p.appsStatus, p.vpnStatus].map((s, i) => (
                      <td key={i}><Badge s={s} /></td>
                    ))}
                    <td className="muted" style={{ fontSize: 12 }}>{p.applications}</td>
                    <td><button className="btn sm" onClick={() => void manageCredentials(p)}>Manage</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <div className="g c2 mt16">
            <Card title="Default account bundle — Engineering">
              {IT_BUNDLE.map(([account, approval]) => (
                <div className="row" key={account} style={{ padding: '7px 0', borderBottom: '1px solid var(--line2)' }}>
                  <span style={{ flex: 1 }}>{account}</span>
                  <span className="tag">{approval}</span>
                </div>
              ))}
            </Card>
            <Card title="Recent activity" np>
              {data.activity.map((x, i) => (
                <div className="list-row" key={i}>
                  <span className="dot" style={{ background: x.tone === 'bad' ? 'var(--bad)' : 'var(--ok)' }} />
                  <div style={{ flex: 1 }}>
                    <div>{x.text}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{x.actor}</div>
                  </div>
                  <span className="muted" style={{ fontSize: 12 }}>{relTime(x.at)}</span>
                </div>
              ))}
            </Card>
          </div>
        </>
      ) : (
        <>
          <div className="g c4">
            <Kpi l="Assets allocated" v={data.assetKpis.allocated} />
            <Kpi l="In transit" v={data.assetKpis.inTransit} />
            <Kpi l="Requested" v={data.assetKpis.requested} tone="warn" />
            <Kpi l="Delayed" v={data.assetKpis.delayed} tone="bad" />
          </div>
          <Card np className="mt16" title="Asset assignments" acts={<Chips items={ASSET_TYPE_FILTERS} value={typeFilter} onChange={setTypeFilter} />}>
            <table className="tbl">
              <thead><tr><th>Asset ID</th><th>Type</th><th>Model / details</th><th>Assigned to</th><th>Status</th><th>Tracking / notes</th><th></th></tr></thead>
              <tbody>
                {filteredAllocations.map(a => (
                  <tr key={a.id}>
                    <td className="mono" style={{ fontSize: 12 }}>{a.assetTag}</td>
                    <td>{a.assetType}</td>
                    <td>{a.assetDetails}</td>
                    <td><Emp e={{ name: a.employee }} sub={a.employeeLocation} size={24} /></td>
                    <td><Badge s={a.status} /></td>
                    <td className="muted" style={{ fontSize: 12 }}>{a.tracking}</td>
                    <td><button className="btn sm ghost" onClick={() => ok('Allocation edit queued')}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
      <Modal
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        title="Allocate asset"
        width={500}
        foot={<>
          <button className="btn" onClick={() => setAssignOpen(false)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void submitAllocate()}>Allocate</button>
        </>}
      >
        <div className="g c2" style={{ gap: 12 }}>
          <Fld label="Employee" span={2}>
            <Sel opts={data.employees.map(e => e.name)} value={empName} onChange={setEmpName} />
          </Fld>
          <Fld label="Asset type">
            <Sel opts={ASSET_TYPES} value={assetType} onChange={setAssetType} />
          </Fld>
          <Fld label="Asset from inventory">
            <Sel opts={data.inventory.map(invLabel)} value={assetLabel} onChange={setAssetLabel} />
          </Fld>
          <Fld label="Delivery method">
            <Sel opts={DELIVERY_METHODS} value={delivery} onChange={setDelivery} />
          </Fld>
          <Fld label="Expected handover">
            <input className="inp" type="date" value={handover} onChange={e => setHandover(e.target.value)} />
          </Fld>
          <Fld label="Notes" span={2}>
            <textarea className="ta" placeholder="Accessories, delivery address…" value={notes} onChange={e => setNotes(e.target.value)} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}

// ─── screen 06: Payroll setup ──────────────────────────────────
const CURRENCIES = ['EUR', 'GBP', 'INR', 'USD'];
const PAY_FREQUENCIES = ['Monthly', 'Bi-weekly'];
const PAYMENT_MODES = ['Bank transfer', 'Cheque'];

interface GoPayrollDraft {
  payGroup: string; currency: string; annualCtc: string; payFrequency: string;
  effectiveFrom: string; firstPayRun: string; costCentre: string; paymentMode: string;
}

function draftOf(r: GoPayrollRow): GoPayrollDraft {
  return {
    payGroup: r.payGroup,
    currency: r.currency,
    annualCtc: r.annualCtc,
    payFrequency: r.payFrequency,
    effectiveFrom: r.effectiveFrom ? r.effectiveFrom.slice(0, 10) : '',
    firstPayRun: r.firstPayRun,
    costCentre: r.costCentre,
    paymentMode: r.paymentMode,
  };
}

export function GOPayrollScreen() {
  const { data, error, reload } = useGoApi<GoPayrollPayload>('/api/genspark-onboarding/payroll');
  const [selGoId, setSelGoId] = useState<string | null>(null);
  const [draftState, setDraftState] = useState<{ key: string; value: GoPayrollDraft } | null>(null);
  const [busy, setBusy] = useState(false);

  const row = useMemo(
    () => (data && data.rows.length ? data.rows.find(r => r.employeeGoId === selGoId) ?? data.rows[0] : null),
    [data, selGoId],
  );
  // draft is derived synchronously per selected employee (no stale flash on switch)
  const draft = row && draftState && draftState.key === row.employeeGoId
    ? draftState.value
    : row ? draftOf(row) : null;

  const ph = (
    <PH
      title="Payroll setup"
      desc="Configure salary structure, bank details and statutory registrations before the first pay run."
      acts={data ? <span className="tag">{data.nextPayRun}</span> : undefined}
    />
  );

  if (error && !data) return <GoScope><GoGate error={error} reload={reload} /></GoScope>;
  if (!data || !row || !draft) {
    return (
      <GoScope>
        {ph}
        {data ? <div className="empty">No new joiners pending payroll setup.</div> : <GoGate error={null} reload={reload} />}
      </GoScope>
    );
  }

  function updateDraft(patch: Partial<GoPayrollDraft>) {
    if (!row || !draft) return;
    setDraftState({ key: row.employeeGoId, value: { ...draft, ...patch } });
  }

  async function save(action: 'save' | 'submit') {
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/payroll', {
        employeeGoId: row.employeeGoId,
        action,
        payGroup: draft.payGroup,
        currency: draft.currency,
        annualCtc: draft.annualCtc,
        payFrequency: draft.payFrequency,
        costCentre: draft.costCentre,
        paymentMode: draft.paymentMode,
      });
      ok(action === 'submit' ? 'Payroll profile submitted for Finance approval' : 'Payroll draft saved');
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const payGroups = [...new Set(data.rows.map(r => r.payGroup))];
  const costCentres = [...new Set(data.rows.map(r => r.costCentre))];
  const firstPayRuns = [...new Set(data.rows.map(r => r.firstPayRun))];
  const gross = row.components.reduce((a, c) => a + (parseFloat(c.amount.replace(/,/g, '')) || 0), 0);
  const grossFmt = gross.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pendingStatutory = row.statutory.filter(s => s.status === 'Pending' || s.status === 'Awaiting').length;

  return (
    <GoScope>
      {ph}
      <div className="g" style={{ gridTemplateColumns: '280px minmax(0,1fr)', alignItems: 'start' }}>
        <Card title="New joiners" np>
          {data.rows.map(r => (
            <div
              key={r.employeeGoId}
              className="list-row"
              onClick={() => setSelGoId(r.employeeGoId)}
              style={{ cursor: 'pointer', background: r.employeeGoId === row.employeeGoId ? 'var(--accent-soft)' : undefined }}
            >
              <Emp e={{ name: r.name }} size={28} sub={`${r.location} · ${fmtS(r.joinDate)}`} />
              <span className="sp" />
              <Badge s={r.status} />
            </div>
          ))}
        </Card>
        <div className="col" style={{ gap: 16 }}>
          <Card
            title={`Salary & payroll — ${row.name}`}
            sub={row.employeeGoId}
            acts={<button className="btn sm" onClick={() => ok('Offer details copied into payroll profile')}>Copy from offer</button>}
          >
            <div className="g c4" style={{ gap: 12 }}>
              <Fld label="Pay group">
                <Sel opts={withCurrent(draft.payGroup, payGroups)} value={draft.payGroup} onChange={v => updateDraft({ payGroup: v })} />
              </Fld>
              <Fld label="Currency">
                <Sel opts={withCurrent(draft.currency, CURRENCIES)} value={draft.currency} onChange={v => updateDraft({ currency: v })} />
              </Fld>
              <Fld label="Annual CTC">
                <input className="inp" value={draft.annualCtc} onChange={e => updateDraft({ annualCtc: e.target.value })} />
              </Fld>
              <Fld label="Pay frequency">
                <Sel opts={withCurrent(draft.payFrequency, PAY_FREQUENCIES)} value={draft.payFrequency} onChange={v => updateDraft({ payFrequency: v })} />
              </Fld>
              <Fld label="Effective from">
                <input className="inp" type="date" value={draft.effectiveFrom} onChange={e => updateDraft({ effectiveFrom: e.target.value })} />
              </Fld>
              <Fld label="First pay run">
                <Sel opts={withCurrent(draft.firstPayRun, firstPayRuns)} value={draft.firstPayRun} onChange={v => updateDraft({ firstPayRun: v })} />
              </Fld>
              <Fld label="Cost centre">
                <Sel opts={withCurrent(draft.costCentre, costCentres)} value={draft.costCentre} onChange={v => updateDraft({ costCentre: v })} />
              </Fld>
              <Fld label="Payment mode">
                <Sel opts={withCurrent(draft.paymentMode, PAYMENT_MODES)} value={draft.paymentMode} onChange={v => updateDraft({ paymentMode: v })} />
              </Fld>
            </div>
            <div className="section-t mt20">Monthly components</div>
            <table className="tbl card" style={{ borderRadius: 8, overflow: 'hidden' }}>
              <thead><tr><th>Component</th><th>Type</th><th className="num">{`Amount (${row.currency})`}</th></tr></thead>
              <tbody>
                {row.components.map(c => (
                  <tr key={c.component}>
                    <td>{c.component}</td>
                    <td><span className="tag">{c.type}</span></td>
                    <td className="num mono">{c.amount}</td>
                  </tr>
                ))}
                <tr><td><b>Gross monthly</b></td><td></td><td className="num mono"><b>{grossFmt}</b></td></tr>
              </tbody>
            </table>
          </Card>
          <div className="g c2">
            <Card title="Bank details" acts={<Badge s="Verified" />}>
              <div className="g c2" style={{ gap: 12 }}>
                <Fld label="Account holder" span={2}>
                  <input className="inp" key={`${row.employeeGoId}-holder`} defaultValue={row.bank?.holder ?? ''} />
                </Fld>
                <Fld label="Account number" span={2}>
                  <input className="inp mono" key={`${row.employeeGoId}-account`} defaultValue={row.bank?.account ?? ''} />
                </Fld>
                <Fld label="IFSC">
                  <input className="inp mono" key={`${row.employeeGoId}-ifsc`} defaultValue={row.bank?.ifsc ?? ''} />
                </Fld>
                <Fld label="Bank">
                  <input className="inp" key={`${row.employeeGoId}-bank`} defaultValue={row.bank?.bank ?? ''} />
                </Fld>
              </div>
            </Card>
            <Card title="Statutory details" acts={<Badge s="Pending">{`${pendingStatutory} pending`}</Badge>}>
              {row.statutory.map(s => (
                <div className="row" key={s.item} style={{ padding: '8px 0', borderBottom: '1px solid var(--line2)' }}>
                  <div style={{ flex: 1 }}>
                    <div>{s.item}</div>
                    <div className="muted mono" style={{ fontSize: 11.5 }}>{s.value}</div>
                  </div>
                  <Badge s={s.status} />
                </div>
              ))}
            </Card>
          </div>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" disabled={busy} onClick={() => void save('save')}>Save draft</button>
            <button className="btn primary" disabled={busy} onClick={() => void save('submit')}>Submit for approval</button>
          </div>
        </div>
      </div>
    </GoScope>
  );
}

// ─── screen 07: Policy acknowledgement ─────────────────────────
const POLICY_APPLIES = ['All employees', 'Sales, Finance, Legal'];
const POLICY_SECTIONS: Array<[string, string]> = [
  ['1. Purpose', 'This policy sets out the standards of behaviour expected of everyone who works at Tech Globe, and explains how we protect our people, customers and information.'],
  ['2. Scope', 'It applies to all employees, contractors and interns, in every location, from their first day of employment.'],
  ['3. Your responsibilities', 'Act with integrity, treat colleagues with respect, safeguard confidential information, and raise concerns through the channels described in section 6.'],
  ['4. Reporting concerns', 'Concerns can be raised with your manager, HR Business Partner, or anonymously via the Speak Up line.'],
];

export function GOPolicyScreen() {
  const { data, error, reload } = useGoApi<GoPoliciesPayload>('/api/genspark-onboarding/policies');
  const [preview, setPreview] = useState<GoPolicyRow | null>(null);
  const [agree, setAgree] = useState(false);
  const [pubOpen, setPubOpen] = useState(false);
  const [pubName, setPubName] = useState('');
  const [pubVersion, setPubVersion] = useState('');
  const [pubApplies, setPubApplies] = useState(POLICY_APPLIES[0]);
  const [busy, setBusy] = useState(false);

  if (error && !data) return <GoScope><GoGate error={error} reload={reload} /></GoScope>;
  if (!data) return <GoScope><GoGate error={null} reload={reload} /></GoScope>;

  const ackRate = Math.round(data.kpis.acknowledged / Math.max(1, data.kpis.target) * 100);

  async function remind() {
    setBusy(true);
    try {
      const res = await goPost<{ ok: boolean; reminded: number }>('/api/genspark-onboarding/policies', { action: 'remind' });
      ok(`Reminders sent to ${res.reminded} employees`);
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    if (!pubName.trim()) { bad('Policy name is required'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/policies', {
        action: 'publish', policyName: pubName, version: pubVersion, appliesTo: pubApplies,
      });
      ok('Policy published to onboarding pack');
      setPubOpen(false);
      setPubName('');
      setPubVersion('');
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function acknowledge() {
    if (!preview) return;
    const emp = data.matrix[0] ?? data.employees[0];
    if (!emp) { bad('No employees to acknowledge for'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/policies', {
        action: 'acknowledge', employeeGoId: emp.goId, policyId: preview.id,
      });
      ok('Policy acknowledged');
      setPreview(null);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <GoScope>
      <PH
        title="Policy acknowledgement"
        desc="Publish policies to new hires, track who has read and acknowledged them, and send reminders."
        acts={<>
          <button className="btn" disabled={busy} onClick={() => void remind()}>Remind pending</button>
          <button className="btn primary" onClick={() => setPubOpen(true)}>+ Publish policy</button>
        </>}
      />
      <div className="g c4">
        <Kpi l="Policies in onboarding pack" v={data.kpis.policiesInPack} />
        <Kpi l="Acknowledged" v={data.kpis.acknowledged} unit={`/ ${data.kpis.target}`} f={`${ackRate}% acknowledgement rate`} />
        <Kpi l="Pending" v={data.kpis.pending} tone="warn" />
        <Kpi l="Past due" v={data.kpis.pastDue} tone="bad" />
      </div>
      <div className="g mt16" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.25fr)' }}>
        <Card title="Policy library" np>
          <table className="tbl">
            <thead><tr><th>Policy</th><th>Applies to</th><th>Ack.</th><th></th></tr></thead>
            <tbody>
              {data.policies.map(p => (
                <tr key={p.id}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{p.name}</div>
                    <span className="mono faint" style={{ fontSize: 11 }}>{p.version}</span>
                  </td>
                  <td className="muted" style={{ fontSize: 12 }}>{p.appliesTo}</td>
                  <td>
                    <div className="row">
                      <Prog v={Math.round(p.doneAck / Math.max(1, p.totalAck) * 100)} w={50} />
                      <span className="mono" style={{ fontSize: 11.5 }}>{p.doneAck}/{p.totalAck}</span>
                    </div>
                  </td>
                  <td><button className="btn sm" onClick={() => { setPreview(p); setAgree(false); }}>Preview</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Acknowledgement matrix" np>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Employee</th>
                  {data.policies.map(p => (
                    <th key={p.id} style={{ textAlign: 'center' }} title={p.name}>{p.name.split(' ')[0]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.matrix.map(m => (
                  <tr key={m.goId}>
                    <td><Emp e={{ name: m.name }} size={24} sub={m.department} /></td>
                    {m.cells.map((c, j) => (
                      <td key={j} style={{ textAlign: 'center' }}><StageCell s={c} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Modal
        open={!!preview}
        onClose={() => setPreview(null)}
        width={640}
        title={preview?.name}
        sub="Employee view · Effective 01 Oct 2026 · 6 min read"
        foot={<>
          <span className="muted" style={{ marginRight: 'auto', fontSize: 12 }}>Acknowledgement is timestamped and stored in the employee file.</span>
          <button className="btn" onClick={() => setPreview(null)}>Close</button>
          <button className="btn primary" disabled={!agree || busy} onClick={() => void acknowledge()}>Acknowledge</button>
        </>}
      >
        <div style={{ lineHeight: 1.65, color: 'var(--ink2)', maxHeight: 300, overflow: 'auto', paddingRight: 8 }}>
          {POLICY_SECTIONS.map(([h, t], i) => (
            <div key={h}>
              <h4 style={i === 0 ? { marginBottom: 6 } : { margin: '14px 0 6px' }}>{h}</h4>
              <p>{t}</p>
            </div>
          ))}
        </div>
        <div className="divider" />
        <label className="check">
          <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} />
          I have read and understood this policy and agree to comply with it.
        </label>
      </Modal>

      <Modal
        open={pubOpen}
        onClose={() => setPubOpen(false)}
        title="Publish policy"
        width={460}
        foot={<>
          <button className="btn" onClick={() => setPubOpen(false)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void publish()}>Publish</button>
        </>}
      >
        <div className="col" style={{ gap: 12 }}>
          <Fld label="Policy name">
            <input className="inp" value={pubName} onChange={e => setPubName(e.target.value)} placeholder="Policy title" />
          </Fld>
          <Fld label="Version">
            <input className="inp" value={pubVersion} onChange={e => setPubVersion(e.target.value)} placeholder="v1.0" />
          </Fld>
          <Fld label="Applies to">
            <Sel opts={POLICY_APPLIES} value={pubApplies} onChange={setPubApplies} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}

// ─── screen 08: Training & induction ───────────────────────────
function chipParts(iso: string): { day: string; month: string } {
  const d = new Date(iso);
  return {
    day: d.toLocaleDateString('en-GB', { day: '2-digit' }),
    month: d.toLocaleDateString('en-GB', { month: 'short' }),
  };
}

export function GOTrainingScreen() {
  const { data, error, reload } = useGoApi<GoTrainingPayload>('/api/genspark-onboarding/training');
  const emps = useGoApi<GoEmpRefPayload>('/api/genspark-onboarding/employees');
  const [tab, setTab] = useState('induction');
  const [schedOpen, setSchedOpen] = useState(false);
  const [sTitle, setSTitle] = useState('');
  const [sHost, setSHost] = useState('');
  const [sDate, setSDate] = useState('');
  const [sTime, setSTime] = useState('10:00–11:00');
  const [sLoc, setSLoc] = useState('Virtual · Zoom');
  const [sCap, setSCap] = useState('20');
  const [assignRm, setAssignRm] = useState<GoRoleMatrixRow | null>(null);
  const [aEmp, setAEmp] = useState('');
  const [aTraining, setATraining] = useState('');
  const [aDue, setADue] = useState('');
  const [busy, setBusy] = useState(false);

  if (error && !data) return <GoScope><GoGate error={error} reload={reload} /></GoScope>;
  if (!data) return <GoScope><GoGate error={null} reload={reload} /></GoScope>;

  const employees = emps.data?.employees ?? [];

  async function schedule() {
    if (!sTitle.trim() || !sDate) { bad('Title and date are required'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/training', {
        action: 'schedule_session',
        title: sTitle,
        host: sHost,
        date: sDate,
        time: sTime,
        location: sLoc,
        capacity: parseInt(sCap, 10) || 20,
      });
      ok('Session scheduled · invites sent');
      setSchedOpen(false);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  function openAssign(rm: GoRoleMatrixRow) {
    const deptEmps = employees.filter(e => e.department === rm.department);
    setAEmp((deptEmps[0] ?? employees[0])?.name ?? '');
    setATraining(rm.deptTrainings[0]?.name ?? '');
    setADue('');
    setAssignRm(rm);
  }

  async function assign() {
    if (!assignRm) return;
    const emp = employees.find(e => e.name === aEmp);
    const item = assignRm.deptTrainings.find(t => t.name === aTraining) ?? assignRm.deptTrainings[0];
    if (!emp || !item) { bad('Select an employee and a training'); return; }
    setBusy(true);
    try {
      const res = await goPost<{ ok: boolean; assigned: string; employee: string }>('/api/genspark-onboarding/training', {
        action: 'assign_training',
        employeeGoId: emp.goId,
        trainingItemId: item.id,
        dueDate: aDue,
      });
      ok(`Training assigned to ${res.employee}`);
      setAssignRm(null);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <GoScope>
      <PH
        title="Training & induction"
        desc="Schedule company-wide induction sessions and assign role-specific learning paths."
        acts={<button className="btn primary" onClick={() => setSchedOpen(true)}>+ Schedule session</button>}
      />
      <div className="g c4">
        <Kpi l="Upcoming sessions" v={data.kpis.upcomingSessions} f={data.kpis.nextSession ? `Next: ${data.kpis.nextSession}` : undefined} />
        <Kpi l="Induction completion" v={data.kpis.inductionCompletion} unit="%" />
        <Kpi l="Role training completion" v={data.kpis.roleTrainingCompletion} unit="%" />
        <Kpi l="Overdue modules" v={data.kpis.overdueModules} tone="bad" />
      </div>
      <div className="mt16">
        <Tabs
          items={[
            ['induction', 'Induction sessions'],
            ['role', 'Role-specific training'],
            ['progress', 'Employee progress'],
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      {tab === 'induction' && (
        <div className="g c3">
          {data.sessions.map(s => {
            const { day, month } = chipParts(s.date);
            return (
              <div className="card" key={s.id} style={{ padding: 16, opacity: s.status === 'Completed' ? 0.7 : 1 }}>
                <div className="row">
                  <div style={{ textAlign: 'center', border: '1px solid var(--line)', borderRadius: 8, padding: '4px 10px' }}>
                    <div className="muted" style={{ fontSize: 10.5, textTransform: 'uppercase' }}>{month}</div>
                    <div style={{ fontSize: 18, fontWeight: 600 }}>{day}</div>
                  </div>
                  <span className="sp" />
                  <Badge s={s.status} />
                </div>
                <h3 style={{ fontSize: 14, marginTop: 12 }}>{s.title}</h3>
                <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{s.host}</div>
                <div className="divider" style={{ margin: '12px 0' }} />
                <div className="row" style={{ fontSize: 12 }}>
                  <span className="muted">{s.time} · {s.location}</span>
                  <span className="sp" />
                  <span className="mono">{s.enrolled}/{s.capacity}</span>
                </div>
                <Prog v={Math.round(s.enrolled / Math.max(1, s.capacity) * 100)} w="100%" />
                <div className="row mt12">
                  <button className="btn sm" onClick={() => ok('Attendee list opened')}>Attendees</button>
                  {s.status !== 'Completed' && <button className="btn sm ghost" onClick={() => ok('Session edit queued')}>Edit</button>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {tab === 'role' && (
        <Card np>
          <table className="tbl">
            <thead><tr><th>Department</th><th>Course</th><th>Format</th><th>Assigned</th><th>Completed</th><th>Completion</th><th></th></tr></thead>
            <tbody>
              {data.roleMatrix.map(rm => (
                <tr key={rm.roleId}>
                  <td>
                    <div>{rm.department} · {rm.role}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{rm.deptTrainings.length} courses</div>
                  </td>
                  <td>
                    {rm.deptTrainings.map(t => (
                      <div key={t.id} style={{ fontWeight: 500 }}>{t.name}</div>
                    ))}
                  </td>
                  <td>
                    {rm.deptTrainings.map(t => (
                      <div key={t.id} className="row" style={{ gap: 6 }}>
                        <span className="tag">{t.kind}</span>
                        <span className="muted" style={{ fontSize: 12 }}>{t.duration}</span>
                      </div>
                    ))}
                  </td>
                  <td className="mono">{rm.assigned}</td>
                  <td className="mono">{rm.completed}</td>
                  <td><ProgCell v={Math.round(rm.completed / Math.max(1, rm.assigned) * 100)} /></td>
                  <td><button className="btn sm" onClick={() => openAssign(rm)}>Assign</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {tab === 'progress' && (
        <Card np>
          <table className="tbl">
            <thead><tr><th>Employee</th><th>Induction</th><th>Role training</th><th>Mandatory compliance</th><th>Next item</th><th>Status</th></tr></thead>
            <tbody>
              {data.progress.map(p => (
                <tr key={p.goId}>
                  <td><Emp e={{ name: p.name }} size={26} /></td>
                  <td><ProgCell v={p.induction} /></td>
                  <td><ProgCell v={p.roleTraining} /></td>
                  <td><ProgCell v={p.compliance} /></td>
                  <td className="muted" style={{ fontSize: 12 }}>{p.nextItem ?? '—'}</td>
                  <td><Badge s={p.stage} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Modal
        open={schedOpen}
        onClose={() => setSchedOpen(false)}
        title="Schedule session"
        width={520}
        foot={<>
          <button className="btn" onClick={() => setSchedOpen(false)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void schedule()}>Schedule</button>
        </>}
      >
        <div className="g c2" style={{ gap: 12 }}>
          <Fld label="Title" span={2}>
            <input className="inp" value={sTitle} onChange={e => setSTitle(e.target.value)} placeholder="Session title" />
          </Fld>
          <Fld label="Host" span={2}>
            <input className="inp" value={sHost} onChange={e => setSHost(e.target.value)} placeholder="e.g. People team" />
          </Fld>
          <Fld label="Date">
            <input className="inp" type="date" value={sDate} onChange={e => setSDate(e.target.value)} />
          </Fld>
          <Fld label="Time">
            <input className="inp" value={sTime} onChange={e => setSTime(e.target.value)} placeholder="10:00–11:30" />
          </Fld>
          <Fld label="Location" span={2}>
            <input className="inp" value={sLoc} onChange={e => setSLoc(e.target.value)} placeholder="Virtual · Zoom" />
          </Fld>
          <Fld label="Capacity">
            <input className="inp" type="number" value={sCap} onChange={e => setSCap(e.target.value)} />
          </Fld>
        </div>
      </Modal>

      <Modal
        open={!!assignRm}
        onClose={() => setAssignRm(null)}
        title="Assign training"
        width={440}
        sub={assignRm ? `${assignRm.department} · ${assignRm.role}` : undefined}
        foot={<>
          <button className="btn" onClick={() => setAssignRm(null)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void assign()}>Assign</button>
        </>}
      >
        <div className="col" style={{ gap: 12 }}>
          <Fld label="Employee">
            <Sel opts={employees.map(e => e.name)} value={aEmp} onChange={setAEmp} />
          </Fld>
          {assignRm && assignRm.deptTrainings.length > 0 && (
            <Fld label="Training">
              <Sel opts={assignRm.deptTrainings.map(t => t.name)} value={aTraining} onChange={setATraining} />
            </Fld>
          )}
          <Fld label="Due date">
            <input className="inp" type="date" value={aDue} onChange={e => setADue(e.target.value)} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}

// ─── screen 09: Manager & buddy ────────────────────────────────
const ENGAGEMENT_PLANS = ['Weekly 30-min check-in · 8 weeks', 'Bi-weekly · 12 weeks'];

export function GOBuddyScreen() {
  const { data, error, reload } = useGoApi<GoBuddyPayload>('/api/genspark-onboarding/buddy');
  const [tab, setTab] = useState('buddy');
  const [pick, setPick] = useState<{ goId: string; name: string } | null>(null);
  const [buddyId, setBuddyId] = useState('');
  const [plan, setPlan] = useState(ENGAGEMENT_PLANS[0]);
  const [busy, setBusy] = useState(false);

  if (error && !data) return <GoScope><GoGate error={error} reload={reload} /></GoScope>;
  if (!data) return <GoScope><GoGate error={null} reload={reload} /></GoScope>;

  function openAssignModal(emp: { goId: string; name: string }) {
    setBuddyId(data.buddies[1]?.id ?? data.buddies[0]?.id ?? '');
    setPlan(ENGAGEMENT_PLANS[0]);
    setPick(emp);
  }

  async function submitAssign() {
    if (!pick || !buddyId) { bad('Select a buddy'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/buddy', {
        action: 'assign_buddy',
        employeeGoId: pick.goId,
        buddyId,
        engagementPlan: plan,
      });
      ok('Buddy assigned · intro email sent');
      setPick(null);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <GoScope>
      <PH
        title="Manager & buddy"
        desc="Pair new hires with a buddy or mentor and track the manager-led introduction and first work plan."
      />
      <Tabs
        items={[
          ['buddy', 'Buddy / mentor assignment', data.unassignedCount],
          ['manager', 'Manager introduction & planning'],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'buddy' ? (
        <>
          {data.unassignedCount > 0 && (
            <div className="card" style={{ padding: 14, marginBottom: 16, background: 'var(--warn-soft)', borderColor: 'oklch(0.88 0.06 80)' }}>
              <div className="row">
                <b style={{ fontWeight: 600 }}>{data.unassignedCount} employees need a buddy</b>
                <span className="sp" />
                {data.unassigned.map(u => (
                  <button key={u.goId} className="btn sm" onClick={() => openAssignModal(u)}>
                    Assign for {u.name.split(' ')[0]}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="g" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', alignItems: 'start' }}>
            <Card title="Buddy pairings" np>
              <table className="tbl">
                <thead><tr><th>New hire</th><th>Buddy</th><th>Since</th><th>Check-ins</th><th>Status</th></tr></thead>
                <tbody>
                  {data.pairings.map(p => (
                    <tr key={p.goId}>
                      <td><Emp e={{ name: p.name }} size={26} sub={p.department} /></td>
                      <td>
                        {p.buddy === '—'
                          ? <button className="link" onClick={() => openAssignModal({ goId: p.goId, name: p.name })}>Assign buddy</button>
                          : p.buddy}
                      </td>
                      <td className="muted">{p.buddy === '—' ? '—' : fmtS(p.joinDate)}</td>
                      <td className="mono">{p.checkins == null ? '—' : `${p.checkins} / 4`}</td>
                      <td><Badge s={p.buddy === '—' ? 'Pending' : 'Active'} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <Card title="Available buddies" sub="Capacity: max 2 mentees" np>
              {data.buddies.map(b => (
                <div className="list-row" key={b.id}>
                  <Emp e={{ name: b.name, hue: b.hue }} sub={b.title} size={30} />
                  <span className="sp" />
                  <div style={{ textAlign: 'right', fontSize: 12 }}>
                    <div className="mono">{b.current}/{b.capacity}</div>
                    <div className="muted">★ {b.rating}</div>
                  </div>
                </div>
              ))}
            </Card>
          </div>
        </>
      ) : (
        <Card np title="Manager-led onboarding checklist" sub="First 30 days">
          <table className="tbl">
            <thead>
              <tr>
                <th>New hire</th>
                <th>Manager</th>
                <th style={{ textAlign: 'center' }}>Welcome call</th>
                <th style={{ textAlign: 'center' }}>Team intro</th>
                <th style={{ textAlign: 'center' }}>30-60-90 plan</th>
                <th style={{ textAlign: 'center' }}>First project</th>
                <th style={{ textAlign: 'center' }}>Weekly 1:1 set</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.managerChecklist.map(m => (
                <tr key={m.goId}>
                  <td><Emp e={{ name: m.name }} size={26} sub={`Day ${m.day}`} /></td>
                  <td className="muted">{m.manager}</td>
                  {m.steps.map((s, k) => (
                    <td key={k} style={{ textAlign: 'center' }}><StageCell s={s} /></td>
                  ))}
                  <td><Badge s={m.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Modal
        open={!!pick}
        onClose={() => setPick(null)}
        title={`Assign buddy — ${pick?.name ?? ''}`}
        sub="Suggested by department, location overlap and current mentee load."
        width={520}
        foot={<>
          <button className="btn" onClick={() => setPick(null)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void submitAssign()}>Assign & notify</button>
        </>}
      >
        {data.buddies.map((b, i) => (
          <label key={b.id} className="card row" style={{ padding: 12, marginBottom: 8, cursor: 'pointer' }}>
            <input
              type="radio"
              name="go-buddy-pick"
              checked={buddyId === b.id}
              onChange={() => setBuddyId(b.id)}
              style={{ accentColor: 'var(--accent)' }}
            />
            <Emp e={{ name: b.name, hue: b.hue }} sub={b.title} />
            <span className="sp" />
            {i === 1 && <span className="badge b-ok">Best match</span>}
          </label>
        ))}
        <Fld label="Engagement plan">
          <Sel opts={ENGAGEMENT_PLANS} value={plan} onChange={setPlan} />
        </Fld>
      </Modal>
    </GoScope>
  );
}

// ─── screen 10: Follow-up reviews ──────────────────────────────
const REVIEW_VIEWS = ['Upcoming', 'Completed', 'All'];
const REVIEW_TYPES = ['7-day pulse', '15-day check-in', '30-day review', '60-day review', '90-day probation review'];
const REVIEWER_TYPES = ['HR', 'Manager', 'Employee self'];

export function GOReviewsScreen() {
  const { data, error, reload } = useGoApi<GoReviewsPayload>('/api/genspark-onboarding/reviews');
  const emps = useGoApi<GoEmpRefPayload>('/api/genspark-onboarding/employees');
  const [view, setView] = useState('Upcoming');
  const [schedOpen, setSchedOpen] = useState(false);
  const [rEmp, setREmp] = useState('');
  const [rType, setRType] = useState('30-day review');
  const [rRevType, setRRevType] = useState('Manager');
  const [rRevName, setRRevName] = useState('');
  const [rDate, setRDate] = useState('');
  const [resched, setResched] = useState<GoReviewRow | null>(null);
  const [reschedDate, setReschedDate] = useState('');
  const [busy, setBusy] = useState(false);

  if (error && !data) return <GoScope><GoGate error={error} reload={reload} /></GoScope>;
  if (!data) return <GoScope><GoGate error={null} reload={reload} /></GoScope>;

  const employees = emps.data?.employees ?? [];
  const rows = data.reviews.filter(r =>
    view === 'All' || (view === 'Upcoming' ? r.status === 'Scheduled' : r.status !== 'Scheduled'));

  async function schedule() {
    const emp = employees.find(e => e.name === rEmp);
    if (!emp || !rDate) { bad('Employee and date are required'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/reviews', {
        action: 'schedule',
        employeeGoId: emp.goId,
        reviewType: rType,
        reviewerType: rRevType,
        reviewer: rRevName,
        date: rDate,
      });
      ok('Review scheduled · calendar invites sent');
      setSchedOpen(false);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function reschedule() {
    if (!resched || !reschedDate) { bad('New date is required'); return; }
    setBusy(true);
    try {
      await goPost('/api/genspark-onboarding/reviews', {
        action: 'reschedule',
        reviewId: resched.id,
        date: reschedDate,
      });
      ok('Review rescheduled');
      setResched(null);
      await reload();
    } catch (e) {
      bad(errText(e));
    } finally {
      setBusy(false);
    }
  }

  function rowAction(r: GoReviewRow) {
    if (r.status === 'Completed') { ok('Review notes opened'); return; }
    if (r.status === 'Missed') { setReschedDate(r.date.slice(0, 10)); setResched(r); return; }
    ok('Review form opened');
  }

  return (
    <GoScope>
      <PH
        title="Follow-up reviews"
        desc="Scheduled employee, manager and HR reviews across the onboarding period."
        acts={<>
          <Seg items={REVIEW_VIEWS} value={view} onChange={setView} />
          <button
            className="btn primary"
            onClick={() => { setREmp(employees[0]?.name ?? ''); setRRevName(''); setRDate(''); setSchedOpen(true); }}
          >
            + Schedule review
          </button>
        </>}
      />
      <div className="g c4">
        <Kpi l="Due this week" v={data.kpis.dueThisWeek} />
        <Kpi l="Completed (30 days)" v={data.kpis.completed30} />
        <Kpi l="Missed" v={data.kpis.missed} tone="bad" />
        <Kpi l="Avg. new-hire sentiment" v={data.kpis.avgSentiment} unit="/ 5" f="From self-reviews" />
      </div>
      <Card np className="mt16" title="Review cadence" sub="Default plan: Day 7 pulse · Day 15 HR check-in · Day 30 / 60 / 90 manager reviews">
        <div style={{ padding: '14px 16px', display: 'grid', gridTemplateColumns: 'repeat(5,1fr)', gap: 8, borderBottom: '1px solid var(--line2)' }}>
          {data.cadence.map((c, i) => (
            <div key={c.day} style={{ borderTop: `3px solid ${i < 3 ? 'var(--accent)' : 'var(--line)'}`, paddingTop: 8 }}>
              <div className="mono" style={{ fontSize: 11.5 }}>{c.day}</div>
              <div style={{ fontWeight: 500 }}>{c.type}</div>
              <div className="muted" style={{ fontSize: 12 }}>{c.who}</div>
            </div>
          ))}
        </div>
        <table className="tbl">
          <thead><tr><th>Employee</th><th>Review</th><th>Reviewer type</th><th>Reviewer</th><th>Date</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id}>
                <td><Emp e={{ name: r.employee }} size={26} sub={`Day ${r.day}`} /></td>
                <td style={{ fontWeight: 500 }}>{r.reviewType}</td>
                <td><span className="tag">{r.reviewerType}</span></td>
                <td className="muted">{r.reviewer}</td>
                <td className="mono" style={{ fontSize: 12 }}>{fmtS(r.date)}</td>
                <td><Badge s={r.status} /></td>
                <td>
                  <button className="btn sm" onClick={() => rowAction(r)}>
                    {r.status === 'Completed' ? 'View notes' : r.status === 'Missed' ? 'Reschedule' : 'Open form'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Modal
        open={schedOpen}
        onClose={() => setSchedOpen(false)}
        title="Schedule review"
        width={520}
        foot={<>
          <button className="btn" onClick={() => setSchedOpen(false)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void schedule()}>Schedule</button>
        </>}
      >
        <div className="col" style={{ gap: 12 }}>
          <Fld label="Employee">
            <Sel opts={employees.map(e => e.name)} value={rEmp} onChange={setREmp} />
          </Fld>
          <Fld label="Review type">
            <Sel opts={REVIEW_TYPES} value={rType} onChange={setRType} />
          </Fld>
          <Fld label="Reviewer type">
            <Sel opts={REVIEWER_TYPES} value={rRevType} onChange={setRRevType} />
          </Fld>
          <Fld label="Reviewer name">
            <input className="inp" value={rRevName} onChange={e => setRRevName(e.target.value)} placeholder="Reviewer name" />
          </Fld>
          <Fld label="Date">
            <input className="inp" type="date" value={rDate} onChange={e => setRDate(e.target.value)} />
          </Fld>
        </div>
      </Modal>

      <Modal
        open={!!resched}
        onClose={() => setResched(null)}
        title={`Reschedule review — ${resched?.employee ?? ''}`}
        width={400}
        foot={<>
          <button className="btn" onClick={() => setResched(null)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => void reschedule()}>Reschedule</button>
        </>}
      >
        <Fld label="New date">
          <input className="inp" type="date" value={reschedDate} onChange={e => setReschedDate(e.target.value)} />
        </Fld>
      </Modal>
    </GoScope>
  );
}
