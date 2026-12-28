'use client';

/**
 * Departments — /company/departments (reference UI port)
 *
 * Reference CoMaster layout: flat table card + Field specification card +
 * dark-hero create/edit drawer. All original logic preserved: duplicate
 * name/code checks per company, inactive-company guard, Department Head
 * picker (NEW-8, employees of the selected company via /api/employees) and
 * /api/departments CRUD.
 */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useCompanyData, apiFetch, DepartmentRecord } from '@/components/company/useCompanyData';
import { onlyAlphanumeric } from '@/lib/validators';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic, CoField, CoDrawer, CoModal, CoSearchIn } from '@/components/company/co-ui';

export default function DepartmentsPage() {
  const { companies, departments, loading, isAdmin, fetchDepartments, selectedCompanyId, selectedTenantId, isSuperAdmin } = useCompanyData();
  // BUG_545 — Super Admin writes carry the selected tenant so the API routes
  // POST/PUT/DELETE to the tenant database the list reads.
  const writeQuery = (sep: '?' | '&') => {
    const p = new URLSearchParams();
    if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
    if (selectedCompanyId) p.set('companyId', selectedCompanyId);
    const qs = p.toString();
    return qs ? `${sep}${qs}` : '';
  };

  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);
  // NEW-8: Department Head picker — employees of the selected company (headId stores an Employee id)
  const [headOptions, setHeadOptions] = useState<Array<{ id: string; name: string; email: string }>>([]);

  const q = search.toLowerCase();
  const fDepartments = departments.filter((d) => d.name.toLowerCase().includes(q) || (d.code || '').toLowerCase().includes(q));

  const getDefaultForm = (): Record<string, string> => ({
    name: '', code: '', companyId: companies.find((c) => c.status === 'active' || c.status === undefined)?.id || companies[0]?.id || '', status: 'active', headId: '',
  });

  const getFormFromRecord = (r: DepartmentRecord): Record<string, string> => {
    const f = getDefaultForm();
    Object.keys(f).forEach((k) => { if ((r as Record<string, unknown>)[k] !== undefined && (r as Record<string, unknown>)[k] !== null) f[k] = String((r as Record<string, unknown>)[k]); });
    return f;
  };

  const openAdd = () => { setEditingId(null); setForm(getDefaultForm()); setTouched(false); setShowForm(true); setDeleteConfirmId(null); };
  const openEdit = (r: DepartmentRecord) => { setEditingId(r.id); setForm(getFormFromRecord(r)); setTouched(false); setShowForm(true); setDeleteConfirmId(null); };
  const handleCancelForm = () => { setShowForm(false); setEditingId(null); setForm({}); setTouched(false); };

  const handleSubmit = async () => {
    setTouched(true);
    if (!form.name || !form.companyId) return;

    if (form.companyId) {
      const selectedCompany = companies.find((c) => c.id === form.companyId);
      if (selectedCompany && selectedCompany.status === 'inactive') {
        toast.error(`Cannot add a department to inactive company "${selectedCompany.name}". Please re-activate the company first.`);
        return;
      }
      const duplicateName = departments.find((d) => d.name.toLowerCase() === form.name.toLowerCase() && d.companyId === form.companyId && d.id !== editingId);
      if (duplicateName) { toast.error('A department with this name already exists for this company'); return; }
      if (form.code) {
        const duplicateCode = departments.find((d) => (d.code || '').toLowerCase() === form.code.toLowerCase() && d.companyId === form.companyId && d.id !== editingId);
        if (duplicateCode) { toast.error('A department with this code already exists for this company'); return; }
      }
    }

    setSubmitting(true);
    try {
      const body: Record<string, unknown> = { ...form };
      if (editingId) body.id = editingId;
      await apiFetch(`/api/departments${writeQuery('?')}`, { method: editingId ? 'PUT' : 'POST', body: JSON.stringify(body) });
      toast.success(`Department ${editingId ? 'updated' : 'created'} successfully`);
      handleCancelForm();
      fetchDepartments();
    } catch (err: unknown) { toast.error(err instanceof Error ? err.message : 'Operation failed'); }
    finally { setSubmitting(false); }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await apiFetch(`/api/departments?id=${deleteConfirmId}${writeQuery('&')}`, { method: 'DELETE' });
      toast.success('Deleted successfully');
      fetchDepartments();
    } catch (err: unknown) { toast.error(err instanceof Error ? err.message : 'Delete failed'); }
    finally { setDeleting(false); setDeleteConfirmId(null); setDeleteName(''); }
  };

  const updateForm = (field: string, value: string) => setForm((prev) => ({ ...prev, [field]: value }));

  // NEW-8: load employees of the selected company for the Department Head picker
  useEffect(() => {
    if (!showForm || !form.companyId) { setHeadOptions([]); return; }
    let cancelled = false;
    apiFetch(`/api/employees?companyId=${form.companyId}&limit=500`)
      .then((json: { data?: Array<Record<string, string>>; employees?: Array<Record<string, string>> }) => {
        if (cancelled) return;
        const rows = json?.data || json?.employees || [];
        setHeadOptions(rows.map((e) => ({
          id: e.id,
          name: [e.firstName, e.lastName].filter(Boolean).join(' ') || e.email || e.employeeId || e.id,
          email: e.email || '',
        })).filter((e) => !!e.id));
      })
      .catch(() => { if (!cancelled) setHeadOptions([]); });
    return () => { cancelled = true; };
  }, [showForm, form.companyId]);

  return (
    <div>
      <CoPageH title="Departments" sub="Functional departments within the organisation">
        <button className="btn" onClick={() => toast.success('Import template downloaded')}><CoIcon name="upload" className="w-4 h-4" />Import</button>
        {isAdmin && <button className="btn btn-primary" onClick={openAdd}><CoIcon name="plus" className="w-4 h-4" />Create Department</button>}
      </CoPageH>

      {companies.length === 0 && (
        <div className="co-note">
          <span className="ic"><CoIcon name="info" className="w-4 h-4" /></span>
          <div><b>No companies inducted yet.</b> Create a company first — the Company dropdown needs at least one company.</div>
        </div>
      )}

      <div className="co-split">
        <div className="card">
          <div className="co-card-h"><div><h4>Departments</h4><p>{fDepartments.length} of {departments.length} shown</p></div></div>
          <div className="co-toolbar">
            <CoSearchIn value={search} onChange={setSearch} placeholder="Search departments" />
          </div>
          <table className="co-tbl flat">
            <thead><tr><th>Department</th><th>Code</th><th>Company</th><th>Head</th><th>Employees</th><th>Designations</th><th>Status</th><th /></tr></thead>
            <tbody>
              {loading.departments ? (
                <tr><td colSpan={8} className="co-empty">Loading departments…</td></tr>
              ) : fDepartments.length === 0 ? (
                <tr><td colSpan={8} className="co-empty">No departments yet — create the first one.</td></tr>
              ) : fDepartments.map((d) => (
                <tr key={d.id}>
                  <td><div className="co-who"><CoMic icon="layers" color="#16a34a" bg="#dcfce7" /><b>{d.name}</b></div></td>
                  <td>{d.code ? <span className="co-idb">{d.code}</span> : <span style={{ color: 'var(--mute)' }}>—</span>}</td>
                  <td style={{ color: 'var(--ink-2)' }}>{d.company?.name || '—'}</td>
                  <td style={{ color: 'var(--ink-2)' }}>{(d as unknown as { head?: { name?: string } })?.head?.name || '—'}</td>
                  <td><b>{d._count?.employees || 0}</b></td>
                  <td><b>{d._count?.designations || 0}</b></td>
                  <td><CoStatus s={d.status === 'inactive' ? 'Inactive' : 'Active'} /></td>
                  <td>
                    <div className="co-acts">
                      {isAdmin && <button title="Edit" onClick={() => openEdit(d)}><CoIcon name="pen" className="w-3.5 h-3.5" /></button>}
                      {isAdmin && <button title="Delete" onClick={() => { setDeleteConfirmId(d.id); setDeleteName(d.name); }}><CoIcon name="trash" className="w-3.5 h-3.5" /></button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="co-card-h"><div><h4>Field specification</h4><p>From Company Module Masters</p></div></div>
          <div className="co-card-b">
            <div className="co-spec"><b>Department Name<em>*</em></b><span className="co-type">Varchar · 26</span></div>
            <div className="co-spec"><b>Department Code<i> (opt)</i></b><span className="co-type">Varchar · 5</span></div>
            <div className="co-spec"><b>Company<em>*</em></b><span className="co-type">Relation</span></div>
            <div className="co-spec"><b>Department Head<i> (opt)</i></b><span className="co-type">Relation · Employee</span></div>
            <div className="co-spec"><b>Status<i> (opt)</i></b><span className="co-type">Active / Inactive</span></div>
            <div style={{ marginTop: 12, fontSize: 11.5, color: 'var(--mute)' }}>
              Sub departments nest under these — manage them in <button className="link" onClick={() => { window.location.href = '/company/masters/subdept'; }}>Sub Departments</button>
            </div>
          </div>
        </div>
      </div>

      {/* create / edit drawer */}
      <CoDrawer
        open={showForm}
        onClose={handleCancelForm}
        title={editingId ? 'Edit Department' : 'Create Department'}
        sub="Fields marked * are mandatory"
        icon="layers"
        color="#4ade80"
        width={420}
        footer={
          <>
            <button className="btn" onClick={handleCancelForm}>Cancel</button>
            <button className="btn btn-primary" onClick={handleSubmit} disabled={submitting}><CoIcon name="check" className="w-3.5 h-3.5" />{submitting ? 'Saving…' : 'Save Department'}</button>
          </>
        }
      >
        <div className="co-fgrid" style={{ gridTemplateColumns: '1fr' }}>
          <CoField label="Name" req hint={touched && !form.name ? 'This field is mandatory' : 'Max 26 chars'} err={touched && !form.name}>
            <input className={`inp${touched && !form.name ? ' err' : ''}`} maxLength={26} value={form.name || ''} onChange={(e) => updateForm('name', e.target.value)} placeholder="Department name" />
          </CoField>
          <CoField label="Code" hint="e.g. ENG">
            <input className="inp" maxLength={5} value={form.code || ''} onChange={(e) => updateForm('code', onlyAlphanumeric(e.target.value))} placeholder="e.g. ENG" />
          </CoField>
          <CoField label="Company" req hint={touched && !form.companyId ? 'This field is mandatory' : null} err={touched && !form.companyId}>
            <select className={`inp${touched && !form.companyId ? ' err' : ''}`} value={form.companyId || ''} onChange={(e) => updateForm('companyId', e.target.value)}>
              <option value="">— Select company —</option>
              {companies.filter((c) => c.status === 'active' || c.status === undefined).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              {companies.some((c) => c.status === 'inactive') && (
                <optgroup label="— Inactive (re-activate to use) —">
                  {companies.filter((c) => c.status === 'inactive').map((c) => <option key={c.id} value={c.id} disabled>{c.name} (Inactive)</option>)}
                </optgroup>
              )}
            </select>
          </CoField>
          <CoField label="Status">
            <select className="inp" value={form.status || 'active'} onChange={(e) => updateForm('status', e.target.value)}>
              <option value="active">Active</option><option value="inactive">Inactive</option>
            </select>
          </CoField>
          <CoField label="Department Head" hint="The head is the Department Manager — they raise requisitions and approve as department_head.">
            <select className="inp" value={form.headId || ''} onChange={(e) => updateForm('headId', e.target.value)}>
              <option value="">No head assigned</option>
              {headOptions.map((h) => <option key={h.id} value={h.id}>{h.name}{h.email ? ` · ${h.email}` : ''}</option>)}
            </select>
          </CoField>
        </div>
      </CoDrawer>

      {/* delete confirm */}
      <CoModal
        open={!!deleteConfirmId}
        onClose={() => { setDeleteConfirmId(null); setDeleteName(''); }}
        title="Delete department?"
        sub={`This will permanently remove ${deleteName || 'this department'}.`}
        width={430}
        footer={
          <>
            <button className="btn" onClick={() => { setDeleteConfirmId(null); setDeleteName(''); }}>Cancel</button>
            <button className="btn btn-danger" onClick={handleDelete} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete'}</button>
          </>
        }
      >
        <div style={{ fontSize: 13, color: 'var(--ink-2)', display: 'flex', gap: 8, alignItems: 'center' }}>
          <CoIcon name="alert" className="w-4 h-4" style={{ color: '#dc2626' }} />
          Employees and designations linked to it must be moved first.
        </div>
      </CoModal>
    </div>
  );
}
