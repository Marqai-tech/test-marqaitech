'use client';

/**
 * Generic Company master page — /company/masters/[type]
 *
 * One component renders all nine Company Module masters (cost centers, sub
 * departments, employee types & sub types, contractors, roles, banks,
 * countries, currencies) from the config in masters-config.ts, fully wired to
 * /api/employee-masters (GET/POST/PUT/DELETE). Layout mirrors the reference:
 * table card on the left, field-specification card on the right, create/edit
 * drawer with mandatory-field validation and auto-generated IDs.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { apiFetch, useCompanyData, MasterItemRecord } from '@/components/company/useCompanyData';
import { MASTER_BY_KEY, typeLabel, type MasterFieldSpec } from '@/components/company/masters-config';
import { CoIcon } from '@/components/company/co-icons';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { useAuthStore } from '@/store/authStore';

const inputClass = 'w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400 bg-white';

function FieldWrap({ label, req, hint, children }: { label: string; req?: boolean; hint?: string | null; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-medium text-thb-text-secondary mb-1">{label}{req && <span className="text-red-500 font-bold"> *</span>}</label>
      {children}
      {hint && <p className={`text-[11px] mt-1 ${hint === 'This field is mandatory' ? 'text-red-500' : 'text-thb-text-muted'}`}>{hint}</p>}
    </div>
  );
}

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

  // Load the master's rows (seeds defaults on first read)
  const load = useCallback(async () => {
    if (!config) return;
    setLoading(true);
    try {
      const p = new URLSearchParams([['type', config.apiType]]);
      if (selectedCompanyId) p.set('companyId', selectedCompanyId);
      if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
      const res = await apiFetch<{ items: MasterItemRecord[] }>(`/api/employee-masters?${p}`);
      setItems(res.items || []);
    } catch {
      toast.error(`Failed to load ${config.title.toLowerCase()}`);
    } finally {
      setLoading(false);
    }
  }, [config, selectedCompanyId, isSuperAdmin, selectedTenantId]);

  useEffect(() => {
    if (config) load();
  }, [config, load]);

  // Departments + designations feed the drop-down masters
  useEffect(() => {
    if (!config) return;
    if (config.fields.some((x) => x.dropFrom === 'department')) fetchDepartments();
    if (config.fields.some((x) => x.dropFrom === 'designation')) fetchDesignations();
  }, [config, fetchDepartments, fetchDesignations]);

  if (!config) {
    return (
      <div className="thb-card p-10 text-center">
        <p className="font-semibold text-thb-text-primary">Unknown master</p>
        <p className="text-sm text-thb-text-muted mt-1">The master &quot;{String(params?.type || '')}&quot; does not exist.</p>
        <button onClick={() => router.push('/company/masters')} className="mt-4 px-4 py-2 rounded-lg bg-teal-500 text-white text-sm font-medium hover:bg-teal-600">All masters</button>
      </div>
    );
  }

  const nextId = `${config.prefix}-${String(items.length + 1).padStart(3, '0')}`;
  const ql = q.toLowerCase();
  const fItems = items.filter((it) => [it.name, it.code, it.extra].filter(Boolean).join(' ').toLowerCase().includes(ql));

  const dropOptions = (field: MasterFieldSpec): string[] => {
    if (field.dropFrom === 'department') return departments.map((d) => d.name);
    if (field.dropFrom === 'designation') return designations.map((d) => d.title);
    if (field.dropFrom === 'level') return ['L1', 'L2', 'L3', 'L4', 'L5'];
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

  const submit = async () => {
    setTouched(true);
    if (missing.length) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {};
      for (const field of config.fields) {
        const raw = (v[field.label] || '').trim();
        if (field.type === 'auto' && !editingId) payload[field.store] = nextId;
        else if (raw !== '') payload[field.store] = field.store === 'extra' && field.type === 'num' ? raw : raw;
        else payload[field.store] = field.store === 'name' ? undefined : null;
      }
      payload.type = config.apiType;
      if (selectedCompanyId) payload.companyId = selectedCompanyId;
      if (editingId) {
        await apiFetch('/api/employee-masters', { method: 'PUT', body: JSON.stringify({ id: editingId, ...payload }) });
        toast.success(`${config.one} updated`);
      } else {
        await apiFetch('/api/employee-masters', { method: 'POST', body: JSON.stringify(payload) });
        toast.success(`${config.one} created · ${nextId}`);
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
      await apiFetch(`/api/employee-masters?id=${deleteId}`, { method: 'DELETE' });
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

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shadow-md" style={{ background: config.bg, color: config.color }}>
            <CoIcon name={config.icon} className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">{config.title}</h1>
            <p className="text-sm text-thb-text-secondary">{config.description}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => toast.success('Import template downloaded')} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50">
            <CoIcon name="upload" className="w-4 h-4" /> Import
          </button>
          {isAdmin && (
            <button onClick={openAdd} className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-500 text-white rounded-lg hover:bg-teal-600 font-medium text-sm shadow-sm shadow-teal-500/25">
              <CoIcon name="plus" className="w-4 h-4" /> Create {config.one}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        {/* Table */}
        <div className="lg:col-span-2 thb-card overflow-hidden">
          <div className="px-4 py-3 border-b border-thb-border bg-slate-50/50 flex items-center gap-2">
            <CoIcon name={config.icon} className="w-4 h-4 text-teal-500" />
            <h3 className="text-sm font-semibold text-thb-text-primary">{config.title}</h3>
            <span className="text-xs text-thb-text-muted">({fItems.length} of {items.length} shown)</span>
          </div>
          <div className="p-3 border-b border-thb-border">
            <div className="relative">
              <CoIcon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-thb-text-muted" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${config.title.toLowerCase()}`} className="w-full pl-10 pr-4 py-2 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400" />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  {config.columns.map((c) => (
                    <th key={c.label} className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider border-b border-thb-border bg-slate-50/50">{c.label}</th>
                  ))}
                  <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider border-b border-thb-border bg-slate-50/50">Status</th>
                  <th className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider border-b border-thb-border bg-slate-50/50">Used</th>
                  <th className="px-4 py-3 border-b border-thb-border bg-slate-50/50"></th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={config.columns.length + 3} className="px-4 py-8 text-center text-sm text-thb-text-muted">Loading…</td></tr>
                ) : fItems.length === 0 ? (
                  <tr><td colSpan={config.columns.length + 3} className="px-4 py-8 text-center text-sm text-thb-text-muted">No records yet — create the first {config.one.toLowerCase()}.</td></tr>
                ) : fItems.map((it) => (
                  <tr key={it.id} className="hover:bg-slate-50/60">
                    {config.columns.map((c) => (
                      <td key={c.label} className="px-4 py-3 text-sm text-thb-text-secondary border-b border-thb-border/50">
                        {c.mono
                          ? <span className="inline-block text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-md">{String((it as unknown as Record<string, unknown>)[c.store] ?? '—')}</span>
                          : <span className="flex items-center gap-2 font-medium text-thb-text-primary"><span className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: config.bg, color: config.color }}><CoIcon name={config.icon} className="w-3.5 h-3.5" /></span>{String((it as unknown as Record<string, unknown>)[c.store] ?? '—')}</span>}
                      </td>
                    ))}
                    <td className="px-4 py-3 border-b border-thb-border/50"><span className={it.status === 'inactive' ? 'thb-badge bg-slate-100 text-slate-600' : 'thb-badge thb-badge-success'}>{it.status === 'inactive' ? 'Inactive' : 'Active'}</span></td>
                    <td className="px-4 py-3 border-b border-thb-border/50 text-sm">{typeof it.count === 'number' ? it.count : '—'}</td>
                    <td className="px-4 py-3 border-b border-thb-border/50">
                      <div className="flex items-center justify-end gap-1">
                        {isAdmin && (
                          <>
                            <button onClick={() => openEdit(it)} title="Edit" className="p-1.5 rounded-lg text-thb-text-muted hover:text-teal-500 hover:bg-teal-50"><CoIcon name="pen" className="w-3.5 h-3.5" /></button>
                            <button onClick={() => { setDeleteId(it.id); setDeleteName(it.name); }} title="Delete" className="p-1.5 rounded-lg text-thb-text-muted hover:text-red-500 hover:bg-red-50"><CoIcon name="trash" className="w-3.5 h-3.5" /></button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Inline delete confirm */}
          {deleteId && (
            <div className="px-4 py-3 bg-red-50 border-t border-red-100 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm text-red-600"><CoIcon name="alert" className="w-4 h-4" />Delete <b>{deleteName}</b>?</div>
              <div className="flex gap-2">
                <button onClick={() => { setDeleteId(null); setDeleteName(''); }} className="px-3 py-1.5 text-xs font-medium rounded-lg border border-thb-border bg-white hover:bg-slate-50">Cancel</button>
                <button onClick={handleDelete} disabled={deleting} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-red-500 text-white hover:bg-red-600 disabled:opacity-50">{deleting ? 'Deleting…' : 'Delete'}</button>
              </div>
            </div>
          )}
        </div>

        {/* Field specification */}
        <div className="thb-card p-5">
          <h3 className="text-sm font-semibold text-thb-text-primary">Field specification</h3>
          <p className="text-xs text-thb-text-muted mt-0.5 mb-3">From Company Module Masters</p>
          <div className="divide-y divide-thb-border/60">
            {config.fields.map((field) => (
              <div key={field.label} className="flex items-center justify-between gap-2 py-2.5">
                <span className="text-[13px] font-medium text-thb-text-primary">
                  {field.label}{field.mandatory ? <em className="text-red-500 not-italic ml-1">*</em> : <span className="text-thb-text-muted font-normal"> (opt)</span>}
                </span>
                <span className="text-[10.5px] font-semibold text-thb-text-muted bg-slate-100 px-2 py-0.5 rounded-md whitespace-nowrap">{typeLabel(field.type)} · {field.len || '—'}</span>
              </div>
            ))}
          </div>
          <div className="mt-4 pt-3 border-t border-dashed border-thb-border text-xs text-thb-text-muted">
            Next ID <span className="inline-block text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-100 px-2 py-0.5 rounded-md ml-1">{nextId}</span>
            {' '}· format set in <button onClick={() => router.push('/company/settings')} className="text-teal-600 hover:underline font-medium">Company Settings</button>
          </div>
        </div>
      </div>

      {/* Create / Edit drawer */}
      {open && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setOpen(false)} />
          <aside className="absolute top-0 right-0 bottom-0 w-full sm:w-[420px] bg-white shadow-2xl flex flex-col" style={{ animation: 'slideIn .2s ease' }}>
            <div className="p-5 border-b border-thb-border flex items-center justify-between bg-gradient-to-r from-teal-500 to-emerald-500 text-white">
              <div className="flex items-center gap-3">
                <span className="w-11 h-11 rounded-xl bg-white/10 flex items-center justify-center"><CoIcon name={config.icon} className="w-5 h-5" /></span>
                <div>
                  <h3 className="font-bold">{editingId ? `Edit ${config.one}` : `Create ${config.one}`}</h3>
                  <p className="text-xs text-white/80">Fields marked * are mandatory</p>
                </div>
              </div>
              <button onClick={() => setOpen(false)} className="p-2 rounded-lg hover:bg-white/10"><CoIcon name="x" className="w-4 h-4" /></button>
            </div>
            <div className="flex-1 overflow-auto p-5 space-y-4">
              {config.fields.map((field) => {
                const err = touched && field.mandatory && field.type !== 'auto' && !v[field.label];
                if (field.type === 'auto') {
                  return (
                    <FieldWrap key={field.label} label={field.label} req hint="Auto-generated">
                      <input className={`${inputClass} mono bg-slate-50 text-thb-text-muted`} readOnly value={editingId ? v[field.label] : nextId} />
                    </FieldWrap>
                  );
                }
                if (field.type === 'drop') {
                  return (
                    <FieldWrap key={field.label} label={field.label} req={field.mandatory} hint={err ? 'This field is mandatory' : null}>
                      <select value={v[field.label] || ''} onChange={(e) => setV((o) => ({ ...o, [field.label]: e.target.value }))} className={`${inputClass} ${err ? 'border-red-300' : ''}`}>
                        <option value="">— Select —</option>
                        {dropOptions(field).map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </FieldWrap>
                  );
                }
                return (
                  <FieldWrap key={field.label} label={field.label} req={field.mandatory} hint={err ? 'This field is mandatory' : `Max ${field.len || '—'} ${field.type === 'num' ? 'digits' : 'chars'}`}>
                    <input
                      className={`${inputClass} ${err ? 'border-red-300' : ''}`}
                      maxLength={field.len || undefined}
                      inputMode={field.type === 'num' ? 'numeric' : undefined}
                      value={v[field.label] || ''}
                      onChange={(e) => setV((o) => ({ ...o, [field.label]: field.type === 'num' ? e.target.value.replace(/[^\d.]/g, '') : e.target.value }))}
                    />
                  </FieldWrap>
                );
              })}
            </div>
            <div className="p-4 border-t border-thb-border flex justify-end gap-3 bg-slate-50/60">
              <button onClick={() => setOpen(false)} className="px-4 py-2.5 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-white">Cancel</button>
              <button onClick={submit} disabled={saving} className="px-5 py-2.5 rounded-lg bg-teal-500 text-white text-sm font-medium hover:bg-teal-600 disabled:opacity-50 inline-flex items-center gap-2">
                <CoIcon name="check" className="w-4 h-4" />{saving ? 'Saving…' : `Save ${config.one}`}
              </button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
