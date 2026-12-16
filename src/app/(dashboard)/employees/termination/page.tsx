'use client';
import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Badge, Btn, PageHeader, Card, Field, Input, Select, Textarea, Grid,
  Section, Radio, Check, Dropzone, FormFooter, Timeline, toast, getAuthHeaders, apiUrl,
  useEmployeeOptions,
} from '@/components/emp-ui';
import '../emp-styles.css';

export default function TerminationPage() {
  const router = useRouter();
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const { empOptions, employees } = useEmployeeOptions();

  // Form state
  const [selEmpOpt, setSelEmpOpt] = useState('');
  // BUG_291 fix: required selects must start empty with a placeholder —
  // no prefilled default values.
  const [termType, setTermType] = useState('');
  const [termDate, setTermDate] = useState('');
  const [lwd, setLwd] = useState('');
  const [noticeServed, setNoticeServed] = useState(false);
  const [reasonCat, setReasonCat] = useState('');
  const [detailedReason, setDetailedReason] = useState('');
  const [finalSettlement, setFinalSettlement] = useState(true);
  // BUG_285 fix: track the uploaded evidence file.
  const [evidenceFile, setEvidenceFile] = useState<any>(null);
  // BUG_293 fix: track compliance checklist completion so Submit stays
  // disabled until all four items are confirmed.
  const [checks, setChecks] = useState<boolean[]>([false, false, false, false]);
  const allChecks = checks.every(Boolean);

  // BUG_285 fix: validate evidence uploads — PDF/JPG/PNG only, ≤ 5 MB.
  const onEvidenceChange = (e: any) => {
    const f = e?.target?.files?.[0];
    if (!f) { setEvidenceFile(null); return; }
    const okType = /pdf|jpe?g|png/i.test(f.type || '') || /\.(pdf|jpe?g|png)$/i.test(f.name || '');
    if (!okType) { toast('Only PDF, JPG or PNG files are allowed', 'red'); e.target.value = ''; setEvidenceFile(null); return; }
    if (f.size > 5 * 1024 * 1024) { toast('File exceeds the 5 MB limit', 'red'); e.target.value = ''; setEvidenceFile(null); return; }
    setEvidenceFile(f);
  };

  // BUG_292 fix: human-friendly date + capitalised status for the recent list.
  const fmtDate = (d: any) => {
    if (!d) return '';
    const dt = new Date(d);
    if (isNaN(dt.getTime())) return String(d);
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  };
  const capStatus = (s: any) => {
    const str = String(s || 'Pending');
    return str.charAt(0).toUpperCase() + str.slice(1);
  };

  useEffect(() => {
    fetch(apiUrl('/api/employees/termination?limit=50'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.terminations || d.data || d.items || [];
        setItems(list);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  const selEmp = employees.find((e: any) => {
    const name = `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim();
    const id = e.employeeId || e.id || '';
    return `${name} · ${id}` === selEmpOpt;
  }) || null;

  const submit = async () => {
    if (!selEmp) { toast('Please select an employee', 'red'); return; }
    if (!termType) { toast('Please select termination type', 'red'); return; }
    if (!termDate) { toast('Please enter termination date', 'red'); return; }
    if (!reasonCat) { toast('Please select reason category', 'red'); return; }
    if (!detailedReason.trim()) { toast('Please enter detailed reason', 'red'); return; }
    if (!allChecks) { toast('Please complete the compliance checklist', 'red'); return; }
    setSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/employees/termination'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: selEmp.id,
          terminationType: termType,
          terminationDate: termDate,
          lastWorkingDate: lwd || undefined,
          noticePeriodServed: noticeServed,
          reasonCategory: reasonCat,
          detailedReason: detailedReason,
          assetsToReturn: 'Laptop, ID card, Access card',
          finalSettlementRequired: finalSettlement,
          evidenceFileName: evidenceFile?.name || undefined,
        }),
      });
      const data = await res.json();
      if (data.error) {
        toast(data.error, 'red');
      } else {
        toast('Termination submitted for approval');
        // Reset form
        setSelEmpOpt('');
        setTermType('');
        setTermDate('');
        setLwd('');
        setReasonCat('');
        setDetailedReason('');
        setChecks([false, false, false, false]);
        setEvidenceFile(null);
        // Reload list
        fetch(apiUrl('/api/employees/termination?limit=50'), { headers: getAuthHeaders() })
          .then(r => r.json())
          .then(d => setItems(d.terminations || d.data || []));
      }
    } catch (e: any) {
      toast('Failed to submit: ' + (e.message || 'error'), 'red');
    }
    setSubmitting(false);
  };

  return (
    <div className="content-in">
      <PageHeader icon="userX" title="Termination"
        sub="Initiate involuntary separation with compliance checks and exit clearance"
        actions={<Btn icon="list" onClick={() => router.push('/employees/termination')}>Separation Records</Btn>} />
      <div className="warn">
        <Icon name="alert" size={16} />Termination is irreversible once approved. Ensure documented warnings and HR review are complete.
      </div>
      <div className="cols-2-1">
        <Card>
          <Section title="Employee"><Grid cols={3}>
            <Field label="Select Employee" req span={2}>
              <div className="sel">
                <select className="inp" value={selEmpOpt} onChange={(e: any) => setSelEmpOpt(e.target.value)}>
                  <option value="" disabled>Select employee</option>
                  {empOptions.map((o: string) => <option key={o} value={o}>{o}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Current Status"><Input value={selEmp?.status || '—'} readOnly className="inp ro" /></Field>
          </Grid></Section>
          <Section title="Termination Details"><Grid cols={3}>
            <Field label="Termination Type" req>
              <div className="sel">
                <select className="inp" value={termType} onChange={(e: any) => setTermType(e.target.value)}>
                  <option value="" disabled>Select type…</option>
                  {['Performance', 'Misconduct', 'Absconding', 'Redundancy / Layoff', 'Probation failure', 'Contract end', 'Policy violation'].map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Termination Date" req><Input type="date" value={termDate} onChange={(e: any) => setTermDate(e.target.value)} /></Field>
            <Field label="Last Working Day" req><Input type="date" value={lwd} onChange={(e: any) => setLwd(e.target.value)} /></Field>
            <Field label="Notice Period Served">
              <div className="sel">
                <select className="inp" value={noticeServed ? 'Yes' : 'No'} onChange={(e: any) => setNoticeServed(e.target.value === 'Yes')}>
                  <option>No</option><option>Yes</option>
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Reason Category" req>
              <div className="sel">
                <select className="inp" value={reasonCat} onChange={(e: any) => setReasonCat(e.target.value)}>
                  <option value="" disabled>Select category…</option>
                  {['Performance', 'Misconduct', 'Absconding', 'Redundancy', 'Policy violation', 'Other'].map(o => <option key={o} value={o}>{o}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Final Settlement Required">
              <div className="sel">
                <select className="inp" value={finalSettlement ? 'Yes' : 'No'} onChange={(e: any) => setFinalSettlement(e.target.value === 'Yes')}>
                  <option>Yes</option><option>No</option>
                </select>
                <Icon name="down" size={14} />
              </div>
            </Field>
            <Field label="Detailed Reason" req span={3}><Textarea rows={4} value={detailedReason} onChange={(e: any) => setDetailedReason(e.target.value)} placeholder="Describe the grounds for termination" /></Field>
          </Grid></Section>
          <Section title="Compliance Checklist"><div className="stack g10">
            {[
              'Written warning(s) issued and acknowledged',
              'Performance Improvement Plan (PIP) documented',
              'Disciplinary hearing conducted',
              'Legal / HR head review completed',
            ].map((label, i) => (
              // BUG_293 fix: controlled checkbox so Submit can be gated on
              // every item being confirmed.
              <span
                key={i}
                className="chk"
                onClick={() => setChecks(checks.map((c, j) => (j === i ? !c : c)))}
              >
                <span className={`cbx ${checks[i] ? 'on' : ''}`}>{checks[i] && <Icon name="check" size={11} stroke={3} />}</span>
                {label}
              </span>
            ))}
          </div></Section>
          <Section title="Evidence">
            {/* BUG_285 fix: real file input with type + size validation. */}
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              onChange={onEvidenceChange}
              style={{ fontSize: 13 }}
            />
            {evidenceFile && (
              <div className="row g8" style={{ marginTop: 8, alignItems: 'center' }}>
                <Icon name="file" size={14} />
                <b style={{ fontSize: 12.5 }}>{evidenceFile.name}</b>
                <span className="muted xs">· {(evidenceFile.size / 1024).toFixed(0)} KB</span>
              </div>
            )}
            <div className="muted xs" style={{ marginTop: 6 }}>PDF, JPG, PNG up to 5 MB</div>
          </Section>
          <div className="ffoot">
            {/* BUG_286 fix: copy now references the configured approver. */}
            <span className="muted xs">Submits to the configured approver for approval · termination is irreversible once approved</span>
            <div className="row g8">
              <Btn>Cancel</Btn>
              <Btn variant="primary" icon="check" disabled={submitting || !selEmp || !termType || !termDate || !reasonCat || !allChecks} onClick={submit}>{submitting ? 'Submitting...' : 'Submit'}</Btn>
            </div>
          </div>
        </Card>
        <div className="stack">
          <Card title="Exit Clearance" sub="Auto-assigned on approval">
            {[
              ['IT', 'Laptop, email & access revocation'],
              ['Admin', 'ID card, access card, locker'],
              ['Finance', 'Advances, reimbursements'],
              ['Reporting Manager', 'Knowledge transfer'],
              ['HR', 'Exit interview, documents'],
            ].map(([d, s]) => (
              <div key={d} className="ev">
                <span className="ic-sq"><Icon name="shield" size={14} /></span>
                <div><b>{d}</b><span>{s}</span></div>
              </div>
            ))}
          </Card>
          <Card title="Recent Terminations" pad={false}>
            {loading ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>Loading…</div>
            ) : items.length === 0 ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>No termination records.</div>
            ) : (
              items.slice(0, 5).map((it: any, i: number) => (
                <div key={i} className="ev">
                  <span className="ic-sq"><Icon name="userX" size={14} /></span>
                  <div>
                    <b>{it.employeeName || `${it.employee?.firstName || ''} ${it.employee?.lastName || ''}`}</b>
                    {/* BUG_292 fix: formatted date + capitalised status. */}
                    <span>{it.terminationType || 'Termination'} · {fmtDate(it.lastWorkingDate || it.terminationDate)}</span>
                  </div>
                  <Badge tone={it.status === 'Completed' || it.status === 'approved' ? 'green' : 'amber'}>{capStatus(it.status)}</Badge>
                </div>
              ))
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
