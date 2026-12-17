'use client';
import { useState, useEffect, useCallback } from 'react';
import {
  Icon, Avatar, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Section, Radio, Table, SearchBox, toast, getAuthHeaders, apiUrl,
  useEmployeeOptions,
} from '@/components/emp-ui';
import '../emp-styles.css';

const MASTER_TABS = ['Departments', 'Designations', 'Branches', 'Grades', 'Employment Types', 'Custom Fields', 'Exit Reasons'] as const;
type MasterKey = typeof MASTER_TABS[number];

const HEADS: Record<MasterKey, string[]> = {
  Departments: ['Name', 'Code', 'Head', 'Employees'],
  Designations: ['Title', 'Grade', 'Department', 'Employees'],
  Branches: ['Branch', 'Code', 'State', 'Employees'],
  Grades: ['Grade', 'Band', 'CTC Range', 'Employees'],
  'Employment Types': ['Type', 'Code', 'Benefits Eligible', 'Employees'],
  'Custom Fields': ['Field Label', 'Type', 'Section', 'Filled'],
  'Exit Reasons': ['Reason', 'Category', '—', 'Used'],
};

const DEFAULT_EXTRA: Record<string, any> = {
  grades: [
    { name: 'L1', code: 'Executive', extra: '₹ 40L+', count: 1 },
    { name: 'L2', code: 'Manager', extra: '₹ 18–40L', count: 3 },
    { name: 'L3', code: 'Senior', extra: '₹ 9–18L', count: 3 },
    { name: 'L4', code: 'Associate', extra: '₹ 4–9L', count: 3 },
  ],
  employmentTypes: [
    { name: 'Full-time', code: 'FT', extra: 'Yes', count: 8 },
    { name: 'Part-time', code: 'PT', extra: 'Yes', count: 1 },
    { name: 'Contract', code: 'CT', extra: 'No', count: 1 },
    { name: 'Intern', code: 'IN', extra: 'No', count: 1 },
  ],
  customFields: [
    { name: 'T-shirt Size', code: 'Dropdown', extra: 'Personal', count: 0 },
    { name: 'Laptop Preference', code: 'Dropdown', extra: 'Job', count: 0 },
    { name: 'Vaccination Status', code: 'Yes/No', extra: 'Personal', count: 0 },
  ],
  exitReasons: [
    { name: 'Better opportunity', code: 'Voluntary', extra: '—', count: 4 },
    { name: 'Relocation', code: 'Voluntary', extra: '—', count: 1 },
    { name: 'Performance', code: 'Involuntary', extra: '—', count: 1 },
  ],
};

function fmtDate(d: any): string {
  if (!d) return '—';
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

// Toggle for settings-backed masters (Grades / Employment Types / Custom Fields / Exit Reasons)
function ToggleRow({ label, sub, on, onChange }: any) {
  return (
    <div className="tgl-row" onClick={() => onChange(!on)}>
      <div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div>
      <span className={`tgl ${on ? 'on' : ''}`}><i /></span>
    </div>
  );
}

export default function EmployeeConfigurationPage() {
  const [m, setM] = useState<MasterKey>('Departments');
  const [form, setForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');

  // Live data from real APIs
  const [departments, setDepartments] = useState<any[]>([]);
  const [designations, setDesignations] = useState<any[]>([]);
  const [branches, setBranches] = useState<any[]>([]);
  // Settings-backed masters
  const [extra, setExtra] = useState<Record<string, any[]>>(DEFAULT_EXTRA);

  const { managers } = useEmployeeOptions();

  const loadMasters = useCallback(async () => {
    setLoading(true);
    const headers = getAuthHeaders();
    try {
      const [depRes, desRes, brRes, setRes] = await Promise.all([
        fetch(apiUrl('/api/departments?limit=500'), { headers }).then(r => r.json()).catch(() => ({})),
        fetch(apiUrl('/api/designations?limit=500'), { headers }).then(r => r.json()).catch(() => ({})),
        fetch(apiUrl('/api/branches?limit=500'), { headers }).then(r => r.json()).catch(() => ({})),
        fetch(apiUrl('/api/employee-settings'), { headers }).then(r => r.json()).catch(() => ({})),
      ]);
      setDepartments(depRes.data || depRes.departments || []);
      setDesignations(desRes.data || desRes.designations || []);
      setBranches(brRes.data || brRes.branches || []);
      const stored = setRes.settings?.configurationMasters;
      if (stored) setExtra({ ...DEFAULT_EXTRA, ...stored });
    } catch { /* keep defaults */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { loadMasters(); }, [loadMasters]);

  // Save extra masters to the settings API
  const saveExtra = async (key: string, rows: any[]) => {
    setSaving(true);
    try {
      // Read current settings, merge, PUT back
      const getRes = await fetch(apiUrl('/api/employee-settings'), { headers: getAuthHeaders() });
      const getJson = await getRes.json().catch(() => ({}));
      const current = getJson.settings || {};
      const merged = { ...current, configurationMasters: { ...(current.configurationMasters || {}), [key]: rows } };
      const res = await fetch(apiUrl('/api/employee-settings'), {
        method: 'PUT', headers: getAuthHeaders(),
        body: JSON.stringify({ settings: merged }),
      });
      if (!res.ok) { const d = await res.json().catch(() => ({})); toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      toast(`${key} saved`);
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setSaving(false); }
  };

  // Map each master to display rows
  const rowsFor = (key: MasterKey): any[] => {
    if (key === 'Departments') return departments.map((d: any) => [d.name || d.title || '—', d.code || '—', d.head?.name || d.departmentHead || '—', d._count?.employees ?? d.employeeCount ?? '—']);
    if (key === 'Designations') return designations.map((d: any) => [d.title || d.name || '—', d.grade || '—', d.department?.name || d.departmentName || '—', d._count?.employees ?? d.employeeCount ?? '—']);
    if (key === 'Branches') return branches.map((b: any) => [b.name || '—', b.code || '—', b.state || '—', b._count?.employees ?? b.employeeCount ?? '—']);
    const k = key === 'Grades' ? 'grades' : key === 'Employment Types' ? 'employmentTypes' : key === 'Custom Fields' ? 'customFields' : 'exitReasons';
    return (extra[k] || []).map((r: any) => [r.name, r.code, r.extra, r.count]);
  };

  const counts = MASTER_TABS.reduce((acc, k) => { acc[k] = rowsFor(k).length; return acc; }, {} as Record<string, number>);

  const filteredRows = (() => {
    const rows = rowsFor(m);
    if (!search.trim()) return rows;
    const q = search.toLowerCase();
    return rows.filter(r => r.some(c => String(c || '').toLowerCase().includes(q)));
  })();

  const addRow = async (name: string, code: string, extraVal: string) => {
    if (!name || !code) { toast('Name and Code are required', 'red'); return; }
    const key = m === 'Grades' ? 'grades' : m === 'Employment Types' ? 'employmentTypes' : m === 'Custom Fields' ? 'customFields' : 'exitReasons';
    const newRow = { name, code, extra: extraVal || '—', count: 0 };
    const rows = [...(extra[key] || []), newRow];
    setExtra(prev => ({ ...prev, [key]: rows }));
    await saveExtra(key, rows);
    setForm(false);
  };

  const deleteExtraRow = async (idx: number) => {
    const key = m === 'Grades' ? 'grades' : m === 'Employment Types' ? 'employmentTypes' : m === 'Custom Fields' ? 'customFields' : 'exitReasons';
    const rows = (extra[key] || []).filter((_: any, i: number) => i !== idx);
    setExtra(prev => ({ ...prev, [key]: rows }));
    await saveExtra(key, rows);
  };

  const isApiMaster = m === 'Departments' || m === 'Designations' || m === 'Branches';

  return (
    <div className="content-in">
      <PageHeader icon="sliders" title="Employee Configuration" sub="Manage master data used across employee records" />
      <div className="cfg">
        <Card pad={false}>
          <div className="cfg-nav">
            {MASTER_TABS.map(k => (
              <a key={k} className={m === k ? 'on' : ''} onClick={() => { setM(k); setForm(false); setSearch(''); }}>
                {k}<span>{loading ? '…' : counts[k] || 0}</span>
              </a>
            ))}
          </div>
        </Card>
        <div className="stack">
          <Card title={m} pad={false}
            actions={<>
              <SearchBox w={200} placeholder={`Search ${m.toLowerCase()}…`} value={search} onChange={(e: any) => setSearch(e.target.value)} />
              <Btn variant="primary" icon="plus" onClick={() => setForm(f => !f)}>
                Add {m.replace(/s$/, '').replace('ie', 'y')}
              </Btn>
            </>}>
            {loading ? (
              <div className="center muted" style={{ padding: 40, textAlign: 'center' }}>
                <div style={{ width: 36, height: 36, border: '3px solid #eef2f0', borderTopColor: '#16a34a', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
                Loading {m.toLowerCase()}…
              </div>
            ) : filteredRows.length === 0 ? (
              <div className="empty-st">
                <Icon name="sliders" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>No {m.toLowerCase()} found.</div>
                <div className="muted xs">Click "Add" to create the first one.</div>
              </div>
            ) : (
              <Table cols={[
                ...HEADS[m].map((h, i) => ({ k: i, h, r: i === 0 ? (r: any) => <b>{r[i]}</b> : undefined })),
                { k: 's', h: 'Status', r: () => <Status s="Active" /> },
                { k: 'x', h: '', align: 'right' as const, r: (r: any) => (
                  <div className="row g6 jr">
                    <Icon name="edit" size={14} style={{ cursor: 'pointer' }} onClick={() => toast('Edit — use the master module', 'blue')} />
                    <Icon name="trash" size={14} style={{ cursor: 'pointer', color: '#ef4444' }} onClick={() => {
                      if (isApiMaster) { toast('Delete via the Company module', 'blue'); return; }
                      const idx = filteredRows.indexOf(r);
                      deleteExtraRow(idx);
                    }} />
                  </div>
                )},
              ]} rows={filteredRows} />
            )}
          </Card>

          {form && <Card title={`New ${m.replace(/s$/, '')}`} actions={<Btn small variant="ghost" icon="x" onClick={() => setForm(false)} />}>
            {m === 'Custom Fields' ? <CustomFieldsForm onAdd={addRow} /> :
             m === 'Exit Reasons' ? <ExitReasonForm onAdd={addRow} /> :
             m === 'Grades' ? <SimpleForm labels={['Grade', 'Band', 'CTC Range']} onAdd={addRow} /> :
             m === 'Employment Types' ? <SimpleForm labels={['Type', 'Code', 'Benefits Eligible']} onAdd={addRow} /> :
             <MasterForm master={m} managers={managers} onSaved={() => { setForm(false); loadMasters(); }} />}
          </Card>}
        </div>
      </div>
    </div>
  );
}

// Form for Departments / Designations / Branches (real APIs)
function MasterForm({ master, managers, onSaved }: any) {
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [third, setThird] = useState('');
  const [desc, setDesc] = useState('');
  const [status, setStatus] = useState('Active');

  const isDept = master === 'Departments';
  const isDesg = master === 'Designations';
  const isBr = master === 'Branches';
  const thirdLabel = isDept ? 'Department Head' : isDesg ? 'Grade' : 'State';

  const apiPath = isDept ? '/api/departments' : isDesg ? '/api/designations' : '/api/branches';

  const save = async () => {
    if (!name || !code) { toast('Name and Code are required', 'red'); return; }
    setSaving(true);
    try {
      const payload: any = isDept
        ? { name, code, head: third || undefined, description: desc }
        : isDesg
          ? { title: name, grade: third || undefined, description: desc }
          : { name, code, state: third || undefined, description: desc };
      const res = await fetch(apiUrl(apiPath), {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      toast(`${master.slice(0, -1)} created`);
      setName(''); setCode(''); setThird(''); setDesc('');
      onSaved();
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setSaving(false); }
  };

  return (<>
    <Grid cols={3}>
      <Field label="Name" req><Input value={name} onChange={(e: any) => setName(e.target.value)} /></Field>
      <Field label="Code" req><Input value={code} onChange={(e: any) => setCode(e.target.value.toUpperCase())} /></Field>
      <Field label={thirdLabel}><Input value={third} onChange={(e: any) => setThird(e.target.value)} /></Field>
      {isDept && <Field label="Parent Department"><Select options={['None (top level)']} placeholder="None (top level)" /></Field>}
      {isBr && <Field label="Address" span={2}><Input /></Field>}
      <Field label="Status"><Radio options={['Active', 'Inactive']} def={status} onChange={setStatus} /></Field>
      <Field label="Description" span={3}><Textarea rows={2} value={desc} onChange={(e: any) => setDesc(e.target.value)} /></Field>
    </Grid>
    <div className="ffoot">
      <span className="muted xs">Creates a real {master.slice(0, -1).toLowerCase()} via the API</span>
      <div className="row g8">
        <Btn onClick={() => onSaved()}>Cancel</Btn>
        <Btn variant="primary" icon="check" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</Btn>
      </div>
    </div>
  </>);
}

// Form for simple settings-backed masters (Grades / Employment Types)
function SimpleForm({ labels, onAdd }: any) {
  const [a, setA] = useState(''); const [b, setB] = useState(''); const [c, setC] = useState('');
  return (<>
    <Grid cols={3}>
      <Field label={labels[0]} req><Input value={a} onChange={(e: any) => setA(e.target.value)} /></Field>
      <Field label={labels[1]} req><Input value={b} onChange={(e: any) => setB(e.target.value)} /></Field>
      <Field label={labels[2]}><Input value={c} onChange={(e: any) => setC(e.target.value)} /></Field>
    </Grid>
    <div className="ffoot">
      <span className="muted xs">Stored in employee configuration settings</span>
      <div className="row g8"><Btn variant="primary" icon="check" onClick={() => { onAdd(a, b, c); setA(''); setB(''); setC(''); }}>Save</Btn></div>
    </div>
  </>);
}

// Form for Custom Fields
function CustomFieldsForm({ onAdd }: any) {
  const [label, setLabel] = useState(''); const [type, setType] = useState('Text'); const [section, setSection] = useState('Personal'); const [options, setOptions] = useState('');
  return (<>
    <Grid cols={3}>
      <Field label="Field Label" req><Input value={label} onChange={(e: any) => setLabel(e.target.value)} /></Field>
      <Field label="Field Type" req><Select options={['Text', 'Number', 'Date', 'Dropdown', 'Multi-select', 'Yes/No', 'File']} defaultValue={type} onChange={(e: any) => setType(e.target.value)} /></Field>
      <Field label="Section" req><Select options={['Personal', 'Contact', 'Job', 'Compensation', 'Bank']} defaultValue={section} onChange={(e: any) => setSection(e.target.value)} /></Field>
      <Field label="Options" span={2} hint="Comma-separated, for dropdowns"><Input value={options} onChange={(e: any) => setOptions(e.target.value)} /></Field>
      <Field label="Mandatory"><Radio options={['No', 'Yes']} /></Field>
    </Grid>
    <div className="ffoot">
      <span className="muted xs">Custom fields appear on employee profiles</span>
      <div className="row g8"><Btn variant="primary" icon="check" onClick={() => { onAdd(label, type, section); setLabel(''); }}>Save</Btn></div>
    </div>
  </>);
}

// Form for Exit Reasons
function ExitReasonForm({ onAdd }: any) {
  const [reason, setReason] = useState(''); const [cat, setCat] = useState('Voluntary');
  return (<>
    <Grid cols={3}>
      <Field label="Reason" req><Input value={reason} onChange={(e: any) => setReason(e.target.value)} /></Field>
      <Field label="Category" req><Select options={['Voluntary', 'Involuntary']} defaultValue={cat} onChange={(e: any) => setCat(e.target.value)} /></Field>
    </Grid>
    <div className="ffoot">
      <span className="muted xs">Used in resignation and termination workflows</span>
      <div className="row g8"><Btn variant="primary" icon="check" onClick={() => { onAdd(reason, cat, '—'); setReason(''); }}>Save</Btn></div>
    </div>
  </>);
}
