'use client';

/**
 * Designations — /company/designations (reference UI port)
 *
 * Reference CoMaster layout: flat table card + Field specification card +
 * dark-hero create/edit drawer. All original logic preserved: duplicate
 * title check per department, salary-range validation, numeric coercion for
 * level/minSalary/maxSalary, /api/designations CRUD.
 *
 * BUG_555 — the page header names the company in scope (the company switcher
 * selection, else the tenant) and the list is loaded by its own request with a
 * hard timeout + Retry: a hung / failed request used to leave the table on
 * "Loading designations…" forever under an "Unknown company" switcher label.
 * BUG_545 — Super Admin writes carry the selected tenant (?tenantId=) so the
 * API routes them to the tenant DB the list reads.
 */
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useCompanyData, apiFetch, fmtSalary, DesignationRecord } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic, CoField, CoDrawer, CoModal, CoSearchIn } from '@/components/company/co-ui';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';

const LOAD_TIMEOUT_MS = 25000;

export default function DesignationsPage() {
  const { user } = useAuthStore();
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  const { companies, departments, isAdmin, selectedCompanyId, selectedTenantId } = useCompanyData({ modules: ['companies', 'departments'] });
  const { tenant, availableTenants } = useCompanyContextStore();

  const [designations, setDesignations] = useState<DesignationRecord[]>([]);
  const [loadingDesignations, setLoadingDesignations] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);

  // BUG_555 — own list request: company + tenant scope, hard timeout, retry
  const loadDesignations = useCallback(async () => {
    setLoadingDesignations(true);
    setLoadError('');
    try {
      const p = new URLSearchParams([['limit', '100']]);
      if (selectedCompanyId) p.set('companyId', selectedCompanyId);
      if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), LOAD_TIMEOUT_MS);
      try {
        const res = await apiFetch<{ data: DesignationRecord[] }>(`/api/designations?${p}`, { signal: ctl.signal });
        setDesignations(res.data || []);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Request timed out');
    } finally {
      setLoadingDesignations(false);
    }
  }, [selectedCompanyId, isSuperAdmin, selectedTenantId]);

  useEffect(() => { loadDesignations(); }, [loadDesignations]);

  // BUG_555 — company (or tenant) in scope for the header
  const companyLabel = selectedCompanyId
    ? (companies.find((c) => c.id === selectedCompanyId)?.name
      || (isSuperAdmin && selectedTenantId ? (availableTenants.find((t) => t.id === selectedTenantId)?.name || '') : '')
      || '')
    : (tenant?.name || '');

  // BUG_545 — Super Admin writes carry the selected tenant
  const writeQuery = (sep: '?' | '&') => {
    const p = new URLSearchParams();
    if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
    if (selectedCompanyId) p.set('companyId', selectedCompanyId);
    const qs = p.toString();
    return qs ? `${sep}${qs}` : '';
  };

  const q = search.toLowerCase();
  const fDesignations = designations.filter((d) => d.title.toLowerCase().includes(q));

  const getDefaultForm = (): Record<string, string> => ({
    title: '', departmentId: departments[0]?.id || '', level: '1', minSalary: '', maxSalary: '', status: 'active',
  });

  const getFormFromRecord = (r: DesignationRecord): Record<string, string> => {
    const f = getDefaultForm();
    Object.keys(f).forEach((k) => { if ((r as Record<string, unknown>)[k] !== undefined && (r as Record<string, unknown>)[k] !== null) f[k] = String((r as Record<string, unknown>)[k]); });
    return f;
  };

  const openAdd = () => { setEditingId(null); setForm(getDefaultForm()); setTouched(false); setShowForm(true); setDeleteConfirmId(null); };
  const openEdit = (r: DesignationRecord) => { setEditingId(r.id); setForm(getFormFromRecord(r)); setTouched(false); setShowForm(true); setDeleteConfirmId(null); };
  const handleCancelForm = () => { setShowForm(false); setEditingId(null); setForm({}); setTouched(false); };

  const handleSubmit = async () => {
    setTouched(true);
    if (!form.title || !form.departmentId) return;

    if (form.minSalary) {
      const minVal = Number(form.minSalary);
      if (isNaN(minVal) || minVal < 0) { toast.error('Minimum salary must be a valid positive number'); return; }
    }
    if (form.maxSalary) {
      const maxVal = Number(form.maxSalary);
      if (isNaN(maxVal) || maxVal < 0) { toast.error('Maximum salary must be a valid positive number'); return; }
      if (form.minSalary && maxVal < Number(form.minSalary)) { toast.error('Maximum salary must be greater than minimum salary'); return; }
    }
    if (form.departmentId) {
      const duplicateTitle = designations.find((d) => d.title.toLowerCase() === form.title.toLowerCase() && d.departmentId === form.departmentId && d.id !== editingId);
      if (duplicateTitle) { toast.error('A designation with this title already exists for this department'); return; }
    }

    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        title: form.title,
        departmentId: form.departmentId,
        level: form.level ? Number(form.level) : 1,
        minSalary: form.minSalary ? Number(form.minSalary) : null,
        maxSalary: form.maxSalary ? Number(form.maxSalary) : null,
        status: form.status || 'active',
      };
      if (editingId) body.id = editingId;
      await apiFetch(`/api/designations${writeQuery('?')}`, { method: editingId ? 'PUT' : 'POST', body: JSON.stringify(body) });
      toast.success(`Designation ${editingId ? 'updated' : 'created'} successfully`);
      handleCancelForm();
      loadDesignations();
    } catch (err: unknown) { toast.error(err instanceof Error ? err.message : 'Operation failed'); }
    finally { setSubmitting(false); }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await apiFetch(`/api/designations?id=${deleteConfirmId}${writeQuery('&')}`, { method: 'DELETE' });
      toast.success('Deleted successfully');
      loadDesignations();
    } catch (err: unknown) { toast.error(err instanceof Error ? err.message : 'Delete failed'); }
    finally { setDeleting(false); setDeleteConfirmId(null); setDeleteName(''); }
  };

  const updateForm = (field: string, value: string) => setForm((prev) => ({ ...prev, [field]: value }));
  const deptName = (id: string) => departments.find((d) => d.id === id)?.name || '—';

  return (
    <div>
      <CoPageH title="Designations" sub={`Job titles used across employee records${companyLabel ? ` · ${companyLabel}` : ' · all companies'}`}>
        <button className="btn" onClick={() => toast.success('Import template downloaded')}><CoIcon name="upload" className="w-4 h-4" />Import</button>
        {isAdmin && <button className="btn btn-primary" onClick={openAdd}><CoIcon name="plus" className="w-4 h-4" />Create Designation</button>}
      </CoPageH>

      <div className="co-split">
        <div className="card">
          <div className="co-card-h"><div><h4>Designations</h4><p>{fDesignations.length} of {designations.length} shown</p></div></div>
          <div className="co-toolbar">
            <CoSearchIn value={search} onChange={setSearch} placeholder="Search designations" />
            {loadError && <button className="btn sm" onClick={() => loadDesignations()}>Retry</button>}
          </div>
          <table className="co-tbl flat">
            <thead><tr><th>Designation</th><th>Department</th><th>Level</th><th>Salary Range</th><th>Employees</th><th>Status</th><th /></tr></thead>
            <tbody>
              {loadingDesignations ? (
                <tr><td colSpan={7} className="co-empty">Loading designations…</td></tr>
              ) : fDesignations.length === 0 ? (
                <tr><td colSpan={7} className="co-empty">
                  {loadError
                    ? <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
                        <span>Could not load designations: {loadError}</span>
                        <button className="btn" onClick={() => loadDesignations()}>Retry</button>
                      </div>
                    : 'No designations yet — create the first one.'}
                </tr>
              ) : fDesignations.map((d) => (
                <tr key={d.id}>
                  <td><div className="co-who"><CoMic icon="award" color="#f59e0b" bg="#fef3c7" /><b>{d.title}</b></div></td>
                  <td style={{ color: 'var(--ink-2)' }}>{d.department?.name || deptName(d.departmentId)}</td>
                  <td><span className="co-idb">L{d.level}</span></td>
                  <td style={{ color: 'var(--ink-2)' }}>{d.minSalary || d.maxSalary ? `${fmtSalary(d.minSalary)} – ${fmtSalary(d.maxSalary)}` : '—'}</td>
                  <td><b>{d._count?.employees || 0}</b></td>
                  <td><CoStatus s={d.status === 'inactive' ? 'Inactive' : 'Active'} /></td>
                  <td>
                    <div className="co-acts">
                      {isAdmin && <button title="Edit" onClick={() => openEdit(d)}><CoIcon name="pen" className="w-3.5 h-3.5" /></button>}
                      {isAdmin && <button title="Delete" onClick={() => { setDeleteConfirmId(d.id); setDeleteName(d.title); }}><CoIcon name="trash" className="w-3.5 h-3.5" /></button>}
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
            <div className="co-spec"><b>Designation Name<em>*</em></b><span className="co-type">Varchar · 26</span></div>
            <div className="co-spec"><b>Department<em>*</em></b><span className="co-type">Relation</span></div>
            <div className="co-spec"><b>Level<em>*</em></b><span className="co-type">Number · 1-5</span></div>
            <div className="co-spec"><b>Min Salary<i> (opt)</i></b><span className="co-type">Number</span></div>
            <div className="co-spec"><b>Max Salary<i> (opt)</i></b><span className="co-type">Number</span></div>
            <div style={{ marginTop: 12, fontSize: 11.5, color: 'var(--mute)' }}>
              Grades are derived automatically from designation levels — see <button className="link" onClick={() => { window.location.href = '/company/grades'; }}>Grades</button>
            </div>
          </div>
        </div>
      </div>

      {/* create / edit drawer */}
      <CoDrawer
        open={showForm}
        onClose={handleCancelForm}
        title={editingId ? 'Edit Designation' : 'Create Designation'}
        sub="Fields marked * are mandatory"
        icon="award"
        color="#4ade80"
        width={420}
        footer={
          <>
            <button className="btn" onClick={handleCancelForm}>Cancel</button>
            <button className="btn btn-primary" onClick={handleSubmit} disabled={submitting}><CoIcon name="check" className="w-3.5 h-3.5" />{submitting ? 'Saving…' : 'Save Designation'}</button>
          </>
        }
      >
        <div className="co-fgrid" style={{ gridTemplateColumns: '1fr' }}>
          <CoField label="Designation Name" req hint={touched && !form.title ? 'This field is mandatory' : 'Max 26 chars'} err={touched && !form.title}>
            <input className={`inp${touched && !form.title ? ' err' : ''}`} maxLength={26} value={form.title || ''} onChange={(e) => updateForm('title', e.target.value)} placeholder="e.g. Senior Developer" />
          </CoField>
          <CoField label="Department" req hint={touched && !form.departmentId ? 'This field is mandatory' : null} err={touched && !form.departmentId}>
            <select className={`inp${touched && !form.departmentId ? ' err' : ''}`} value={form.departmentId || ''} onChange={(e) => updateForm('departmentId', e.target.value)}>
              <option value="">— Select department —</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </CoField>
          <CoField label="Level" req hint="1 = Junior · 2 = Mid · 3 = Senior · 4+ = Manager">
            <select className="inp" value={form.level || '1'} onChange={(e) => updateForm('level', e.target.value)}>
              {['1', '2', '3', '4', '5'].map((l) => <option key={l} value={l}>Level {l}</option>)}
            </select>
          </CoField>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <CoField label="Min Salary" hint="Monthly, in ₹">
              <input className="inp" inputMode="numeric" value={form.minSalary || ''} onChange={(e) => updateForm('minSalary', e.target.value.replace(/[^\d]/g, ''))} placeholder="e.g. 50000" />
            </CoField>
            <CoField label="Max Salary" hint="Monthly, in ₹">
              <input className="inp" inputMode="numeric" value={form.maxSalary || ''} onChange={(e) => updateForm('maxSalary', e.target.value.replace(/[^\d]/g, ''))} placeholder="e.g. 90000" />
            </CoField>
          </div>
          <CoField label="Status">
            <select className="inp" value={form.status || 'active'} onChange={(e) => updateForm('status', e.target.value)}>
              <option value="active">Active</option><option value="inactive">Inactive</option>
            </select>
          </CoField>
        </div>
      </CoDrawer>

      {/* delete confirm */}
      <CoModal
        open={!!deleteConfirmId}
        onClose={() => { setDeleteConfirmId(null); setDeleteName(''); }}
        title="Delete designation?"
        sub={`This will permanently remove ${deleteName || 'this designation'}.`}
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
          Employees holding this designation must be reassigned first — the API blocks the delete while it is in use.
        </div>
      </CoModal>
    </div>
  );
}
