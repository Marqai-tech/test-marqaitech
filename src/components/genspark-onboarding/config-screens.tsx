'use client';

/**
 * GENSPARK ONBOARDING · "Configuration Settings" section, ported from the
 * onboarding-configuration-suite pack into the module's Genspark design
 * language (go.css + bits.tsx primitives).
 *
 *   GOConfigPolicyScreen    — Policy Configuration: module folders, policies
 *                              table (synced with Leave / Attendance), and
 *                              the employee policy setup workspace.
 *   GOConfigTemplateScreen  — Template Configuration: 3-step wizard
 *                              (name → policies → training & induction) plus
 *                              saved templates review / publish.
 *   GOConfigTrainingScreen  — Training & Induction Settings with the layered
 *                              model: department → roles → role-specific
 *                              trainings, plus an auto-fetch selection
 *                              preview for a department + role combination.
 */
import { useState } from 'react';
import {
  GoScope, useGoApi, goPost, Avatar, Emp, Badge, Prog, ProgCell, Kpi, Card, PH,
  Fld, Sel, Toggle, Tabs, Seg, Chips, Modal, Filters, SearchInp, fmtD, fmtS,
  StageCell, ok, bad,
} from './bits';

// ─── endpoints + static UI option lists ─────────────────────────────
const POLICY_URL = '/api/genspark-onboarding/config/policies';
const TEMPLATE_URL = '/api/genspark-onboarding/config/templates';
const TRAINING_URL = '/api/genspark-onboarding/config/training';

const SOURCE_MODULE_OPTS = ['Custom', 'Leave', 'Attendance', 'HR'];
const TRAINING_CATEGORIES = ['Induction', 'Compliance', 'Role-specific', 'Safety', 'Company orientation'];
const DURATION_OPTS = ['90 days', '60 days', '30 days', '180 days'];
const PRIORITY_OPTS = ['10', '20', '30'];
const COMPANY_ALL = 'Tech Globe (all)';
const SEL_DEPT = 'Select department';
const SEL_ROLE = 'Select role';
const ADD_STD_TRAINING = 'Add standard training…';
const ADD_ROLE_TRAINING = 'Add training to role…';

const STAGE_TEXT: Record<string, string> = {
  pending: 'Policy assignment pending',
  progress: 'Acknowledgement in progress',
  done: 'All assigned policies acknowledged',
};

// ─── API payload interfaces ─────────────────────────────────────────
// /api/genspark-onboarding/config/policies
interface GoPolicyCustomField { name: string; type: string; value: string }
interface GoPolicyRecord {
  id: string; name: string; version: string; status: string;
  sourceModule: string; appliesTo: string; customFields: GoPolicyCustomField[];
  inOnboardingPack: boolean; updatedAt: string;
  assignedEmployees: number; acknowledged: number;
}
interface GoPolicyEmployeeRow {
  goId: string; name: string; department: string;
  assigned: number; acknowledged: number; needsAssignment: boolean;
}
interface GoPolicyConfigPayload {
  kpis: {
    leavePolicies: number; attendancePolicies: number; customFields: number;
    syncStatus: string; leaveRulesLive: number; attendanceRulesLive: number;
  };
  modules: Array<{ module: string; count: number; source: string }>;
  policies: GoPolicyRecord[];
  employees: GoPolicyEmployeeRow[];
  needsAssignmentCount: number;
}

// /api/genspark-onboarding/config/templates
interface GoTplPolicyRef { name: string; sourceModule: string }
interface GoTplTrainingRef { id: string | undefined; name: string | undefined; category: string | undefined; duration: string | undefined }
interface GoTemplateRow {
  id: string; name: string; status: string; durationDays: number; priority: number;
  company: string; department: string; designation: string; employmentType: string;
  taskCount: number; activeCount: number;
  policies: GoTplPolicyRef[]; trainings: GoTplTrainingRef[]; savedAt: string;
}
interface GoAvailablePolicy { id: string; name: string; version: string; sourceModule: string }
interface GoAvailableTraining { id: string; name: string; category: string; duration: string; material: string | null; videoUrl: string | null }
interface GoTemplateConfigPayload {
  templates: GoTemplateRow[];
  availablePolicies: GoAvailablePolicy[];
  availableTrainings: GoAvailableTraining[];
  departments: Array<{ id: string; name: string }>;
  companies: string[];
  employmentTypes: string[];
  kpis: { savedTemplates: number; policiesAvailable: number; trainingsAvailable: number };
}

// /api/genspark-onboarding/config/training
interface GoTrainingItemRow {
  id: string; name: string; category: string; duration: string;
  material: string | null; videoUrl: string | null; status: string;
}
interface GoTrainingRef { id: string; name: string; category: string; duration: string }
interface GoRoleNode { id: string; name: string; trainings: GoTrainingRef[] }
interface GoDeptNode { id: string; name: string; standardTrainings: GoTrainingRef[]; roles: GoRoleNode[] }
interface GoSelectionTraining { id: string; name: string; category: string; duration: string; kind: string }
interface GoTrainingSelection {
  department: string | null; role: string | null;
  standardTrainings: GoSelectionTraining[]; roleTrainings: GoSelectionTraining[]; total: number;
}
interface GoTrainingConfigPayload {
  kpis: { trainingItems: number; learningMaterials: number; selfLearningVideos: number; departments: number; roles: number };
  library: GoTrainingItemRow[];
  tree: GoDeptNode[];
  selection: GoTrainingSelection | null;
}

// ─── small shared helpers ───────────────────────────────────────────
function LoadCard({ msg }: { msg: string }) {
  return <div className="card"><div className="empty">{msg}</div></div>;
}

function ErrCard({ msg, onRetry }: { msg: string; onRetry: () => void }) {
  return (
    <div className="card">
      <div className="empty">
        <span>{msg}</span>
        <button type="button" className="btn sm" style={{ marginLeft: 8 }} onClick={onRetry}>Retry</button>
      </div>
    </div>
  );
}

/** Groups available policies by source module: Leave, Attendance, then custom/HR. */
function policyGroups(list: GoAvailablePolicy[]): Array<{ module: string; caption: string; items: GoAvailablePolicy[] }> {
  const rank = (m: string) => (m === 'Leave' ? 0 : m === 'Attendance' ? 1 : 2);
  const mods = [...new Set(list.map(p => p.sourceModule))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return mods.map(m => ({
    module: m,
    caption: m === 'Leave'
      ? 'From Leave → Leave Setup'
      : m === 'Attendance'
        ? 'From Attendance → Attendance Policy Rules'
        : 'Custom / HR policies',
    items: list.filter(p => p.sourceModule === m),
  }));
}

/** Onboarding stage for the employee policy setup banner. */
function policyStage(e: GoPolicyEmployeeRow): 'pending' | 'progress' | 'done' {
  if (e.assigned > 0 && e.acknowledged >= e.assigned) return 'done';
  if (e.assigned > 0) return 'progress';
  return 'pending';
}

function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

// ════════════════════════════════════════════════════════════════════
// 1 · POLICY CONFIGURATION
// ════════════════════════════════════════════════════════════════════
export function GOConfigPolicyScreen() {
  const api = useGoApi<GoPolicyConfigPayload>(POLICY_URL);

  const [createOpen, setCreateOpen] = useState(false);
  const [moduleFilter, setModuleFilter] = useState<string | null>(null);
  const [statusTab, setStatusTab] = useState('all');
  const [q, setQ] = useState('');
  const [selEmp, setSelEmp] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // create-custom-policy form
  const [cfName, setCfName] = useState('');
  const [cfVersion, setCfVersion] = useState('');
  const [cfApplies, setCfApplies] = useState('');
  const [cfModule, setCfModule] = useState('Custom');
  const [cfFieldName, setCfFieldName] = useState('');
  const [cfFieldValue, setCfFieldValue] = useState('');

  const setPolicyStatus = async (p: GoPolicyRecord, active: boolean) => {
    const status = active ? 'Active' : 'Inactive';
    try {
      await goPost(POLICY_URL, { action: 'set_status', policyId: p.id, status });
      ok(`Policy "${p.name}" set to ${status.toLowerCase()}`);
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to update policy status');
      void api.reload();
    }
  };

  const assignPolicies = async (emp: GoPolicyEmployeeRow, ids: string[]) => {
    setBusy(true);
    try {
      await goPost(POLICY_URL, { action: 'assign_policies', employeeGoId: emp.goId, policyIds: ids });
      ok(`${ids.length} policies assigned to ${emp.name}`);
      setChecked([]);
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to assign policies');
    } finally {
      setBusy(false);
    }
  };

  const createPolicy = async () => {
    if (!cfName.trim()) { bad('Policy name is required'); return; }
    setBusy(true);
    try {
      await goPost(POLICY_URL, {
        action: 'create_policy',
        name: cfName.trim(),
        version: cfVersion.trim() || 'v1.0',
        appliesTo: cfApplies.trim() || 'All employees',
        sourceModule: cfModule,
        customFields: cfFieldName.trim()
          ? [{ name: cfFieldName.trim(), type: 'Text', value: cfFieldValue.trim() }]
          : [],
      });
      ok('Custom policy created');
      setCreateOpen(false);
      setCfName(''); setCfVersion(''); setCfApplies(''); setCfFieldName(''); setCfFieldValue('');
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to create policy');
    } finally {
      setBusy(false);
    }
  };

  if (api.error) {
    return (
      <GoScope>
        <PH title="Policy Configuration" desc="Create and manage Leave and Attendance policies. Changes stay synced with their source modules." />
        <ErrCard msg={api.error} onRetry={() => void api.reload()} />
      </GoScope>
    );
  }
  if (!api.data) {
    return (
      <GoScope>
        <PH title="Policy Configuration" desc="Create and manage Leave and Attendance policies. Changes stay synced with their source modules." />
        <LoadCard msg="Loading policy configuration…" />
      </GoScope>
    );
  }
  const d = api.data;

  const lowerQ = q.trim().toLowerCase();
  const filtered = d.policies.filter(p =>
    (moduleFilter === null || p.sourceModule === moduleFilter) &&
    (statusTab === 'all' || p.status.toLowerCase() === statusTab) &&
    (lowerQ === '' || p.name.toLowerCase().includes(lowerQ)));

  const tabItems: Array<[string, string, number]> = [
    ['all', 'All policies', d.policies.length],
    ['active', 'Active', d.policies.filter(p => p.status === 'Active').length],
    ['draft', 'Draft', d.policies.filter(p => p.status === 'Draft').length],
    ['inactive', 'Inactive', d.policies.filter(p => p.status === 'Inactive').length],
  ];

  const empSorted = [...d.employees].sort((a, b) =>
    Number(b.needsAssignment) - Number(a.needsAssignment) || a.name.localeCompare(b.name));
  const empLabel = (e: GoPolicyEmployeeRow) =>
    `${e.name} · ${e.goId}${e.needsAssignment ? ' · needs assignment' : ''}`;
  const empOpts = empSorted.map(empLabel);
  const curEmpLabel = selEmp || empOpts[0] || '';
  const emp = d.employees.find(e => empLabel(e) === curEmpLabel) ?? null;
  const needsList = empSorted.filter(e => e.needsAssignment).slice(0, 8);
  const empStage = emp ? policyStage(emp) : 'pending';

  return (
    <GoScope>
      <PH
        title="Policy Configuration"
        desc="Create and manage Leave and Attendance policies. Changes stay synced with their source modules."
        acts={
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
            + Create custom policy
          </button>
        }
      />

      <section aria-label="Policy sync overview">
        <div className="g grid-cols-2 lg:grid-cols-4">
          <Kpi
            l="Leave policies"
            v={d.kpis.leavePolicies}
            f={`Synced from Leave Setup${d.kpis.leaveRulesLive > 0 ? ` · ${d.kpis.leaveRulesLive} live rules` : ''}`}
          />
          <Kpi
            l="Attendance policies"
            v={d.kpis.attendancePolicies}
            f={`Synced from Attendance Policy Rules${d.kpis.attendanceRulesLive > 0 ? ` · ${d.kpis.attendanceRulesLive} live rules` : ''}`}
          />
          <Kpi l="Custom fields" v={d.kpis.customFields} f="Configured on source policies" />
          <Kpi
            l="Sync status"
            v={d.kpis.syncStatus}
            f={
              <span className="row" style={{ gap: 6 }}>
                <Badge s={d.kpis.syncStatus} />
                <span>Leave &amp; Attendance sources</span>
              </span>
            }
          />
        </div>
      </section>

      <section className="mt16" aria-label="Policy folders by module">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <div>
            <p className="section-t" style={{ margin: 0 }}>Policy folders by module</p>
            <span className="faint" style={{ fontSize: 11.5 }}>Open a module folder to view only its policies</span>
          </div>
          <button
            type="button"
            className={'chip' + (moduleFilter ? '' : ' on')}
            onClick={() => setModuleFilter(null)}
          >
            All modules
          </button>
        </div>
        {d.modules.length === 0 ? (
          <div className="card">
            <div className="empty">No policy folders yet — policies group here by their source module.</div>
          </div>
        ) : (
          <div className="g grid-cols-1 sm:grid-cols-3">
            {d.modules.map(m => (
              <button
                key={m.module}
                type="button"
                className="card kpi"
                aria-pressed={moduleFilter === m.module}
                style={{
                  textAlign: 'left', cursor: 'pointer',
                  borderColor: moduleFilter === m.module ? 'var(--accent)' : undefined,
                  background: moduleFilter === m.module ? 'var(--accent-soft)' : undefined,
                }}
                onClick={() => setModuleFilter(moduleFilter === m.module ? null : m.module)}
              >
                <div className="l">{m.module}</div>
                <div className="v">{m.count}</div>
                <div className="f">{m.source}</div>
              </button>
            ))}
          </div>
        )}
      </section>

      <Card className="mt16" title="Policies" sub={`${filtered.length} of ${d.policies.length} policies`} np>
        <div style={{ padding: '12px 16px 0' }}>
          <Tabs items={tabItems} value={statusTab} onChange={setStatusTab} />
          <Filters>
            <SearchInp ph="Search policy name…" value={q} onChange={setQ} />
            {moduleFilter ? (
              <>
                <span className="tag">{moduleFilter}</span>
                <button type="button" className="btn sm" onClick={() => setModuleFilter(null)}>All modules</button>
              </>
            ) : (
              <span className="muted" style={{ fontSize: 12 }}>Module filter: all modules</span>
            )}
          </Filters>
        </div>
        {filtered.length > 0 ? (
          <div className="tbl-wrap" style={{ maxHeight: 420 }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Policy</th>
                  <th>Source module</th>
                  <th>Applies to</th>
                  <th>Custom fields</th>
                  <th>Acknowledged</th>
                  <th>Status</th>
                  <th>Updated</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(p => (
                  <tr key={p.id}>
                    <td>
                      <b style={{ fontWeight: 500 }}>{p.name}</b>
                      {p.version ? <span className="faint" style={{ marginLeft: 8, fontSize: 11.5 }}>{p.version}</span> : null}
                    </td>
                    <td><span className="tag">{p.sourceModule}</span></td>
                    <td className="muted">{p.appliesTo || '—'}</td>
                    <td>
                      {p.customFields.length > 0 ? (
                        <span>
                          {p.customFields.length}
                          <span className="muted"> · {p.customFields[0]?.name}</span>
                        </span>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 8 }}>
                        <ProgCell v={pct(p.acknowledged, p.assignedEmployees)} />
                        <span className="faint" style={{ fontSize: 11 }}>{p.acknowledged}/{p.assignedEmployees}</span>
                      </div>
                    </td>
                    <td><Badge s={p.status} /></td>
                    <td className="muted">{fmtS(p.updatedAt)}</td>
                    <td>
                      <span title="Set active or inactive">
                        <Toggle key={p.id + p.status} on={p.status === 'Active'} onChange={v => { void setPolicyStatus(p, v); }} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No policies match the current filters.</div>
        )}
      </Card>

      <Card className="mt16" title="Employee policy setup" sub="Assign configured policies to onboarding employees">
        {d.employees.length === 0 ? (
          <div className="empty">No onboarding employees yet — employees appear here once onboarding is started for them.</div>
        ) : (
          <>
            <div className="g grid-cols-1 md:grid-cols-2">
              <Fld label="Onboarding employee" hint="Employees needing policy assignment are listed first">
                <Sel
                  opts={empOpts}
                  value={curEmpLabel}
                  onChange={v => { setSelEmp(v); setChecked([]); }}
                />
              </Fld>
              {needsList.length > 0 && (
                <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  <span className="muted" style={{ fontSize: 11.5 }}>Needs assignment:</span>
                  {needsList.map(ne => (
                    <button
                      key={ne.goId}
                      type="button"
                      title={`${ne.name} · ${ne.department}`}
                      aria-label={`Select ${ne.name}`}
                      onClick={() => { setSelEmp(empLabel(ne)); setChecked([]); }}
                      style={{
                        background: 'none', border: 0, padding: 0, cursor: 'pointer', borderRadius: '50%',
                        outline: curEmpLabel === empLabel(ne) ? '2px solid var(--accent)' : 'none',
                        outlineOffset: 2,
                      }}
                    >
                      <Avatar e={{ name: ne.name }} size={26} />
                    </button>
                  ))}
                </div>
              )}
            </div>
            {emp && (
              <>
                <div className="row mt16" style={{ flexWrap: 'wrap', gap: 12 }}>
                  <Emp e={{ name: emp.name }} sub={`${emp.goId} · ${emp.department}`} size={34} />
                  <span className="sp" />
                  <span className="row" style={{ gap: 6 }}>
                    <StageCell s={empStage} />
                    <span className="muted" style={{ fontSize: 12 }}>{STAGE_TEXT[empStage]}</span>
                  </span>
                  <span className="tag">Assigned {emp.assigned}</span>
                  <span className="tag">Acknowledged {emp.acknowledged}</span>
                </div>
                <div className="row mt8">
                  <Prog v={pct(emp.acknowledged, emp.assigned)} w={160} />
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {emp.acknowledged} of {emp.assigned} assigned policies acknowledged
                  </span>
                </div>
                <p className="faint mt12" style={{ fontSize: 11.5 }}>
                  Policies listed here are loaded from Policy Configuration — a policy created there
                  appears here automatically for HR to assign. Check the policies this employee
                  should review and acknowledge.
                </p>
                <p className="section-t" style={{ marginTop: 14, marginBottom: 8 }}>Available to assign</p>
                <div style={{ maxHeight: 260, overflowY: 'auto', border: '1px solid var(--line2)', borderRadius: 8 }}>
                  {d.policies.length === 0 ? (
                    <div className="empty">No policies configured yet.</div>
                  ) : d.policies.map(p => (
                    <label className="check list-row" key={p.id} style={{ padding: '9px 14px' }}>
                      <input
                        type="checkbox"
                        checked={checked.includes(p.id)}
                        onChange={ev => setChecked(ev.target.checked ? [...checked, p.id] : checked.filter(x => x !== p.id))}
                      />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <b style={{ fontWeight: 500 }}>{p.name}</b>
                        {p.version ? <span className="faint" style={{ marginLeft: 8, fontSize: 11.5 }}>{p.version}</span> : null}
                      </span>
                      <span className="tag">{p.sourceModule}</span>
                    </label>
                  ))}
                </div>
                <div className="row mt12">
                  <span className="muted" style={{ fontSize: 12 }}>{checked.length} selected</span>
                  <span className="sp" />
                  <button
                    type="button"
                    className="btn primary"
                    disabled={checked.length === 0 || busy}
                    onClick={() => void assignPolicies(emp, checked)}
                  >
                    Assign selected policies
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </Card>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create custom policy"
        sub="Link the policy to a source module, add custom fields — it stays in sync with its module."
        width={520}
        foot={
          <>
            <button type="button" className="btn" onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="button" className="btn primary" disabled={busy || !cfName.trim()} onClick={() => void createPolicy()}>
              Create & sync policy
            </button>
          </>
        }
      >
        <div className="g grid-cols-1 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Fld label="Policy name *">
              <input className="inp" placeholder="e.g., Remote Work Allowance" value={cfName} onChange={e => setCfName(e.target.value)} />
            </Fld>
          </div>
          <Fld label="Version">
            <input className="inp" placeholder="v1.0" value={cfVersion} onChange={e => setCfVersion(e.target.value)} />
          </Fld>
          <Fld label="Applies to">
            <input className="inp" placeholder="All employees" value={cfApplies} onChange={e => setCfApplies(e.target.value)} />
          </Fld>
          <Fld label="Source module">
            <Sel opts={SOURCE_MODULE_OPTS} value={cfModule} onChange={setCfModule} />
          </Fld>
        </div>
        <p className="section-t" style={{ marginTop: 16 }}>Custom field</p>
        <div className="g grid-cols-1 sm:grid-cols-2">
          <Fld label="Field name">
            <input className="inp" placeholder="e.g., Eligibility" value={cfFieldName} onChange={e => setCfFieldName(e.target.value)} />
          </Fld>
          <Fld label="Field value">
            <input className="inp" placeholder="e.g., After probation" value={cfFieldValue} onChange={e => setCfFieldValue(e.target.value)} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}

// ════════════════════════════════════════════════════════════════════
// 2 · TEMPLATE CONFIGURATION (3-step wizard)
// ════════════════════════════════════════════════════════════════════
export function GOConfigTemplateScreen() {
  const api = useGoApi<GoTemplateConfigPayload>(TEMPLATE_URL);

  const [selId, setSelId] = useState<string | null>(null);
  const [tplFilter, setTplFilter] = useState('All');
  const [busy, setBusy] = useState(false);

  // wizard state (step 1)
  const [wName, setWName] = useState('');
  const [wDept, setWDept] = useState('Any');
  const [wDesig, setWDesig] = useState('');
  const [wEmpType, setWEmpType] = useState('');
  const [wDuration, setWDuration] = useState(DURATION_OPTS[0]);
  const [wPriority, setWPriority] = useState(PRIORITY_OPTS[0]);
  const [wCompany, setWCompany] = useState('');
  // wizard state (steps 2 + 3)
  const [wPolicyIds, setWPolicyIds] = useState<string[]>([]);
  const [wTrainingIds, setWTrainingIds] = useState<string[]>([]);
  // step-3 "create training item" mini modal
  const [miniOpen, setMiniOpen] = useState(false);
  const [miniName, setMiniName] = useState('');
  const [miniCategory, setMiniCategory] = useState(TRAINING_CATEGORIES[0]);
  const [miniDuration, setMiniDuration] = useState('');

  if (api.error) {
    return (
      <GoScope>
        <PH title="Template Configuration" desc="Create reusable plans, review saved templates, and start another template whenever needed." />
        <ErrCard msg={api.error} onRetry={() => void api.reload()} />
      </GoScope>
    );
  }
  if (!api.data) {
    return (
      <GoScope>
        <PH title="Template Configuration" desc="Create reusable plans, review saved templates, and start another template whenever needed." />
        <LoadCard msg="Loading template configuration…" />
      </GoScope>
    );
  }
  const d = api.data;

  // option lists (data-driven, with the current value always selectable so
  // "New from this" can prefill values outside the default lists)
  const deptVal = wDept || 'Any';
  const deptOpts = [...new Set(['Any', ...d.departments.map(x => x.name), deptVal])];
  const empTypeVal = wEmpType || d.employmentTypes[0] || 'Full-time';
  const empTypeOpts = [...new Set([...d.employmentTypes, empTypeVal])];
  const durationOpts = [...new Set([...DURATION_OPTS, wDuration])];
  const priorityOpts = [...new Set([...PRIORITY_OPTS, wPriority])];
  const companyVal = wCompany || COMPANY_ALL;
  const companyOpts = [...new Set([COMPANY_ALL, ...d.companies, companyVal])];

  const groups = policyGroups(d.availablePolicies);
  const allPoliciesChecked = d.availablePolicies.length > 0 && d.availablePolicies.every(p => wPolicyIds.includes(p.id));
  const allTrainingsChecked = d.availableTrainings.length > 0 && d.availableTrainings.every(t => wTrainingIds.includes(t.id));

  const shownTemplates = tplFilter === 'All' ? d.templates : d.templates.filter(t => t.status === tplFilter);
  const sel = d.templates.find(t => t.id === selId) ?? null;

  const resetWizard = () => {
    setWName('');
    setWDept('Any');
    setWDesig('');
    setWEmpType('');
    setWDuration(DURATION_OPTS[0]);
    setWPriority(PRIORITY_OPTS[0]);
    setWCompany('');
    setWPolicyIds([]);
    setWTrainingIds([]);
  };

  const prefillFrom = (t: GoTemplateRow) => {
    setWName(`${t.name} (Copy)`);
    setWDept(t.department || 'Any');
    setWDesig(t.designation ?? '');
    setWEmpType(t.employmentType ?? '');
    setWDuration(`${t.durationDays} days`);
    setWPriority(String(t.priority));
    setWCompany(t.company ?? '');
    setWPolicyIds(d.availablePolicies.filter(ap => t.policies.some(p => p.name === ap.name)).map(ap => ap.id));
    setWTrainingIds(t.trainings.map(x => x.id).filter((x): x is string => typeof x === 'string'));
    ok(`Wizard pre-filled from "${t.name}"`);
  };

  const saveTemplate = async () => {
    const name = wName.trim();
    if (!name) { bad('Enter a template name first.'); return; }
    if (wPolicyIds.length === 0 && wTrainingIds.length === 0) {
      bad('Select at least one policy or training item.');
      return;
    }
    setBusy(true);
    try {
      await goPost(TEMPLATE_URL, {
        action: 'save_template',
        name,
        durationDays: parseInt(wDuration, 10) || 90,
        priority: parseInt(wPriority, 10) || 10,
        company: companyVal,
        department: deptVal,
        designation: wDesig.trim(),
        employmentType: empTypeVal,
        policyIds: wPolicyIds,
        trainingIds: wTrainingIds,
      });
      ok(`Template "${name}" saved`);
      resetWizard();
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to save template');
    } finally {
      setBusy(false);
    }
  };

  const publishTemplate = async (t: GoTemplateRow) => {
    setBusy(true);
    try {
      await goPost(TEMPLATE_URL, { action: 'publish', id: t.id });
      ok('Template published · applies to new onboardings');
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to publish template');
    } finally {
      setBusy(false);
    }
  };

  const deleteTemplate = async (t: GoTemplateRow) => {
    setBusy(true);
    try {
      await goPost(TEMPLATE_URL, { action: 'delete', id: t.id });
      ok('Template deleted');
      setSelId(null);
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to delete template');
    } finally {
      setBusy(false);
    }
  };

  const createTrainingItem = async () => {
    if (!miniName.trim()) { bad('Enter a training name.'); return; }
    setBusy(true);
    try {
      await goPost(TRAINING_URL, {
        action: 'create_training',
        name: miniName.trim(),
        category: miniCategory,
        duration: miniDuration.trim(),
      });
      ok('Training item created');
      setMiniOpen(false);
      setMiniName('');
      setMiniDuration('');
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to create training item');
    } finally {
      setBusy(false);
    }
  };

  return (
    <GoScope>
      <PH
        title="Template Configuration"
        desc="Create reusable plans, review saved templates, and start another template whenever needed."
        acts={
          <button type="button" className="btn primary" onClick={resetWizard}>
            + Create another template
          </button>
        }
      />

      <div className="chips" style={{ marginBottom: 16 }}>
        <span className="chip" style={{ cursor: 'default' }}>Saved templates · {d.kpis.savedTemplates}</span>
        <span className="chip" style={{ cursor: 'default' }}>Synced policies available · {d.kpis.policiesAvailable}</span>
        <span className="chip" style={{ cursor: 'default' }}>Training items available · {d.kpis.trainingsAvailable}</span>
      </div>

      <div className="g grid-cols-1 lg:grid-cols-5">
        {/* left — saved templates + review of the selected one */}
        <div className="col lg:col-span-2" style={{ gap: 16 }}>
          <Card
            title="Saved templates"
            sub="Reusable onboarding plans"
            np
            acts={<Chips items={['All', 'Published', 'Draft']} value={tplFilter} onChange={setTplFilter} />}
          >
            {shownTemplates.length === 0 ? (
              <div className="empty">
                {tplFilter === 'All'
                  ? 'No saved templates yet — build one with the wizard and save it.'
                  : `No ${tplFilter.toLowerCase()} templates.`}
              </div>
            ) : shownTemplates.map(t => (
              <div
                key={t.id}
                className="list-row"
                role="button"
                tabIndex={0}
                style={{ cursor: 'pointer', background: selId === t.id ? 'var(--accent-soft)' : undefined }}
                onClick={() => setSelId(selId === t.id ? null : t.id)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelId(selId === t.id ? null : t.id);
                  }
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b style={{ fontWeight: 500 }}>{t.name}</b>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    {t.taskCount} tasks · {t.durationDays} days · {t.activeCount} active
                  </div>
                </div>
                <Badge s={t.status} />
              </div>
            ))}
          </Card>

          {sel && (
            <Card title="Template contents" sub="Quick review of what will load for a new employee">
              <div className="kv">
                <dt>Template name</dt>
                <dd className="row" style={{ gap: 8 }}>
                  <b style={{ fontWeight: 600 }}>{sel.name}</b>
                  <Badge s={sel.status} />
                </dd>
                <dt>Scope</dt>
                <dd className="muted">
                  {[sel.department, sel.employmentType, sel.designation, sel.company].filter(Boolean).join(' · ') || '—'}
                </dd>
                <dt>Policies selected</dt>
                <dd>
                  {sel.policies.length > 0 ? (
                    <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                      {sel.policies.map((p, i) => (
                        <span className="tag" key={`${p.name}-${i}`}>
                          {p.name}
                          <span className="faint" style={{ marginLeft: 5 }}>{p.sourceModule}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="faint">None selected</span>
                  )}
                </dd>
                <dt>Trainings selected</dt>
                <dd>
                  {sel.trainings.length > 0 ? (
                    <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                      {sel.trainings.map((t, i) => (
                        <span className="tag" key={`${t.id ?? 'x'}-${i}`}>{t.name ?? 'Removed item'}</span>
                      ))}
                    </div>
                  ) : (
                    <span className="faint">None selected</span>
                  )}
                </dd>
                <dt>Saved</dt>
                <dd className="muted">
                  {fmtD(sel.savedAt)} · {sel.taskCount} tasks · {sel.activeCount} active
                </dd>
              </div>
              <div className="row mt16" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy || sel.status === 'Published'}
                  onClick={() => void publishTemplate(sel)}
                >
                  Publish
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => prefillFrom(sel)}>
                  New from this
                </button>
                <button type="button" className="btn danger" disabled={busy} onClick={() => void deleteTemplate(sel)}>
                  Delete
                </button>
                <span className="sp" />
                {sel.status === 'Published' && (
                  <span className="muted" style={{ fontSize: 11.5 }}>Published — applies to new onboardings</span>
                )}
              </div>
            </Card>
          )}
        </div>

        {/* right — the 3-step wizard + explainer */}
        <div className="col lg:col-span-3" style={{ gap: 16 }}>
          <Card title="Onboarding setup — Onboarding templates" sub="Name the template, then select its policies and training">
            <p className="section-t">1 · Name your template</p>
            <div className="g grid-cols-1 md:grid-cols-2">
              <div className="md:col-span-2">
                <Fld label="Template name *" hint="This name appears in Start Onboarding when HR chooses a plan for a joiner.">
                  <input className="inp" placeholder="e.g., Developer Onboarding" value={wName} onChange={e => setWName(e.target.value)} />
                </Fld>
              </div>
              <Fld label="Department">
                <Sel opts={deptOpts} value={deptVal} onChange={setWDept} />
              </Fld>
              <Fld label="Designation">
                <input className="inp" placeholder="e.g., Senior Developer" value={wDesig} onChange={e => setWDesig(e.target.value)} />
              </Fld>
              <Fld label="Employment type">
                <Sel opts={empTypeOpts} value={empTypeVal} onChange={setWEmpType} />
              </Fld>
              <Fld label="Duration">
                <Sel opts={durationOpts} value={wDuration} onChange={setWDuration} />
              </Fld>
              <Fld label="Priority" hint="Higher wins on overlap">
                <Sel opts={priorityOpts} value={wPriority} onChange={setWPriority} />
              </Fld>
              <Fld label="Company">
                <Sel opts={companyOpts} value={companyVal} onChange={setWCompany} />
              </Fld>
            </div>

            <div className="divider" />
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <p className="section-t" style={{ margin: 0 }}>2 · Select policies for this template</p>
              <span className="faint" style={{ fontSize: 11.5 }}>Source module policies stay synced</span>
            </div>
            <label className="check" style={{ marginBottom: 10 }}>
              <input
                type="checkbox"
                checked={allPoliciesChecked}
                onChange={e => setWPolicyIds(e.target.checked ? d.availablePolicies.map(p => p.id) : [])}
              />
              <span>Select all applicable policies</span>
            </label>
            {d.availablePolicies.length === 0 ? (
              <div className="empty">No policies available yet — configure source policies in Leave and Attendance.</div>
            ) : groups.map(g => (
              <div key={g.module} style={{ border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', marginTop: 10 }}>
                <div className="row" style={{ padding: '8px 12px', background: '#fafbfc', borderBottom: '1px solid var(--line2)' }}>
                  <b style={{ fontSize: 12.5 }}>{g.module} group</b>
                  <span className="faint" style={{ fontSize: 11 }}>{g.caption}</span>
                  <span className="sp" />
                  <span className="tag">{g.items.length} policies</span>
                </div>
                <div style={{ padding: '0 12px' }}>
                  {g.items.map((p, i) => (
                    <label
                      className="check"
                      key={p.id}
                      style={{ padding: '9px 0', borderBottom: i === g.items.length - 1 ? 'none' : '1px solid var(--line2)' }}
                    >
                      <input
                        type="checkbox"
                        checked={wPolicyIds.includes(p.id)}
                        onChange={e => setWPolicyIds(e.target.checked ? [...wPolicyIds, p.id] : wPolicyIds.filter(x => x !== p.id))}
                      />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <b style={{ fontWeight: 500 }}>{p.name}</b>
                        {p.version ? <span className="faint" style={{ marginLeft: 8, fontSize: 11.5 }}>{p.version}</span> : null}
                      </span>
                      <span className="tag">{p.sourceModule}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
            <p className="faint" style={{ fontSize: 11.5, marginTop: 10 }}>
              Policies shown here come from Leave → Leave Setup and Attendance → Attendance Policy Rules,
              plus custom policies. Configure or edit a source policy in its module; the template uses
              that same policy record.
            </p>

            <div className="divider" />
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <p className="section-t" style={{ margin: 0 }}>3 · Select training & induction</p>
              <span className="faint" style={{ fontSize: 11.5 }}>Items configured in Training Library</span>
            </div>
            <div className="row" style={{ marginBottom: 10 }}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={allTrainingsChecked}
                  onChange={e => setWTrainingIds(e.target.checked ? d.availableTrainings.map(t => t.id) : [])}
                />
                <span>Select all training items</span>
              </label>
              <span className="sp" />
              <button type="button" className="btn ghost sm" onClick={() => setMiniOpen(true)}>+ Create training item</button>
            </div>
            {d.availableTrainings.length === 0 ? (
              <div className="empty">No training items yet — create one with &quot;Create training item&quot;.</div>
            ) : (
              <div className="g grid-cols-1 md:grid-cols-2">
                {d.availableTrainings.map(t => (
                  <label className="check" key={t.id} style={{ padding: '6px 0' }}>
                    <input
                      type="checkbox"
                      checked={wTrainingIds.includes(t.id)}
                      onChange={e => setWTrainingIds(e.target.checked ? [...wTrainingIds, t.id] : wTrainingIds.filter(x => x !== t.id))}
                    />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <b style={{ fontWeight: 500 }}>{t.name}</b>
                      <span className="faint" style={{ marginLeft: 6, fontSize: 11.5 }}>{t.duration || 'Duration not set'}</span>
                    </span>
                    <span className="tag">{t.category}</span>
                  </label>
                ))}
              </div>
            )}
            <p className="faint" style={{ fontSize: 11.5, marginTop: 10 }}>
              Create named training items, attach documents or learning videos, then include the
              relevant items in this template.
            </p>

            <div className="row mt16" style={{ borderTop: '1px solid var(--line2)', paddingTop: 12 }}>
              <span className="faint" style={{ fontSize: 11.5 }}>
                {wPolicyIds.length} policies · {wTrainingIds.length} training items selected
              </span>
              <span className="sp" />
              <button type="button" className="btn primary" disabled={busy} onClick={() => void saveTemplate()}>
                Save template
              </button>
            </div>
          </Card>

          <Card title="How selection works" sub="Configured source → template → employee" np>
            {[
              'Configure a source policy or training',
              'Select it in this template',
              'Choose template in Start Onboarding',
              'Review and assign to joiner',
            ].map((step, i) => (
              <div className="list-row" key={step}>
                <span className="mono faint" style={{ width: 14 }}>{i + 1}</span>
                <b style={{ fontWeight: 500 }}>{step}</b>
              </div>
            ))}
            <div style={{ padding: '10px 16px' }}>
              <span className="faint" style={{ fontSize: 11.5 }}>
                Example: &quot;Developer Onboarding&quot; can include security and engineering training plus the
                applicable Leave and Attendance policies.
              </span>
            </div>
          </Card>
        </div>
      </div>

      <Modal
        open={miniOpen}
        onClose={() => setMiniOpen(false)}
        title="Create training & induction item"
        sub="Adds the item to the training library and makes it selectable here."
        width={480}
        foot={
          <>
            <button type="button" className="btn" onClick={() => setMiniOpen(false)}>Cancel</button>
            <button type="button" className="btn primary" disabled={busy || !miniName.trim()} onClick={() => void createTrainingItem()}>
              Add to training library
            </button>
          </>
        }
      >
        <Fld label="Training name *">
          <input className="inp" placeholder="e.g., Secure coding introduction" value={miniName} onChange={e => setMiniName(e.target.value)} />
        </Fld>
        <div className="g grid-cols-1 sm:grid-cols-2" style={{ marginTop: 12 }}>
          <Fld label="Category">
            <Sel opts={TRAINING_CATEGORIES} value={miniCategory} onChange={setMiniCategory} />
          </Fld>
          <Fld label="Duration">
            <input className="inp" placeholder="e.g., 45 minutes" value={miniDuration} onChange={e => setMiniDuration(e.target.value)} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}

// ════════════════════════════════════════════════════════════════════
// 3 · TRAINING & INDUCTION SETTINGS (layered model)
// ════════════════════════════════════════════════════════════════════
export function GOConfigTrainingScreen() {
  const api = useGoApi<GoTrainingConfigPayload>(TRAINING_URL);

  const [createOpen, setCreateOpen] = useState(false);
  const [ctName, setCtName] = useState('');
  const [ctCategory, setCtCategory] = useState(TRAINING_CATEGORIES[0]);
  const [ctDuration, setCtDuration] = useState('');
  const [ctMaterial, setCtMaterial] = useState('');
  const [ctVideo, setCtVideo] = useState('');

  // blocks 2 + 3 — selected department + role
  const [deptName, setDeptName] = useState('');
  const [selRoleName, setSelRoleName] = useState('');
  const [addStd, setAddStd] = useState(ADD_STD_TRAINING);
  const [addRoleTr, setAddRoleTr] = useState(ADD_ROLE_TRAINING);
  const [newRoleName, setNewRoleName] = useState('');

  // block 4 — selection preview (department + role → auto-fetch)
  const [pvDeptName, setPvDeptName] = useState('');
  const [pvRoleName, setPvRoleName] = useState('');

  const [catFilter, setCatFilter] = useState('All');
  const [busy, setBusy] = useState(false);

  // the preview query is built from state: when department or role is
  // missing the base URL is used; when both are set the selection is
  // fetched automatically for that combination.
  const treeNow = api.data?.tree ?? [];
  const pvDept = treeNow.find(t => t.name === pvDeptName) ?? null;
  const pvDeptId = pvDept?.id ?? '';
  const pvRoleId = pvDept?.roles.find(r => r.name === pvRoleName)?.id ?? '';
  const selUrl = pvDeptId && pvRoleId
    ? `${TRAINING_URL}?departmentId=${encodeURIComponent(pvDeptId)}&roleId=${encodeURIComponent(pvRoleId)}`
    : TRAINING_URL;
  const selApi = useGoApi<GoTrainingConfigPayload>(selUrl);

  const createTraining = async () => {
    if (!ctName.trim()) { bad('Enter a training name.'); return; }
    setBusy(true);
    try {
      await goPost(TRAINING_URL, {
        action: 'create_training',
        name: ctName.trim(),
        category: ctCategory,
        duration: ctDuration.trim(),
        material: ctMaterial.trim() || null,
        videoUrl: ctVideo.trim() || null,
      });
      ok('Training item created');
      setCreateOpen(false);
      setCtName(''); setCtDuration(''); setCtMaterial(''); setCtVideo('');
      void api.reload();
      void selApi.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to create training');
    } finally {
      setBusy(false);
    }
  };

  if (api.error) {
    return (
      <GoScope>
        <PH title="Training & Induction Settings" desc="Create reusable training items with learning materials and self-learning video links." />
        <ErrCard msg={api.error} onRetry={() => void api.reload()} />
      </GoScope>
    );
  }
  if (!api.data) {
    return (
      <GoScope>
        <PH title="Training & Induction Settings" desc="Create reusable training items with learning materials and self-learning video links." />
        <LoadCard msg="Loading training & induction settings…" />
      </GoScope>
    );
  }
  const d = api.data;

  const tree = d.tree;
  const dept = tree.find(t => t.name === deptName) ?? null;
  const selRole = dept?.roles.find(r => r.name === selRoleName) ?? null;

  const unassigned = dept
    ? d.library.filter(l => !dept.standardTrainings.some(t => t.id === l.id))
    : [];
  const addStdTarget = addStd === ADD_STD_TRAINING ? null : unassigned.find(u => u.name === addStd) ?? null;

  const roleUnassigned = selRole
    ? d.library.filter(l => !selRole.trainings.some(t => t.id === l.id))
    : [];
  const roleAddTarget = addRoleTr === ADD_ROLE_TRAINING ? null : roleUnassigned.find(u => u.name === addRoleTr) ?? null;

  const libCats = [...new Set(d.library.map(l => l.category))].sort();
  const segItems = ['All', ...libCats];
  const catVal = segItems.includes(catFilter) ? catFilter : 'All';
  const shownLibrary = catVal === 'All' ? d.library : d.library.filter(l => l.category === catVal);

  const pvBoth = pvDeptName !== '' && pvRoleName !== '';
  const selection = selApi.data?.selection ?? null;
  const selRows = selection ? [...selection.standardTrainings, ...selection.roleTrainings] : [];

  // shared mutation runner — reloads the tree AND the selection preview
  const run = async (body: Record<string, unknown>, msg: string): Promise<boolean> => {
    setBusy(true);
    try {
      await goPost(TRAINING_URL, body);
      ok(msg);
      void api.reload();
      void selApi.reload();
      return true;
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Action failed');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addDeptTraining = async () => {
    if (!dept || !addStdTarget) return;
    const done = await run(
      { action: 'assign_dept_training', departmentId: dept.id, trainingItemId: addStdTarget.id },
      `Training "${addStdTarget.name}" added to ${dept.name}`,
    );
    if (done) setAddStd(ADD_STD_TRAINING);
  };

  const removeDeptTraining = async (itemId: string) => {
    if (!dept) return;
    const t = dept.standardTrainings.find(x => x.id === itemId);
    await run(
      { action: 'remove_dept_training', departmentId: dept.id, trainingItemId: itemId },
      `Training "${t?.name ?? itemId}" removed from ${dept.name}`,
    );
  };

  const addRole = async () => {
    const roleName = newRoleName.trim();
    if (!dept || !roleName) { bad('Enter a role name first'); return; }
    const done = await run(
      { action: 'add_role', departmentId: dept.id, roleName },
      `Role "${roleName}" added to ${dept.name}`,
    );
    if (done) {
      setNewRoleName('');
      setSelRoleName(roleName);
    }
  };

  const removeRole = async (role: GoRoleNode) => {
    if (!dept) return;
    const done = await run(
      { action: 'remove_role', roleId: role.id },
      `Role "${role.name}" removed from ${dept.name}`,
    );
    if (done && selRoleName === role.name) setSelRoleName('');
  };

  const addRoleTraining = async () => {
    if (!selRole || !roleAddTarget) return;
    const done = await run(
      { action: 'assign_role_training', roleId: selRole.id, trainingItemId: roleAddTarget.id },
      `Training "${roleAddTarget.name}" assigned to role "${selRole.name}"`,
    );
    if (done) setAddRoleTr(ADD_ROLE_TRAINING);
  };

  const removeRoleTraining = async (itemId: string) => {
    if (!selRole) return;
    const t = selRole.trainings.find(x => x.id === itemId);
    await run(
      { action: 'remove_role_training', roleId: selRole.id, trainingItemId: itemId },
      `Training "${t?.name ?? itemId}" removed from role "${selRole.name}"`,
    );
  };

  const deptOpts = [SEL_DEPT, ...tree.map(t => t.name)];
  const pvRoleOpts = [SEL_ROLE, ...(pvDept?.roles.map(r => r.name) ?? [])];

  return (
    <GoScope>
      <PH
        title="Training & Induction Settings"
        desc="Create reusable training items with learning materials and self-learning video links."
        acts={
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
            + Create training
          </button>
        }
      />
      <p className="muted" style={{ marginBottom: 16, fontSize: 12.5, maxWidth: 720 }}>
        Saved items become available in Template Configuration. Department standard trainings and
        role-specific trainings feed Start Onboarding and Training & Induction.
      </p>

      <div className="g grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
        <Kpi l="Training items" v={d.kpis.trainingItems} f="In the training library" />
        <Kpi l="Learning materials" v={d.kpis.learningMaterials} f="Items with a document" />
        <Kpi l="Self-learning videos" v={d.kpis.selfLearningVideos} f="Items with a video link" />
        <Kpi l="Departments" v={d.kpis.departments} f="Live from the company module" />
        <Kpi l="Roles" v={d.kpis.roles} f="Role-specific training layers" />
      </div>

      <div className="col" style={{ gap: 16, marginTop: 16 }}>
        {/* Block 1 — training library */}
        <Card
          title="Training library"
          sub="Items available to templates, departments and roles"
          np
          acts={
            segItems.length > 1 ? (
              <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
                <Seg items={segItems} value={catVal} onChange={setCatFilter} />
              </div>
            ) : undefined
          }
        >
          {shownLibrary.length > 0 ? (
            <div className="tbl-wrap" style={{ maxHeight: 420 }}>
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Category</th>
                    <th>Duration</th>
                    <th>Material</th>
                    <th>Video</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shownLibrary.map(l => (
                    <tr key={l.id}>
                      <td><b style={{ fontWeight: 500 }}>{l.name}</b></td>
                      <td><span className="tag">{l.category}</span></td>
                      <td>{l.duration || <span className="faint">—</span>}</td>
                      <td className="mono" style={{ fontSize: 12 }}>{l.material || <span className="faint">—</span>}</td>
                      <td>
                        {l.videoUrl
                          ? <a className="link" href={l.videoUrl} target="_blank" rel="noopener noreferrer">Video ↗</a>
                          : <span className="faint">—</span>}
                      </td>
                      <td><Badge s={l.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">
              {d.library.length === 0
                ? 'No training items yet — create the first one with "Create training".'
                : 'No training items in this category.'}
            </div>
          )}
        </Card>

        {/* Block 2 — department standard trainings */}
        <Card title="Department trainings" sub="Standard trainings for everyone joining the department">
          <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
            <Sel
              opts={deptOpts}
              value={deptName || SEL_DEPT}
              onChange={v => {
                setDeptName(v === SEL_DEPT ? '' : v);
                setSelRoleName('');
                setAddRoleTr(ADD_ROLE_TRAINING);
              }}
              style={{ maxWidth: 280 }}
            />
            {dept && (
              <span className="tag">
                {dept.roles.length} roles · {dept.standardTrainings.length} standard trainings
              </span>
            )}
          </div>
          {!dept ? (
            <div className="empty">Select a department to view and manage its standard trainings.</div>
          ) : (
            <>
              <p className="section-t">Standard trainings · {dept.name}</p>
              {dept.standardTrainings.length === 0 ? (
                <span className="faint" style={{ fontSize: 12.5 }}>
                  No standard trainings assigned to this department yet.
                </span>
              ) : (
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  {dept.standardTrainings.map(t => (
                    <span className="tag" key={t.id}>
                      {t.name}
                      <button
                        type="button"
                        className="link"
                        style={{ marginLeft: 6, fontWeight: 600 }}
                        aria-label={`Remove ${t.name} from ${dept.name}`}
                        disabled={busy}
                        onClick={() => void removeDeptTraining(t.id)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="row mt12" style={{ flexWrap: 'wrap' }}>
                <Sel
                  opts={[ADD_STD_TRAINING, ...unassigned.map(u => u.name)]}
                  value={addStd}
                  onChange={setAddStd}
                  style={{ maxWidth: 300 }}
                />
                <button type="button" className="btn" disabled={!addStdTarget || busy} onClick={() => void addDeptTraining()}>
                  Add training
                </button>
                {unassigned.length === 0 && (
                  <span className="faint" style={{ fontSize: 11.5 }}>All library items are already assigned.</span>
                )}
              </div>
            </>
          )}
        </Card>

        {/* Block 3 — roles & role-specific trainings */}
        <Card
          title="Roles & role-specific trainings"
          sub="Each role in the department gets its own trainings, different from other roles"
        >
          {!dept ? (
            <div className="empty">Select a department above — its roles and role-specific trainings are managed here.</div>
          ) : (
            <>
              <p className="section-t">Roles · {dept.name}</p>
              {dept.roles.length === 0 ? (
                <span className="faint" style={{ fontSize: 12.5 }}>
                  No roles added to this department yet — add the first one below.
                </span>
              ) : (
                <div className="chips">
                  {dept.roles.map(r => (
                    <span className="row" key={r.id} style={{ gap: 4 }}>
                      <button
                        type="button"
                        className={'chip' + (selRoleName === r.name ? ' on' : '')}
                        onClick={() => setSelRoleName(selRoleName === r.name ? '' : r.name)}
                      >
                        {r.name} · {r.trainings.length} trainings
                      </button>
                      <button
                        type="button"
                        className="btn sm ghost"
                        aria-label={`Remove role ${r.name}`}
                        disabled={busy}
                        onClick={() => void removeRole(r)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="row mt12" style={{ flexWrap: 'wrap' }}>
                <input
                  className="inp"
                  placeholder="e.g., Junior Developer"
                  value={newRoleName}
                  onChange={e => setNewRoleName(e.target.value)}
                  style={{ maxWidth: 280 }}
                />
                <button type="button" className="btn" disabled={!newRoleName.trim() || busy} onClick={() => void addRole()}>
                  + Add role
                </button>
              </div>

              {selRole ? (
                <>
                  <p className="section-t" style={{ marginTop: 16 }}>
                    {selRole.name} — role-specific trainings
                  </p>
                  {selRole.trainings.length === 0 ? (
                    <span className="faint" style={{ fontSize: 12.5 }}>
                      No role-specific trainings for {selRole.name} yet — add the first one below.
                    </span>
                  ) : (
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      {selRole.trainings.map(t => (
                        <span className="tag" key={t.id}>
                          {t.name}
                          <button
                            type="button"
                            className="link"
                            style={{ marginLeft: 6, fontWeight: 600 }}
                            aria-label={`Remove ${t.name} from ${selRole.name}`}
                            disabled={busy}
                            onClick={() => void removeRoleTraining(t.id)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="row mt12" style={{ flexWrap: 'wrap' }}>
                    <Sel
                      opts={[ADD_ROLE_TRAINING, ...roleUnassigned.map(u => u.name)]}
                      value={addRoleTr}
                      onChange={setAddRoleTr}
                      style={{ maxWidth: 300 }}
                    />
                    <button type="button" className="btn" disabled={!roleAddTarget || busy} onClick={() => void addRoleTraining()}>
                      Add training to role
                    </button>
                    {roleUnassigned.length === 0 && (
                      <span className="faint" style={{ fontSize: 11.5 }}>All library items are already assigned to this role.</span>
                    )}
                  </div>
                </>
              ) : (
                <div className="faint mt12" style={{ fontSize: 12.5 }}>
                  Click a role chip to manage its role-specific trainings.
                </div>
              )}
            </>
          )}
        </Card>

        {/* Block 4 — auto-fetch selection preview */}
        <Card
          title="Selection preview — trainings that load for an employee"
          sub="What Start Onboarding fetches automatically for a department + role"
          np
        >
          <div style={{ padding: '14px 16px 0' }}>
            <div className="g grid-cols-1 md:grid-cols-2">
              <Fld label="Department">
                <Sel
                  opts={deptOpts}
                  value={pvDeptName || SEL_DEPT}
                  onChange={v => {
                    setPvDeptName(v === SEL_DEPT ? '' : v);
                    setPvRoleName('');
                  }}
                />
              </Fld>
              <Fld label="Role">
                <Sel opts={pvRoleOpts} value={pvRoleName || SEL_ROLE} onChange={v => setPvRoleName(v === SEL_ROLE ? '' : v)} />
              </Fld>
            </div>
            {pvBoth && selection && (
              <div className="row mt12" style={{ flexWrap: 'wrap' }}>
                <b>{selection.department}</b>
                <span className="faint">·</span>
                <b>{selection.role}</b>
                <span className="faint">→</span>
                <span className="mono" style={{ fontWeight: 600 }}>{selection.total}</span>
                <span className="muted" style={{ fontSize: 12 }}>trainings</span>
                <span className="sp" />
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {selection.standardTrainings.length} standard · {selection.roleTrainings.length} role-specific
                </span>
              </div>
            )}
          </div>
          <div className="mt12" style={{ maxHeight: 280, overflowY: 'auto' }}>
            {!pvBoth ? (
              <div className="empty">Select a department and a role — the trainings for that combination load automatically.</div>
            ) : selApi.loading ? (
              <div className="empty">Fetching trainings…</div>
            ) : selRows.length === 0 ? (
              <div className="empty">No trainings configured for this department and role yet.</div>
            ) : selRows.map(t => (
              <div className="list-row" key={`${t.kind}-${t.id}`}>
                <span className={'badge ' + (t.kind === 'Standard' ? 'b-info' : 'b-vio')}><i />{t.kind}</span>
                <b style={{ fontWeight: 500 }}>{t.name}</b>
                <span className="tag">{t.category}</span>
                <span className="sp" />
                <span className="mono faint" style={{ fontSize: 12 }}>{t.duration || '—'}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create training"
        sub="Name the training and add any learning resources employees need."
        width={540}
        foot={
          <>
            <button type="button" className="btn" onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="button" className="btn primary" disabled={busy || !ctName.trim()} onClick={() => void createTraining()}>
              Save training
            </button>
          </>
        }
      >
        <Fld label="Training name *">
          <input className="inp" placeholder="e.g., Information Security Basics" value={ctName} onChange={e => setCtName(e.target.value)} />
        </Fld>
        <div className="g grid-cols-1 sm:grid-cols-2" style={{ marginTop: 12 }}>
          <Fld label="Category">
            <Sel opts={TRAINING_CATEGORIES} value={ctCategory} onChange={setCtCategory} />
          </Fld>
          <Fld label="Duration">
            <input className="inp" placeholder="e.g., 45 minutes" value={ctDuration} onChange={e => setCtDuration(e.target.value)} />
          </Fld>
        </div>
        <div style={{ marginTop: 12 }}>
          <Fld label="Learning material" hint="Document name shown in the library">
            <input className="inp" placeholder="e.g., Security awareness.pdf" value={ctMaterial} onChange={e => setCtMaterial(e.target.value)} />
          </Fld>
        </div>
        <div style={{ marginTop: 12 }}>
          <Fld label="Self-learning video URL" hint="A link employees can open for self-paced learning">
            <input className="inp" placeholder="https://…" value={ctVideo} onChange={e => setCtVideo(e.target.value)} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}
