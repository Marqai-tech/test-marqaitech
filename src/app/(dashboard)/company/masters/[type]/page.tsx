'use client';

/**
 * Generic Company master page — /company/masters/[type] (reference UI port)
 *
 * Reference CoMaster screen: co-split with the flat table card (co-idb mono
 * ID badges, who-cells, status pills, co-acts row buttons) on the left and
 * the Field specification card (co-spec rows + Next ID badge) on the right;
 * create/edit through the dark dr-hero drawer with mandatory validation and
 * auto-generated IDs. Fully wired to /api/employee-masters (GET/POST/PUT/
 * DELETE) with delete confirmation.
 */
import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { apiFetch, useCompanyData, MasterItemRecord } from '@/components/company/useCompanyData';
import { MASTER_BY_KEY, typeLabel, type MasterFieldSpec } from '@/components/company/masters-config';
import { CoIcon } from '@/components/company/co-icons';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { useAuthStore } from '@/store/authStore';
import { CoPageH, CoStatus, CoMic, CoField, CoDrawer, CoModal, CoSearchIn } from '@/components/company/co-ui';

export default function GenericMasterPage() {
  const params = useParams<{ type: string }>();
  const router = useRouter();
  const config = MASTER_BY_KEY[String(params?.type || '')];

  const { user } = useAuthStore();
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user?.role || '');
  const { selectedCompanyId, selectedTenantId } = useCompanyContextStore();
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  const { departments, fetchDepartments } = useCompanyData({ modules: ['departments'] });
  const { designations, fetchDesignations } = useCompanyData({ modules: ['designations'] });

  const [items, setItems] = useState<MasterItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [v, setV] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState('');
  const [deleting, setDeleting] = useState(false);
  // BUG_546 — Next ID comes from the API (highest existing suffix + 1 in the
  // Company Settings format); the old `items.length + 1` collided whenever the
  // list was filtered and "saved" rows silently duplicated / lost their ID.
  const [nextCode, setNextCode] = useState('');
  // BUG_546/547 — the Employee Type drop-down of the Sub Type drawer was
  // empty (dropOptions never handled `employee_type`), so the mandatory parent
  // could not be picked and nothing was ever saved.
  const [typeOptions, setTypeOptions] = useState<string[]>([]);
  const [currencyOptions, setCurrencyOptions] = useState<string[]>([]);
  const [loadError, setLoadError] = useState('');
  // HRMS_BUG_288 / HRMS_BUG_289 — duplicate rows hidden by the API (kept in the table for history)
  const [duplicatesHidden, setDuplicatesHidden] = useState(0);
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!config) return;
    setLoading(true);
    setLoadError('');
    try {
      const p = new URLSearchParams([['type', config.apiType]]);
      // BUG_552 — the Employee Types page also lists legacy 'Probation' rows so
      // an admin can see / deactivate them; the API hides them from dropdowns.
      if (config.apiType === 'employment_type') p.set('includeStatusTypes', '1');
      if (selectedCompanyId) p.set('companyId', selectedCompanyId);
      // BUG_545 — Super Admin carries the selected tenant on every call so the
      // request routes to that tenant's database (same rows the Tenant Admin sees).
      if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
      // Guard against a hung request leaving the table on "Loading…" forever.
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 25000);
      try {
        const res = await apiFetch<{ items: MasterItemRecord[]; nextCode?: string | null; duplicatesHidden?: number }>(`/api/employee-masters?${p}`, { signal: ctl.signal });
        setItems(res.items || []);
        setDuplicatesHidden(Number(res.duplicatesHidden) || 0);
        if (res.nextCode) setNextCode(res.nextCode);
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : `Failed to load ${config.title.toLowerCase()}`);
      toast.error(`Failed to load ${config.title.toLowerCase()}`);
    } finally {
      setLoading(false);
    }
  }, [config, selectedCompanyId, isSuperAdmin, selectedTenantId]);

  useEffect(() => {
    if (config) load();
  }, [config, load]);

  useEffect(() => {
    if (!config) return;
    if (config.fields.some((x) => x.dropFrom === 'department')) fetchDepartments();
    if (config.fields.some((x) => x.dropFrom === 'designation')) fetchDesignations();
    // BUG_546/547 — Employee Type + Currency drop-downs come from the masters.
    const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
    const h = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const tq = isSuperAdmin && selectedTenantId ? `&tenantId=${encodeURIComponent(selectedTenantId)}` : '';
    if (config.fields.some((x) => x.dropFrom === 'employee_type')) {
      fetch(`/api/employee-masters?type=employment_type&activeOnly=1${tq}`, { headers: h })
        .then((r) => r.json())
        .then((d) => setTypeOptions(((d.items || []) as Array<{ name: string }>).filter((x) => !!x.name).map((x) => String(x.name))))
        .catch(() => {});
    }
    if (config.fields.some((x) => x.dropFrom === 'currency')) {
      fetch(`/api/employee-masters?type=currency&activeOnly=1${tq}`, { headers: h })
        .then((r) => r.json())
        .then((d) => setCurrencyOptions(((d.items || []) as Array<{ name: string }>).filter((x) => !!x.name).map((x) => String(x.name))))
        .catch(() => {});
    }
  }, [config, fetchDepartments, fetchDesignations, isSuperAdmin, selectedTenantId]);

  if (!config) {
    return (
      <div className="card co-empty">
        <CoIcon name="alert" className="w-6 h-6" />
        <p style={{ fontWeight: 600, color: 'var(--ink)', margin: '8px 0 2px' }}>Unknown master</p>
        <p>The master &ldquo;{String(params?.type || '')}&rdquo; does not exist.</p>
        <button onClick={() => router.push('/company/masters')} className="btn btn-green" style={{ marginTop: 12 }}>All masters</button>
      </div>
    );
  }

  // BUG_546 — server-issued Next ID (fallback to the old length+1 only until the first load resolves)
  const nextId = nextCode || `${config.prefix}-${String(items.length + 1).padStart(3, '0')}`;
  const ql = q.toLowerCase();
  const fItems = items.filter((it) => [it.name, it.code, it.extra, it.section].filter(Boolean).join(' ').toLowerCase().includes(ql));

  const dropOptions = (field: MasterFieldSpec): string[] => {
    if (field.dropFrom === 'department') return departments.map((d) => d.name);
    if (field.dropFrom === 'designation') return designations.map((d) => d.title);
    if (field.dropFrom === 'level') return ['L1', 'L2', 'L3', 'L4', 'L5'];
    if (field.dropFrom === 'employee_type') return typeOptions;
    if (field.dropFrom === 'currency') return currencyOptions;
    return [];
  };

  const openAdd = () => {
    setEditingId(null);
    const init: Record<string, string> = {};
    for (const field of config.fields) init[field.label] = '';
    setV(init);
    setTouched(false);
    setOpen(true);
  };

  const openEdit = (it: MasterItemRecord) => {
    setEditingId(it.id);
    const init: Record<string, string> = {};
    for (const field of config.fields) init[field.label] = String((it as unknown as Record<string, unknown>)[field.store] ?? '');
    setV(init);
    setTouched(false);
    setOpen(true);
  };

  const missing = config.fields.filter((x) => x.mandatory && x.type !== 'auto' && !v[x.label]);

  // BUG_545 — Super Admin writes must carry the selected tenant (query param)
  // so getDb() routes POST/PUT/DELETE to the same tenant DB the list reads.
  const writeUrl = (base: string, extra: Record<string, string> = {}) => {
    const p = new URLSearchParams(extra);
    if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
    const qs = p.toString();
    return qs ? `${base}?${qs}` : base;
  };

  const submit = async () => {
    setTouched(true);
    if (missing.length) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {};
      for (const field of config.fields) {
        const raw = (v[field.label] || '').trim();
        if (field.type === 'auto' && !editingId) payload[field.store] = nextId;
        else if (raw !== '') payload[field.store] = raw;
        else payload[field.store] = field.store === 'name' ? undefined : null;
      }
      payload.type = config.apiType;
      if (selectedCompanyId) payload.companyId = selectedCompanyId;
      // BUG_547 — parent Employee Type also sent as employeeType (API stores the type name in `extra`)
      const parentField = config.fields.find((f) => f.dropFrom === 'employee_type');
      if (parentField && v[parentField.label]) payload.employeeType = v[parentField.label];
      if (editingId) {
        await apiFetch(writeUrl('/api/employee-masters'), { method: 'PUT', body: JSON.stringify({ id: editingId, ...payload }) });
        toast.success(`${config.one} updated`);
      } else {
        const res = await apiFetch<{ code?: string }>(writeUrl('/api/employee-masters'), { method: 'POST', body: JSON.stringify(payload) });
        toast.success(`${config.one} created · ${res.code || nextId}`);
      }
      setOpen(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    setDeleting(true);
    try {
      await apiFetch(writeUrl('/api/employee-masters', { id: deleteId }), { method: 'DELETE' });
      toast.success(`${config.one} removed`);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
      setDeleteId(null);
      setDeleteName('');
    }
  };

  // HRMS_BUG_287 — Activate / Deactivate from the list (status only; the legacy
  // "Probation" row can be deactivated like any other row — it is no longer
  // offered as an employment type once inactive).
  const toggleStatus = async (it: MasterItemRecord) => {
    const next = it.status === 'inactive' ? 'active' : 'inactive';
    setStatusBusyId(it.id);
    try {
      await apiFetch(writeUrl('/api/employee-masters'), { method: 'PUT', body: JSON.stringify({ id: it.id, status: next }) });
      toast.success(`${it.name} ${next === 'active' ? 'activated' : 'deactivated'}`);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setStatusBusyId(null);
    }
  };

  return (
    <div>
      <CoPageH title={config.title} sub={config.description}>
        <button className="btn" onClick={() => toast.success('Import template downloaded')}><CoIcon name="upload" className="w-4 h-4" />Import</button>
        {isAdmin && <button className="btn btn-primary" onClick={openAdd}><CoIcon name="plus" className="w-4 h-4" />Create {config.one}</button>}
      </CoPageH>

      <div className="co-split">
        <div className="card">
          <div className="co-card-h"><div><h4>{config.title}</h4><p>{fItems.length} of {items.length} shown{duplicatesHidden > 0 ? ` · ${duplicatesHidden} duplicate row${duplicatesHidden === 1 ? '' : 's'} hidden` : ''}</p></div></div>
          <div className="co-toolbar">
            <CoSearchIn value={q} onChange={setQ} placeholder={`Search ${config.title.toLowerCase()}`} />
          </div>
          <table className="co-tbl flat">
            <thead><tr>{config.columns.map((c) => <th key={c.label}>{c.label}</th>)}<th>Status</th><th>Used</th><th /></tr></thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={config.columns.length + 3} className="co-empty">Loading…</td></tr>
              ) : fItems.length === 0 ? (
                <tr><td colSpan={config.columns.length + 3} className="co-empty">
                  {/* BUG_546 — a failed / hung load no longer leaves an endless loader */}
                  {loadError ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
                      <span>Could not load {config.title.toLowerCase()}: {loadError}</span>
                      <button className="btn" onClick={() => load()}>Retry</button>
                    </div>
                  ) : `No records yet — create the first ${config.one.toLowerCase()}.`}
                </td></tr>
              ) : fItems.map((it) => (
                <tr key={it.id}>
                  {config.columns.map((c, ci) => {
                    const val = String((it as unknown as Record<string, unknown>)[c.store] ?? '—');
                    return (
                      <td key={c.label}>
                        {c.mono
                          ? <span className="co-idb">{val}</span>
                          : ci === 0 && !config.columns[0].mono
                            ? <div className="co-who"><CoMic icon={config.icon} color={config.color} bg={config.bg} /><b>{val}</b></div>
                            : <span style={{ color: 'var(--ink-2)' }}>{val}</span>}
                      </td>
                    );
                  })}
                  <td>
                    {/* BUG_552 — a legacy 'Probation' employment type is flagged as a STATUS; HRMS_BUG_287 — its real
                        Active/Inactive status is shown (with a "Status" hint) instead of the literal word "Status" */}
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <CoStatus s={it.status === 'inactive' ? 'Inactive' : 'Active'} />
                      {!!(it as unknown as Record<string, unknown>).isStatus && (
                        <span className="co-idb" title="Probation is an employee status, not an employment type — hidden from Add Employee">Status</span>
                      )}
                    </span>
                  </td>
                  <td style={{ fontSize: 12.5 }}>{typeof it.count === 'number' ? it.count : '—'}</td>
                  <td>
                    <div className="co-acts">
                      {isAdmin && (
                        <button
                          title={it.status === 'inactive' ? 'Activate' : 'Deactivate'}
                          disabled={statusBusyId === it.id}
                          onClick={() => toggleStatus(it)}
                          style={{ opacity: statusBusyId === it.id ? 0.5 : 1 }}
                        >
                          <CoIcon name={it.status === 'inactive' ? 'check' : 'x'} className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {isAdmin && <button title="Edit" onClick={() => openEdit(it)}><CoIcon name="pen" className="w-3.5 h-3.5" /></button>}
                      {isAdmin && <button title="Delete" onClick={() => { setDeleteId(it.id); setDeleteName(it.name); }}><CoIcon name="trash" className="w-3.5 h-3.5" /></button>}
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
            {config.fields.map((field) => (
              <div key={field.label} className="co-spec">
                <b>{field.label}{field.mandatory ? <em>*</em> : <i> (opt)</i>}</b>
                <span className="co-type">{typeLabel(field.type)} · {field.len || '—'}</span>
              </div>
            ))}
            <div style={{ marginTop: 12, fontSize: 11.5, color: 'var(--mute)' }}>
              Next ID <span className="co-idb">{nextId}</span> · format set in <button className="link" onClick={() => router.push('/company/settings')}>Company Settings</button>
            </div>
          </div>
        </div>
      </div>

      {/* create / edit drawer */}
      <CoDrawer
        open={open}
        onClose={() => setOpen(false)}
        title={editingId ? `Edit ${config.one}` : `Create ${config.one}`}
        sub="Fields marked * are mandatory"
        icon={config.icon}
        color="#4ade80"
        width={420}
        footer={
          <>
            <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={submit} disabled={saving}><CoIcon name="check" className="w-3.5 h-3.5" />{saving ? 'Saving…' : `Save ${config.one}`}</button>
          </>
        }
      >
        <div className="co-fgrid" style={{ gridTemplateColumns: '1fr' }}>
          {config.fields.map((field) => {
            const err = touched && field.mandatory && field.type !== 'auto' && !v[field.label];
            if (field.type === 'auto') {
              return (
                <CoField key={field.label} label={field.label} req hint="Auto-generated">
                  <input className="inp mono co-ro" readOnly value={editingId ? v[field.label] : nextId} />
                </CoField>
              );
            }
            if (field.type === 'drop') {
              return (
                <CoField key={field.label} label={field.label} req={!!field.mandatory} hint={err ? 'This field is mandatory' : null} err={err}>
                  <select className={`inp${err ? ' err' : ''}`} value={v[field.label] || ''} onChange={(e) => setV((o) => ({ ...o, [field.label]: e.target.value }))}>
                    <option value="">— Select —</option>
                    {dropOptions(field).map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </CoField>
              );
            }
            return (
              <CoField key={field.label} label={field.label} req={!!field.mandatory} hint={err ? 'This field is mandatory' : `Max ${field.len || '—'} ${field.type === 'num' ? 'digits' : 'chars'}`} err={err}>
                <input
                  className={`inp${err ? ' err' : ''}`}
                  maxLength={field.len || undefined}
                  inputMode={field.type === 'num' ? 'numeric' : undefined}
                  value={v[field.label] || ''}
                  onChange={(e) => setV((o) => ({ ...o, [field.label]: field.type === 'num' ? e.target.value.replace(/[^\d.]/g, '') : field.label === 'IFSC Code' ? e.target.value.toUpperCase() : e.target.value }))}
                />
              </CoField>
            );
          })}
        </div>
      </CoDrawer>

      {/* delete confirm */}
      <CoModal
        open={!!deleteId}
        onClose={() => { setDeleteId(null); setDeleteName(''); }}
        title={`Delete ${config.one.toLowerCase()}?`}
        sub={`This will permanently remove ${deleteName || 'this record'}.`}
        width={430}
        footer={
          <>
            <button className="btn" onClick={() => { setDeleteId(null); setDeleteName(''); }}>Cancel</button>
            <button className="btn btn-danger" onClick={handleDelete} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete'}</button>
          </>
        }
      >
        <div style={{ fontSize: 13, color: 'var(--ink-2)', display: 'flex', gap: 8, alignItems: 'center' }}>
          <CoIcon name="alert" className="w-4 h-4" style={{ color: '#dc2626' }} />
          Records used by employees cannot be deleted — the API will block it.
        </div>
      </CoModal>
    </div>
  );
}
