/* eslint-disable @typescript-eslint/no-explicit-any -- loosely-typed dashboard page: workflow configs / API payloads are consumed as any (mirrors the sibling employees pages) */
'use client';
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Btn, PageHeader, Card, Field, Input, Textarea, Grid,
  Section, Modal, toast, getAuthHeaders, apiUrl, useEmployeeOptions,
} from '@/components/emp-ui';
import {
  APPROVER_KINDS, APPROVER_KIND_LABEL, BREACH_OPTIONS, DEFAULT_BREACH, DEFAULT_OPTIONS, DEFAULT_SLA_HOURS,
  APPLIES_TO_OPTIONS, CONDITION_OPTIONS,
  approverKindOf, approverLabel, approverOptionsFor, defaultApproverFor, slaOptionsFor, tierApproverName,
  normalizeTier, buildWorkflowPayload, validateWorkflowTiers, describeChain, slaLabel, breachLabel,
} from '@/lib/approval-workflow-form';
import '../emp-styles.css';
import '../approval-workflows.css';

/** [key, name, module link, description, design category (left-list sub-line)] */
const WF_TYPES: [string, string, string, string, string][] = [
  ['employee_activation', 'Employee Activation', '/employees/onboarding-tracker', 'New employee onboarding → activation approval chain', 'Onboarding'],
  ['update_profile', 'Profile Update Request', '/employees/update-requests', 'Employee self-service profile change requests', 'Update Requests'],
  ['probation_confirmation', 'Probation Confirmation', '/employees/probation', 'Probation review → confirm/extend/terminate', 'Lifecycle'],
  // BUG_514 — one company per tenant: the description no longer mentions "companies"
  ['transfer', 'Transfer', '/employees/transfer', 'Employee transfer between departments/branches', 'Movement'],
  // HRMS_BUG_320 — Promotion was missing from the request-type list, so no
  // Promotion approval workflow could ever be configured. The list in
  // employee-module-rules.ts is not editable here, so the extended type is
  // declared locally (the workflow-config API whitelist and the promotion
  // route read the same 'promotion' workflowType).
  ['promotion', 'Promotion', '/employees/promotion', 'Employee promotion with designation / CTC revision — routes through the configured chain like Transfer', 'Movement'],
  ['termination', 'Termination', '/employees/termination', 'Involuntary separation with compliance checks', 'Separation'],
  ['resignation', 'Resignation', '/employees/resignation', 'Voluntary resignation with exit survey', 'Separation'],
];

/** Controlled toggle (emp-ui Toggle keeps its own state — options must be
    controlled so the saved values reload and the Active toggle actually
    reaches the POST body). Reuses the same CSS classes. */
function OptToggle({ on, onChange, label, sub, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string; disabled?: boolean }) {
  return (
    <div className="tgl-row" tabIndex={disabled ? -1 : 0} style={disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined}
      onClick={() => { if (!disabled) onChange(!on); }}
      onKeyDown={(e: any) => { if (!disabled && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onChange(!on); } }}
      role="switch" aria-checked={on} aria-label={label}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}

/** Saved level count for a workflow type (0 when the type has no config row). */
const tierCountOf = (list: any[], k: string) => list.find((c: any) => c.workflowType === k)?.parsedConfig?.tiers?.length || 0;
// Design — auto-select the first CONFIGURED workflow on load (falls back to the first type)
const pickInitialType = (list: any[]) => (WF_TYPES.find(([k]) => tierCountOf(list, k) > 0) || WF_TYPES[0])[0];

export default function WorkflowsPage() {
  const router = useRouter();
  const [selType, setSelType] = useState('');
  const [configs, setConfigs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [designations, setDesignations] = useState<any[]>([]);
  // Cancel → bump the sequence: the editor remounts from the saved config
  const [editorSeq, setEditorSeq] = useState(0);
  const editorRef = useRef<HTMLDivElement>(null);
  const scrollReq = useRef(false);
  const { employees } = useEmployeeOptions();

  useEffect(() => {
    // Initial mount — `loading` already starts true, so no state is set
    // synchronously inside the effect (all setStates run in the async chain).
    fetch(apiUrl('/api/employees/workflow-config'), { headers: getAuthHeaders() })
      .then(r => r.json()).then(d => { const list = d.configs || []; setConfigs(list); setSelType(prev => prev || pickInitialType(list)); setLoading(false); })
      .catch(() => setLoading(false));
    fetch(apiUrl('/api/designations?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json()).then(d => setDesignations(d.data || d.designations || []))
      .catch(() => {});
  }, []);

  // "+ New Workflow" / a list click that keeps the same type → bring the editor into view once rendered
  useEffect(() => {
    if (scrollReq.current && editorRef.current) { scrollReq.current = false; editorRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  }, [selType]);

  // Silent reload (no page-level spinner): the editor is remounted by the caller
  const loadConfigs = () => fetch(apiUrl('/api/employees/workflow-config'), { headers: getAuthHeaders() })
    .then(r => r.json()).then(d => { setConfigs(d.configs || []); })
    .catch(() => {});

  // Header action — jump to the first request type without a workflow; otherwise a hint toast
  const onNewWorkflow = () => {
    const next = WF_TYPES.find(([k]) => tierCountOf(configs, k) === 0);
    if (next) {
      if (next[0] === selType) editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else { scrollReq.current = true; setSelType(next[0]); }
    } else {
      toast('Every request type already has a workflow — pick one from the list to edit', 'blue');
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const curType = WF_TYPES.find(([k]) => k === selType);
  const curConfig = configs.find((c: any) => c.workflowType === selType);

  return (
    <div className="content-in awf">
      <PageHeader icon="workflow" title="Approval Workflows"
        sub="Configure multi-level approval chains for employee actions"
        actions={<>
          <Btn variant="ghost" icon="inbox" onClick={() => router.push('/employees/my-approvals')}>My Approvals</Btn>
          <Btn variant="primary" icon="plus" onClick={onNewWorkflow}>New Workflow</Btn>
        </>} />

      {/* Left list (replaces the old "Select Request Type" dropdown card) + editor */}
      {!loading && (
        <div className="cfg">
          <Card pad={false}>
            <nav className="cfg-nav" aria-label="Workflow types">
              {WF_TYPES.map(([k, label, , , category]) => {
                const cfg = configs.find((c: any) => c.workflowType === k);
                const n = cfg?.parsedConfig?.tiers?.length || 0;
                // HRMS_BUG_596 — Draft (no levels or switched off) keeps its grey badge tone;
                // a configured + active workflow shows plain dark text (no badge in the design).
                const isDraft = n === 0 || cfg?.isActive === false;
                return (
                  <a key={k} className={`awf-item ${selType === k ? 'on' : ''} ${isDraft ? 'draft' : 'active'}`}
                    role="button" tabIndex={0} aria-current={selType === k ? 'true' : undefined}
                    onClick={() => setSelType(k)}
                    onKeyDown={(e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelType(k); } }}>
                    <div className="awf-item-t">
                      <div className="awf-item-n">{label}</div>
                      <small>{category} · {n > 0 ? `${n} Level${n === 1 ? '' : 's'}` : 'Not configured'}</small>
                    </div>
                    {isDraft && <span className="badge b-gray awf-draft">Draft</span>}
                  </a>
                );
              })}
            </nav>
          </Card>

          <div ref={editorRef} className="awf-editor">
            {selType && curType ? (
              <TierEditor key={`${selType}:${editorSeq}`} workflowType={selType} workflowName={curType[1]} description={curType[3]}
                saved={curConfig} designations={designations} employees={employees}
                onSaved={() => loadConfigs().then(() => setEditorSeq(s => s + 1))}
                onReset={() => setEditorSeq(s => s + 1)} />
            ) : (
              <Card>
                <div style={{ padding: 60, textAlign: 'center' }}>
                  <Icon name="workflow" size={32} style={{ opacity: 0.3, marginBottom: 12 }} />
                  <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>Select a workflow</div>
                  <div className="muted xs">Choose a request type from the list</div>
                </div>
              </Card>
            )}
          </div>
        </div>
      )}

      {loading && (
        <Card><div style={{ padding: 40, textAlign: 'center' }}><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading…</div></Card>
      )}
    </div>
  );
}

function TierEditor({ workflowType, workflowName, description, saved, designations, employees, onSaved, onReset }: any) {
  const savedTiers: any[] = saved?.parsedConfig?.tiers || [];
  // Levels — existing keys kept, SLA / breach defaults filled in
  const [tiers, setTiers] = useState<any[]>(() => (savedTiers.length > 0
    ? savedTiers.map((t: any) => normalizeTier(t))
    : [{ approverType: 'reporting_manager', approverName: 'Reporting Manager', slaHours: DEFAULT_SLA_HOURS, onBreach: DEFAULT_BREACH }]));
  const [saving, setSaving] = useState(false);
  const [active, setActive] = useState<boolean>(saved?.isActive !== false);
  // BUG_525 — engine options, initialised from the saved config (falls back to
  // the engine defaults so first-run saves produce the values the engine uses).
  const [opts, setOpts] = useState({ ...DEFAULT_OPTIONS, ...(saved?.parsedConfig?.options || {}) });
  const setOpt = (k: string, v: any) => setOpts((o: any) => ({ ...o, [k]: v }));
  // Trigger block — name defaults to the saved name, else the workflow's plain name
  const [name, setName] = useState<string>(saved?.name || workflowName);
  const [appliesTo, setAppliesTo] = useState<string>(saved?.parsedConfig?.appliesTo || APPLIES_TO_OPTIONS[0]);
  const [condition, setCondition] = useState<string>(saved?.parsedConfig?.condition || CONDITION_OPTIONS[0]);
  const [testOpen, setTestOpen] = useState(false);

  const addTier = () => setTiers([...tiers, { ...defaultApproverFor('role'), slaHours: DEFAULT_SLA_HOURS, onBreach: DEFAULT_BREACH }]);
  const removeTier = (i: number) => setTiers(tiers.filter((_, idx) => idx !== i));
  const updateTier = (i: number, patch: any) => setTiers(tiers.map((t, idx) => idx === i ? { ...t, ...patch } : t));
  // Approver changed → label follows; a non-specific approver has no employee pick
  const changeApprover = (i: number, approverType: string) => updateTier(i, {
    approverType, approverName: approverLabel(approverType),
    ...(approverType === 'specific_employee' ? {} : { designationId: '', designationName: '', employeeId: '', employeeName: '', alternateApproverReason: '' }),
  });
  // Type column changed → first approver of that kind, employee picks cleared
  const changeKind = (i: number, kind: string) => updateTier(i, {
    ...defaultApproverFor(kind as any), designationId: '', designationName: '', employeeId: '', employeeName: '', alternateApproverReason: '',
  });
  // Approver options for the row — a saved approver outside its kind (e.g. specific_user) stays selectable
  const approverChoices = (t: any, kind: string) => {
    const list = approverOptionsFor(kind as any);
    return list.some((o) => o.value === t.approverType) ? list : [{ value: t.approverType, label: tierApproverName(t) }, ...list];
  };

  // Filter employees by the selected designation for a tier
  const getEmployeesForDesignation = (desigId: string) => {
    if (!desigId) return employees;
    return employees.filter((e: any) => e.designationId === desigId);
  };

  const save = async () => {
    if (!name.trim()) { toast('Workflow name is mandatory', 'red'); return; }
    // BUG_526 — validate every level before saving: no empty level, and a
    // specific employee needs a designation + employee (mirrors the API).
    const tierError = validateWorkflowTiers(tiers, employees);
    if (tierError) { toast(tierError, 'red'); return; }
    const timeout = Number(opts.proxyTimeoutHours);
    if (!(timeout > 0)) { toast('Proxy timeout must be a positive number of hours', 'red'); return; }
    setSaving(true);
    try {
      const res = await fetch(apiUrl('/api/employees/workflow-config'), {
        method: 'POST', headers: getAuthHeaders(),
        // BUG_525/526 — levels, options and the Active state are persisted in
        // one save; isActive drives whether new requests of this type start an
        // approval chain at all. Same payload shape as before + the per-tier
        // slaHours/onBreach, options.parallelApproval and the trigger block.
        body: JSON.stringify(buildWorkflowPayload({ workflowType, name, description, tiers, isActive: active, options: opts, appliesTo, condition })),
      });
      const d = await res.json().catch(() => ({} as any));
      // success or the REAL error from the API (validation / transaction failure)
      if (d.error) toast(d.error, 'red');
      else if (!res.ok) toast(`Failed to save workflow (HTTP ${res.status})`, 'red');
      else {
        toast(d.message || `${workflowName} workflow saved`);
        onSaved?.(); // BUG_526 — reload so the left list + saved options refresh
      }
    } catch (e: any) { toast('Failed: ' + (e.message || ''), 'red'); }
    setSaving(false);
  };

  // Test Run — simulated chain only (no API call); every level must have an approver
  const testRun = () => {
    const tierError = validateWorkflowTiers(tiers, employees);
    if (tierError) { toast(tierError, 'red'); return; }
    setTestOpen(true);
  };

  const notifyBoth = !!opts.notifyEmail && !!opts.notifyInApp;

  return (
    <Card title={workflowName} sub="Edit triggers, approval levels and escalation"
      actions={
        <div className="awf-active" role="switch" aria-checked={active} aria-label="Active" tabIndex={0}
          onClick={() => setActive(!active)}
          onKeyDown={(e: any) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActive(!active); } }}>
          <span>Active</span>
          <span className={`tgl ${active ? 'on' : ''}`}><i /></span>
        </div>
      }>
      {!active && (
        <div style={{ marginBottom: 14, background: '#fefce8', border: '1px solid #fde047', borderRadius: 8, padding: '10px 14px', fontSize: 12.5, color: '#854d0e', display: 'flex', gap: 8, alignItems: 'center' }}>
          <Icon name="alert" size={14} />
          <span><b>Inactive workflow</b> — new requests for this type will not start an approval chain. Existing in-flight requests keep their saved chain.</span>
        </div>
      )}

      {/* Trigger */}
      <Section title="Trigger">
        <Grid cols={3}>
          <Field label="Workflow Name" req>
            <Input value={name} onChange={(e: any) => setName(e.target.value)} placeholder={`e.g. ${workflowName}`} aria-label="Workflow Name" />
          </Field>
          <Field label="Applies To" req>
            <div className="sel" style={{ width: '100%' }}>
              <select className="inp" value={appliesTo} onChange={(e: any) => setAppliesTo(e.target.value)} aria-label="Applies To">
                {APPLIES_TO_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
              <Icon name="down" size={14} />
            </div>
          </Field>
          <Field label="Condition" hint="Optional rule">
            <div className="sel" style={{ width: '100%' }}>
              <select className="inp" value={condition} onChange={(e: any) => setCondition(e.target.value)} aria-label="Condition">
                {CONDITION_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
              <Icon name="down" size={14} />
            </div>
          </Field>
        </Grid>
      </Section>

      {/* Approval Levels — vertical flow: Request raised → L1..Ln → Approved */}
      <Section title="Approval Levels" right={<Btn small variant="ghost" icon="plus" onClick={addTier}>Add Level</Btn>}>
        <div className="awf-flow">
          <div className="awf-cols" aria-hidden="true">
            <span /><span /><span>Approver</span><span>Type</span><span>SLA</span><span>On SLA breach</span><span />
          </div>
          <div className="awf-node start"><Icon name="user" size={14} /> Request raised</div>

          {tiers.map((t, i) => {
            const kind = approverKindOf(t.approverType);
            const filteredEmps = getEmployeesForDesignation(t.designationId || '');
            const emp = employees.find((e: any) => e.id === t.employeeId);
            const empDesigId = emp?.designationId;
            const empDesigName = designations.find((d: any) => d.id === empDesigId)?.title || '—';
            const isAlternate = t.approverType === 'specific_employee' && t.designationId && empDesigId && t.designationId !== empDesigId;

            return (
              <div key={i} className="awf-tier">
                <div className="awf-tier-row">
                  <span className="awf-grip" aria-hidden="true"><Icon name="drag" size={16} /></span>
                  <span className="awf-lv">L{i + 1}</span>

                  {/* Approver — filtered by the Type column */}
                  <div className="awf-c">
                    <div className="sel">
                      <select className="inp" aria-label={`Level ${i + 1} approver`} value={t.approverType} onChange={(e: any) => changeApprover(i, e.target.value)}>
                        {approverChoices(t, kind).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </div>
                  {/* Type — Dynamic / Role / Specific */}
                  <div className="awf-c">
                    <div className="sel">
                      <select className="inp" aria-label={`Level ${i + 1} approver type`} value={kind} onChange={(e: any) => changeKind(i, e.target.value)}>
                        {APPROVER_KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </div>
                  {/* SLA */}
                  <div className="awf-c">
                    <div className="sel">
                      <select className="inp" aria-label={`Level ${i + 1} SLA`} value={t.slaHours} onChange={(e: any) => updateTier(i, { slaHours: Number(e.target.value) })}>
                        {slaOptionsFor(t.slaHours).map((o) => <option key={o.hours} value={o.hours}>{o.label}</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </div>
                  {/* On SLA breach */}
                  <div className="awf-c">
                    <div className="sel">
                      <select className="inp" aria-label={`Level ${i + 1} on SLA breach`} value={t.onBreach} onChange={(e: any) => updateTier(i, { onBreach: e.target.value })}>
                        {BREACH_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </div>
                  <Btn small variant="ghost" icon="trash" aria-label={`Remove level ${i + 1}`} title="Remove level" onClick={() => removeTier(i)} />
                </div>

                {/* Level body — shown when the approver is a specific employee */}
                {t.approverType === 'specific_employee' && (
                  <div className="awf-tier-body">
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
                          const em = employees.find((x: any) => x.id === e.target.value);
                          updateTier(i, { employeeId: e.target.value, employeeName: em ? `${em.firstName} ${em.lastName}`.trim() : '' });
                        }}>
                          <option value="">{t.designationId ? 'Select employee' : 'Select designation first'}</option>
                          {filteredEmps.map((em: any) => <option key={em.id} value={em.id}>{em.firstName} {em.lastName} ({em.employeeId})</option>)}
                        </select>
                        <Icon name="down" size={14} />
                      </div>
                    </Field>

                    {/* Alternate approver warning */}
                    {isAlternate && (
                      <div className="awf-tier-note" style={{ background: '#fef2f2', border: '1px solid #fecaca' }}>
                        <div style={{ fontSize: 12, color: '#dc2626', fontWeight: 600 }}>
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
                      <div className="awf-tier-note" style={{ background: '#f0fdf4', border: '1px solid #bbf7d0' }}>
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

          <div className="awf-node end"><Icon name="check" size={14} stroke={2.6} /> Approved — apply changes</div>
        </div>
      </Section>

      {/* BUG_525 — persisted engine options (read back by the approval engine) */}
      <Section title="Options" sub="Saved with the workflow — the approval engine reads these when running the chain">
        <OptToggle on={!!opts.skipIfRequester} onChange={(v: boolean) => setOpt('skipIfRequester', v)}
          label="Skip level if approver is the requester" sub="A level whose only approver is the requester is auto-skipped" />
        <OptToggle on={!!opts.parallelApproval} onChange={(v: boolean) => setOpt('parallelApproval', v)}
          label="Parallel approval" sub="All approvers at a level must approve" />
        {/* BUG_524 — the proxy timeout drives the engine's proxy escalation; shown inline in the delegation row */}
        <div className="tgl-row" role="switch" aria-checked={!!opts.allowDelegation} aria-label="Allow delegation when approver is on leave" tabIndex={0}
          onClick={() => setOpt('allowDelegation', !opts.allowDelegation)}
          onKeyDown={(e: any) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpt('allowDelegation', !opts.allowDelegation); } }}>
          <div>
            <div className="tgl-l">Allow delegation when approver is on leave</div>
            <div className="tgl-s awf-deleg-sub">
              <span>Active proxy delegations can act on this workflow&apos;s requests — a pending level moves to the proxy after the timeout</span>
              <label className="awf-proxy" onClick={(e: any) => e.stopPropagation()}>
                <span>Proxy timeout (hours)</span>
                <Input type="number" min={0.1} max={8760} step={0.25} value={opts.proxyTimeoutHours}
                  onChange={(e: any) => setOpt('proxyTimeoutHours', e.target.value)} aria-label="Proxy timeout hours" />
              </label>
            </div>
          </div>
          <span className={`tgl ${opts.allowDelegation ? 'on' : ''}`}><i /></span>
        </div>
        {/* One switch for both channels — on when both are on */}
        <OptToggle on={notifyBoth} onChange={(v: boolean) => setOpts((o: any) => ({ ...o, notifyEmail: v, notifyInApp: v }))}
          label="Email + in-app notifications at each level" sub="Email the current approvers and raise an in-app notification at every level" />
      </Section>

      <div className="ffoot">
        <span className="muted xs awf-mand">Fields marked <em>*</em> are mandatory</span>
        <div className="row g8">
          <Btn variant="ghost" onClick={onReset}>Cancel</Btn>
          <Btn variant="ghost" onClick={testRun}>Test Run</Btn>
          <Btn variant="primary" icon="check" disabled={saving} onClick={save}>{saving ? 'Saving...' : 'Save Workflow'}</Btn>
        </div>
      </div>

      {/* Test Run — simulated chain (no API call) */}
      <Modal open={testOpen} onClose={() => setTestOpen(false)} title="Test run" sub="Simulated chain for the levels above — nothing is sent or saved" w={560}
        footer={<>
          <Btn onClick={() => setTestOpen(false)}>Close</Btn>
          <Btn variant="primary" icon="check" onClick={() => { setTestOpen(false); save(); }}>Save Workflow</Btn>
        </>}>
        <div className="awf-sim-sum">{describeChain(tiers)}</div>
        <div className="awf-flow awf-flow-modal">
          <div className="awf-node start"><Icon name="user" size={14} /> Request raised</div>
          {tiers.map((t, i) => (
            <div key={i} className="awf-sim">
              <span className="awf-lv">L{i + 1}</span>
              <div>
                <b>{tierApproverName(t)}</b>
                <div className="muted xs">{APPROVER_KIND_LABEL[approverKindOf(t.approverType)]} · SLA {slaLabel(t.slaHours)} · on breach: {breachLabel(t.onBreach)}</div>
              </div>
            </div>
          ))}
          <div className="awf-node end"><Icon name="check" size={14} stroke={2.6} /> Approved — apply changes</div>
        </div>
        <div className="awf-sim-opts">
          <span><b>Options:</b> skip requester {opts.skipIfRequester ? 'on' : 'off'} · parallel approval {opts.parallelApproval ? 'on' : 'off'} · delegation {opts.allowDelegation ? 'on' : 'off'} (proxy timeout {opts.proxyTimeoutHours} hrs) · notifications {notifyBoth ? 'email + in-app' : opts.notifyEmail ? 'email only' : opts.notifyInApp ? 'in-app only' : 'off'}</span>
          <span><b>Trigger:</b> {appliesTo}{condition !== CONDITION_OPTIONS[0] ? ` · ${condition}` : ''} · {active ? 'active — new requests start this chain' : 'inactive — saved as Draft'}</span>
        </div>
      </Modal>
    </Card>
  );
}
