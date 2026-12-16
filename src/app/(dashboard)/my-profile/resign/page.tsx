'use client';
/**
 * Employee Self-Service — Apply Resignation (zip6 design).
 * Fetches the logged-in employee's own profile and lets them submit
 * a resignation with an exit survey.
 */
import { useState, useEffect } from 'react';
import {
  Icon, PageHeader, Card, Btn, Status, Section, Grid, Field,
  Input, Textarea, LockedInput, Select, Dropzone, Timeline,
  toast, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../portal-me-styles.css';
import '../portal-styles.css';

const EXIT_QS = [
  { q: 'What is the main reason you are leaving?', type: 'chips', opts: ['Better opportunity', 'Compensation', 'Career growth', 'Higher studies', 'Relocation', 'Personal / Family', 'Work-life balance', 'Manager relationship'], multi: false },
  { q: 'How satisfied were you with your role overall?', type: 'scale' },
  { q: 'How would you rate support from your manager?', type: 'scale' },
  { q: 'Would you recommend us as a place to work?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
  { q: 'Would you consider rejoining in future?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
];

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function ExitQ({ n, item, val, set }: any) {
  return (
    <div className="q-card"><h5><span>{n}</span>{item.q}</h5>
      {item.type === 'scale' ? <div className="scale">{[1, 2, 3, 4, 5].map((x: number) => <i key={x} className={val === x ? 'on' : ''} onClick={() => set(x)}>{x}</i>)}</div>
        : <div className="chips">{item.opts.map((o: string) => { const on = item.multi ? (val || []).includes(o) : val === o;
          return <span key={o} className={`chip ${on ? 'on' : ''}`} onClick={() => set(item.multi ? (on ? val.filter((x: string) => x !== o) : [...(val || []), o]) : o)}>{o}</span>; })}</div>}
    </div>
  );
}

export default function MyResignPage() {
  const [ans, setAns] = useState<any>({});
  const [ack, setAck] = useState(false);
  const [sent, setSent] = useState(false);
  const [me, setMe] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const done = Object.keys(ans).filter(k => ans[k] && (!Array.isArray(ans[k]) || ans[k].length)).length;

  useEffect(() => {
    fetch(apiUrl('/api/employees?own=1&limit=1'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { setMe(d.employees?.[0] || null); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  if (loading) return <div className="content-in"><Card><div className="p4 center muted" style={{ padding: 40, textAlign: 'center' }}>Loading your profile…</div></Card></div>;
  if (!me) return <div className="content-in"><Card><div className="p4 center muted" style={{ padding: 40, textAlign: 'center' }}>Could not load your employee profile.</div></Card></div>;

  const empName = `${(me.firstName || '').trim()} ${(me.lastName || '').trim()}`.trim();
  const empId = me.employeeId || '—';
  const dept = me.department?.name || '—';
  const desig = me.designation?.title || '—';
  const mgr = me.reportingManager ? `${me.reportingManager.firstName || ''} ${me.reportingManager.lastName || ''}`.trim() : '—';

  if (sent) return (
    <div className="content-in">
      <PageHeader icon="logout" title="Apply Resignation" sub="Your resignation has been submitted" />
      <Card title="Resignation submitted" sub={`${empName} · ${empId}`} actions={<Status s="In Review" />}>
        <div className="notice-calc">
          <div><span>Resignation date: </span><b>{fmtDate(new Date())}</b></div>
          <div><span>Notice period: </span><b>30 days</b></div>
          <div><span>Last working day (tentative): </span><b>{fmtDate(new Date(Date.now() + 30 * 86400000))}</b></div>
        </div>
        <Timeline items={[
          { t: 'Submitted by you', s: fmtDate(new Date()), state: 'done' },
          { t: 'Reporting Manager', s: `${mgr} · Pending`, state: 'cur' },
          { t: 'HR Review', s: 'Pending' },
          { t: 'Notice period & handover', s: 'Tracked by HR' },
          { t: 'Exit clearance & F&F', s: 'IT, Admin, Finance, Payroll' },
        ]} />
        <div className="ffoot">
          <span className="muted xs">You can withdraw before your manager approves</span>
          <Btn icon="x" onClick={() => { setSent(false); toast('Resignation withdrawn'); }}>Withdraw</Btn>
        </div>
      </Card>
    </div>
  );

  return (
    <div className="content-in" style={{ paddingBottom: 80 }}>
      <PageHeader icon="logout" title="Apply Resignation"
        sub="Submit your resignation and a short exit survey. Your manager and HR will review it." />
      <div className="cols-2-1">
        <Card>
          <Section title="Your Details" sub="Pre-filled from your profile">
            <Grid cols={3}>
              <Field label="Employee"><LockedInput value={empName} /></Field>
              <Field label="Employee ID"><LockedInput value={empId} /></Field>
              <Field label="Department"><LockedInput value={dept} /></Field>
              <Field label="Designation"><LockedInput value={desig} /></Field>
              <Field label="Reporting Manager"><LockedInput value={mgr} /></Field>
              <Field label="Date of Joining"><LockedInput value={fmtDate(me.dateOfJoining)} /></Field>
            </Grid>
          </Section>
          <Section title="Resignation Details">
            <Grid cols={3}>
              <Field label="Resignation Date" req><Input type="date" /></Field>
              <Field label="Notice Period" hint="As per your policy"><LockedInput value="30 days" /></Field>
              <Field label="Last Working Day" hint="Auto-calculated"><LockedInput value={fmtDate(new Date(Date.now() + 30 * 86400000))} /></Field>
              <Field label="Reason for Resignation" req span={3}><Select options={['Better opportunity', 'Higher studies', 'Relocation', 'Personal / Family', 'Health', 'Other']} /></Field>
              <Field label="Personal Email (post-exit)" req hint="For relieving letter & F&F"><Input placeholder="your.email@example.com" /></Field>
              <Field label="Personal Mobile" req><Input placeholder="+91 90000 00000" /></Field>
              <Field label="Resignation Letter / Message to Manager" req span={3}><Textarea rows={3} placeholder="Dear Manager, I would like to formally resign…" /></Field>
            </Grid>
          </Section>
          <Section title="Quick exit survey" sub="Confidential · shared only with HR" right={<span className="muted xs"><b style={{ color: '#15803d' }}>{done}</b>/5 answered</span>}>
            <div className="bar" style={{ marginBottom: 14 }}><i style={{ width: `${done / 5 * 100}%`, animation: 'none' }} /></div>
            {EXIT_QS.map((q, k) => <ExitQ key={k} n={k + 1} item={q} val={ans[k]} set={(v: any) => setAns({ ...ans, [k]: v })} />)}
            <Field label="Anything else you'd like to share? (optional)"><Textarea rows={2} /></Field>
          </Section>
          <Section title="Attachment"><Dropzone label="Upload signed resignation letter (optional)" /></Section>
          <Section title="Declaration">
            <span className="chk" onClick={() => setAck(!ack)}>
              <span className={`cbx ${ack ? 'on' : ''}`}>{ack && <Icon name="check" size={11} stroke={3} />}</span>
              I confirm this is accurate and I'll complete handover and return company assets before my last working day.
            </span>
          </Section>
          <div className="ffoot">
            <span className="muted xs">Goes to {mgr} → HR</span>
            <div className="row g8">
              <Btn>Cancel</Btn>
              <Btn variant="primary" icon="send" disabled={!ack} onClick={() => { setSent(true); toast('Resignation submitted to your manager'); }}>Submit Resignation</Btn>
            </div>
          </div>
        </Card>
        <div className="stack">
          <Card title="What happens next">
            <Timeline items={[
              { t: 'You submit', s: 'Today' },
              { t: 'Manager review', s: mgr },
              { t: 'HR review', s: 'Confirms LWD' },
              { t: 'Notice period & handover', s: '30 days' },
              { t: 'Exit clearance & F&F', s: 'Settled within 45 days of LWD' },
            ]} />
          </Card>
          <div className="info-b"><Icon name="info" size={15} /><div>Leave balance is adjusted against notice period as per policy. Unused EL is encashed in F&F.</div></div>
        </div>
      </div>
    </div>
  );
}
