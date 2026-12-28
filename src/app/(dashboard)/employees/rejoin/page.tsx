'use client';
import { useState, useEffect } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Grid,
  Section, LockedInput, Table, SearchBox, Textarea, toast, getAuthHeaders, apiUrl, useCompanyOptions,
  useEmployeeOptions, useEmployeeMasters,
} from '@/components/emp-ui';
import '../emp-styles.css';

/* BUG_315 — former-employee row shape returned by GET /api/employees/rejoin */
interface FormerEmployee {
  id: string;
  employeeId: string;
  name: string;
  status: string;
  lifecycleStatus: string;
  department: string;
  designation: string;
  exitDate: string | null;
  exitType: string;
  exitReason: string;
  rehireEligible: boolean;
  dateOfBirth: string | null;
  phone: string | null;
  personalEmail: string | null;
  address: string | null;
  pan: string | null;
  aadhaar: string | null;
  bankName: string | null;
  bankAccount: string | null;
  bankIfsc: string | null;
  emergencyContact: string | null;
  previousTenure: string | null;
}

function fmtDay(d: string | null | undefined): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export default function RejoinPage() {
  const [items, setItems] = useState<FormerEmployee[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [rehireFilter, setRehireFilter] = useState('');
  const [pick, setPick] = useState<FormerEmployee | null>(null);
  const [filled, setFilled] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [newCode, setNewCode] = useState('');
  const { departments, branches, designations } = useCompanyOptions();
  const { managers } = useEmployeeOptions();
  // WP-D — Employment Type comes from the employment_type master; the old
  // hardcoded trio stays as the fallback while the master loads / is empty.
  const { names: employmentTypeNames } = useEmployeeMasters('employment_type');
  const rejoinEmpTypes = employmentTypeNames.length ? employmentTypeNames : ['Full-time', 'Part-time', 'Contract'];

  /* Rejoining details (controlled so the POST carries real values — BUG_315) */
  const [rejoinDate, setRejoinDate] = useState('');
  const [empType, setEmpType] = useState('');
  const [dept, setDept] = useState('');
  const [desig, setDesig] = useState('');
  const [manager, setManager] = useState('');
  const [rejoinReason, setRejoinReason] = useState('');
  const [continuity, setContinuity] = useState('Treat as fresh');
  const [leaveBalance, setLeaveBalance] = useState('Start fresh');

  /* BUG_315 — the toolbar filters map to API params: search, department,
     rehire=eligible (department / rehire are server-side; search is passed
     server-side too so PAN / Aadhaar search works). */
  useEffect(() => {
    const t = setTimeout(() => {
      const params = new URLSearchParams({ limit: '50' });
      if (search.trim()) params.set('search', search.trim());
      if (deptFilter) params.set('department', deptFilter);
      if (rehireFilter === 'Yes') params.set('rehire', 'eligible');
      fetch(apiUrl(`/api/employees/rejoin?${params.toString()}`), { headers: getAuthHeaders() })
        .then(r => r.json())
        .then(d => {
          setItems((d.formerEmployees || d.rejoins || d.data || d.items || []) as FormerEmployee[]);
          setLoading(false);
        })
        .catch(() => { setItems([]); setLoading(false); });
    }, 250);
    return () => clearTimeout(t);
  }, [search, deptFilter, rehireFilter]);

  const AF: [string, string][] = [
    ['Name as per Aadhaar', pick?.name || '—'],
    ['Date of Birth', fmtDay(pick?.dateOfBirth)],
    ['PAN', pick?.pan || '—'],
    ['Aadhaar', pick?.aadhaar ? '•••• •••• ' + String(pick.aadhaar).slice(-4) : '—'],
    ['Bank', pick?.bankName ? `${pick.bankName}${pick.bankAccount ? ' · •••• ' + String(pick.bankAccount).slice(-4) : ''}` : '—'],
    ['Address', pick?.address || '—'],
    ['Phone', pick?.phone || '—'],
    ['Personal Email', pick?.personalEmail || '—'],
    ['Emergency Contact', pick?.emergencyContact || '—'],
    ['Documents & Education', 'Restored from the archived record'],
    ['Previous tenure', pick?.previousTenure || (pick?.exitDate ? `Until ${fmtDay(pick.exitDate)}` : '—')],
  ];

  const choose = (r: FormerEmployee) => {
    setPick(r);
    setFilled(0);
    setNewCode('');
    AF.forEach((_, i) => setTimeout(() => setFilled(i + 1), 120 * (i + 1)));
  };

  const submit = async () => {
    if (!pick) return;
    if (!rejoinDate) { toast('Please select a rejoining date', 'red'); return; }
    if (!dept) { toast('Please select a department', 'red'); return; }
    if (!desig) { toast('Please select a designation', 'red'); return; }
    if (!rejoinReason.trim() || rejoinReason.trim().length < 20) { toast('Rejoin reason needs at least 20 characters', 'red'); return; }
    setSubmitting(true);
    try {
      const res = await fetch(apiUrl('/api/employees/rejoin'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          employeeId: pick.id,
          rejoinDate,
          departmentId: dept,
          designationId: desig,
          employmentType: empType || undefined,
          reportingManager: manager || undefined,
          rejoinReason,
          serviceContinuity: continuity === 'Continue (bridge service)',
          leaveBalanceCarryForward: leaveBalance === 'Restore previous',
        }),
      });
      const d = await res.json();
      if (d.error) {
        toast(String(d.error), 'red');
      } else {
        setNewCode(String(d.rejoin?.newEmployeeCode || ''));
        toast('Rejoin submitted for approval · new ID reserved');
        // The chosen employee now has a pending rejoin — drop them from the list
        setItems(prev => prev.filter(r => r.id !== pick.id));
        setPick(null);
        setRejoinReason('');
        setRejoinDate('');
      }
    } catch (e) {
      toast('Failed to submit: ' + (e instanceof Error ? e.message : 'error'), 'red');
    }
    setSubmitting(false);
  };

  return (
    <div className="content-in">
      <PageHeader icon="rejoin" title="Rejoin Employee"
        sub="Re-hire a former employee — a new Employee ID is issued and their past details are restored automatically" />
      <Card title="1. Find former employee" sub="Search by name, old ID, PAN or Aadhaar" pad={false}>
        <div className="toolbar">
          <SearchBox placeholder="Search ex-employees by name, ID, PAN, Aadhaar…" w={340} value={search} onChange={(e: any) => setSearch(e.target.value)} />
          {/* BUG_315 — the filters map to API params (department / rehire) */}
          <Select options={departments} placeholder="Department" value={deptFilter} onChange={(e: any) => setDeptFilter(e.target.value)} />
          <Select options={['Yes']} placeholder="Rehire eligible" value={rehireFilter} onChange={(e: any) => setRehireFilter(e.target.value)} />
          {(deptFilter || rehireFilter) && (
            <Btn small variant="ghost" icon="x" onClick={() => { setDeptFilter(''); setRehireFilter(''); }}>Clear</Btn>
          )}
        </div>
        {loading ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading former employees…
          </div>
        ) : items.length === 0 ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <Icon name="rejoin" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No former employees found.</div>
            <div className="muted xs" style={{ marginTop: 4 }}>Terminated and resigned employees appear here once their separation is recorded.</div>
          </div>
        ) : (
          <Table cols={[
            { k: 0, h: 'Former Employee', r: (r: FormerEmployee) => (
              <div className="row g10"><Avatar name={r.name} />
                <div><b className="strong">{r.name}</b><div className="muted xs">{r.employeeId} · {r.designation}</div></div>
              </div>
            ) },
            { k: 'dept', h: 'Department' },
            { k: 'exitDate', h: 'Exit Date', r: (r: FormerEmployee) => fmtDay(r.exitDate) },
            { k: 'exitType', h: 'Exit Type' },
            { k: 'rehire', h: 'Rehire Eligible', r: (r: FormerEmployee) => <Badge tone={r.rehireEligible ? 'green' : 'red'}>{r.rehireEligible ? 'Yes' : 'No'}</Badge> },
            { k: 'a', h: '', align: 'right', r: (r: FormerEmployee) => (
              <Btn small variant={pick?.id === r.id ? 'primary' : 'default'} disabled={!r.rehireEligible} onClick={() => choose(r)}>
                {pick?.id === r.id ? 'Selected' : 'Select'}
              </Btn>
            ) },
          ]} rows={items} />
        )}
      </Card>
      {pick ? (
        <>
          <div className="match mt16" key={pick.id}>
            <Avatar name={pick.name} size={46} />
            <div className="f1">
              <b>{pick.name}</b>
              <div className="muted xs">Previous record found · details restored from master — no re-entry needed</div>
            </div>
            <div>
              <div className="muted xs" style={{ marginBottom: 4 }}>Employee ID</div>
              <div className="idswap"><s>{pick.employeeId}</s><Icon name="right" size={14} /><b>{newCode || 'New ID from series'}</b></div>
            </div>
            <Badge tone="blue">New ID issued</Badge>
          </div>
          <Card title="2. Auto-filled from previous record" sub={`${Math.min(filled, AF.length)} of ${AF.length} sections restored`}
            style={{ marginTop: 16 }}
            actions={<Badge tone={filled >= AF.length ? 'green' : 'amber'}>{filled >= AF.length ? 'Complete' : 'Restoring…'}</Badge>}>
            <div className="autofill">
              {AF.map(([k, v], i) => (
                <div key={k} className={`af ${i >= filled ? 'filling' : ''}`}>
                  <small>{k}</small>
                  <b style={{ opacity: i < filled ? 1 : .15, transition: 'opacity .3s' }}>{v}</b>
                  {i < filled && <Icon name="check" size={13} stroke={3} className="tag" />}
                </div>
              ))}
            </div>
            <div className="info-b a mt16">
              <Icon name="info" size={15} />Old ID {pick.employeeId} is archived and linked to the new record for history. Bank and address are flagged for the employee to re-confirm in ESS.
            </div>
          </Card>
          <Card title="3. Rejoining details" sub="Only the new job details need to be entered" style={{ marginTop: 16 }}>
            <Grid cols={4}>
              <Field label="New Employee ID" hint="Reserved from the configured series · old ID not reused"><LockedInput value={newCode || 'Issued on submission'} /></Field>
              <Field label="Official Email" hint="Re-activated · not editable"><LockedInput value={pick.personalEmail || 'Existing email'} /></Field>
              <Field label="Rejoining Date" req><Input type="date" value={rejoinDate} onChange={(e: any) => setRejoinDate(e.target.value)} /></Field>
              <Field label="Employment Type" req><Select options={rejoinEmpTypes} value={empType} onChange={(e: any) => setEmpType(e.target.value)} /></Field>
              <Field label="Department" req><Select options={departments} value={dept} onChange={(e: any) => setDept(e.target.value)} /></Field>
              <Field label="Designation" req><Select options={designations} value={desig} onChange={(e: any) => setDesig(e.target.value)} /></Field>
              <Field label="Reporting Manager" req><Select options={managers} value={manager} onChange={(e: any) => setManager(e.target.value)} /></Field>
              <Field label="Branch" req><Select options={branches} /></Field>
              <Field label="Previous Service"><Select options={['Continue (bridge service)', 'Treat as fresh']} value={continuity} onChange={(e: any) => setContinuity(e.target.value)} /></Field>
              <Field label="Leave Balance"><Select options={['Start fresh', 'Restore previous']} value={leaveBalance} onChange={(e: any) => setLeaveBalance(e.target.value)} /></Field>
              <Field label="Rejoin Reason" req span={4}><Textarea rows={3} value={rejoinReason} onChange={(e: any) => setRejoinReason(e.target.value)} placeholder="Why is this employee being re-hired (min 20 characters)?" /></Field>
            </Grid>
            <div className="ffoot">
              <span className="muted xs">Sent to HR for approval before activation — records restore and the new ID is applied on approval</span>
              <div className="row g8">
                <Btn onClick={() => setPick(null)}>Cancel</Btn>
                <Btn variant="primary" icon="check" disabled={submitting} onClick={submit}>{submitting ? 'Submitting…' : 'Rejoin Employee'}</Btn>
              </div>
            </div>
          </Card>
        </>
      ) : (
        <div className="info-b mt16">
          <Icon name="info" size={15} />Select a former employee above — their personal, statutory, bank, education and document records will be filled in automatically.
        </div>
      )}
    </div>
  );
}
