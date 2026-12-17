'use client';
import { useState, useEffect, useCallback } from 'react';
import {
  Icon, Badge, Status, Btn, PageHeader, Card, Field, Input, Select, Textarea,
  Grid, Radio, Table, SearchBox, toast, getAuthHeaders, apiUrl,
  useEmployeeOptions, useCompanyInfo,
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

const STATES = ['Andhra Pradesh', 'Karnataka', 'Kerala', 'Maharashtra', 'Tamil Nadu', 'Telangana', 'Delhi', 'Gujarat', 'West Bengal', 'Uttar Pradesh', 'Rajasthan', 'Madhya Pradesh', 'Punjab', 'Haryana', 'Odisha', 'Bihar'];
const COST_CENTRES = ['CC-100 Corporate', 'CC-200 Engineering', 'CC-300 Operations', 'CC-400 Quality', 'CC-500 People & HR'];
const GRADE_LEVELS = ['L1', 'L2', 'L3', 'L4', 'L5'];
const FIELD_TYPES = ['Text', 'Number', 'Date', 'Dropdown', 'Multi-select', 'Yes/No', 'File'];
const CF_SECTIONS = ['Personal', 'Contact', 'Job', 'Compensation', 'Bank'];

// Master keys for the DB-backed /api/employee-masters types
const EXTRA_API: Partial<Record<MasterKey, string>> = {
  Grades: 'grades', 'Employment Types': 'employmentTypes', 'Custom Fields': 'customFields', 'Exit Reasons': 'exitReasons',
};

// Normalized row: every master maps to the same shape so the table,
// search and edit/delete flows work uniformly.
interface Row {
  id: string; name: string; code: string; extra: string;
  count: number | string; status: string; raw?: any;
}

function Spinner({ label }: any) {
  return (
    <div className="center muted" style={{ padding: 40, textAlign: 'center' }}>
      <div style={{ width: 36, height: 36, border: '3px solid #eef2f0', borderTopColor: '#16a34a', borderRadius: '50%', animation: 'spin 1s linear infinite', margin: '0 auto 12px' }} />
      {label}
    </div>
  );
}

export default function EmployeeConfigurationPage() {
  const [m, setM] = useState<MasterKey>('Departments');
  const [form, setForm] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  // Live master data from the real APIs
  const [rows, setRows] = useState<Partial<Record<MasterKey, Row[]>>>({});
  const [extraTypes, setExtraTypes] = useState<Record<string, any[]>>({});

  const { managers, employees } = useEmployeeOptions();
  const { companyId } = useCompanyInfo();

  const loadMasters = useCallback(async () => {
    setLoading(true);
    const headers = getAuthHeaders();
    const j = (r: Response) => r.json().catch(() => ({}));
    try {
      const [depRes, desRes, brRes, gRes, etRes, cfRes, erRes] = await Promise.all([
        fetch(apiUrl('/api/departments?limit=500'), { headers }).then(j),
        fetch(apiUrl('/api/designations?limit=500&includeCounts=1&noDedupe=1'), { headers }).then(j),
        fetch(apiUrl('/api/branches?limit=500'), { headers }).then(j),
        fetch(apiUrl('/api/employee-masters?type=grades'), { headers }).then(j),
        fetch(apiUrl('/api/employee-masters?type=employmentTypes'), { headers }).then(j),
        fetch(apiUrl('/api/employee-masters?type=customFields'), { headers }).then(j),
        fetch(apiUrl('/api/employee-masters?type=exitReasons'), { headers }).then(j),
      ]);
      const deps: any[] = depRes.data || depRes.departments || [];
      const desgs: any[] = desRes.data || desRes.designations || [];
      const brs: any[] = brRes.data || brRes.branches || [];

      setRows({
        Departments: deps.map((d: any): Row => ({
          id: d.id, name: d.name || '—', code: d.code || '—',
          extra: d.head?.name || '—', count: d._count?.employees ?? d.employeeCount ?? '—',
          status: d.status || 'active', raw: d,
        })),
        Designations: desgs.map((d: any): Row => ({
          id: d.id, name: d.title || '—', code: d.grade || (d.level ? `L${d.level}` : '—'),
          extra: d.department?.name || d.departmentName || '—', count: d._count?.employees ?? d.employeeCount ?? '—',
          status: d.status || 'active', raw: d,
        })),
        Branches: brs.map((b: any): Row => ({
          id: b.id, name: b.name || '—', code: b.code || '—',
          extra: b.state || '—', count: b._count?.employees ?? b.employeeCount ?? '—',
          status: b.status || 'active', raw: b,
        })),
        Grades: (gRes.items || []).map((r: any): Row => ({ id: r.id, name: r.name, code: r.code || '—', extra: r.extra || '—', count: r.count ?? 0, status: r.status, raw: r })),
        'Employment Types': (etRes.items || []).map((r: any): Row => ({ id: r.id, name: r.name, code: r.code || '—', extra: r.extra || '—', count: r.count ?? 0, status: r.status, raw: r })),
        'Custom Fields': (cfRes.items || []).map((r: any): Row => ({ id: r.id, name: r.name, code: r.code || '—', extra: r.extra || '—', count: r.count ?? 0, status: r.status, raw: r })),
        'Exit Reasons': (erRes.items || []).map((r: any): Row => ({ id: r.id, name: r.name, code: r.code || '—', extra: r.extra || '—', count: r.count ?? 0, status: r.status, raw: r })),
      });
    } catch { /* keep empty */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { loadMasters(); }, [loadMasters]);

  const counts = MASTER_TABS.reduce((acc, k) => { acc[k] = rows[k]?.length ?? 0; return acc; }, {} as Record<string, number>);

  const filteredRows = (() => {
    const list = rows[m] || [];
    if (!search.trim()) return list;
    const q = search.toLowerCase();
    return list.filter(r => [r.name, r.code, r.extra].some(c => String(c || '').toLowerCase().includes(q)));
  })();

  const openNew = () => { setEditing(null); setForm(true); };
  const openEdit = (r: Row) => { setEditing(r); setForm(true); };
  const closeForm = () => { setForm(false); setEditing(null); };

  const askDelete = async (r: Row) => {
    if (!window.confirm(`Delete "${r.name}"? This cannot be undone.`)) return;
    try {
      let res: Response;
      if (m === 'Departments') res = await fetch(apiUrl(`/api/departments?id=${r.id}`), { method: 'DELETE', headers: getAuthHeaders() });
      else if (m === 'Designations') res = await fetch(apiUrl(`/api/designations?id=${r.id}`), { method: 'DELETE', headers: getAuthHeaders() });
      else if (m === 'Branches') res = await fetch(apiUrl(`/api/branches?id=${r.id}`), { method: 'DELETE', headers: getAuthHeaders() });
      else res = await fetch(apiUrl(`/api/employee-masters?id=${r.id}`), { method: 'DELETE', headers: getAuthHeaders() });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${d.error || res.statusText}`, 'red'); return; }
      toast(`${m.replace(/s$/, '')} deleted`);
      loadMasters();
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
  };

  const addLabel = m.replace(/s$/, '').replace('ie', 'y');

  return (
    <div className="content-in">
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      <PageHeader icon="sliders" title="Employee Configuration" sub="Manage master data used across employee records" />
      <div className="cfg">
        <Card pad={false}>
          <div className="cfg-nav">
            {MASTER_TABS.map(k => (
              <a key={k} className={m === k ? 'on' : ''} onClick={() => { setM(k); closeForm(); setSearch(''); }}>
                {k}<span>{loading ? '…' : counts[k] || 0}</span>
              </a>
            ))}
          </div>
        </Card>
        <div className="stack">
          <Card title={m} pad={false}
            actions={<>
              <SearchBox w={200} placeholder={`Search ${m.toLowerCase()}…`} value={search} onChange={(e: any) => setSearch(e.target.value)} />
              <Btn variant="primary" icon="plus" onClick={openNew}>Add {addLabel}</Btn>
            </>}>
            {loading ? (
              <Spinner label={`Loading ${m.toLowerCase()}…`} />
            ) : filteredRows.length === 0 ? (
              <div className="empty-st">
                <Icon name="sliders" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>No {m.toLowerCase()} found.</div>
                <div className="muted xs">Click “Add {addLabel}” to create the first one.</div>
              </div>
            ) : (
              <Table cols={[
                ...HEADS[m].slice(0, 3).map((h, i) => ({ k: `c${i}`, h, r: i === 0 ? (r: Row) => <b>{r.name}</b> : i === 1 ? (r: Row) => <span className="mono">{r.code}</span> : (r: Row) => <span>{r.extra}</span> })),
                { k: 'cnt', h: HEADS[m][3], r: (r: Row) => <span className="mono">{String(r.count)}</span> },
                { k: 's', h: 'Status', r: (r: Row) => <Status s={r.status ? r.status.charAt(0).toUpperCase() + r.status.slice(1) : 'Active'} /> },
                { k: 'x', h: '', align: 'right' as const, r: (r: Row) => (
                  <div className="row g6 jr">
                    <Icon name="edit" size={14} style={{ cursor: 'pointer' }} onClick={() => openEdit(r)} />
                    <Icon name="trash" size={14} style={{ cursor: 'pointer', color: '#ef4444' }} onClick={() => askDelete(r)} />
                  </div>
                )},
              ]} rows={filteredRows} />
            )}
          </Card>

          {form && (
            <MasterForm
              key={`${m}-${editing?.id || 'new'}`}
              master={m}
              editing={editing}
              managers={managers}
              employees={employees}
              departments={(rows.Departments || []).map(r => r.raw).filter(Boolean)}
              grades={(rows.Grades || []).map(r => r.name)}
              companyId={companyId}
              onDone={() => { loadMasters(); }}
              onClose={closeForm}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Master form (Add / Edit) ───
function MasterForm({ master, editing, managers, employees, departments, grades, companyId, onDone, onClose }: any) {
  const [saving, setSaving] = useState(false);
  const raw = editing?.raw || {};
  const isEdit = !!editing;

  // shared fields
  const [name, setName] = useState(isEdit ? String(editing.name) : '');
  const [code, setCode] = useState(isEdit ? String(editing.code === '—' ? '' : editing.code) : '');
  const [third, setThird] = useState(isEdit ? String(editing.extra === '—' ? '' : editing.extra) : '');
  const [status, setStatus] = useState(isEdit ? String(editing.status || 'active').toLowerCase() : 'active');
  const [desc, setDesc] = useState(raw.description || '');
  const [costCenter, setCostCenter] = useState(raw.costCenter || '');

  // master-specific
  const [parentDept, setParentDept] = useState('');
  const [address, setAddress] = useState(raw.address || '');
  const [cfOptions, setCfOptions] = useState(raw.options || '');
  const [cfMandatory, setCfMandatory] = useState(raw.mandatory ? 'Yes' : 'No');
  const [cfType, setCfType] = useState(raw.code || 'Text');
  const [cfSection, setCfSection] = useState(raw.section || raw.extra || 'Personal');

  const isDept = master === 'Departments';
  const isDesg = master === 'Designations';
  const isBr = master === 'Branches';
  const isCF = master === 'Custom Fields';
  const isER = master === 'Exit Reasons';
  const isET = master === 'Employment Types';
  const isGrade = master === 'Grades';
  const isExtra = !isDept && !isDesg && !isBr; // DB-backed via /api/employee-masters

  // third field label per master (matches the table heads)
  const thirdLabel = isDept ? 'Department Head' : isDesg ? 'Grade' : isBr ? 'State'
    : isGrade ? 'CTC Range' : isET ? 'Benefits Eligible' : isER ? 'Category' : 'Section';
  const thirdOptions: string[] = isDept ? managers : isDesg ? [...grades, '—'] : isBr ? STATES
    : isET ? ['Yes', 'No'] : isER ? ['Voluntary', 'Involuntary'] : isCF ? CF_SECTIONS : [];

  const apiPath = isDept ? '/api/departments' : isDesg ? '/api/designations' : isBr ? '/api/branches' : '/api/employee-masters';

  const resolveHeadId = (managerName: string) => {
    const emp = (employees || []).find((e: any) => {
      const n = `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim();
      return n && n === managerName;
    });
    return emp?.id || null;
  };
  const resolveDeptId = (deptName: string) => (departments || []).find((d: any) => d?.name === deptName)?.id || null;
  const gradeToLevel = (g: string) => { const mt = /^L(\d+)/i.exec(g || ''); return mt ? Number(mt[1]) : 1; };

  const save = async (keepOpen: boolean) => {
    if (!name) { toast('Name is required', 'red'); return; }
    if (isDesg && !third) { toast('Department is required for a designation', 'red'); return; }
    setSaving(true);
    try {
      // Departments / Branches APIs require companyId — resolve one when the
      // caller is in "All companies (group)" scope with nothing selected.
      let cid = companyId;
      if (!cid && (isDept || isBr)) {
        try {
          const cres = await fetch(apiUrl('/api/companies?limit=1'), { headers: getAuthHeaders() });
          const cjson = await cres.json().catch(() => ({}));
          cid = cjson.companies?.[0]?.id || cjson.data?.[0]?.id || null;
        } catch { /* leave null */ }
      }
      let payload: any;
      if (isDept) {
        payload = {
          ...(isEdit ? { id: editing.id } : {}),
          name, code: code || name.substring(0, 3).toUpperCase(),
          headId: resolveHeadId(third) || undefined,
          parentDepartmentId: resolveDeptId(parentDept) || undefined,
          status,
          ...(cid ? { companyId: cid } : {}),
        };
      } else if (isDesg) {
        payload = {
          ...(isEdit ? { id: editing.id } : {}),
          title: name, departmentId: resolveDeptId(third) || undefined,
          level: gradeToLevel(third), status,
        };
      } else if (isBr) {
        payload = {
          ...(isEdit ? { id: editing.id } : {}),
          name, code: code || name.substring(0, 3).toUpperCase(),
          state: third || undefined, address: address || undefined,
          status, ...(cid ? { companyId: cid } : {}),
        };
      } else if (isCF) {
        payload = {
          ...(isEdit ? { id: editing.id } : { type: 'customFields' }),
          name, code: cfType, section: cfSection, extra: cfSection,
          options: cfOptions || null, mandatory: cfMandatory === 'Yes',
          costCenter: costCenter || null, description: desc || null, status,
        };
      } else {
        // Grades / Employment Types / Exit Reasons
        payload = {
          ...(isEdit ? { id: editing.id } : { type: EXTRA_API[master as MasterKey] }),
          name, code: code || undefined, extra: third || null,
          costCenter: costCenter || null, description: desc || null, status,
        };
      }

      const res = await fetch(apiUrl(apiPath), {
        method: isEdit ? 'PUT' : 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(`Failed: ${data.error || res.statusText}`, 'red'); return; }
      toast(`${master.replace(/s$/, '')} ${isEdit ? 'updated' : 'created'}`);
      onDone();
      if (keepOpen) {
        // reset to blank for the next entry
        setName(''); setCode(''); setThird(''); setDesc(''); setCostCenter(''); setParentDept(''); setAddress(''); setCfOptions(''); setCfMandatory('No');
      } else {
        onClose();
      }
    } catch (e: any) { toast(`Error: ${e.message}`, 'red'); }
    finally { setSaving(false); }
  };

  const title = isEdit ? `Edit ${master.replace(/s$/, '')}` : `New ${master.replace(/s$/, '')}`;

  return (
    <Card title={title} actions={<Btn small variant="ghost" icon="x" onClick={onClose} />}>
      {isCF ? (
        <Grid cols={3}>
          <Field label="Field Label" req><Input value={name} onChange={(e: any) => setName(e.target.value)} /></Field>
          <Field label="Field Type" req><Select options={FIELD_TYPES} value={cfType} onChange={(e: any) => setCfType(e.target.value)} /></Field>
          <Field label="Section" req><Select options={CF_SECTIONS} value={cfSection} onChange={(e: any) => setCfSection(e.target.value)} /></Field>
          <Field label="Options" span={2} hint="Comma-separated, for dropdowns"><Input value={cfOptions} onChange={(e: any) => setCfOptions(e.target.value)} /></Field>
          <Field label="Mandatory"><Radio options={['No', 'Yes']} value={cfMandatory} onChange={setCfMandatory} /></Field>
        </Grid>
      ) : (
        <Grid cols={3}>
          <Field label={isDesg ? 'Title' : isER ? 'Reason' : isET ? 'Type' : isGrade ? 'Grade' : 'Name'} req><Input value={name} onChange={(e: any) => setName(e.target.value)} /></Field>
          <Field label={isGrade ? 'Band' : 'Code'} req={!isER}><Input value={code} onChange={(e: any) => setCode(isGrade ? e.target.value : e.target.value.toUpperCase())} /></Field>
          <Field label={thirdLabel} req={isDesg}>
            {thirdOptions.length > 0
              ? <Select options={thirdOptions} value={third} onChange={(e: any) => setThird(e.target.value)} placeholder={isDept ? 'None' : 'Select'} />
              : <Input value={third} onChange={(e: any) => setThird(e.target.value)} />}
          </Field>
          {isDept && (
            <Field label="Parent Department">
              <Select options={['None (top level)', ...departments.map((d: any) => d?.name).filter(Boolean)]} value={parentDept || 'None (top level)'} onChange={(e: any) => setParentDept(e.target.value)} />
            </Field>
          )}
          {isBr && <Field label="Address" span={2}><Input value={address} onChange={(e: any) => setAddress(e.target.value)} /></Field>}
          {isExtra && (
            <Field label="Cost Center">
              <Select options={COST_CENTRES} value={costCenter} onChange={(e: any) => setCostCenter(e.target.value)} placeholder="None" />
            </Field>
          )}
          <Field label="Status"><Radio options={['Active', 'Inactive']} value={status === 'inactive' ? 'Inactive' : 'Active'} onChange={(v: string) => setStatus(v.toLowerCase())} /></Field>
          {isExtra && <Field label="Description" span={3}><Textarea rows={2} value={desc} onChange={(e: any) => setDesc(e.target.value)} /></Field>}
        </Grid>
      )}
      <div className="ffoot">
        <span className="muted xs">{isEdit ? 'Changes apply immediately' : `Creates a real ${master.replace(/s$/, '').toLowerCase()} via the API`}</span>
        <div className="row g8">
          <Btn onClick={onClose}>Cancel</Btn>
          {!isEdit && <Btn icon="plus" disabled={saving} onClick={() => save(true)}>Save & Add Another</Btn>}
          <Btn variant="primary" icon="check" disabled={saving} onClick={() => save(false)}>{saving ? 'Saving…' : 'Save'}</Btn>
        </div>
      </div>
    </Card>
  );
}
