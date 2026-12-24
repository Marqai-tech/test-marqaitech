/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: probation API payloads are consumed as any (kept surgical; no runtime change) */
'use client';
import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Icon, Status, Badge, Btn, PageHeader, Card, Field, Input, Textarea, Grid,
  Section, Tabs, Stat, Table, EmpCell, toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

// BUG_491 — the seven evaluation criteria (1 = Poor · 5 = Excellent). The
// same list is enforced server-side (Probation & Notice → reviewFormRequired).
const RATING_CRITERIA = [
  'Job Knowledge',
  'Quality of Work',
  'Productivity',
  'Communication',
  'Teamwork',
  'Attendance and Punctuality',
  'Learning Ability',
];

// BUG_488/494c — Probation & Notice settings (/employees/configuration →
// probation_notice) fetched once from the employee-module config API.
interface ProbationConfig {
  months: number;
  reviewReminder: number;
  extDuration: string;
  maxExtensions: string;
  confirmBy: string;
  reviewFormRequired: boolean;
}

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// BUG_489 — the raw signed day difference. A past probation end date yields a
// negative value ("Overdue by N days") instead of being clamped to 0.
function daysTo(d: any): number | null {
  if (!d) return null;
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return null;
  return Math.ceil((dt.getTime() - Date.now()) / 86400000);
}

function daysLabel(days: number | null): string {
  if (days === null) return '—';
  if (days < 0) return `Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`;
  return String(days);
}

export default function ProbationPage() {
  const [tab, setTab] = useState('Due for Review');
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [cfg, setCfg] = useState<ProbationConfig | null>(null);
  // Decision-modal state
  const [mode, setMode] = useState<'post' | 'patch'>('post');
  const [reviewMeta, setReviewMeta] = useState<{ id: string; status: string; createdAt: string } | null>(null);
  const [loadingReview, setLoadingReview] = useState(false);
  const [outcome, setOutcome] = useState('Confirm');
  const [confirmDate, setConfirmDate] = useState('');
  const [extendBy, setExtendBy] = useState('1 month');
  const [strengths, setStrengths] = useState('');
  const [improvements, setImprovements] = useState('');
  const [comments, setComments] = useState('');
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [probStart, setProbStart] = useState('');
  const [probPeriod, setProbPeriod] = useState('');
  const [revEnd, setRevEnd] = useState('');
  const { user } = useAuthStore();
  const userRole = (user?.role || '').toLowerCase();
  // Archive (DELETE) is an HR/Admin-only action — mirror the API's role list.
  const isHrAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'company_hr_admin', 'hr_admin'].includes(userRole);

  const reload = useCallback(() => {
    setLoading(true);
    fetch(apiUrl('/api/employees/probation?limit=50'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.probations || d.data || d.probation || d.items || [];
        setItems(list);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  useEffect(() => {
    // Deferred one tick so the initial loading state doesn't cascade renders
    const t = window.setTimeout(reload, 0);
    return () => window.clearTimeout(t);
  }, [reload]);

  // BUG_488/494c — load the Probation & Notice settings once: reviewReminder
  // drives the "Due for Review" window, months the default probation period
  // and extDuration the extension options.
  useEffect(() => {
    fetch(apiUrl('/api/employee-module/config'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const pn = d?.sections?.probation_notice;
        if (pn && typeof pn === 'object') {
          setCfg({
            months: Number(pn.months) || 6,
            reviewReminder: Math.max(1, Number(pn.reviewReminder) || 15),
            extDuration: String(pn.extDuration || '3 months'),
            maxExtensions: String(pn.maxExtensions ?? '1'),
            confirmBy: String(pn.confirmBy || ''),
            reviewFormRequired: pn.reviewFormRequired !== false,
          });
        }
      })
      .catch(() => { /* settings optional — defaults apply */ });
  }, []);

  const reminderDays = cfg?.reviewReminder ?? 15;

  const rows = useMemo(() => items.map((p: any) => {
    const emp = p.employee || p;
    const startRaw = p.probationStartDate || p.startDate || emp.dateOfJoining || p.createdAt;
    const endRaw = p.endDate || p.probationEnd || null;
    const days = daysTo(endRaw);
    const decision = String(p.decision || '').toLowerCase();
    const st = String(p.status || 'pending').toLowerCase();
    const empStatus = String(p.employeeStatus || '').toLowerCase();
    const overdue = days !== null && days < 0;
    const active = ['pending', 'in_progress'].includes(st);
    const s = decision === 'confirm' || empStatus === 'confirmed' ? 'Confirmed'
      : decision === 'extend' ? 'Extended'
        : ['rejected', 'terminate', 'terminated'].includes(decision) || empStatus === 'terminated' ? 'Terminated'
          : overdue ? 'Overdue'
            : st === 'in_progress' ? 'In Review'
              : 'Pending';
    return {
      e: {
        name: emp.name || `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || '—',
        id: emp.employeeId || emp.id || '',
        desig: emp.designation?.title || emp.designation || '—',
      },
      start: fmtDate(startRaw),
      end: fmtDate(endRaw),
      days,
      overdue,
      s,
      decision,
      st,
      empStatus,
      active,
      reviewId: p.id || '',
      raw: p,
    };
  }), [items]);

  const isDue = (r: any) => r.days !== null && r.days <= reminderDays && (r.active || r.empStatus === 'probation');
  const onProbation = (r: any) => (r.empStatus ? r.empStatus === 'probation' : r.active);

  const counts = {
    due: rows.filter(isDue).length,
    all: rows.filter(onProbation).length,
    confirmed: rows.filter(r => r.s === 'Confirmed').length,
    extended: rows.filter(r => r.s === 'Extended').length,
    terminated: rows.filter(r => r.s === 'Terminated').length,
  };

  // BUG_488 (client half) — the selected tab actually filters the table rows.
  const visible = useMemo(() => {
    if (tab === 'Due for Review') return rows.filter(isDue);
    if (tab === 'All on Probation') return rows.filter(onProbation);
    if (tab === 'Confirmed') return rows.filter(r => r.s === 'Confirmed');
    if (tab === 'Extended') return rows.filter(r => r.s === 'Extended');
    if (tab === 'Terminated') return rows.filter(r => r.s === 'Terminated');
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, tab, reminderDays]);

  const empIdOf = (raw: any) => raw?.employeeId || raw?.employee?.id || raw?.id || '';

  // BUG_490 — find an active (pending / in_progress) review for an employee
  // from the already-fetched list; its id + status drive the modal mode.
  const findActiveReview = (raw: any) => items.find((x: any) =>
    empIdOf(x) === empIdOf(raw) && ['pending', 'in_progress'].includes(String(x.status || '').toLowerCase()));

  const loadReview = async (id: string) => {
    setLoadingReview(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/probation/${id}`), { headers: getAuthHeaders() });
      const d = await res.json();
      const p = d?.probation;
      if (p) {
        setReviewMeta({ id: p.id, status: String(p.status || 'pending'), createdAt: p.createdAt || '' });
        setMode('patch');
        const next: Record<string, number> = {};
        const arr = Array.isArray(p.ratings) ? p.ratings : [];
        for (const it of arr) {
          if (it?.criterion) next[String(it.criterion)] = Number(it.score) || 0;
        }
        setRatings(next);
        setStrengths(p.strengths || '');
        setImprovements(p.improvements || '');
        setComments(p.reviewComments || '');
        const dec = String(p.decision || '').toLowerCase();
        setOutcome(dec === 'extend' ? 'Extend Probation' : ['rejected', 'terminate', 'terminated'].includes(dec) ? 'Terminate' : 'Confirm');
        setConfirmDate(p.effectiveDate ? String(p.effectiveDate).slice(0, 10) : '');
        if (Number(p.extensionPeriod) > 0) setExtendBy(`${Number(p.extensionPeriod)} month${Number(p.extensionPeriod) === 1 ? '' : 's'}`);
        setProbStart(p.probationStartDate || p.startDate || '');
        setProbPeriod(String(Number(p.probationPeriod) || cfg?.months || 6));
        setRevEnd(p.endDate || '');
      }
    } catch {
      toast('Failed to load the existing probation review', 'red');
    }
    setLoadingReview(false);
  };

  // BUG_490 — row Confirm/Extend/Resolve all funnel through the evaluation
  // modal: when the employee already has an active review it is loaded and
  // submitted via PATCH (the real workflow); a fresh review is POSTed only
  // when none exists.
  const openEvaluation = (r: any, preset?: string) => {
    setPick(r);
    setRatings({});
    setStrengths('');
    setImprovements('');
    setComments('');
    setConfirmDate('');
    setRevEnd('');
    setExtendBy('1 month');
    setOutcome(preset || 'Confirm');
    const active = findActiveReview(r.raw);
    if (active) {
      setMode('patch');
      setReviewMeta({ id: active.id, status: String(active.status || 'pending'), createdAt: active.createdAt || '' });
      loadReview(active.id);
    } else {
      setMode('post');
      setReviewMeta(null);
      // Prefill the fresh-review fields from the employee's joining date and
      // the configured probation months (BUG_494b contract).
      const raw = r.raw;
      const doj = raw?.employee?.dateOfJoining || raw?.dateOfJoining || raw?.startDate || '';
      setProbStart(doj ? String(doj).slice(0, 10) : '');
      let months = cfg?.months || 6;
      if (doj && raw?.endDate) {
        const s = new Date(doj);
        const e = new Date(raw.endDate);
        if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
          months = Math.max(1, Math.round((e.getTime() - s.getTime()) / (30.44 * 86400000)));
        }
      }
      setProbPeriod(String(months));
    }
    setOpen(true);
  };

  const pickName = pick?.e?.name || '';
  const pickDesig = pick?.e?.desig || '';
  const editable = mode === 'post' || (!!reviewMeta && ['pending', 'in_progress'].includes(reviewMeta.status.toLowerCase()));

  // BUG_490 — the modal submits to the endpoint that matches the review state:
  //   PATCH /api/employees/probation/[id]  — existing pending review (workflow)
  //   POST /api/employees/probation        — no active review yet (fresh one)
  const submitDecision = async () => {
    if (!pick?.raw) return;
    const prob = pick.raw;
    const empId = empIdOf(prob);
    if (!empId) { toast('Cannot find employee ID', 'red'); return; }

    // Client-side mirror of the server's reviewFormRequired validation.
    if (cfg?.reviewFormRequired) {
      const missing = RATING_CRITERIA.filter(c => !ratings[c]);
      if (missing.length) {
        toast(`Please rate all criteria before submitting — missing: ${missing.join(', ')}`, 'red');
        return;
      }
    }
    const ratingArr = RATING_CRITERIA.filter(c => ratings[c]).map(c => ({ criterion: c, score: ratings[c] }));
    const decision = outcome === 'Confirm' ? 'confirm' : outcome === 'Extend Probation' ? 'extend' : 'terminate';

    setActionLoading(true);
    try {
      if (mode === 'patch' && reviewMeta) {
        // Existing review — PATCH workflow contract:
        // { action: 'approve'|'extend'|'reject', comments, extensionPeriod? }
        const action = decision === 'confirm' ? 'approve' : decision === 'extend' ? 'extend' : 'reject';
        const body: any = {
          action,
          comments: comments || undefined,
          effectiveDate: confirmDate || undefined,
          ratings: ratingArr.length ? ratingArr : undefined,
          strengths: strengths || undefined,
          improvements: improvements || undefined,
        };
        if (action === 'extend') body.extensionPeriod = parseInt(extendBy, 10) || 1;
        const res = await fetch(apiUrl(`/api/employees/probation/${reviewMeta.id}`), {
          method: 'PATCH',
          headers: getAuthHeaders(),
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (data.error) {
          toast(data.error, 'red');
        } else {
          toast(data.message || (decision === 'confirm' ? `${pickName} confirmed` : decision === 'extend' ? `Probation extension submitted for ${pickName}` : `Decision submitted for ${pickName}`));
          setOpen(false);
          setPick(null);
          reload();
        }
      } else {
        // Fresh review — include the probation fields the POST requires
        // (start date from the employee's joining date, period in months).
        const body: any = {
          employeeId: empId,
          probationStartDate: probStart || undefined,
          probationPeriod: Number(probPeriod) || cfg?.months || undefined,
          decision,
          effectiveDate: confirmDate || undefined,
          strengths: strengths || undefined,
          improvements: improvements || undefined,
          ratings: ratingArr.length ? ratingArr : undefined,
          performanceRating: ratingArr.length
            ? Math.round((ratingArr.reduce((s, r) => s + r.score, 0) / ratingArr.length) * 10) / 10
            : undefined,
          reviewComments: comments || undefined,
        };
        if (decision === 'extend') body.extensionPeriod = parseInt(extendBy, 10) || 1;
        const res = await fetch(apiUrl('/api/employees/probation'), {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (data.error) {
          toast(data.error, 'red');
        } else {
          toast('Probation review submitted — routed to the approval chain');
          setOpen(false);
          setPick(null);
          reload();
        }
      }
    } catch (e: any) {
      toast('Failed: ' + (e.message || 'error'), 'red');
    }
    setActionLoading(false);
  };

  // BUG_490 — Archive: HR/Admin deletes a stuck pending review (existing
  // DELETE contract: HR/Admin roles, pending reviews only).
  const archiveReview = async (r: any) => {
    const rid = r.reviewId || r.raw?.id;
    if (!rid) { toast('Cannot find the review to archive', 'red'); return; }
    if (!window.confirm(`Archive the pending probation review for ${r.e.name}? This permanently deletes the stuck review record.`)) return;
    setActionLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/probation/${rid}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (data.error) {
        toast(data.error, 'red');
      } else {
        toast('Pending probation review archived');
        reload();
      }
    } catch (e: any) {
      toast('Failed: ' + (e.message || 'error'), 'red');
    }
    setActionLoading(false);
  };

  const extMaxMonths = cfg ? Math.max(1, parseInt(cfg.extDuration, 10) || 3) : 3;
  const extOptions = Array.from({ length: extMaxMonths }, (_, i) => `${i + 1} month${i ? 's' : ''}`);

  // Derived end date for the fresh-review form (start + period months)
  const derivedEnd = useMemo(() => {
    if (!probStart || !probPeriod) return '';
    const s = new Date(probStart);
    if (isNaN(s.getTime())) return '';
    const e = new Date(s);
    e.setMonth(e.getMonth() + (parseInt(probPeriod, 10) || 0));
    return e.toISOString();
  }, [probStart, probPeriod]);

  const modalDays = mode === 'patch' ? daysTo(revEnd) : daysTo(derivedEnd);

  return (
    <div className="content-in">
      <PageHeader icon="clock" title="Probation"
        sub="Track probation periods, run evaluations, confirm or extend employees"
        actions={<Btn icon="settings" onClick={() => toast('Open probation policy')}>Probation Policy</Btn>} />
      <div className="stats4">
        <Stat label="On Probation" value={counts.all} />
        <Stat label={`Due in ${reminderDays} days`} value={counts.due} tone="amber" />
        <Stat label="Confirmed (YTD)" value={counts.confirmed} tone="green" />
        <Stat label="Extended" value={counts.extended} tone="purple" />
      </div>
      <Tabs tabs={[
        ['Due for Review', counts.due],
        ['All on Probation', counts.all],
        ['Confirmed', counts.confirmed],
        ['Extended', counts.extended],
        ['Terminated', counts.terminated],
      ]} value={tab} onChange={setTab} />
      <div className={open ? 'cols-split wide' : ''}>
        <Card pad={false}>
          {loading ? (
            <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
              <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading probation records…
            </div>
          ) : visible.length === 0 ? (
            <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
              <Icon name="clock" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
              <div>No probation records in this view.</div>
              <div className="muted xs">Employees on probation will appear here.</div>
            </div>
          ) : (
            <Table cols={[
              { k: 'e', h: 'Employee', r: (r: any) => <EmpCell e={r.e} /> },
              { k: 'start', h: 'Start' },
              { k: 'end', h: 'End' },
              { k: 'days', h: 'Days Left', r: (r: any) => r.days === null
                ? <span className="muted">—</span>
                : r.days < 0
                  ? <span className="txt-red strong">{daysLabel(r.days)}</span>
                  : <span className={r.days <= reminderDays ? 'txt-red strong' : ''}>{r.days}</span> },
              { k: 's', h: 'Status', r: (r: any) => r.s === 'Overdue' ? <Badge tone="red">Overdue</Badge> : <Status s={r.s} /> },
              { k: 'act', h: '', align: 'right', r: (r: any) => (
                <div className="row g6" onClick={(e: any) => e.stopPropagation()}>
                  {isHrAdmin && r.active && <Btn small disabled={actionLoading} onClick={() => archiveReview(r)}>Archive</Btn>}
                  <Btn small disabled={actionLoading} onClick={() => openEvaluation(r, 'Extend Probation')}>Extend</Btn>
                  <Btn small variant="primary" icon="check" disabled={actionLoading}
                    onClick={() => openEvaluation(r, r.active ? undefined : 'Confirm')}>{r.active ? 'Resolve' : 'Confirm'}</Btn>
                </div>
              )},
            ]} rows={visible} onRow={(r: any) => openEvaluation(r)} />
          )}
        </Card>
        {open && (
          <Card title="Probation Evaluation" sub={pick ? `${pickName} · ${pickDesig}` : 'Select an employee'}
            actions={<Btn small variant="ghost" icon="x" onClick={() => setOpen(false)} />}>
            {pick ? (<>
              {loadingReview ? (
                <div className="muted" style={{ padding: 16, textAlign: 'center' }}>
                  <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading existing review…
                </div>
              ) : null}
              {reviewMeta && !loadingReview && (
                <div style={{ border: '1px solid #f3e8c8', background: '#fdf7e7', color: '#92620a', borderRadius: 10, padding: '9px 12px', fontSize: 12.5, marginBottom: 12 }}>
                  <b>Active review loaded</b> — status <b>{reviewMeta.status}</b>, created {fmtDate(reviewMeta.createdAt)}. Submitting routes this existing review through the approval workflow; no duplicate review is created.
                </div>
              )}
              {mode === 'patch' ? (
                <Grid cols={3}>
                  <Field label="Probation Start"><Input value={fmtDate(probStart)} readOnly className="inp ro" /></Field>
                  <Field label="Probation End"><Input value={fmtDate(revEnd)} readOnly className="inp ro" /></Field>
                  <Field label="Days Left"><Input value={daysLabel(modalDays)} readOnly className="inp ro" /></Field>
                </Grid>
              ) : (
                <Grid cols={3}>
                  <Field label="Probation Start" req>
                    <Input type="date" value={probStart} onChange={(e: any) => setProbStart(e.target.value)} />
                  </Field>
                  <Field label="Probation Period (months)" req hint={cfg ? `Default: ${cfg.months} months (Probation & Notice settings)` : undefined}>
                    <Input type="number" min={1} value={probPeriod} onChange={(e: any) => setProbPeriod(e.target.value)} />
                  </Field>
                  <Field label="Probation End (derived)"><Input value={fmtDate(derivedEnd)} readOnly className="inp ro" /></Field>
                </Grid>
              )}
              <Section title="Performance Ratings" sub="1 = Poor · 5 = Excellent">
                {RATING_CRITERIA.map((c) => (
                  <div key={c} className="rate-row">
                    <span>{c}</span>
                    <div className="rate">
                      {/* BUG_538 — ratings FILL UP to the selected value (1..N
                          highlighted when N is chosen), not only the clicked one. */}
                      {[1, 2, 3, 4, 5].map(n => (
                        <i key={n}
                          className={(ratings[c] ?? 0) >= n ? 'on' : ''}
                          style={{ cursor: editable ? 'pointer' : 'default', opacity: editable ? 1 : 0.55 }}
                          onClick={() => { if (editable) setRatings(prev => ({ ...prev, [c]: n })); }}>
                          {n}
                        </i>
                      ))}
                    </div>
                  </div>
                ))}
              </Section>
              <Section title="Recommendation"><Grid cols={2}>
                <Field label="Outcome" req span={2}>
                  <div className="radios">
                    {['Confirm', 'Extend Probation', 'Terminate'].map(o => (
                      <span key={o} className={`rad ${outcome === o ? 'on' : ''}`} onClick={() => editable && setOutcome(o)}><i />{o}</span>
                    ))}
                  </div>
                </Field>
                <Field label="Effective Date" req><Input type="date" value={confirmDate} onChange={(e: any) => setConfirmDate(e.target.value)} /></Field>
                {outcome === 'Extend Probation' && (
                  <Field label="Extend By" hint={cfg ? `Allowed duration: ${cfg.extDuration} (Probation & Notice settings)` : undefined}>
                    <div className="sel">
                      <select className="inp" value={extendBy} onChange={(e: any) => setExtendBy(e.target.value)}>
                        {extOptions.map(o => <option key={o}>{o}</option>)}
                      </select>
                      <Icon name="down" size={14} />
                    </div>
                  </Field>
                )}
                <Field label="Review Comments" span={2}><Textarea value={comments} onChange={(e: any) => setComments(e.target.value)} placeholder="Overall review comments shared with the approver chain" /></Field>
                <Field label="Strengths" span={2}><Textarea value={strengths} onChange={(e: any) => setStrengths(e.target.value)} placeholder="Key strengths observed" /></Field>
                <Field label="Areas of Improvement" span={2}><Textarea value={improvements} onChange={(e: any) => setImprovements(e.target.value)} /></Field>
              </Grid></Section>
              <div className="ffoot">
                <span className="muted xs">
                  {mode === 'patch'
                    ? (outcome === 'Confirm' ? 'Routes through the configured approval chain · letter generated on final approval'
                      : outcome === 'Extend Probation' ? `Extension request via the approval workflow (max ${cfg?.maxExtensions || '1'} extension(s), ${cfg?.extDuration || '3 months'} each)`
                        : 'Routes to Termination after approval')
                    : (outcome === 'Confirm' ? 'Creates the probation review and routes it for approval' : outcome === 'Extend Probation' ? 'Creates the probation review with an extension recommendation' : 'Creates the probation review with a termination recommendation')}
                </span>
                <div className="row g8">
                  <Btn onClick={() => setOpen(false)}>Cancel</Btn>
                  <Btn variant="primary" icon="check" disabled={actionLoading || loadingReview || !editable || !confirmDate} onClick={submitDecision}>{actionLoading ? 'Submitting...' : 'Submit Decision'}</Btn>
                </div>
              </div>
            </>) : (
              <div className="muted sm empty-note" style={{ padding: 32, textAlign: 'center' }}>
                <Icon name="info" size={18} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>Select an employee from the list to run their probation evaluation.</div>
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
