/* eslint-disable @typescript-eslint/no-explicit-any -- loosely-typed dashboard page: workflow configs / API payloads are consumed as any (mirrors the sibling employees pages) */
'use client';
import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Badge, Btn, PageHeader, Card, Field, Input, Textarea, Grid,
  Section, toast, getAuthHeaders, apiUrl, useEmployeeOptions,
} from '@/components/emp-ui';
import '../emp-styles.css';

const WF_TYPES: [string, string, string, string][] = [
  ['employee_activation', 'Employee Activation', '/employees/onboarding-tracker', 'New employee onboarding → activation approval chain'],
  ['update_profile', 'Profile Update Request', '/employees/update-requests', 'Employee self-service profile change requests'],
  ['probation_confirmation', 'Probation Confirmation', '/employees/probation', 'Probation review → confirm/extend/terminate'],
  // BUG_514 — one company per tenant: the description no longer mentions "companies"
  ['transfer', 'Transfer', '/employees/transfer', 'Employee transfer between departments/branches'],
  // HRMS_BUG_320 — Promotion was missing from the request-type list, so no
  // Promotion approval workflow could ever be configured. The list in
  // employee-module-rules.ts is not editable here, so the extended type is
  // declared locally (the workflow-config API whitelist and the promotion
  // route read the same 'promotion' workflowType).
  ['promotion', 'Promotion', '/employees/promotion', 'Employee promotion with designation / CTC revision — routes through the configured chain like Transfer'],
  ['termination', 'Termination', '/employees/termination', 'Involuntary separation with compliance checks'],
  ['resignation', 'Resignation', '/employees/resignation', 'Voluntary resignation with exit survey'],
];
const APPROVER_TYPES = [
  ['reporting_manager', 'Reporting Manager'],
  ['hr_admin', 'HR Admin'],
  ['hr_head', 'HR Head'],
  ['tenant_admin', 'MD / Tenant Admin'],
  ['ceo', 'CEO'],
  ['specific_employee', 'Specific Employee'],
  ['finance', 'Finance'],
];

/* Engine option defaults — mirror approvalEngine.ts DEFAULT_OPTIONS so the
   settings page reloads with the same values the engine falls back to. */
const DEFAULT_OPTIONS = { skipIfRequester: true, allowDelegation: true, notifyEmail: true, notifyInApp: true, proxyTimeoutHours: 48 };

/** Controlled toggle (emp-ui Toggle keeps its own state — options must be
    controlled so the saved values reload and the Active toggle actually
    reaches the POST body). Reuses the same CSS classes. */
function OptToggle({ on, onChange, label, sub, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string; disabled?: boolean }) {
  return (
    <div className="tgl-row" style={disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
      onClick={() => { if (!disabled) onChange(!on); }} role="switch" aria-checked={on} aria-label={label}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}

export default function WorkflowsPage() {
  const router = useRouter();
  const [selType, setSelType] = useState('');
  const [configs, setConfigs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [designations, setDesignations] = useState<any[]>([]);
  const { employees } = useEmployeeOptions();

  const loadConfigs = () => {
    setLoading(true);
    fetch(apiUrl('/api/employees/workflow-config'), { headers: getAuthHeaders() })
      .then(r => r.json()).then(d => { setConfigs(d.configs || []); setLoading(false); })
      .catch(() => setLoading(false));
  };

  useEffect(() => {
    // Initial mount — `loading` already starts true, so no state is set
    // synchronously inside the effect (all setStates run in the async chain).
    fetch(apiUrl('/api/employees/workflow-config'), { headers: getAuthHeaders() })
      .then(r => r.json()).then(d => { setConfigs(d.configs || []); setLoading(false); })
      .catch(() => setLoading(false));
    fetch(apiUrl('/api/designations?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json()).then(d => setDesignations(d.data || d.designations || []))
      .catch(() => {});
  }, []);

  const curType = WF_TYPES.find(([k]) => k === selType);
  const curConfig = configs.find((c: any) => c.workflowType === selType);
  const curTiers = curConfig?.parsedConfig?.tiers || [];

  return (
    <div className="content-in">
      <PageHeader icon="workflow" title="Approval Workflows"
        sub="Configure approval chains for each request type"
        actions={<>
          <Btn icon="inbox" onClick={() => router.push('/employees/my-approvals')}>My Approvals</Btn>
          <Btn variant="primary" icon="plus" onClick={() => {
            if (!selType) { toast('Please select a request type first', 'red'); return; }
          }}>New Workflow</Btn>
        </>} />

      {/* DDL — Select request type */}
      <Card style={{ marginBottom: 16 }}>
        <Section title="Select Request Type" sub="Choose the request type to configure its approval flow">
          <Grid cols={2}>
            <Field label="Request Type" req>
              <div className="sel" style={{ width: '100%' }}>
                <select className="inp" style={{ height: 42, fontSize: 14 }} value={selType} onChange={(e: any) => setSelType(e.target.value)}>
                  <option value="">— Select —</option>
                  {WF_TYPES.map(([k, label]) => {
                    const cfg = configs.find((c: any) => c.workflowType === k);
                    const tierCount = cfg?.parsedConfig?.tiers?.length || 0;
                    return <option key={k} value={k}>{label} {tierCount > 0 ? `· ${tierCount} level${tierCount > 1 ? 's' : ''}` : '· Not configured'}</option>;
                  })}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            {curType && <Field label="Description"><Input value={curType[3]} readOnly className="inp ro" /></Field>}
          </Grid>
        </Section>
        <div style={{ marginTop: 12, background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '10px 14px', fontSize: 12, color: '#166534' }}>
          <b>How assignment works:</b> everyone you assign here automatically gets access to <b>My Approvals</b> — for THIS request type only.
          Assign someone to Termination and they see and decide termination requests only; assign them to other workflows too and those queues appear as well.
          Employees assigned as a specific approver do not need any extra role. MD / Tenant Admin / CEO keep an override view of every queue.
        </div>
      </Card>

      {/* Left nav */}
      {!loading && (
        <div className="cfg">
          <Card pad={false}>
            <div className="cfg-nav">
              {WF_TYPES.map(([k, label]) => {
                const cfg = configs.find((c: any) => c.workflowType === k);
                const tierCount = cfg?.parsedConfig?.tiers?.length || 0;
                // HRMS_BUG_596 — Active (configured + switched on) reads green, Draft grey; the
                // selected tab highlights green only while its workflow is active.
                const activeWf = tierCount > 0 && cfg?.isActive !== false;
                return (
                  <a key={k} className={`${selType === k ? 'on' : ''} ${activeWf ? 'active' : 'draft'}`} aria-current={selType === k ? 'true' : undefined} onClick={() => setSelType(k)}>
                    <div><div>{label}</div><small>{tierCount > 0 ? `${tierCount} level${tierCount > 1 ? 's' : ''}` : 'Not configured'}</small></div>
                    {activeWf ? <Badge tone="green">Active</Badge> : <Badge tone="gray">Draft</Badge>}
                  </a>
                );
              })}
            </div>
          </Card>

          {selType && curType ? (
            <TierEditor key={selType} workflowType={selType} workflowName={curType[1]} description={curType[3]} existingTiers={curTiers}
              existingOptions={curConfig?.parsedConfig?.options} initialActive={curConfig?.isActive !== false}
              designations={designations} employees={employees} onSaved={loadConfigs} />
          ) : (
            <Card>
              <div style={{ padding: 60, textAlign: 'center' }}>
                <Icon name="workflow" size={32} style={{ opacity: 0.3, marginBottom: 12 }} />
                <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>Select a Request Type</div>
                <div className="muted xs">Choose a type from the dropdown above</div>
              </div>
            </Card>
          )}
        </div>
      )}

      {loading && (
        <Card><div style={{ padding: 40, textAlign: 'center' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading…</div></Card>
      )}
    </div>
  );
}

function TierEditor({ workflowType, workflowName, description, existingTiers, existingOptions, initialActive, designations, employees, onSaved }: any) {
  const [tiers, setTiers] = useState<any[]>(existingTiers.length > 0 ? existingTiers.map((t: any) => ({ ...t })) : [{ approverType: 'reporting_manager', approverName: 'Reporting Manager' }]);
  const [saving, setSaving] = useState(false);
  const [active, setActive] = useState<boolean>(initialActive !== false);
  // BUG_525 — engine options, initialised from the saved config (falls back to
  // the engine defaults so first-run saves produce the values the engine uses).
  const [opts, setOpts] = useState({ ...DEFAULT_OPTIONS, ...(existingOptions || {}) });
  const setOpt = (k: string, v: any) => setOpts((o: any) => ({ ...o, [k]: v }));

  const addTier = () => setTiers([...tiers, { approverType: 'hr_admin', approverName: 'HR Admin' }]);
  const removeTier = (i: number) => setTiers(tiers.filter((_, idx) => idx !== i));
  const updateTier = (i: number, patch: any) => setTiers(tiers.map((t, idx) => idx === i ? { ...t, ...patch } : t));

  // Filter employees by the selected designation for a tier
  const getEmployeesForDesignation = (desigId: string) => {
    if (!desigId) return employees;
    return employees.filter((e: any) => e.designationId === desigId);
  };

  const save = async () => {
    // BUG_526 — validate every level before saving: no empty level, and a
    // specific employee needs a designation + employee (mirrors the API).
    if (!tiers.length) { toast('Add at least one approval level', 'red'); return; }
    for (let i = 0; i < tiers.length; i++) {
      const t = tiers[i];
      const level = `Level ${i + 1}`;
      if (!t.approverType) { toast(`${level}: select an approver for this level`, 'red'); return; }
      if (t.approverType === 'specific_employee') {
        if (!t.designationId) { toast(`${level}: select a designation for the specific employee`, 'red'); return; }
        if (!t.employeeId) { toast(`${level}: select the employee who approves at this level`, 'red'); return; }
        const emp = employees.find((e: any) => e.id === t.employeeId);
        const empDesigId = emp?.designationId;
        if (empDesigId && t.designationId !== empDesigId && !t.alternateApproverReason?.trim()) {
          toast(`${level}: Reason for alternate approver is mandatory`, 'red'); return;
        }
      }
    }
    const timeout = Number(opts.proxyTimeoutHours);
    if (!(timeout > 0)) { toast('Proxy timeout must be a positive number of hours', 'red'); return; }
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/employees/workflow-config'), {
        method: 'POST', headers: getAuthHeaders(),
        // BUG_525/526 — levels, options and the Active state are persisted in
        // one save; isActive drives whether new requests of this type start an
        // approval chain at all.
        body: JSON.stringify({ workflowType, name: workflowName + ' Approval Workflow', description, tiers, isActive: active, options: { ...opts, proxyTimeoutHours: timeout } }),
      });
      const d = await res.json().catch(() => ({} as any));
      // success or the REAL error from the API (validation / transaction failure)
      if (d.error) toast(d.error, 'red');
      else if (!res.ok) toast(`Failed to save workflow (HTTP ${res.status})`, 'red');
      else {
        toast(d.message || `${workflowName} workflow saved`);
        onSaved?.(); // BUG_526 — reload so the left nav badges + saved options refresh
      }
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
    setSaving(false);
  };

  return (
    <Card title={`${workflowName} Approval Workflow`} sub="Configure approval levels — select designation from masters, then pick employee"
      actions={<div style={{ width: 190 }}><OptToggle on={active} onChange={setActive} label="Active" sub="New requests start an approval chain" /></div>}>
      {!active && (
        <div style={{ marginBottom: 14, background: '#fefce8', border: '1px solid #fde047', borderRadius: 8, padding: '10px 14px', fontSize: 12.5, color: '#854d0e', display: 'flex', gap: 8, alignItems: 'center' }}>
          <Icon name="alert" size={14} />
          <span><b>Inactive workflow</b> — new requests for this type will not start an approval chain. Existing in-flight requests keep their saved chain.</span>
        </div>
      )}
      <Section title="Approval Levels" right={<Btn small icon="plus" onClick={addTier}>Add Level</Btn>}>
        {tiers.map((t, i) => {
          const filteredEmps = getEmployeesForDesignation(t.designationId || '');
          const emp = employees.find((e: any) => e.id === t.employeeId);
          const empDesigId = emp?.designationId;
          const empDesigName = designations.find((d: any) => d.id === empDesigId)?.title || '—';
          const isAlternate = t.approverType === 'specific_employee' && t.designationId && empDesigId && t.designationId !== empDesigId;

          return (
            <div key={i} style={{ border: '1px solid #e2e8f0', borderRadius: 10, marginBottom: 12, overflow: 'hidden' }}>
              {/* Level header */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                <span style={{ background: '#16a34a', color: '#fff', borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 700 }}>L{i + 1}</span>
                <div className="sel" style={{ flex: 1 }}>
                  <select className="inp" value={t.approverType} onChange={(e: any) => updateTier(i, { approverType: e.target.value, approverName: APPROVER_TYPES.find(([k]) => k === e.target.value)?.[1] })}>
                    {APPROVER_TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </select>
                  <Icon name="down" size={14} />
                </div>
                <Btn small variant="ghost" icon="trash" onClick={() => removeTier(i)} />
              </div>

              {/* Level body — shown when approverType is specific_employee */}
              {t.approverType === 'specific_employee' && (
                <div style={{ padding: 14, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  {/* Designation dropdown — fetched from Company Masters */}
                  <Field label="Designation (from Masters)" req>
                    <div className="sel">
                      <select className="inp" value={t.designationId || ''} onChange={(e: any) => {
                        const desig = designations.find((d: any) => d.id === e.target.value);
                        // When designation changes, clear the employee selection
                        updateTier(i, { designationId: e.target.value, designationName: desig?.title || '', employeeId: '', employeeName: '' });
                      }}>
                        <option value="">Select designation</option>
                        {designations.map((d: any) => <option key={d.id} value={d.id}>{d.title}</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </Field>

                  {/* Employee dropdown — filtered by selected designation */}
                  <Field label={t.designationId ? `Employee (${filteredEmps.length} with this designation)` : 'Employee'} req>
                    <div className="sel">
                      <select className="inp" value={t.employeeId || ''} disabled={!t.designationId} onChange={(e: any) => {
                        const emp = employees.find((em: any) => em.id === e.target.value);
                        updateTier(i, { employeeId: e.target.value, employeeName: emp ? `${emp.firstName} ${emp.lastName}`.trim() : '' });
                      }}>
                        <option value="">{t.designationId ? 'Select employee' : 'Select designation first'}</option>
                        {filteredEmps.map((em: any) => <option key={em.id} value={em.id}>{em.firstName} {em.lastName} ({em.employeeId})</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </Field>

                  {/* Alternate approver warning */}
                  {isAlternate && (
                    <div style={{ gridColumn: 'span 2', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: 10 }}>
                      <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600, marginBottom: 4 }}>
                        <Icon name="alert" size={13} /> Alternate Approver — Designation Mismatch
                      </div>
                      <div style={{ fontSize: 11, color: '#7f1d1d' }}>
                        Employee&apos;s designation is &quot;{empDesigName}&quot; but the selected designation is &quot;{t.designationName}&quot;. Justification is mandatory.
                      </div>
                    </div>
                  )}

                  {/* Mandatory justification */}
                  {isAlternate && (
                    <Field label="Reason for Selecting Alternate Approver" req span={2}>
                      <Textarea rows={2} value={t.alternateApproverReason || ''} onChange={(e: any) => updateTier(i, { alternateApproverReason: e.target.value })}
                        placeholder="Explain why this employee needs approval access despite designation mismatch..." />
                    </Field>
                  )}

                  {/* Existing justification display */}
                  {t.alternateApproverReason && !isAlternate && (
                    <div style={{ gridColumn: 'span 2', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: 10 }}>
                      <div style={{ fontSize: 11, color: '#15803d' }}>
                        <Icon name="check" size={12} stroke={3} /> {t.alternateApproverReason}
                        {t.alternateApproverAssignedAt && <span className="muted" style={{ marginLeft: 8 }}>— {new Date(t.alternateApproverAssignedAt).toLocaleString()}</span>}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </Section>

      {/* BUG_525 — persisted engine options (read back by the approval engine) */}
      <Section title="Options" sub="Saved with the workflow — the approval engine reads these when running the chain">
        <OptToggle on={!!opts.skipIfRequester} onChange={(v: boolean) => setOpt('skipIfRequester', v)}
          label="Skip level if approver is the requester" sub="A level whose only approver is the requester is auto-skipped" />
        <OptToggle on={!!opts.allowDelegation} onChange={(v: boolean) => setOpt('allowDelegation', v)}
          label="Allow delegation" sub="Active proxy delegations can act on this workflow's requests" />
        <OptToggle on={!!opts.notifyEmail} onChange={(v: boolean) => setOpt('notifyEmail', v)}
          label="Email notifications" sub="Email the current approvers at each level" />
        <OptToggle on={!!opts.notifyInApp} onChange={(v: boolean) => setOpt('notifyInApp', v)}
          label="In-app notifications" sub="Notify the current approvers in the notification centre" />
        {/* BUG_524 — the proxy timeout drives the engine's proxy escalation */}
        <div className="tgl-row">
          <div>
            <div className="tgl-l">Proxy timeout (hours)</div>
            <div className="tgl-s">A pending level moves to the proxy after this long without a decision, or when the approver is on leave (decimals allowed, e.g. 0.25 = 15 minutes)</div>
          </div>
          <Input type="number" min={0.1} max={8760} step={0.25} style={{ width: 110, textAlign: 'right' }}
            value={opts.proxyTimeoutHours}
            onChange={(e: any) => setOpt('proxyTimeoutHours', e.target.value)} aria-label="Proxy timeout hours" />
        </div>
      </Section>

      <div className="ffoot">
        <span className="muted xs">Designation fetched from Company Masters · employees filtered by selected designation</span>
        <div className="row g8">
          <Btn>Cancel</Btn>
          <Btn variant="primary" icon="check" disabled={saving} onClick={save}>{saving ? 'Saving...' : 'Save Workflow'}</Btn>
        </div>
      </div>
    </Card>
  );
}
