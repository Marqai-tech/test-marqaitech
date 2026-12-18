'use client';
import { useState, useEffect, useMemo } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Textarea, Grid,
  Section, Radio, Check, Timeline, toast, getAuthHeaders, apiUrl, useCompanyOptions,
  useCompanyOptionsWithIds, useEmployeeOptions, useCompanyInfo,
} from '@/components/emp-ui';
import '../emp-styles.css';

const TRANSFER_TYPES = ['Inter-branch', 'Inter-department', 'Change of manager', 'Inter-company', 'Promotion with transfer'];
const GRADES = ['L1 — Leadership', 'L2 — Manager', 'L3 — Senior', 'L4 — Associate', 'L5 — Entry / Intern'];
const COST_CENTRES = ['CC-100 Corporate', 'CC-200 Engineering', 'CC-300 Operations', 'CC-400 Quality', 'CC-500 People & HR'];
const PROMO_REASONS = ['Annual appraisal', 'Performance', 'Business requirement', 'Skill / competency upgrade', 'Role expansion', 'Manager recommendation'];

const fmtCtc = (n: any) => {
  const v = parseFloat(n);
  if (!v || isNaN(v)) return '—';
  return '₹ ' + v.toLocaleString('en-IN');
};

export default function TransferPage() {
  const [type, setType] = useState('Inter-company');
  const [selectedEmpOpt, setSelectedEmpOpt] = useState('');
  const [rp, setRp] = useState<any>({});
  const [transfers, setTransfers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const { departments, branches, designations } = useCompanyOptions();
  const { departments: deptObjs, branches: branchObjs, designations: desigObjs } = useCompanyOptionsWithIds();
  const { empOptions, managers, employees } = useEmployeeOptions();
  const { companyName } = useCompanyInfo();
  const isPromotion = type === 'Promotion with transfer';

  // BUG_282 fix: track relocation choice so the allowance field can be
  // enabled only when relocation is required.
  const [relocationRequired, setRelocationRequired] = useState('No');
  // BUG_280 fix: track the chosen destination legal entity so we can warn
  // when an Inter-company transfer picks the same entity as the current one.
  const [newLegalEntity, setNewLegalEntity] = useState('');
  // New-assignment dropdowns are wired to state so the submitted payload
  // actually carries what HR picked (previously the values were lost).
  const [newAssign, setNewAssign] = useState<any>({});
  // Transfer details (previously uncontrolled inputs → never submitted).
  const [effDate, setEffDate] = useState('');
  const [xferReason, setXferReason] = useState('Business requirement');
  const [remarks, setRemarks] = useState('');

  // ─── Promotion form state (Transfer Type = Promotion with transfer) ───
  const [pGrade, setPGrade] = useState('');
  const [pReason, setPReason] = useState('');
  const [pSalaryRev, setPSalaryRev] = useState('No');
  const [pRevisedCtc, setPRevisedCtc] = useState('');
  const [pAllowance, setPAllowance] = useState('');
  const [pRemarks, setPRemarks] = useState('');
  const [pLetter, setPLetter] = useState(true);
  const [pNotifyMgr, setPNotifyMgr] = useState(true);
  const [pApplyCtc, setPApplyCtc] = useState(true);
  const [pUpdateRecord, setPUpdateRecord] = useState(true);

  const loadTransfers = () => {
    setLoading(true);
    fetch(apiUrl('/api/employees/transfer?limit=50'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.transfers || d.data || d.items || [];
        setTransfers(list);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };

  useEffect(() => { loadTransfers(); }, []);

  const parseOption = (opt: string) => {
    const idx = opt.lastIndexOf(' · ');
    if (idx < 0) return { name: opt, id: '' };
    return { name: opt.slice(0, idx), id: opt.slice(idx + 3) };
  };

  const parsed = selectedEmpOpt ? parseOption(selectedEmpOpt) : null;
  const selectedEmp = parsed
    ? employees.find((e: any) => {
        const eid = e.employeeId || e.id || '';
        const ename = `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim();
        return (parsed.id && eid === parsed.id) || (parsed.name && ename === parsed.name);
      })
    : null;

  const selName = selectedEmp ? `${(selectedEmp.firstName || '').trim()} ${(selectedEmp.lastName || '').trim()}`.trim() : '';

  // Full employee record (grade / salary live in extra DB columns returned by
  // the detail API, not by the list endpoint).
  useEffect(() => {
    if (!selectedEmp?.id) { setDetail(null); return; }
    let cancelled = false;
    fetch(apiUrl(`/api/employees/${selectedEmp.id}`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { if (!cancelled) setDetail(d.employee || d); })
      .catch(() => { if (!cancelled) setDetail(null); });
    return () => { cancelled = true; };
  }, [selectedEmp?.id]);

  const reportees = selectedEmp
    ? employees.filter((e: any) => {
        const mgrName = e.reportingManager
          ? `${(e.reportingManager.firstName || '').trim()} ${(e.reportingManager.lastName || '').trim()}`.trim()
          : '';
        return mgrName && mgrName === selName;
      })
    : [];

  const legalOptions = companyName ? [companyName] : [];
  // BUG_280 fix: derive the current legal entity + a mismatch flag used to
  // warn when an Inter-company transfer keeps the same entity.
  const currentLegalEntity = selectedEmp ? (detail?.company?.name || selectedEmp.company?.name || companyName || '') : (companyName || '');
  const entityMismatch =
    !isPromotion &&
    type === 'Inter-company' &&
    !!newLegalEntity &&
    !!currentLegalEntity &&
    newLegalEntity === currentLegalEntity;

  const mgrNameOf = (m: any) => `${(m?.firstName || '').trim()} ${(m?.lastName || '').trim()}`.trim();
  const managerOptions = useMemo(() => managers.filter((m: string) => m !== selName), [managers, selName]);
  const managerEmployeeByName = (name: string) =>
    employees.find((e: any) => mgrNameOf(e) === name) || null;

  const curDesig = selectedEmp?.designation?.title || selectedEmp?.designation || '';
  const curDept = selectedEmp?.department?.name || '';
  const curBranch = selectedEmp?.branch?.name || '';
  const curMgr = selectedEmp?.reportingManager ? mgrNameOf(selectedEmp.reportingManager) : '';
  const curGrade = detail?.grade || '';
  const curCtc = detail?.salary ?? null;
  const curCostCentre = selectedEmp?.costCenter || '';

  const idOf = (name: string, list: any[], key: string) =>
    (list.find((x: any) => x[key] === name)?.id) || null;

  const revisedCtcNum = parseFloat(pRevisedCtc);
  const incrementPct = useMemo(() => {
    if (pSalaryRev !== 'Yes' || !curCtc || !revisedCtcNum || isNaN(revisedCtcNum)) return null;
    return (((revisedCtcNum - Number(curCtc)) / Number(curCtc)) * 100).toFixed(1);
  }, [pSalaryRev, curCtc, pRevisedCtc]);

  const submit = async () => {
    if (!selectedEmp) { toast('Select an employee first', 'red'); return; }
    if (!effDate) { toast(isPromotion ? 'Promotion effective date is required' : 'Effective date is required', 'red'); return; }

    setSubmitting(true);
    try {
      const newDeptId = idOf(newAssign['Department'] || curDept, deptObjs, 'name');
      const newDesigId = idOf(newAssign['Designation'] || curDesig, desigObjs, 'title');
      const newBranchId = idOf(newAssign['Branch'] || curBranch, branchObjs, 'name');
      const mgrName = newAssign['Reporting Manager'] || curMgr;
      const mgrEmp = mgrName ? managerEmployeeByName(mgrName) : null;

      const payload: any = {
        employeeId: selectedEmp.id,
        transferType: type,
        currentDepartment: selectedEmp.departmentId || null,
        currentDesignation: selectedEmp.designationId || null,
        currentLocation: selectedEmp.branchId || null,
        newDepartment: newDeptId,
        newDesignation: newDesigId,
        newLocation: newBranchId,
        reportingManager: mgrEmp?.id || selectedEmp.reportingManagerId || null,
        transferDate: effDate,
        reason: isPromotion ? pReason : xferReason,
        comments: isPromotion ? pRemarks : remarks,
      };

      if (isPromotion) {
        if (!newDesigId) { toast('Select the promoted designation', 'red'); setSubmitting(false); return; }
        payload.promotionDetails = {
          effectiveDate: effDate,
          reason: pReason,
          // The Grade / Level row of the assignment grid feeds newAssign —
          // read it from there (pGrade alone stayed empty and the promoted
          // grade never reached the API).
          newGrade: newAssign['Grade / Level'] || pGrade || null,
          currentGrade: curGrade || null,
          salaryRevision: pSalaryRev,
          currentCtc: curCtc != null ? Number(curCtc) : null,
          revisedCtc: pSalaryRev === 'Yes' && revisedCtcNum > 0 ? revisedCtcNum : null,
          incrementPercent: incrementPct ? Number(incrementPct) : null,
          relocationRequired: relocationRequired,
          relocationAllowance: relocationRequired === 'Yes' ? (parseFloat(pAllowance) || 0) : 0,
          remarks: pRemarks,
          designationTitle: newAssign['Designation'] || curDesig,
          departmentName: newAssign['Department'] || curDept,
          branchName: newAssign['Branch'] || curBranch,
          reportingManagerName: mgrName || curMgr,
          costCenter: newAssign['Cost Center'] || curCostCentre || null,
          generateLetter: pLetter,
          notifyManager: pNotifyMgr,
          applyCtc: pSalaryRev === 'Yes' && pApplyCtc,
          updateEmployeeRecord: pUpdateRecord,
        };
      }

      const res = await fetch(apiUrl('/api/employees/transfer'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || 'Failed to submit', 'red');
        return;
      }
      toast(data.message || (isPromotion ? 'Promotion applied — employee record updated' : 'Transfer sent for HR approval'));
      loadTransfers();
      if (isPromotion) {
        setPGrade(''); setPReason(''); setPSalaryRev('No'); setPRevisedCtc('');
        setPAllowance(''); setPRemarks(''); setNewAssign({});
      }
    } catch (e: any) {
      toast(e?.message || 'Network error while submitting', 'red');
    } finally {
      setSubmitting(false);
    }
  };

  const xferRows: any[] = isPromotion
    ? [
        ['Designation', curDesig, designations],
        ['Grade / Level', curGrade, GRADES],
        ['Department', curDept, departments],
        ['Branch', curBranch, branches],
        ['Reporting Manager', curMgr, managerOptions],
        ['Cost Center', curCostCentre, COST_CENTRES],
      ]
    : [
        ['Legal Entity', currentLegalEntity, legalOptions.length ? legalOptions : (companyName ? [companyName] : [])],
        ['Branch', curBranch, branches],
        ['Department', curDept, departments],
        ['Designation', curDesig, designations],
        ['Reporting Manager', curMgr, managerOptions],
        ['Cost Center', curCostCentre, COST_CENTRES],
      ];

  return (
    <div className="content-in">
      <PageHeader icon="transfer" title="Transfer"
        sub="Move employees between branches, departments, managers or companies — policies and reportees move with them"
        actions={<Btn icon="list" onClick={loadTransfers}>Transfer History</Btn>} />
      <div className="cols-2-1">
        <Card>
          <Section title="Employee"><Grid cols={3}>
            <Field label="Select Employee" req span={2}>
              <Select options={empOptions} value={selectedEmpOpt} onChange={(e: any) => setSelectedEmpOpt(e.target.value)} placeholder="Select employee" />
            </Field>
            <Field label="Transfer Type" req hint={isPromotion ? 'Promotion form — details are applied to the employee record on submit' : undefined}>
              <Select options={TRANSFER_TYPES} value={type} onChange={(e: any) => setType(e.target.value)} />
            </Field>
          </Grid></Section>

          {isPromotion ? (
            <>
              {/* ─── Promotion form (Transfer Type = Promotion with transfer) ─── */}
              <Section title="Current vs Promoted Assignment"
                sub="Pick the new designation, grade and reporting line — the employee record is updated with these details on submit"
                right={<Badge tone={selectedEmpOpt ? 'green' : 'gray'}>{selectedEmpOpt ? 'Ready to promote' : 'Awaiting selection'}</Badge>}>
                <div className="xfer">
                  <div className="xf-h"><span /><b>Current</b><span /><b>New (promoted)</b></div>
                  {xferRows.map(([l, c, opts]: any) => (
                    <div key={l} className="xf-r">
                      <span className="lbl">{l}</span>
                      <div className="xf-cur">{c || '—'}</div>
                      <Icon name="right" size={14} />
                      <Select
                        options={opts}
                        placeholder={l === 'Grade / Level' ? 'Select grade' : 'Select'}
                        value={newAssign[l] || ''}
                        onChange={(e: any) => setNewAssign({ ...newAssign, [l]: e.target.value })}
                      />
                    </div>
                  ))}
                </div>
              </Section>

              <Section title="Promotion Details" sub="Effective date, reason and the salary revision that comes with the promotion">
                <Grid cols={3}>
                  <Field label="Effective Date" req><Input type="date" value={effDate} onChange={(e: any) => setEffDate(e.target.value)} /></Field>
                  <Field label="Promotion Reason" req>
                    <Select options={PROMO_REASONS} value={pReason} onChange={(e: any) => setPReason(e.target.value)} placeholder="Select reason" />
                  </Field>
                  <Field label="Relocation Required">
                    <Select options={['Yes', 'No']} value={relocationRequired} onChange={(e: any) => setRelocationRequired(e.target.value)} />
                  </Field>
                  <Field label="Salary Revision" hint="Revised CTC is applied to the employee record">
                    <Radio options={['No', 'Yes']} value={pSalaryRev} onChange={(v: string) => setPSalaryRev(v)} />
                  </Field>
                  <Field label="Current CTC (annual)">
                    <div className="locked"><Icon name="lock" size={13} /><span>{fmtCtc(curCtc)}</span></div>
                  </Field>
                  <Field label="Revised CTC (₹ / year)" hint={incrementPct ? `Increment +${incrementPct}%` : pSalaryRev === 'Yes' ? 'Enter the new annual CTC' : 'Enable salary revision to revise CTC'}>
                    <Input placeholder="e.g. 1620000" disabled={pSalaryRev !== 'Yes'} value={pRevisedCtc} onChange={(e: any) => setPRevisedCtc(e.target.value.replace(/[^\d.]/g, ''))} />
                  </Field>
                  <Field label="Relocation Allowance (₹)">
                    <Input placeholder="0" disabled={relocationRequired !== 'Yes'} value={pAllowance} onChange={(e: any) => setPAllowance(e.target.value.replace(/[^\d.]/g, ''))} />
                  </Field>
                  <Field label="Remarks" span={2}><Textarea value={pRemarks} onChange={(e: any) => setPRemarks(e.target.value)} placeholder="Promotion notes shared with the employee and HR" /></Field>
                </Grid>
              </Section>

              <Section title="On Approval" sub="Applied immediately when you submit — the promotion is initiated by HR">
                <div className="row g24 wrap">
                  <Check label="Generate promotion letter" on={pLetter} onChange={setPLetter} />
                  <Check label="Notify old & new manager" on={pNotifyMgr} onChange={setPNotifyMgr} />
                  <Check label="Apply revised CTC from effective date" on={pApplyCtc} onChange={setPApplyCtc} />
                  <Check label="Update grade & designation on employee record" on={pUpdateRecord} onChange={setPUpdateRecord} />
                </div>
              </Section>

              <div className="ffoot">
                <span className="muted xs">Promotion details are saved to the employee record on submit</span>
                <div className="row g8">
                  <Btn onClick={() => { setType('Inter-company'); setNewAssign({}); }}>Cancel</Btn>
                  <Btn variant="primary" icon="check" disabled={submitting} onClick={submit}>{submitting ? 'Applying…' : 'Apply Promotion'}</Btn>
                </div>
              </div>
            </>
          ) : (
            <>
              <Section title="Current vs New Assignment">
                <div className="xfer">
                  <div className="xf-h"><span /><b>Current</b><span /><b>New</b></div>
                  {xferRows.map(([l, c, opts]: any) => (
                    <div key={l} className="xf-r">
                      <span className="lbl">{l}</span>
                      <div className="xf-cur">{c || '—'}</div>
                      <Icon name="right" size={14} />
                      {l === 'Legal Entity' ? (
                        <Select
                          options={opts}
                          placeholder="Select"
                          value={newLegalEntity}
                          onChange={(e: any) => setNewLegalEntity(e.target.value)}
                        />
                      ) : (
                        <Select
                          options={opts}
                          placeholder="Select"
                          value={newAssign[l] || ''}
                          onChange={(e: any) => setNewAssign({ ...newAssign, [l]: e.target.value })}
                        />
                      )}
                    </div>
                  ))}
                </div>
                {entityMismatch && (
                  <div className="warn" style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Icon name="alert" size={14} /> New Legal Entity must differ from the Current entity for an Inter-company transfer.
                  </div>
                )}
              </Section>
              <Section title="Leave & Attendance — auto-mapped to new company policy"
                sub="Picked from the destination entity's policy master. Override only with HR approval."
                right={<Badge tone={selectedEmpOpt ? 'green' : 'gray'}>{selectedEmpOpt ? 'Ready to map' : 'Awaiting selection'}</Badge>}>
                {!selectedEmp ? (
                  <div className="muted sm empty-note" style={{ padding: 24, textAlign: 'center' }}>
                    <Icon name="info" size={16} style={{ opacity: 0.5, marginBottom: 6 }} />
                    <div>Select an employee and destination to fetch the policy mapping.</div>
                  </div>
                ) : (
                  <div className="muted sm empty-note" style={{ padding: 24, textAlign: 'center' }}>
                    <Icon name="refresh" size={16} style={{ opacity: 0.5, marginBottom: 6 }} />
                    <div>Policy mapping will be fetched from the destination entity&rsquo;s policy master on submission.</div>
                  </div>
                )}
                <div className="mt16"><Grid cols={3}>
                  <Field label="Leave balance on transfer" req><Select options={['Carry forward (pro-rated)', 'Encash & reset', 'Carry forward as-is']} defaultValue="Carry forward (pro-rated)" /></Field>
                  <Field label="Attendance cut-off"><Select options={['Effective date', 'End of payroll month']} defaultValue="Effective date" /></Field>
                  <Field label="Pending leave requests"><Select options={['Re-route to new approver', 'Auto-cancel']} defaultValue="Re-route to new approver" /></Field>
                </Grid></div>
              </Section>
              <Section title="Transfer of Reportees" sub={selectedEmp ? `${selName || 'Employee'} has ${reportees.length} direct report${reportees.length === 1 ? '' : 's'} — choose who they report to after the move` : 'Select an employee to see their reportees'}>
                {reportees.length === 0 ? (
                  <div className="muted sm empty-note" style={{ padding: 24, textAlign: 'center' }}>
                    <Icon name="info" size={16} style={{ opacity: 0.5, marginBottom: 6 }} />
                    <div>{selectedEmp ? 'No direct reports for this employee.' : 'Select an employee above to see their reportees.'}</div>
                  </div>
                ) : (
                  <>
                    <div className="rp-row muted xs" style={{ fontWeight: 600 }}>
                      <span>Reportee</span><span /><span>New reporting manager</span>
                    </div>
                    {reportees.map((r: any) => {
                      const name = `${(r.firstName || '').trim()} ${(r.lastName || '').trim()}`.trim() || '—';
                      return (
                        <div key={name} className="rp-row">
                          <div className="row g10">
                            <Avatar name={name} size={28} />
                            <div><b className="sm">{name}</b><div className="muted xs">Currently → {selName}</div></div>
                          </div>
                          <Icon name="right" size={14} style={{ color: '#94a39e' }} />
                          <Select options={[...managers, 'Move with transferring manager']} value={rp[name]} onChange={(e: any) => setRp({ ...rp, [name]: e.target.value })} placeholder="Select" />
                        </div>
                      );
                    })}
                  </>
                )}
                <div className="row g24 wrap mt16">
                  <Check label="Transfer pending approvals of reportees" def />
                  <Check label="Notify reportees by email" def />
                </div>
              </Section>
              <Section title="Transfer Details"><Grid cols={3}>
                <Field label="Effective Date" req><Input type="date" value={effDate} onChange={(e: any) => setEffDate(e.target.value)} /></Field>
                <Field label="Relocation Required">
                  <Select options={['Yes', 'No']} value={relocationRequired} onChange={(e: any) => setRelocationRequired(e.target.value)} />
                </Field>
                <Field label="Relocation Allowance"><Input placeholder="0" disabled={relocationRequired !== 'Yes'} /></Field>
                <Field label="Reason for Transfer" req><Select options={['Business requirement', 'Employee request', 'Performance', 'Restructuring', 'Promotion']} value={xferReason} onChange={(e: any) => setXferReason(e.target.value)} /></Field>
                <Field label="Remarks" span={3}><Textarea value={remarks} onChange={(e: any) => setRemarks(e.target.value)} /></Field>
              </Grid></Section>
              <Section title="On Approval"><div className="row g24 wrap">
                <Check label="Generate transfer letter" def />
                <Check label="Notify old & new manager" def />
                <Check label="Apply new leave & attendance policy" def />
                <Check label="Move reportees" def />
              </div></Section>
              <div className="ffoot">
                <span className="muted xs">Inter-company transfers require HR Head approval</span>
                <div className="row g8">
                  <Btn>Cancel</Btn>
                  <Btn>Save as Draft</Btn>
                  <Btn variant="primary" icon="check" disabled={submitting} onClick={submit}>{submitting ? 'Submitting…' : 'Submit for Approval'}</Btn>
                </div>
              </div>
            </>
          )}
        </Card>
        <div className="stack">
          <Card title="Employee Snapshot">
            {selectedEmp ? (
              <div className="snap">
                <Avatar name={selName || '?'} size={52} />
                <b>{selName || '—'}</b>
                <span className="muted xs">{selectedEmp.employeeId || selectedEmp.id || '—'} · {curDesig || '—'}</span>
                <dl className="mini">
                  <dt>Joined</dt><dd>{selectedEmp?.dateOfJoining ? new Date(selectedEmp.dateOfJoining).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</dd>
                  {isPromotion && <><dt>Grade</dt><dd>{curGrade || '—'}</dd></>}
                  {isPromotion && <><dt>Current CTC</dt><dd>{fmtCtc(curCtc)}</dd></>}
                  <dt>Leave balance</dt><dd>{selectedEmp.leaveBalance || '—'}</dd>
                  <dt>Reportees</dt><dd>{reportees.length}</dd>
                </dl>
              </div>
            ) : (
              <div className="muted sm empty-note" style={{ padding: 32, textAlign: 'center' }}>
                <Icon name="info" size={18} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>Select an employee to see their snapshot.</div>
              </div>
            )}
          </Card>
          <Card title="Approval Flow">
            <Timeline items={isPromotion ? [
              { t: 'Initiated by HR', s: 'Promotion with transfer', state: 'done' },
              { t: 'Applied to employee record', s: 'Designation, grade & CTC updated', state: 'cur' },
              { t: 'Manager notified', s: pNotifyMgr ? 'Old & new manager' : 'Skipped' },
              { t: 'Promotion letter', s: pLetter ? 'Generated' : 'Skipped' },
            ] : [
              { t: 'Initiated by HR', s: 'Pending', state: 'cur' },
              { t: 'Current Manager', s: 'Pending' },
              { t: 'Receiving entity HR', s: 'Pending' },
              { t: 'HR Head', s: 'Final approval' },
            ]} />
          </Card>
          <Card title="Recent Transfers" pad={false}>
            {loading ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>Loading…</div>
            ) : transfers.length === 0 ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>No transfers yet.</div>
            ) : (
              transfers.slice(0, 4).map((t: any, i: number) => {
                const promo = t.transferType === 'Promotion with transfer' || t.promotionDetails;
                const sub = promo
                  ? `${t.fromDesignation || '—'} → ${t.toDesignation || t.promotionDetails?.designationTitle || '—'}`
                  : (t.fromDepartment || t.fromBranch || t.transferType || 'Transfer');
                return (
                  <div key={i} className="ev">
                    <span className="ic-sq"><Icon name={promo ? 'trend' : 'transfer'} size={14} /></span>
                    <div>
                      <b>{t.employeeName || `${t.employee?.firstName || ''} ${t.employee?.lastName || ''}`}</b>
                      <span>{sub}{t.status ? ` · ${t.status}` : ''}</span>
                    </div>
                  </div>
                );
              })
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
