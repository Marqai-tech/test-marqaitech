'use client';

/**
 * Promotion (/employees/promotion) — NEW page built 1:1 on the 3Boxes
 * reference "Promotion" screen:
 *
 *  - stats4 tiles (Promotions this cycle / Pending approval / Avg. hike /
 *    Letters to acknowledge) — live counts from GET /api/employees/promotion;
 *  - Employee + Promotion Type selects; "Current → Proposed" xfer grid
 *    (designation / level / department / branch / reporting manager) with the
 *    current values read from the employee record;
 *  - Compensation — current CTC, hike % slider with the L-band check
 *    (outside 8-25% needs CHRO approval — the approval flow timeline says so),
 *    revised CTC, effective date, arrears, role-probation;
 *  - Justification — reason, latest rating (locked), time in current role
 *    (locked), justification, new responsibilities, supporting documents
 *    dropzone;
 *  - On Approval checks + footer (Save as Draft / Generate Letter / Submit
 *    for Approval);
 *  - right stack — Promotion preview card, Approval flow timeline, In
 *    pipeline card (live approve/reject on pending rows);
 *  - the letter generator modal — Classic / Modern / Celebration styles,
 *    include-checks, signatory, printable paper (Download PDF uses
 *    window.print scoped to the letter).
 *
 * Deep links from the Transfer page (?employeeId=&type=Promotion with
 * transfer) preselect the employee and the promotion type.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  apiUrl,
  Avatar,
  Badge,
  Btn,
  Card,
  Check,
  Dropzone,
  Field,
  getAuthHeaders,
  Grid,
  Icon,
  Input,
  LockedInput,
  Modal,
  PageHeader,
  Radio,
  Section,
  Select,
  Stat,
  Timeline,
  toast,
  useCompanyOptions,
  useEmployeeOptions,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

const ALLOWED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

const PROMO_TYPES = ['Vertical (role + level)', 'Grade only (same role)', 'Promotion with transfer', 'Acting / interim role', 'Out-of-cycle'];
const LETTER_STYLES = ['Classic', 'Modern', 'Celebration'];
const PROMO_REASONS = ['Consistent high performance', 'Expanded responsibilities', 'Annual appraisal cycle', 'Retention', 'Vacancy / backfill', 'Skill certification'];
const LEVEL_OPTIONS = ['L1', 'L2', 'L3', 'L4', 'L5'];
const BRK: Array<[string, number]> = [['Basic', .4], ['HRA', .2], ['Special allowance', .28], ['Employer PF', .06], ['Variable / bonus', .06]];

interface PromoStats {
  promotionsThisCycle: number;
  pendingApproval: number;
  avgHike: string;
  lettersToAcknowledge: number;
}

interface PipelineRow {
  id: string;
  employeeName: string;
  code: string;
  fromDesignation: string;
  toDesignation: string;
  hikePercent: number | null;
  status: string;
  effectiveDate: string | null;
}

interface PromoEmployee {
  id: string;
  code: string;
  name: string;
  designation: string | null;
  level: string;
  department: string | null;
  branch: string | null;
  managerName: string | null;
  salary: number;
  salaryCurrency: string;
  dateOfJoining: string | null;
  status: string;
}

interface HistoryRow {
  id: string;
  fromDesignation: string;
  toDesignation: string;
  effectiveDate: string | null;
  salaryChange: number | null;
  reason: string;
  status: string;
  approvedBy: string;
  approvedAt: string | null;
  promotionType: string | null;
  hikePercent: number | null;
}

interface DesignationRow {
  id: string;
  title: string;
  level: number | null;
}

function inr(n: number): string {
  return `₹ ${Math.round(n).toLocaleString('en-IN')}`;
}

function fmtDate(v: string | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function nextLevel(l: string): string {
  const n = Number(String(l).replace(/^L/i, ''));
  return `L${Math.max(1, (Number.isFinite(n) ? n : 3) - 1)}`;
}

export default function PromotionPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const userRole = useAuthStore((s) => s.user?.role) || '';
  const allowed = ALLOWED_ROLES.includes(userRole);

  const { empOptions, managers, employees } = useEmployeeOptions();
  const { branches: companyBranches } = useCompanyOptions();
  const [designations, setDesignations] = useState<DesignationRow[]>([]);

  const [stats, setStats] = useState<PromoStats>({ promotionsThisCycle: 0, pendingApproval: 0, avgHike: '—', lettersToAcknowledge: 0 });
  const [pipeline, setPipeline] = useState<PipelineRow[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Employee selection — deep link ?employeeId= preselects (Transfer redirect)
  // via lazy state init (no sync setState in effects).
  const [empId, setEmpId] = useState(() => searchParams.get('employeeId') || '');
  const [emp, setEmp] = useState<PromoEmployee | null>(null);
  const [empLoading, setEmpLoading] = useState(false);

  // Form — mirrors the reference state
  const [fType, setFType] = useState(() => {
    const t = searchParams.get('type') || '';
    return PROMO_TYPES.includes(t) ? t : PROMO_TYPES[0];
  });
  const [fLevel, setFLevel] = useState('');
  const [fBranch, setFBranch] = useState('');
  const [fMgr, setFMgr] = useState('');
  const [pct, setPct] = useState(15);
  const [eff, setEff] = useState('');
  const [arrears, setArrears] = useState('Not applicable');
  const [probation, setProbation] = useState('None');
  const [reason, setReason] = useState(PROMO_REASONS[0]);
  const [just, setJust] = useState('');
  const [resp, setResp] = useState('');

  // Letter modal
  const [letter, setLetter] = useState(false);
  const [style, setStyle] = useState('Classic');
  const [opts, setOpts] = useState({ salary: true, resp: true, sign: true, ack: true });
  const [signatory, setSignatory] = useState('HR Head');
  const [gen, setGen] = useState(false);

  // History modal
  const [histOpen, setHistOpen] = useState(false);
  const [hist, setHist] = useState<HistoryRow[]>([]);

  // Decisions on the pipeline
  const [busyId, setBusyId] = useState('');
  const [rejectId, setRejectId] = useState('');
  const [rejectReason, setRejectReason] = useState('');

  const fetchList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const res = await fetch(apiUrl('/api/employees/promotion'), { headers: getAuthHeaders(), cache: 'no-store' });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to load promotion data');
      const st = (data.stats || {}) as PromoStats;
      setStats({
        promotionsThisCycle: Number(st.promotionsThisCycle) || 0,
        pendingApproval: Number(st.pendingApproval) || 0,
        avgHike: st.avgHike || '—',
        lettersToAcknowledge: Number(st.lettersToAcknowledge) || 0,
      });
      setPipeline(Array.isArray(data.pipeline) ? (data.pipeline as PipelineRow[]) : []);
    } catch (err) {
      console.error('[Promotion] list fetch failed:', err);
      setListError(err instanceof Error ? err.message : 'Failed to load promotion data');
    } finally {
      setListLoading(false);
    }
  }, []);

  const fetchDetail = useCallback(async (id: string) => {
    setEmpLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/promotion?employeeId=${encodeURIComponent(id)}`), { headers: getAuthHeaders(), cache: 'no-store' });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to load the employee record');
      const e = data.employee as PromoEmployee;
      setEmp(e);
      setHist(Array.isArray(data.history) ? (data.history as HistoryRow[]) : []);
      setFBranch(e.branch || '');
      setFMgr(e.managerName || '');
      setFLevel(nextLevel(e.level));
      setPct(15);
    } catch (err) {
      console.error('[Promotion] detail fetch failed:', err);
      setEmp(null);
      toast(err instanceof Error ? err.message : 'Failed to load the employee record', 'red');
    } finally {
      setEmpLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      if (allowed) void fetchList();
      else setListLoading(false);
    });
  }, [allowed, fetchList]);

  // Designation master — titles for the proposed-role select + level map
  useEffect(() => {
    queueMicrotask(() => {
      fetch(apiUrl('/api/designations?noDedupe=1&limit=500'), { headers: getAuthHeaders(), cache: 'no-store' })
        .then((r) => r.json())
        .then((d) => {
          const list = (d.designations || d.items || []) as Array<Record<string, unknown>>;
          setDesignations(list
            .filter((x) => x.title)
            .map((x) => ({ id: String(x.id ?? ''), title: String(x.title), level: Number(x.level) || null })));
        })
        .catch(() => { /* master optional */ });
    });
  }, []);

  // Deep link + first-employee fallback + picks ALL flow through activeEmpId:
  // one effect drives every detail fetch (no sync setState in effects).
  const firstEmpId = employees.length ? String((employees[0] as { id?: unknown }).id) : '';
  const activeEmpId = empId || firstEmpId;
  useEffect(() => {
    if (!activeEmpId) return;
    queueMicrotask(() => { void fetchDetail(activeEmpId); });
  }, [activeEmpId, fetchDetail]);

  const pickEmp = (evOrOpt: React.ChangeEvent<HTMLSelectElement> | string) => {
    const opt = typeof evOrOpt === 'string' ? evOrOpt : evOrOpt?.target?.value || '';
    const id = opt.slice(opt.lastIndexOf('·') + 1).trim();
    const row = employees.find((e: { id?: unknown; employeeId?: unknown }) => String(e.employeeId ?? e.id) === id || String(e.id) === id);
    const realId = String(row?.id ?? id);
    setEmpId(realId);
    setRoleChoice(null);
    setLetter(false);
  };

  const empOpt = useMemo(() => {
    if (!emp) return '';
    const code = emp.code || emp.id;
    return `${emp.name} · ${code}`;
  }, [emp]);

  // Suggested next role — the first designation one level above the current one
  const suggestedRole = useMemo(() => {
    if (!emp) return '';
    const cur = designations.find((d) => d.title === emp.designation);
    const curLv = cur?.level ?? null;
    if (curLv && curLv > 1) {
      const up = designations.find((d) => d.level === curLv - 1 && d.title !== emp.designation);
      if (up) return up.title;
    }
    return emp.designation || '';
  }, [emp, designations]);

  // Proposed role — the user's explicit choice for THIS employee, else the
  // level-based suggestion (derive-during-render; no sync setState in effects).
  const [roleChoice, setRoleChoice] = useState<{ emp: string; role: string } | null>(null);
  const effectiveRole = roleChoice && roleChoice.emp === activeEmpId ? roleChoice.role : suggestedRole;

  const roleOptions = useMemo(() => {
    const titles = designations.map((d) => d.title);
    return Array.from(new Set([effectiveRole, ...titles].filter(Boolean)));
  }, [designations, effectiveRole]);

  const branchOptions = useMemo(() =>
    Array.from(new Set([fBranch, ...companyBranches].filter(Boolean))),
  [companyBranches, fBranch]);

  const managerOptions = useMemo(() => Array.from(new Set([fMgr, ...managers].filter(Boolean))), [managers, fMgr]);

  const currentCtc = emp?.salary || 0;
  const newCtc = currentCtc * (1 + pct / 100);
  const outOfBand = pct < 8 || pct > 25;
  const refNo = `MQ/HR/PRM/${new Date().getFullYear()}/${(emp?.code || '0000').replace(/\D/g, '').slice(-4) || '0000'}`;

  // ─── Submit paths ───
  const post = async (draft: boolean) => {
    if (!emp) { toast('Select an employee first', 'red'); return; }
    if (!effectiveRole.trim()) { toast('Proposed designation is required', 'red'); return; }
    if (!draft && !eff) { toast('Pick the effective date', 'red'); return; }
    if (!draft && !just.trim()) { toast('Add a justification — it is shown to the approvers', 'red'); return; }
    try {
      const res = await fetch(apiUrl('/api/employees/promotion'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: emp.id,
          draft,
          toDesignation: effectiveRole,
          toLevel: fLevel,
          toDepartment: emp.department,
          toBranch: fBranch,
          toManagerName: fMgr,
          promotionType: fType,
          hikePercent: pct,
          revisedCtc: newCtc,
          effectiveDate: eff || undefined,
          arrears,
          probation,
          reason,
          justification: just,
          responsibilities: resp,
        }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) throw new Error(String(data?.error || 'Failed to save the promotion'));
      toast(draft ? 'Draft saved — find it in the pipeline' : 'Promotion sent for approval');
      void fetchList();
    } catch (err) {
      console.error('[Promotion] submit failed:', err);
      toast(err instanceof Error ? err.message : 'Failed to save the promotion', 'red');
    }
  };

  const generate = () => {
    if (!just.trim()) { toast('Add a justification before generating the letter', 'red'); return; }
    setGen(true);
    setTimeout(() => { setGen(false); setLetter(true); }, 500);
  };

  /** Print just the letter paper (Download PDF). */
  const printLetter = () => {
    const paper = document.getElementById('lt-paper-print');
    if (!paper) return;
    const w = window.open('', '_blank', 'width=900,height=1100');
    if (!w) { toast('Allow pop-ups to download the PDF', 'red'); return; }
    w.document.write(`<html><head><title>Promotion letter ${refNo}</title><style>
      body{font-family:Georgia,serif;margin:0;padding:24px;background:#fff;color:#2a3a35}
      .lt-paper{background:#fff;max-width:620px;margin:0 auto;font-size:12px;line-height:1.65;color:#2a3a35;position:relative}
      h1,h2,h3,h4{margin:8px 0}
      table{width:100%;border-collapse:collapse;margin:4px 0 12px;font-size:11px}
      th{text-align:left;background:#f6f8f7;padding:6px 10px}
      td{padding:6px 10px;border-bottom:1px solid #eef2f0}
      th:not(:first-child),td:not(:first-child){text-align:right}
      tr.tot td{font-weight:700;border-top:1.5px solid #2a3a35}
      .lt-sign{display:flex;justify-content:space-between;margin-top:22px}
      .lt-ack{width:200px}.lt-line{border-bottom:1px solid #94a39e;height:34px}
      .lt-foot{padding:10px 0;font-size:9px;color:#8aa09a;border-top:1px solid #e6ebe9;text-align:center;margin-top:18px}
      ul{padding-left:18px;margin:0 0 10px}
    </style></head><body>${paper.innerHTML}</body></html>`);
    w.document.close();
    setTimeout(() => { w.print(); }, 400);
  };

  // ─── Pipeline decisions ───
  const decide = async (id: string, action: 'approve' | 'reject', comments?: string) => {
    setBusyId(id);
    try {
      const res = await fetch(apiUrl(`/api/employees/promotion?id=${encodeURIComponent(id)}`), {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action, comments }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) throw new Error(String(data?.error || 'Action failed'));
      toast(action === 'approve'
        ? `Promotion approved — record updated${Array.isArray(data.applied) && data.applied.length ? ` (${(data.applied as string[]).join(', ')})` : ''}`
        : 'Promotion rejected');
      setRejectId('');
      setRejectReason('');
      void fetchList();
      if (empId) void fetchDetail(empId);
    } catch (err) {
      console.error('[Promotion] decision failed:', err);
      toast(err instanceof Error ? err.message : 'Action failed', 'red');
    }
    setBusyId('');
  };

  if (!allowed) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Promotion" sub="Propose a promotion, route it for approval and issue a branded promotion letter" />
        <Card title="Promotion">
          <div style={{ padding: '28px 0', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div className="strong">You do not have permission to view the Promotion module</div>
            <div className="muted xs" style={{ marginTop: 4 }}>
              This page is available to HR and admin roles only
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (listLoading) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Promotion" sub="Propose a promotion, route it for approval and issue a branded promotion letter" />
        <Card title="Promotion">
          <div style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            <span className="muted">Loading promotion data…</span>
          </div>
        </Card>
      </div>
    );
  }

  if (listError) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Promotion" sub="Propose a promotion, route it for approval and issue a branded promotion letter" />
        <Card title="Promotion">
          <div style={{ padding: '32px', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>{listError}</div>
            <div style={{ marginTop: 10 }}>
              <Btn small onClick={() => { void fetchList(); }}>Try again</Btn>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const flowLast = outOfBand ? 'CHRO (outside band)' : 'HR Head';

  return (
    <div className="content-in">
      <PageHeader
        icon="trend"
        title="Promotion"
        sub="Propose a promotion, route it for approval and issue a branded promotion letter"
        actions={
          <>
            <Btn icon="trend" onClick={() => router.push('/employees/growth-path')}>Growth Path</Btn>
            <Btn icon="list" onClick={() => setHistOpen(true)}>Promotion History</Btn>
          </>
        }
      />

      <div className="stats4">
        <Stat label="Promotions this cycle" value={stats.promotionsThisCycle} tone="green" sub={`${new Date().getFullYear()} · approved`} />
        <Stat label="Pending approval" value={stats.pendingApproval} tone="amber" sub="In the pipeline below" />
        <Stat label="Avg. hike" value={stats.avgHike} tone="blue" sub="Approved promotions" />
        <Stat label="Letters to acknowledge" value={stats.lettersToAcknowledge} tone="purple" sub="Approved in the last 45 days" />
      </div>

      <div className="cols-2-1">
        <Card>
          <Section title="Employee">
            <Grid cols={3}>
              <Field label="Select Employee" req span={2}>
                <Select value={empOpt} onChange={pickEmp} options={empOptions} placeholder={empOptions.length ? 'Select employee' : 'No employees found'} />
              </Field>
              <Field label="Promotion Type" req>
                <Select value={fType} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFType(e.target.value)} options={PROMO_TYPES} />
              </Field>
            </Grid>
          </Section>

          <Section title="Current → Proposed" sub="Current values are read from the employee record">
            {emp ? (
              <div className="xfer">
                <div className="xf-h"><span /><b>Current</b><span /><b>Proposed</b></div>
                <div className="xf-r"><span className="lbl">Designation <em>*</em></span><div className="xf-cur">{emp.designation || '—'}</div><Icon name="right" size={14} /><Select value={effectiveRole} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setRoleChoice({ emp: activeEmpId, role: e.target.value })} options={roleOptions} /></div>
                <div className="xf-r"><span className="lbl">Grade / Level <em>*</em></span><div className="xf-cur">{emp.level}</div><Icon name="right" size={14} /><Select value={fLevel} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFLevel(e.target.value)} options={LEVEL_OPTIONS} /></div>
                <div className="xf-r"><span className="lbl">Department</span><div className="xf-cur">{emp.department || '—'}</div><Icon name="right" size={14} /><div className="xf-cur xf-static">{emp.department || '—'}</div></div>
                <div className="xf-r"><span className="lbl">Branch</span><div className="xf-cur">{emp.branch || '—'}</div><Icon name="right" size={14} /><Select value={fBranch} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFBranch(e.target.value)} options={branchOptions} /></div>
                <div className="xf-r"><span className="lbl">Reporting Manager</span><div className="xf-cur">{emp.managerName || '—'}</div><Icon name="right" size={14} /><Select value={fMgr} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFMgr(e.target.value)} options={managerOptions} /></div>
              </div>
            ) : (
              <div className="muted xs" style={{ padding: '10px 0' }}>
                {empLoading ? 'Loading the employee record…' : 'Select an employee to read their current record'}
              </div>
            )}
          </Section>

          <Section title="Compensation" right={<Badge tone="green">+{inr(newCtc - currentCtc)} / yr</Badge>}>
            <div className="pr-comp">
              <div className="pr-ctc"><span>Current CTC</span><b>{inr(currentCtc)}</b></div>
              <div className="pr-slider">
                <div className="row jb"><span className="lbl">Hike %</span><b className="pr-pct">{pct}%</b></div>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={pct}
                  onChange={(e) => setPct(Number(e.target.value))}
                  style={{ '--p': `${(pct / 40) * 100}%` } as React.CSSProperties}
                  aria-label="Hike percentage"
                />
                <div className="pr-band"><span>Band for {fLevel || emp?.level || 'L3'}: 8% – 25%</span>{outOfBand && <em>Outside band — needs CHRO approval</em>}</div>
              </div>
              <div className="pr-ctc nw"><span>Revised CTC</span><b>{inr(newCtc)}</b></div>
            </div>
            <div className="mt16">
              <Grid cols={3}>
                <Field label="Effective Date" req>
                  <Input type="date" value={eff} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEff(e.target.value)} />
                </Field>
                <Field label="Arrears"><Radio options={['Not applicable', 'Pay with next payroll']} value={arrears} onChange={(v: string) => setArrears(v)} /></Field>
                <Field label="Probation in new role"><Select value={probation} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setProbation(e.target.value)} options={['None', '3 months', '6 months']} /></Field>
              </Grid>
            </div>
          </Section>

          <Section title="Justification">
            <Grid cols={3}>
              <Field label="Reason for Promotion" req><Select value={reason} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setReason(e.target.value)} options={PROMO_REASONS} /></Field>
              <Field label="Latest Rating"><LockedInput value="Not recorded — connect the appraisal module" /></Field>
              <Field label="Time in Current Role"><LockedInput value={emp?.dateOfJoining ? `Since ${fmtDate(emp.dateOfJoining)}` : '—'} /></Field>
              <Field label="Justification" req span={3} hint="Shown to approvers; a short version is used in the letter">
                <textarea className="inp" rows={3} value={just} placeholder="Key achievements, impact and why now…" onChange={(e) => setJust(e.target.value)} />
              </Field>
              <Field label="New Key Responsibilities" span={3}>
                <textarea className="inp" rows={2} value={resp} placeholder="e.g. Lead the Pune & Chennai warehouses; own vendor SLAs; mentor 2 team leads" onChange={(e) => setResp(e.target.value)} />
              </Field>
              <Field label="Supporting documents" span={3}><Dropzone label="Appraisal form, manager nomination, certifications" /></Field>
            </Grid>
          </Section>

          <Section title="On Approval">
            <div className="row g24" style={{ flexWrap: 'wrap' }}>
              <Check label="Update designation & level" def />
              <Check label="Revise salary structure in Payroll" def />
              <Check label="Add to Growth Path History" def />
              <Check label="Notify team & manager" def />
              <Check label="Email letter for e-sign" def />
            </div>
          </Section>

          <div className="ffoot">
            <span className="muted xs">Fields marked <em className="req">*</em> are mandatory</span>
            <div className="row g8">
              <Btn onClick={() => { void post(true); }}>Save as Draft</Btn>
              <Btn icon="file" onClick={generate}>{gen ? 'Generating…' : 'Generate Letter'}</Btn>
              <Btn variant="primary" icon="check" onClick={() => { void post(false); }}>Submit for Approval</Btn>
            </div>
          </div>
        </Card>

        <div className="stack">
          <Card title="Promotion preview">
            {emp ? (
              <div className="pr-card">
                <Avatar name={emp.name} size={44} />
                <b>{emp.name}</b>
                <span className="muted xs">{emp.code} · {emp.department}</span>
                <div className="pr-step">
                  <div><small>{emp.level}</small><span>{emp.designation || '—'}</span></div>
                  <Icon name="trend" size={16} />
                  <div className="nw"><small>{fLevel}</small><span>{effectiveRole || '—'}</span></div>
                </div>
                <dl className="mini">
                  <dt>Effective</dt><dd>{fmtDate(eff || null)}</dd>
                  <dt>Hike</dt><dd>{pct}% · {inr(newCtc)}</dd>
                  <dt>Reports to</dt><dd>{fMgr || '—'}</dd>
                </dl>
              </div>
            ) : (
              <div className="muted xs" style={{ padding: '12px 0' }}>Select an employee to preview the promotion.</div>
            )}
          </Card>

          <Card title="Approval flow">
            <Timeline items={[
              { t: 'Proposed by HR', s: 'You', state: 'done' },
              { t: 'Reporting Manager', s: fMgr || emp?.managerName || '—', state: 'cur' },
              { t: 'Department Head', s: 'Budget check' },
              { t: flowLast, s: 'Final approval' },
              { t: 'Letter issued & e-signed', s: 'Employee acknowledgement' },
            ]} />
          </Card>

          <Card pad={false} title="In pipeline" sub="Latest proposals — decide right here">
            {pipeline.length ? pipeline.map((p) => {
              const tone = p.status === 'approved' ? 'green' : p.status === 'pending' ? 'amber' : p.status === 'rejected' ? 'red' : 'gray';
              return (
                <div key={p.id} className="ev pad">
                  <Avatar name={p.employeeName} size={28} />
                  <div>
                    <b>{p.employeeName}</b>
                    <span>{p.fromDesignation || '—'} → {p.toDesignation || '—'}{p.effectiveDate ? ` · ${fmtDate(p.effectiveDate)}` : ''}</span>
                  </div>
                  <Badge tone={tone}>{p.status === 'pending' ? 'Pending' : p.status === 'approved' ? 'Approved' : p.status === 'rejected' ? 'Rejected' : 'Draft'}</Badge>
                  {p.status === 'pending' && (
                    <div className="row g4">
                      <button className="ib" title="Approve" disabled={busyId === p.id} onClick={() => { void decide(p.id, 'approve'); }}><Icon name="check" size={13} /></button>
                      <button className="ib" title="Reject" disabled={busyId === p.id} onClick={() => { setRejectId(p.id); setRejectReason(''); }}><Icon name="x" size={13} /></button>
                    </div>
                  )}
                </div>
              );
            }) : <div className="muted xs" style={{ padding: '12px 14px' }}>No proposals yet — submit the form to start the pipeline.</div>}
            {rejectId && (
              <div style={{ padding: '10px 14px', borderTop: '1px dashed var(--bd)' }}>
                <Field label="Rejection reason" req>
                  <Input value={rejectReason} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRejectReason(e.target.value)} placeholder="e.g. Budget frozen for this quarter" />
                </Field>
                <div className="row g8" style={{ marginTop: 8 }}>
                  <Btn small onClick={() => setRejectId('')}>Cancel</Btn>
                  <Btn small variant="primary" icon="check" disabled={!rejectReason.trim() || busyId === rejectId} onClick={() => { void decide(rejectId, 'reject', rejectReason); }}>Reject</Btn>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>

      {/* ── Promotion history modal ── */}
      <Modal open={histOpen} onClose={() => setHistOpen(false)} w={640} title="Promotion history" sub={emp ? `${emp.name} · ${emp.code}` : 'All recorded promotions for the selected employee'}>
        {hist.length ? (
          <div className="stack g8">
            {hist.map((h) => {
              const tone = h.status === 'approved' ? 'green' : h.status === 'pending' ? 'amber' : h.status === 'rejected' ? 'red' : 'gray';
              return (
                <div key={h.id} className="ev">
                  <span className="ic-sq" style={{ background: '#f5f3ff', color: '#7c3aed' }}><Icon name="trend" size={14} /></span>
                  <div>
                    <b>{h.fromDesignation} → {h.toDesignation}</b>
                    <span>
                      {fmtDate(h.effectiveDate)}
                      {h.hikePercent != null ? ` · +${h.hikePercent}%` : ''}
                      {h.promotionType ? ` · ${h.promotionType}` : ''}
                      {h.approvedBy ? ` · by ${h.approvedBy}` : ''}
                    </span>
                  </div>
                  <Badge tone={tone}>{h.status === 'pending' ? 'Pending' : h.status === 'approved' ? 'Approved' : h.status === 'rejected' ? 'Rejected' : 'Draft'}</Badge>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="muted xs" style={{ padding: '10px 0' }}>No promotions recorded for this employee yet.</div>
        )}
      </Modal>

      {/* ── Letter generator ── */}
      <Modal
        open={letter}
        onClose={() => setLetter(false)}
        w={980}
        title="Promotion letter"
        sub={`${refNo} · auto-filled from the promotion form`}
        footer={
          <>
            <span className="muted xs f1">Letter is locked once sent. A copy is stored in the employee&apos;s documents.</span>
            <Btn icon="download" onClick={printLetter}>Download PDF</Btn>
            <Btn variant="primary" icon="send" onClick={() => { setLetter(false); toast(`Promotion letter generated for ${emp?.name || 'the employee'} — share the PDF for e-sign`); }}>Send to employee</Btn>
          </>
        }
      >
        {emp && (
          <div className="lt-wrap">
            <div className="lt-side">
              <span className="lbl">Letter style</span>
              <div className="lt-styles">
                {LETTER_STYLES.map((s) => (
                  <button key={s} className={`lt-sw ${style === s ? 'on' : ''}`} onClick={() => setStyle(s)}>
                    <i className={`lt-th lt-th-${s}`} /><span>{s}</span>
                  </button>
                ))}
              </div>
              <span className="lbl mt16" style={{ display: 'block' }}>Include</span>
              <div className="stack g8 mt8">
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, salary: !o.salary }))}><span className={`cbx ${opts.salary ? 'on' : ''}`}>{opts.salary && <Icon name="check" size={11} stroke={3} />}</span>Revised salary annexure</span>
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, resp: !o.resp }))}><span className={`cbx ${opts.resp ? 'on' : ''}`}>{opts.resp && <Icon name="check" size={11} stroke={3} />}</span>New responsibilities</span>
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, sign: !o.sign }))}><span className={`cbx ${opts.sign ? 'on' : ''}`}>{opts.sign && <Icon name="check" size={11} stroke={3} />}</span>Digital signature</span>
                <span className="chk" onClick={() => setOpts((o) => ({ ...o, ack: !o.ack }))}><span className={`cbx ${opts.ack ? 'on' : ''}`}>{opts.ack && <Icon name="check" size={11} stroke={3} />}</span>Employee acknowledgement</span>
              </div>
              <span className="lbl mt16" style={{ display: 'block' }}>Signatory</span>
              <div className="mt8">
                <Select value={signatory} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSignatory(e.target.value)} options={['HR Head', 'Department Head', 'CEO']} />
              </div>
              <div className="info-b g mt16"><Icon name="shield" size={15} />Letter is locked once sent. A copy is stored in the employee&apos;s documents.</div>
            </div>
            <div className="lt-stage">
              <div id="lt-paper-print" className={`lt-paper lt-${style}`} key={style}>
                {style === 'Celebration' && <div className="lt-ribbon"><span>Congratulations</span></div>}
                <header className="lt-head">
                  <div className="row g10"><span className="logo"><i /><i /><i /></span><div><b>Marqaitech Group</b><small>People · Process · Technology</small></div></div>
                  <div className="lt-ref"><span>Ref. {refNo}</span><span>Date: {fmtDate(new Date().toISOString())}</span></div>
                </header>
                {style === 'Modern' && (
                  <div className="lt-band"><small>Promotion</small><h1>{effectiveRole || '—'}</h1><span>{emp.level} → {fLevel} · effective {fmtDate(eff || null)}</span></div>
                )}
                {style === 'Celebration' && (
                  <div className="lt-celeb"><Avatar name={emp.name} size={56} /><h1>Congratulations, {emp.name.split(' ')[0]}!</h1><span>You&apos;ve been promoted to <b>{effectiveRole || '—'}</b></span></div>
                )}
                <div className="lt-body">
                  <div className="lt-to"><span className="lt-cf">Private &amp; Confidential</span><b>{emp.name}</b><span>Employee ID: {emp.code}</span></div>
                  {style === 'Classic' && <h3 className="lt-subj">Subject: Letter of Promotion</h3>}
                  <p>Dear {emp.name.split(' ')[0]},</p>
                  <p>
                    We are delighted to inform you that, in recognition of your {reason.toLowerCase()} and contribution to the {emp.department || ''} team,
                    the management has approved your promotion from <b>{emp.designation || '—'} ({emp.level})</b> to <b>{effectiveRole || '—'} ({fLevel})</b>,
                    effective <b>{fmtDate(eff || null)}</b>.
                  </p>
                  {just && <p>{just}</p>}
                  <p>
                    In your new role you will report to <b>{fMgr || emp.managerName || '—'}</b>
                    {fBranch !== emp.branch ? <>, and your place of work will change to <b>{fBranch}</b></> : <> and continue to be based at <b>{emp.branch}</b></>}
                    {probation !== 'None' && <>. You will be on a {probation} role-probation period</>}.
                  </p>
                  {opts.resp && resp && (
                    <>
                      <h4>Key responsibilities</h4>
                      <ul>{resp.split(/;|\n/).filter((x) => x.trim()).map((r, i) => <li key={i}>{r.trim()}</li>)}</ul>
                    </>
                  )}
                  {opts.salary && (
                    <>
                      <p>Your annual Cost to Company has been revised from {inr(currentCtc)} to <b>{inr(newCtc)}</b>, an increase of {pct}%. The revised structure is given below.</p>
                      <table className="lt-tbl">
                        <thead><tr><th>Component</th><th>Annual (₹)</th><th>Monthly (₹)</th></tr></thead>
                        <tbody>
                          {BRK.map(([c, p]) => (
                            <tr key={c}><td>{c}</td><td>{Math.round(newCtc * p).toLocaleString('en-IN')}</td><td>{Math.round((newCtc * p) / 12).toLocaleString('en-IN')}</td></tr>
                          ))}
                          <tr className="tot"><td>Total CTC</td><td>{Math.round(newCtc).toLocaleString('en-IN')}</td><td>{Math.round(newCtc / 12).toLocaleString('en-IN')}</td></tr>
                        </tbody>
                      </table>
                    </>
                  )}
                  <p>All other terms and conditions of your employment remain unchanged. We look forward to your continued success and wish you the very best in this new chapter.</p>
                  <div className="lt-sign">
                    <div><span>Warm regards,</span>{opts.sign && <i className="lt-sig">Signed digitally</i>}<b>{signatory}</b><span>Marqaitech Group</span></div>
                    {opts.ack && <div className="lt-ack"><span>Employee acknowledgement</span><div className="lt-line" /><small>{emp.name} · Signature &amp; date</small></div>}
                  </div>
                </div>
                <footer className="lt-foot">Marqaitech Group (T) Pvt Ltd · Plot 42, HITEC City, Hyderabad 500081 · CIN U72900TG2019PTC000000 · hr@marqaitech.com</footer>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <style>{`
        /* ── Promotion (ported from the 3Boxes reference) ── */
        .pr-comp { display: grid; grid-template-columns: 150px 1fr 150px; gap: 16px; align-items: center; padding: 14px; border: 1px solid var(--bd); border-radius: 10px; background: #fafcfb; }
        .pr-ctc span { display: block; font-size: 11px; color: var(--mu); }
        .pr-ctc b { font-size: 17px; }
        .pr-ctc.nw { text-align: right; }
        .pr-ctc.nw b { color: #15803d; }
        .pr-pct { font-size: 16px; color: var(--g); }
        .pr-slider input { width: 100%; appearance: none; height: 6px; border-radius: 4px; background: linear-gradient(90deg, var(--g) var(--p), #e1e7e4 var(--p)); outline: 0; margin: 10px 0 6px; }
        .pr-slider input::-webkit-slider-thumb { appearance: none; width: 18px; height: 18px; border-radius: 50%; background: #fff; border: 3px solid var(--g); cursor: pointer; box-shadow: 0 1px 4px #0003; }
        .pr-band { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--mu2); }
        .pr-band em { font-style: normal; color: var(--red); font-weight: 600; }
        .pr-card { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 3px; }
        .pr-card > b { margin-top: 6px; }
        .pr-step { display: grid; grid-template-columns: 1fr 24px 1fr; gap: 6px; align-items: center; width: 100%; margin-top: 12px; }
        .pr-step > svg { color: var(--g); }
        .pr-step div { border: 1px solid var(--bd); border-radius: 9px; padding: 8px; background: #fafcfb; }
        .pr-step div.nw { border-color: var(--gbd); background: var(--gbg); }
        .pr-step small { display: block; font-family: 'JetBrains Mono', monospace; font-size: 10px; color: var(--mu); }
        .pr-step span { font-size: 11.5px; font-weight: 600; }
        .pr-step .nw span { color: #15803d; }
        .pr-card .mini { width: 100%; text-align: left; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--bd2); }
        .xf-static { flex: 1; }
        /* letter */
        .lt-wrap { display: grid; grid-template-columns: 220px 1fr; gap: 18px; margin: -18px; }
        .lt-side { padding: 18px; border-right: 1px solid var(--bd2); }
        .lt-styles { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; margin-top: 8px; }
        .lt-sw { border: 1.5px solid var(--bd); border-radius: 8px; background: #fff; padding: 5px; cursor: pointer; display: flex; flex-direction: column; gap: 4px; align-items: center; font-size: 10px; font-weight: 600; color: var(--mu); }
        .lt-sw.on { border-color: var(--g); color: var(--g); }
        .lt-th { width: 100%; height: 40px; border-radius: 4px; background: #fff; border: 1px solid var(--bd2); position: relative; overflow: hidden; }
        .lt-th::before { content: ''; position: absolute; left: 5px; right: 5px; top: 6px; height: 3px; background: #cbd5d1; box-shadow: 0 7px 0 #e6ebe9, 0 13px 0 #e6ebe9, 0 19px 0 #e6ebe9; }
        .lt-th-Classic { border-top: 3px solid var(--g); }
        .lt-th-Modern { background: linear-gradient(#0f1a17 0 14px, #fff 14px); }
        .lt-th-Modern::before { top: 18px; }
        .lt-th-Celebration { background: linear-gradient(135deg, #f0fdf4, #fff); }
        .lt-th-Celebration::after { content: ''; position: absolute; right: -6px; top: 4px; width: 30px; height: 6px; background: var(--g); transform: rotate(35deg); }
        .lt-stage { background: #e9eeec; padding: 22px; max-height: 66vh; overflow: auto; }
        .lt-paper { background: #fff; max-width: 620px; margin: 0 auto; box-shadow: 0 10px 30px -10px #0f1f1a40; position: relative; overflow: hidden; font-size: 12px; line-height: 1.65; color: #2a3a35; }
        .lt-head { display: flex; justify-content: space-between; align-items: center; padding: 24px 34px 16px; }
        .lt-head b { display: block; font-size: 14px; }
        .lt-head small { font-size: 10px; color: var(--mu); }
        .lt-ref { display: flex; flex-direction: column; align-items: flex-end; font-size: 10.5px; color: var(--mu); font-family: 'JetBrains Mono', monospace; }
        .lt-body { padding: 6px 34px 22px; }
        .lt-body p { margin: 0 0 10px; }
        .lt-body h4 { margin: 12px 0 4px; font-size: 12px; }
        .lt-body ul { margin: 0 0 10px; padding-left: 18px; }
        .lt-to { display: flex; flex-direction: column; margin-bottom: 14px; font-size: 11.5px; }
        .lt-to b { font-size: 13px; color: var(--tx); }
        .lt-cf { font-size: 9.5px; letter-spacing: .1em; text-transform: uppercase; font-weight: 700; color: var(--red); margin-bottom: 4px; }
        .lt-subj { font-size: 13px; margin: 0 0 12px; text-decoration: underline; text-underline-offset: 3px; }
        .lt-tbl { width: 100%; border-collapse: collapse; margin: 4px 0 12px; font-size: 11px; }
        .lt-tbl th { text-align: left; background: #f6f8f7; padding: 6px 10px; font-weight: 600; color: var(--mu); }
        .lt-tbl td { padding: 6px 10px; border-bottom: 1px solid var(--bd2); }
        .lt-tbl th:not(:first-child), .lt-tbl td:not(:first-child) { text-align: right; font-family: 'JetBrains Mono', monospace; }
        .lt-tbl tr.tot td { font-weight: 700; border-top: 1.5px solid var(--tx); border-bottom: 0; }
        .lt-sign { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 22px; }
        .lt-sign > div { display: flex; flex-direction: column; font-size: 11.5px; }
        .lt-sign b { color: var(--tx); }
        .lt-sig { font-family: 'Brush Script MT', 'Segoe Script', cursive; font-size: 26px; color: #1e3a8a; font-style: normal; line-height: 1.1; margin: 6px 0 2px; }
        .lt-ack { width: 200px; }
        .lt-ack span { font-size: 10.5px; color: var(--mu); }
        .lt-line { border-bottom: 1px solid #94a39e; height: 34px; }
        .lt-ack small { font-size: 10px; color: var(--mu); margin-top: 4px; }
        .lt-foot { padding: 10px 34px; font-size: 9px; color: var(--mu2); border-top: 1px solid var(--bd2); text-align: center; }
        .lt-Classic { border-top: 5px solid var(--g); }
        .lt-Classic .lt-head { border-bottom: 1px solid var(--bd2); margin-bottom: 14px; }
        .lt-Modern .lt-head { background: var(--sb); color: #fff; }
        .lt-Modern .lt-head small, .lt-Modern .lt-ref { color: #a3b3ad; }
        .lt-band { background: var(--sb); color: #fff; padding: 4px 34px 24px; margin-bottom: 18px; position: relative; }
        .lt-band::after { content: ''; position: absolute; left: 34px; bottom: -6px; width: 60px; height: 6px; background: var(--g2); }
        .lt-band small { font-size: 10px; letter-spacing: .14em; text-transform: uppercase; color: #4ade80; font-weight: 700; }
        .lt-band h1 { margin: 2px 0 4px; font-size: 24px; letter-spacing: -.01em; }
        .lt-band span { font-size: 11px; color: #a3b3ad; }
        .lt-Celebration { background: radial-gradient(500px 220px at 50% 0, #ecfdf3, #fff 70%); }
        .lt-ribbon { position: absolute; right: -46px; top: 26px; transform: rotate(40deg); background: var(--g); color: #fff; padding: 5px 50px; font-size: 9.5px; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; z-index: 1; }
        .lt-celeb { text-align: center; padding: 8px 34px 18px; display: flex; flex-direction: column; align-items: center; gap: 6px; border-bottom: 1px dashed var(--gbd); margin: 0 34px 16px; }
        .lt-celeb h1 { margin: 4px 0 0; font-size: 22px; color: #14532d; }
        .lt-celeb span { font-size: 12.5px; color: var(--mu); }
        .lt-celeb b { color: #15803d; }
        @media (max-width: 900px) {
          .pr-comp { grid-template-columns: 1fr; }
          .pr-ctc.nw { text-align: left; }
          .lt-wrap { grid-template-columns: 1fr; }
          .lt-side { border-right: 0; border-bottom: 1px solid var(--bd2); }
        }
      `}</style>
    </div>
  );
}
