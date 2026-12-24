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
const DURATION_OPTS = ['90 days', '60 days', '30 days', '180 days'];
const PRIORITY_OPTS = ['10', '20', '30'];
const COMPANY_ALL = 'Tech Globe (all)';
const SEL_DEPT = 'Select department';
const SEL_ROLE = 'Select role';

// scope model — General (all employees) / Department / Department + Designation
const SCOPE_OPTS = ['General', 'Department', 'Department + Designation'] as const;
const SCOPE_VALUE: Record<string, string> = {
  'General': 'general',
  'Department': 'department',
  'Department + Designation': 'designation',
};
const SCOPE_LABEL: Record<string, string> = {
  general: 'General',
  department: 'Department',
  designation: 'Department + Designation',
};

interface GoFileBlob { name: string; mime: string; size: number; dataUrl: string }
interface GoDeptRef { id: string; name: string }
interface GoDesigRef { id: string; title: string; departmentId: string }

/** Read a File as a base64 data URL (upload helper). */
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

/** Designation options filtered by the selected department (employee module masters). */
function desigOptsForDept(designations: GoDesigRef[], deptId: string | null): string[] {
  const list = deptId ? designations.filter(x => x.departmentId === deptId) : designations;
  return list.map(x => x.title);
}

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
  sourceModule: string; appliesTo: string;
  scope: string; scopeLabel: string; department: string | null; designation: string | null;
  customFields: GoPolicyCustomField[];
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
  departments: GoDeptRef[];
  designations: GoDesigRef[];
}

// /api/genspark-onboarding/config/templates
interface GoTplPolicyRef { name: string; sourceModule: string }
interface GoTplTrainingRef { id: string | undefined; name: string | undefined; category: string | undefined; duration: string | undefined }
interface GoTemplateRow {
  id: string; name: string; status: string; durationDays: number; priority: number;
  company: string; department: string; designation: string; employmentType: string;
  scope: string; scopeLabel: string;
  taskCount: number; activeCount: number;
  policies: GoTplPolicyRef[]; trainings: GoTplTrainingRef[]; savedAt: string;
}
interface GoAvailablePolicy { id: string; name: string; version: string; sourceModule: string; scope: string; scopeLabel: string }
interface GoAvailableTraining {
  id: string; name: string; category: string; duration: string;
  material: string | null; materialFile: GoFileBlob | null;
  videoUrl: string | null; videoFile: GoFileBlob | null;
  scope: string; scopeLabel: string;
}
interface GoTemplateConfigPayload {
  templates: GoTemplateRow[];
  availablePolicies: GoAvailablePolicy[];
  availableTrainings: GoAvailableTraining[];
  departments: GoDeptRef[];
  designations: GoDesigRef[];
  companies: string[];
  employmentTypes: string[];
  kpis: { savedTemplates: number; policiesAvailable: number; trainingsAvailable: number };
}

// /api/genspark-onboarding/config/training — scope model payload
interface GoTrainingItemRow {
  id: string; name: string; duration: string;
  scope: string; scopeLabel: string;
  department: string | null; designation: string | null;
  material: string | null; materialFile: GoFileBlob | null;
  videoUrl: string | null; videoFile: GoFileBlob | null;
  status: string;
}
interface GoTrainingSelItem {
  id: string; name: string; duration: string;
  scope: string; scopeLabel: string;
  material: string | null; materialFile: GoFileBlob | null;
  videoUrl: string | null; videoFile: GoFileBlob | null;
}
interface GoTrainingSelection {
  department: string | null;
  designation: string | null;
  trainings: GoTrainingSelItem[];
  total: number;
}
interface GoTrainingConfigPayload {
  kpis: {
    trainingItems: number; generalItems: number; departmentScoped: number; designationScoped: number;
    learningMaterials: number; selfLearningVideos: number; departments: number; designations: number;
  };
  library: GoTrainingItemRow[];
  departments: GoDeptRef[];
  designations: GoDesigRef[];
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

  // create-custom-policy form (scope model: General / Department / Dept + Designation)
  const [cfName, setCfName] = useState('');
  const [cfVersion, setCfVersion] = useState('');
  const [cfScope, setCfScope] = useState<string>('General');
  const [cfDept, setCfDept] = useState('');
  const [cfDesig, setCfDesig] = useState('');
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
    const scopeVal = SCOPE_VALUE[cfScope] ?? 'general';
    const deptId = scopeVal === 'general' ? '' : (d0.departments.find(x => x.name === cfDept)?.id ?? '');
    const desigId = scopeVal === 'designation'
      ? (d0.designations.find(x => x.departmentId === deptId && x.title === cfDesig)?.id ?? '')
      : '';
    if (scopeVal !== 'general' && !deptId) { bad('Select a department'); return; }
    if (scopeVal === 'designation' && !desigId) { bad('Select a designation'); return; }
    setBusy(true);
    try {
      await goPost(POLICY_URL, {
        action: 'create_policy',
        name: cfName.trim(),
        version: cfVersion.trim() || 'v1.0',
        scope: scopeVal,
        departmentId: deptId || undefined,
        designationId: desigId || undefined,
        sourceModule: cfModule,
        customFields: cfFieldName.trim()
          ? [{ name: cfFieldName.trim(), type: 'Text', value: cfFieldValue.trim() }]
          : [],
      });
      ok('Custom policy created');
      setCreateOpen(false);
      setCfName(''); setCfVersion(''); setCfScope('General'); setCfDept(''); setCfDesig(''); setCfFieldName(''); setCfFieldValue('');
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
  const d0 = d;
  const cfScopeVal = SCOPE_VALUE[cfScope] ?? 'general';
  const cfDeptId = cfDept ? d0.departments.find(x => x.name === cfDept)?.id ?? null : null;
  const cfDesigOpts = desigOptsForDept(d0.designations, cfDeptId);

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
          <Fld label="Source module">
            <Sel opts={SOURCE_MODULE_OPTS} value={cfModule} onChange={setCfModule} />
          </Fld>
          <div className="sm:col-span-2">
            <Fld label="Applies to (scope)" hint="General shows for all departments; Department / Department + Designation scope it to that selection">
              <Seg items={[...SCOPE_OPTS]} value={cfScope} onChange={v => { setCfScope(v); setCfDesig(''); }} />
            </Fld>
          </div>
          {cfScopeVal !== 'general' && (
            <Fld label="Department *" hint="From the Employee module masters">
              <Sel
                opts={[SEL_DEPT, ...d0.departments.map(x => x.name)]}
                value={cfDept || SEL_DEPT}
                onChange={v => { setCfDept(v === SEL_DEPT ? '' : v); setCfDesig(''); }}
              />
            </Fld>
          )}
          {cfScopeVal === 'designation' && (
            <Fld label="Designation *" hint={cfDept ? `Designations of ${cfDept}` : 'Select a department first'}>
              <Sel
                opts={[SEL_ROLE, ...cfDesigOpts]}
                value={cfDesig || SEL_ROLE}
                onChange={v => setCfDesig(v === SEL_ROLE ? '' : v)}
              />
            </Fld>
          )}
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

  // wizard state (step 1) — scope model: General / Department / Dept + Designation
  const [wName, setWName] = useState('');
  const [wScope, setWScope] = useState<string>('General');
  const [wDept, setWDept] = useState('');
  const [wDesig, setWDesig] = useState('');
  const [wEmpType, setWEmpType] = useState('');
  const [wDuration, setWDuration] = useState(DURATION_OPTS[0]);
  const [wPriority, setWPriority] = useState(PRIORITY_OPTS[0]);
  const [wCompany, setWCompany] = useState('');
  // wizard state (steps 2 + 3)
  const [wPolicyIds, setWPolicyIds] = useState<string[]>([]);
  const [wTrainingIds, setWTrainingIds] = useState<string[]>([]);
  // step-3 "create training item" mini modal (scope-aware)
  const [miniOpen, setMiniOpen] = useState(false);
  const [miniName, setMiniName] = useState('');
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

  const wScopeVal = SCOPE_VALUE[wScope] ?? 'general';
  const wDeptId = wDept ? d.departments.find(x => x.name === wDept)?.id ?? null : null;
  const wDesigOpts = desigOptsForDept(d.designations, wDeptId);

  // option lists (data-driven, with the current value always selectable so
  // "New from this" can prefill values outside the default lists)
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
    setWScope('General');
    setWDept('');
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
    setWScope(SCOPE_LABEL[t.scope] ?? 'General');
    setWDept(t.department && t.department !== 'Any' ? t.department : '');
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
    const scopeVal = SCOPE_VALUE[wScope] ?? 'general';
    const deptId = scopeVal === 'general' ? '' : wDeptId ?? '';
    const desigId = scopeVal === 'designation'
      ? (d.designations.find(x => x.departmentId === deptId && x.title === wDesig)?.id ?? '')
      : '';
    if (scopeVal !== 'general' && !deptId) { bad('Select a department.'); return; }
    if (scopeVal === 'designation' && !desigId) { bad('Select a designation.'); return; }
    setBusy(true);
    try {
      await goPost(TEMPLATE_URL, {
        action: 'save_template',
        name,
        scope: scopeVal,
        departmentId: deptId || undefined,
        designationId: desigId || undefined,
        durationDays: parseInt(wDuration, 10) || 90,
        priority: parseInt(wPriority, 10) || 10,
        company: companyVal,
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
    // the mini-create inherits the wizard's own scope selection
    const scopeVal = SCOPE_VALUE[wScope] ?? 'general';
    const deptId = scopeVal === 'general' ? '' : wDeptId ?? '';
    const desigId = scopeVal === 'designation'
      ? (d.designations.find(x => x.departmentId === deptId && x.title === wDesig)?.id ?? '')
      : '';
    if (scopeVal !== 'general' && !deptId) { bad('Select a department in step 1 first.'); return; }
    if (scopeVal === 'designation' && !desigId) { bad('Select a designation in step 1 first.'); return; }
    setBusy(true);
    try {
      await goPost(TRAINING_URL, {
        action: 'create_training',
        name: miniName.trim(),
        scope: scopeVal,
        departmentId: deptId || undefined,
        designationId: desigId || undefined,
        duration: miniDuration.trim(),
      });
      ok('Training item created — select it in the list');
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
              <div className="md:col-span-2">
                <Fld label="Applies to (scope) *" hint="General templates show for every department & designation; Department / Department + Designation match only that selection">
                  <Seg items={[...SCOPE_OPTS]} value={wScope} onChange={v => { setWScope(v); setWDesig(''); }} />
                </Fld>
              </div>
              {wScopeVal !== 'general' && (
                <Fld label="Department *" hint="From the Employee module masters">
                  <Sel
                    opts={[SEL_DEPT, ...d.departments.map(x => x.name)]}
                    value={wDept || SEL_DEPT}
                    onChange={v => { setWDept(v === SEL_DEPT ? '' : v); setWDesig(''); }}
                  />
                </Fld>
              )}
              {wScopeVal === 'designation' && (
                <Fld label="Designation *" hint={wDept ? `Designations of ${wDept}` : 'Select a department first'}>
                  <Sel
                    opts={[SEL_ROLE, ...wDesigOpts]}
                    value={wDesig || SEL_ROLE}
                    onChange={v => setWDesig(v === SEL_ROLE ? '' : v)}
                  />
                </Fld>
              )}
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
          <div className="sm:col-span-2">
            <span className="tag" title="Inherited from step 1">
              Scope: {wScope}{wScopeVal !== 'general' && wDept ? ` · ${wDept}` : ''}{wScopeVal === 'designation' && wDesig ? ` · ${wDesig}` : ''}
            </span>
          </div>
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
// 3 · TRAINING & INDUCTION SETTINGS (scope model)
// ════════════════════════════════════════════════════════════════════
export function GOConfigTrainingScreen() {
  const api = useGoApi<GoTrainingConfigPayload>(TRAINING_URL);

  // create-training form — scope model + uploads
  const [createOpen, setCreateOpen] = useState(false);
  const [ctName, setCtName] = useState('');
  const [ctScope, setCtScope] = useState<string>('General');
  const [ctDept, setCtDept] = useState('');
  const [ctDesig, setCtDesig] = useState('');
  const [ctDuration, setCtDuration] = useState('');
  const [ctMaterialFile, setCtMaterialFile] = useState<GoFileBlob | null>(null);
  const [ctMaterialLink, setCtMaterialLink] = useState('');
  const [ctVideoFile, setCtVideoFile] = useState<GoFileBlob | null>(null);
  const [ctVideoLink, setCtVideoLink] = useState('');
  const [uploading, setUploading] = useState(false);

  // selection preview (department + designation → auto-fetch)
  const [pvDeptName, setPvDeptName] = useState('');
  const [pvDesigName, setPvDesigName] = useState('');

  const [scopeFilter, setScopeFilter] = useState('All');
  const [busy, setBusy] = useState(false);

  const pickMaterial = async (file: File | null) => {
    if (!file) { setCtMaterialFile(null); return; }
    if (file.size > 10 * 1024 * 1024) { bad('Material file too large — max 10MB'); return; }
    setUploading(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setCtMaterialFile({ name: file.name, mime: file.type || 'application/octet-stream', size: file.size, dataUrl });
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Could not read the file');
    } finally {
      setUploading(false);
    }
  };

  const pickVideo = async (file: File | null) => {
    if (!file) { setCtVideoFile(null); return; }
    if (file.size > 25 * 1024 * 1024) { bad('Video file too large — max 25MB'); return; }
    setUploading(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setCtVideoFile({ name: file.name, mime: file.type || 'video/mp4', size: file.size, dataUrl });
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Could not read the video');
    } finally {
      setUploading(false);
    }
  };

  // selection preview URL — built from the (possibly still loading) base
  // data so the hook runs unconditionally before any early return.
  const baseData = api.data;
  const pvDept = baseData?.departments.find(x => x.name === pvDeptName) ?? null;
  const pvDeptId = pvDept?.id ?? '';
  const pvDesig = pvDeptId && baseData
    ? baseData.designations.find(x => x.departmentId === pvDeptId && x.title === pvDesigName) ?? null
    : null;
  const selUrl = pvDeptId
    ? `${TRAINING_URL}?departmentId=${encodeURIComponent(pvDeptId)}${pvDesig ? `&designationId=${encodeURIComponent(pvDesig.id)}` : ''}`
    : TRAINING_URL;
  const selApi = useGoApi<GoTrainingConfigPayload>(selUrl);

  if (api.error) {
    return (
      <GoScope>
        <PH title="Training & Induction Settings" desc="Create trainings by department, designation, or general for all employees — with uploaded material and video." />
        <ErrCard msg={api.error} onRetry={() => void api.reload()} />
      </GoScope>
    );
  }
  if (!api.data) {
    return (
      <GoScope>
        <PH title="Training & Induction Settings" desc="Create trainings by department, designation, or general for all employees — with uploaded material and video." />
        <LoadCard msg="Loading training & induction settings…" />
      </GoScope>
    );
  }
  const d = api.data;

  const ctScopeVal = SCOPE_VALUE[ctScope] ?? 'general';
  const ctDeptId = ctDept ? d.departments.find(x => x.name === ctDept)?.id ?? null : null;
  const ctDesigOpts = desigOptsForDept(d.designations, ctDeptId);

  const createTraining = async () => {
    if (!ctName.trim()) { bad('Enter a training name.'); return; }
    const scopeVal = SCOPE_VALUE[ctScope] ?? 'general';
    const deptId = scopeVal === 'general' ? '' : ctDeptId ?? '';
    const desigId = scopeVal === 'designation'
      ? (d.designations.find(x => x.departmentId === deptId && x.title === ctDesig)?.id ?? '')
      : '';
    if (scopeVal !== 'general' && !deptId) { bad('Select a department.'); return; }
    if (scopeVal === 'designation' && !desigId) { bad('Select a designation.'); return; }
    setBusy(true);
    try {
      await goPost(TRAINING_URL, {
        action: 'create_training',
        name: ctName.trim(),
        scope: scopeVal,
        departmentId: deptId || undefined,
        designationId: desigId || undefined,
        duration: ctDuration.trim(),
        materialFile: ctMaterialFile ?? undefined,
        material: ctMaterialLink.trim() || undefined,
        videoFile: ctVideoFile ?? undefined,
        videoUrl: ctVideoLink.trim() || undefined,
      });
      ok('Training item created');
      setCreateOpen(false);
      setCtName(''); setCtScope('General'); setCtDept(''); setCtDesig(''); setCtDuration('');
      setCtMaterialFile(null); setCtMaterialLink(''); setCtVideoFile(null); setCtVideoLink('');
      void api.reload();
      void selApi.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to create training');
    } finally {
      setBusy(false);
    }
  };

  const removeTraining = async (id: string, name: string) => {
    setBusy(true);
    try {
      await goPost(TRAINING_URL, { action: 'delete_training', trainingItemId: id });
      ok(`Training "${name}" deleted`);
      void api.reload();
      void selApi.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to delete training');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (row: GoTrainingItemRow) => {
    const status = row.status === 'Active' ? 'Inactive' : 'Active';
    try {
      await goPost(TRAINING_URL, { action: 'set_status', trainingItemId: row.id, status });
      ok(`Training "${row.name}" set to ${status.toLowerCase()}`);
      void api.reload();
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to update training');
    }
  };

  const shownLibrary = scopeFilter === 'All'
    ? d.library
    : d.library.filter(l => SCOPE_LABEL[l.scope] === scopeFilter || (scopeFilter === 'General' && l.scope === 'general'));

  const selection = selApi.data?.selection ?? null;
  const selRows = selection?.trainings ?? [];

  return (
    <GoScope>
      <PH
        title="Training & Induction Settings"
        desc="Create trainings by department, designation, or general for all employees — with uploaded material and video."
        acts={
          <button type="button" className="btn primary" onClick={() => setCreateOpen(true)}>
            + Create training
          </button>
        }
      />

      <section aria-label="Training library overview">
        <div className="g grid-cols-2 lg:grid-cols-4">
          <Kpi l="Training items" v={d.kpis.trainingItems} f="Active items in the library" />
          <Kpi l="General (all employees)" v={d.kpis.generalItems} f="Same for every department" />
          <Kpi l="Department-scoped" v={d.kpis.departmentScoped} f={`Across ${d.kpis.departments} departments`} />
          <Kpi l="Dept + designation" v={d.kpis.designationScoped} f={`${d.kpis.designations} designations available`} />
        </div>
      </section>

      <Card
        className="mt16"
        title="Training library"
        sub={`${shownLibrary.length} of ${d.library.length} items · departments & designations come from the Employee module`}
        np
      >
        <div style={{ padding: '12px 16px 0' }}>
          <Filters>
            <Seg
              items={['All', 'General', 'Department', 'Department + Designation']}
              value={scopeFilter}
              onChange={setScopeFilter}
            />
            <span className="muted" style={{ fontSize: 12 }}>
              {d.kpis.learningMaterials} materials · {d.kpis.selfLearningVideos} videos
            </span>
          </Filters>
        </div>
        {shownLibrary.length > 0 ? (
          <div className="tbl-wrap" style={{ maxHeight: 460 }}>
            <table className="tbl">
              <thead>
                <tr>
                  <th>Training</th>
                  <th>Applies to</th>
                  <th>Duration</th>
                  <th>Material</th>
                  <th>Video</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {shownLibrary.map(l => (
                  <tr key={l.id}>
                    <td><b style={{ fontWeight: 500 }}>{l.name}</b></td>
                    <td>
                      <span className="tag">{l.scope === 'general' ? 'General' : l.scope === 'department' ? 'Department' : 'Dept + Desig'}</span>
                      {l.scope !== 'general' && (
                        <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                          {[l.department, l.designation].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="muted">{l.duration || '—'}</td>
                    <td>
                      {l.materialFile ? (
                        <a className="link" href={l.materialFile.dataUrl} download={l.materialFile.name} title={`Download ${l.materialFile.name}`}>
                          {l.materialFile.name.length > 22 ? l.materialFile.name.slice(0, 20) + '…' : l.materialFile.name} ↓
                        </a>
                      ) : l.material ? <span className="muted" style={{ fontSize: 12 }}>{l.material}</span> : <span className="faint">—</span>}
                    </td>
                    <td>
                      {l.videoFile ? (
                        <a className="link" href={l.videoFile.dataUrl} download={l.videoFile.name} title={`Download ${l.videoFile.name}`}>Video ↓</a>
                      ) : l.videoUrl ? (
                        <a className="link" href={l.videoUrl} target="_blank" rel="noopener noreferrer">Video ↗</a>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td><Badge s={l.status} /></td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <button type="button" className="btn sm ghost" onClick={() => void toggleStatus(l)}>
                          {l.status === 'Active' ? 'Deactivate' : 'Activate'}
                        </button>
                        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void removeTraining(l.id, l.name)}>
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No training items in this scope yet.</div>
        )}
      </Card>

      <Card
        className="mt16"
        title="Selection preview — trainings that load for an employee"
        sub="Pick a department (+ designation) — these trainings are fetched automatically in Start Onboarding"
        np
      >
        <div style={{ padding: '14px 16px 0' }}>
          <div className="g grid-cols-1 md:grid-cols-2">
            <Fld label="Department" hint="From the Employee module masters">
              <Sel
                opts={[SEL_DEPT, ...d.departments.map(x => x.name)]}
                value={pvDeptName || SEL_DEPT}
                onChange={v => { setPvDeptName(v === SEL_DEPT ? '' : v); setPvDesigName(''); }}
              />
            </Fld>
            <Fld label="Designation" hint="Scoped trainings for this department + designation">
              <Sel
                opts={[SEL_ROLE, ...desigOptsForDept(d.designations, pvDeptId)]}
                value={pvDesigName || SEL_ROLE}
                onChange={v => setPvDesigName(v === SEL_ROLE ? '' : v)}
              />
            </Fld>
          </div>
          <p className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
            General trainings + department trainings{pvDesigName ? ' + designation trainings' : ''} resolve for
            {pvDeptName ? ` ${pvDeptName}${pvDesigName ? ` · ${pvDesigName}` : ''}` : ' the selection above'}.
          </p>
        </div>
        {selApi.data && (
          <div className="tbl-wrap" style={{ maxHeight: 300 }}>
            {selRows.length > 0 ? (
              <table className="tbl">
                <thead>
                  <tr><th>Training</th><th>Applies to</th><th>Duration</th><th>Material</th><th>Video</th></tr>
                </thead>
                <tbody>
                  {selRows.map(t => (
                    <tr key={t.id}>
                      <td><b style={{ fontWeight: 500 }}>{t.name}</b></td>
                      <td><span className="tag">{t.scopeLabel}</span></td>
                      <td className="muted">{t.duration || '—'}</td>
                      <td>
                        {t.materialFile ? (
                          <a className="link" href={t.materialFile.dataUrl} download={t.materialFile.name}>Material ↓</a>
                        ) : t.material ? <span className="muted" style={{ fontSize: 12 }}>{t.material}</span> : <span className="faint">—</span>}
                      </td>
                      <td>
                        {t.videoFile ? (
                          <a className="link" href={t.videoFile.dataUrl} download={t.videoFile.name}>Video ↓</a>
                        ) : t.videoUrl ? (
                          <a className="link" href={t.videoUrl} target="_blank" rel="noopener noreferrer">Video ↗</a>
                        ) : <span className="faint">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="empty">
                {pvDeptName
                  ? 'No trainings configured for this selection yet — general trainings will still load.'
                  : 'Select a department to preview the trainings.'}
              </div>
            )}
          </div>
        )}
        {selApi.error && <div className="empty" style={{ color: 'var(--bad)' }}>{selApi.error}</div>}
      </Card>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create training"
        sub="Scope the training to a department + designation, or make it general for all employees."
        width={560}
        foot={
          <>
            <button type="button" className="btn" onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="button" className="btn primary" disabled={busy || uploading || !ctName.trim()} onClick={() => void createTraining()}>
              Create training
            </button>
          </>
        }
      >
        <div className="g grid-cols-1 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Fld label="Training name *">
              <input className="inp" placeholder="e.g., Junior Developer Induction" value={ctName} onChange={e => setCtName(e.target.value)} />
            </Fld>
          </div>
          <div className="sm:col-span-2">
            <Fld label="Applies to (scope) *" hint="General = same training for all employees">
              <Seg items={[...SCOPE_OPTS]} value={ctScope} onChange={v => { setCtScope(v); setCtDesig(''); }} />
            </Fld>
          </div>
          {ctScopeVal !== 'general' && (
            <Fld label="Department *" hint="From the Employee module masters">
              <Sel
                opts={[SEL_DEPT, ...d.departments.map(x => x.name)]}
                value={ctDept || SEL_DEPT}
                onChange={v => { setCtDept(v === SEL_DEPT ? '' : v); setCtDesig(''); }}
              />
            </Fld>
          )}
          {ctScopeVal === 'designation' && (
            <Fld label="Designation *" hint={ctDept ? `Designations of ${ctDept}` : 'Select a department first'}>
              <Sel
                opts={[SEL_ROLE, ...ctDesigOpts]}
                value={ctDesig || SEL_ROLE}
                onChange={v => setCtDesig(v === SEL_ROLE ? '' : v)}
              />
            </Fld>
          )}
          <Fld label="Duration">
            <input className="inp" placeholder="e.g., 2 hours / 3 days" value={ctDuration} onChange={e => setCtDuration(e.target.value)} />
          </Fld>
        </div>

        <p className="section-t" style={{ marginTop: 16 }}>Learning material</p>
        <Fld label="Upload document" hint="PDF, DOCX, PPT or image — max 10MB">
          <input
            className="inp"
            type="file"
            accept=".pdf,.doc,.docx,.ppt,.pptx,.txt,.csv,.png,.jpg,.jpeg"
            onChange={e => { void pickMaterial(e.target.files?.[0] ?? null); }}
          />
        </Fld>
        {ctMaterialFile && (
          <div className="row mt8" style={{ gap: 8 }}>
            <span className="tag">✓ {ctMaterialFile.name}</span>
            <span className="muted" style={{ fontSize: 11.5 }}>{Math.max(1, Math.round(ctMaterialFile.size / 1024))} KB</span>
            <span className="sp" />
            <button type="button" className="btn sm ghost" onClick={() => setCtMaterialFile(null)}>Remove</button>
          </div>
        )}
        <div style={{ marginTop: 10 }}>
          <Fld label="Or material link (optional)">
            <input className="inp" placeholder="https://…" value={ctMaterialLink} onChange={e => setCtMaterialLink(e.target.value)} />
          </Fld>
        </div>

        <p className="section-t" style={{ marginTop: 16 }}>Training video</p>
        <Fld label="Upload video" hint="MP4 / WebM — max 25MB">
          <input
            className="inp"
            type="file"
            accept="video/*"
            onChange={e => { void pickVideo(e.target.files?.[0] ?? null); }}
          />
        </Fld>
        {ctVideoFile && (
          <div className="row mt8" style={{ gap: 8 }}>
            <span className="tag">✓ {ctVideoFile.name}</span>
            <span className="muted" style={{ fontSize: 11.5 }}>{Math.max(1, Math.round(ctVideoFile.size / (1024 * 1024)))} MB</span>
            <span className="sp" />
            <button type="button" className="btn sm ghost" onClick={() => setCtVideoFile(null)}>Remove</button>
          </div>
        )}
        <div style={{ marginTop: 10 }}>
          <Fld label="Or video link (optional)">
            <input className="inp" placeholder="https://…" value={ctVideoLink} onChange={e => setCtVideoLink(e.target.value)} />
          </Fld>
        </div>
      </Modal>
    </GoScope>
  );
}
