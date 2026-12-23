'use client';

/**
 * Plants — /company/plants
 *
 * Reference "Plants" master: operating units under a company (max 2 per
 * company unless raised in Company Settings). List view with search + status
 * filter, and a section-rail add/edit form (Details → Address with pin-code
 * auto-fill → Contact → Statutory → Licences & Policies with validity dates),
 * a live preview card and Review & Save step — same vocabulary as the
 * reference CoForm. Fully wired to /api/plants CRUD.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { apiFetch, useCompanyData, fmtDate, getStatusBadge, type PlantRecord, type PlantLicence } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { useAuthStore } from '@/store/authStore';

const inputClass = 'w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400 bg-white';
const labelClass = 'block text-xs font-medium text-thb-text-secondary mb-1';

type FormState = Record<string, string>;

const LICENCE_NAMES = [
  'Employment Exchange Number',
  'Factory Licence Number',
  'WC Policy Number',
  'Group Mediclaim Insurance Code No.',
  'Group Personal Accident Code No.',
  'Contract Labor Registration Number',
  'Interstate Migrant Worker Registration Number',
];

const SECTIONS = [
  { k: 'basic', t: 'Plant Details', icon: 'factory', req: ['name', 'companyId'] },
  { k: 'addr', t: 'Plant Address', icon: 'pin', req: [] },
  { k: 'contact', t: 'Contact', icon: 'phone', req: [] },
  { k: 'stat', t: 'Statutory', icon: 'shield', req: [] },
  { k: 'lic', t: 'Licences & Policies', icon: 'file', req: [] },
  { k: 'review', t: 'Review & Save', icon: 'check', req: [] },
] as const;

const EMPTY_FORM: FormState = {
  name: '', code: '', companyId: '', establishmentDate: '',
  address1: '', address2: '', address3: '', pinCode: '', taluka: '', city: '', district: '', state: '', country: 'India',
  stdCode: '', phone: '', faxNo: '', email: '', contactPerson: '', mobileNumber: '',
  pfDate: '', pfSubCode: '', profTaxRegNo: '', lwfReg: '', tin: '',
  status: 'active',
};

export default function PlantsPage() {
  const router = useRouter();
  const { user } = useAuthStore();
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user?.role || '');
  const { selectedCompanyId, selectedTenantId } = useCompanyContextStore();
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  const { companies, plants, loading, fetchPlants } = useCompanyData({ modules: ['companies', 'plants'] });

  const [q, setQ] = useState('');
  const [statusF, setStatusF] = useState('All');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({ ...EMPTY_FORM });
  const [licences, setLicences] = useState<PlantLicence[]>([]);
  const [cur, setCur] = useState<string>('basic');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [settingsPlants, setSettingsPlants] = useState(2);
  const [pinLooking, setPinLooking] = useState(false);

  // Plant limit from Company Settings
  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch<{ settings: { plantsPerCompany?: number } }>('/api/company-settings');
        if (res.settings?.plantsPerCompany) setSettingsPlants(Number(res.settings.plantsPerCompany) || 2);
      } catch { /* default 2 */ }
    })();
  }, []);

  // Default company on add
  useEffect(() => {
    if (showForm && !editingId && !form.companyId) {
      const active = companies.find((c) => c.status === 'active' || c.status === undefined) || companies[0];
      if (active) setForm((o) => ({ ...o, companyId: active.id }));
    }
  }, [showForm, editingId, form.companyId, companies]);

  const load = fetchPlants;

  const ql = q.toLowerCase();
  const filtered = plants.filter((p) =>
    (statusF === 'All' || p.status === statusF) &&
    [p.name, p.code, p.city, p.state, p.contactPerson].filter(Boolean).join(' ').toLowerCase().includes(ql)
  );
  const perCompanyCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of plants) out[p.companyId] = (out[p.companyId] || 0) + 1;
    return out;
  }, [plants]);

  // Section completion for the rail + review
  const secDone = (k: string): boolean => {
    const s = SECTIONS.find((x) => x.k === k);
    if (!s) return true;
    if (k === 'basic') return !!(form.name && form.companyId);
    if (k === 'addr') return !!(form.address1 && form.city);
    if (k === 'contact') return !!(form.email || form.phone || form.contactPerson);
    if (k === 'stat') return !!(form.pfSubCode || form.profTaxRegNo || form.tin);
    if (k === 'lic') return !!licences.some((l) => l.number);
    return true;
  };
  const reqOf = (k: string) => SECTIONS.find((x) => x.k === k)?.req || [];
  const secMissing = (k: string) => reqOf(k).filter((f) => !form[f]);
  const filledReq = SECTIONS.filter((s) => s.k !== 'review').reduce((n, s) => n + s.req.length, 0);
  const filledCount = SECTIONS.filter((s) => s.k !== 'review').reduce((n, s) => n + s.req.filter((f) => form[f]).length, 0);
  const pct = filledReq ? Math.round((filledCount / filledReq) * 100) : 100;

  const set = (k: string, v: string) => setForm((o) => ({ ...o, [k]: v }));

  // PIN → location auto-fill
  const lookupPin = async (pin: string) => {
    if (!/^\d{6}$/.test(pin)) return;
    setPinLooking(true);
    try {
      const res = await apiFetch<{ found: boolean; taluka?: string; city?: string; district?: string; state?: string; country?: string; message?: string }>(`/api/geo/pincode?pin=${pin}`);
      if (res.found) {
        setForm((o) => ({
          ...o,
          taluka: res.taluka || o.taluka,
          city: res.city || o.city,
          district: res.district || o.district,
          state: res.state || o.state,
          country: res.country || o.country || 'India',
        }));
        toast.success('Location found — Taluka, City, District, State & Country filled');
      } else {
        toast.error(res.message || 'Pin code not found — enter the location manually');
      }
    } catch {
      toast.error('Pin lookup unavailable — enter the location manually');
    } finally {
      setPinLooking(false);
    }
  };

  const openAdd = () => {
    setEditingId(null);
    setForm({ ...EMPTY_FORM });
    setLicences([]);
    setCur('basic');
    setTouched(false);
    setShowForm(true);
  };

  const openEdit = (p: PlantRecord) => {
    setEditingId(p.id);
    const f: FormState = { ...EMPTY_FORM };
    const src = p as unknown as Record<string, unknown>;
    for (const k of Object.keys(EMPTY_FORM)) {
      if (k === 'licences') continue;
      if (src[k] !== undefined && src[k] !== null) f[k] = String(src[k]).slice(0, k.endsWith('Date') ? 10 : undefined);
    }
    // ISO dates → yyyy-mm-dd for <input type="date">
    for (const dk of ['establishmentDate', 'pfDate']) {
      if (src[dk]) f[dk] = String(src[dk]).slice(0, 10);
    }
    setLicences(Array.isArray(p.licences) ? p.licences.map((l) => ({ name: l.name || '', number: l.number || '', fromDate: l.fromDate ? String(l.fromDate).slice(0, 10) : '', toDate: l.toDate ? String(l.toDate).slice(0, 10) : '' })) : []);
    setForm(f);
    setCur('basic');
    setTouched(false);
    setShowForm(true);
  };

  const submit = async () => {
    setTouched(true);
    if (!form.name || !form.companyId) { setCur('basic'); return; }
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        ...form,
        licences: licences.filter((l) => l.number || l.name),
        establishmentDate: form.establishmentDate || null,
        pfDate: form.pfDate || null,
      };
      if (editingId) {
        await apiFetch('/api/plants', { method: 'PUT', body: JSON.stringify({ id: editingId, ...body }) });
        toast.success(`${form.name} updated`);
      } else {
        await apiFetch('/api/plants', { method: 'POST', body: JSON.stringify(body) });
        toast.success(`${form.name} saved`);
      }
      setShowForm(false);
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
      await apiFetch(`/api/plants?id=${deleteId}`, { method: 'DELETE' });
      toast.success('Plant deleted');
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
      setDeleteId(null);
      setDeleteName('');
    }
  };

  // ─── Add / Edit form (section rail) ───
  if (showForm) {
    const idx = SECTIONS.findIndex((s) => s.k === cur);
    const sec = SECTIONS[idx];
    const go2 = (k: string) => { setCur(k); setTouched(false); window.scrollTo({ top: 0 }); };
    const next = () => { setTouched(true); if (idx < SECTIONS.length - 1) go2(SECTIONS[idx + 1].k); };

    const companyOf = companies.find((c) => c.id === form.companyId);
    const plantLimitReached = companyOf ? (perCompanyCounts[companyOf.id] || 0) >= settingsPlants : false;

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">{editingId ? 'Edit Plant' : 'Add Plant'}</h1>
            <p className="text-sm text-thb-text-secondary">Plant master · address, contact, statutory and licences</p>
          </div>
          <button onClick={() => setShowForm(false)} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-slate-50">
            <CoIcon name="chevLeft" className="w-4 h-4" /> Back to list
          </button>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-[260px_minmax(0,1fr)_300px] gap-4 items-start">
          {/* Rail */}
          <div className="thb-card p-4">
            <div className="flex items-center justify-between text-xs font-semibold text-thb-text-secondary mb-3">
              <span><b className="text-thb-text-primary">{filledCount}</b>/{filledReq} mandatory fields</span>
              <span>{pct}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-100 mb-4 overflow-hidden"><div className="h-full rounded-full bg-teal-500 transition-all" style={{ width: `${pct}%` }} /></div>
            <p className="text-[10.5px] font-bold uppercase tracking-wider text-thb-text-muted mb-2">Sections</p>
            {SECTIONS.filter((s) => s.k !== 'review').map((s) => {
              const done = secDone(s.k);
              return (
                <button key={s.k} onClick={() => go2(s.k)} className={`w-full flex items-center gap-2.5 p-2.5 rounded-lg text-left mb-1 transition-colors ${cur === s.k ? 'bg-teal-50 ring-1 ring-teal-200' : 'hover:bg-slate-50'}`}>
                  <span className={`w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 ${done ? 'bg-emerald-100 text-emerald-600' : 'bg-slate-100 text-thb-text-muted'}`}>
                    {done ? <CoIcon name="check" className="w-3 h-3" /> : <CoIcon name={s.icon} className="w-3 h-3" />}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[13px] font-semibold text-thb-text-primary">{s.t}</span>
                    <span className="block text-[10.5px] text-thb-text-muted">{s.req.length ? 'Required' : 'Optional'}</span>
                  </span>
                </button>
              );
            })}
            <p className="text-[10.5px] font-bold uppercase tracking-wider text-thb-text-muted mt-3 mb-2">Finish</p>
            <button onClick={() => go2('review')} className={`w-full flex items-center gap-2.5 p-2.5 rounded-lg text-left transition-colors ${cur === 'review' ? 'bg-teal-50 ring-1 ring-teal-200' : 'hover:bg-slate-50'}`}>
              <span className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 bg-slate-100 text-thb-text-muted"><CoIcon name="check" className="w-3 h-3" /></span>
              <span className="flex-1"><span className="block text-[13px] font-semibold text-thb-text-primary">Review &amp; Save</span><span className="block text-[10.5px] text-thb-text-muted">Final check</span></span>
            </button>
          </div>

          {/* Form body */}
          <div className="thb-card">
            <div className="px-5 py-4 border-b border-thb-border flex items-center gap-3">
              <span className="w-9 h-9 rounded-lg bg-teal-50 text-teal-600 flex items-center justify-center"><CoIcon name={sec.icon} className="w-4 h-4" /></span>
              <div className="flex-1">
                <h3 className="text-[15px] font-bold text-thb-text-primary">{sec.t}{sec.k !== 'review' && (sec.req.length
                  ? <span className="ml-2 text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-600">Required</span>
                  : <span className="ml-2 text-[10.5px] font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-600">Optional</span>)}</h3>
                <p className="text-xs text-thb-text-muted">Step {idx + 1} of {SECTIONS.length}</p>
              </div>
            </div>

            <div className="p-5">
              {cur === 'basic' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="sm:col-span-2">
                    <label className={labelClass}>Plant Name <span className="text-red-500 font-bold">*</span></label>
                    <input className={`${inputClass} ${touched && !form.name ? 'border-red-300' : ''}`} value={form.name} maxLength={26} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Hyderabad Plant" />
                    {touched && !form.name && <p className="text-[11px] text-red-500 mt-1">This field is mandatory</p>}
                  </div>
                  <div>
                    <label className={labelClass}>Company <span className="text-red-500 font-bold">*</span></label>
                    <select className={`${inputClass} ${touched && !form.companyId ? 'border-red-300' : ''}`} value={form.companyId} onChange={(e) => set('companyId', e.target.value)}>
                      <option value="">— Select company —</option>
                      {companies.map((c) => <option key={c.id} value={c.id}>{c.name}{c.city ? ` · ${c.city}` : ''}</option>)}
                    </select>
                    {touched && !form.companyId && <p className="text-[11px] text-red-500 mt-1">This field is mandatory</p>}
                    {companyOf && <p className="text-[11px] text-thb-text-muted mt-1">{perCompanyCounts[companyOf.id] || 0} of {settingsPlants} plants used</p>}
                  </div>
                  <div>
                    <label className={labelClass}>Plant Code</label>
                    <input className={inputClass} value={form.code} maxLength={12} onChange={(e) => set('code', e.target.value)} placeholder="e.g. PLT-HYD" />
                  </div>
                  <div>
                    <label className={labelClass}>Establishment Date</label>
                    <input type="date" className={inputClass} value={form.establishmentDate} onChange={(e) => set('establishmentDate', e.target.value)} />
                  </div>
                  <div>
                    <label className={labelClass}>Status</label>
                    <select className={inputClass} value={form.status} onChange={(e) => set('status', e.target.value)}>
                      <option value="active">Active</option>
                      <option value="inactive">Inactive</option>
                    </select>
                  </div>
                </div>
              )}

              {cur === 'addr' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    {[['address1', 'Address 1', true], ['address2', 'Address 2', false], ['address3', 'Address 3', false]].map(([k, l, req]) => (
                      <div key={String(k)} className={req ? 'sm:col-span-3' : ''}>
                        <label className={labelClass}>{l}{req ? <span className="text-red-500 font-bold"> *</span> : ''}</label>
                        <input className={inputClass} maxLength={50} value={form[String(k)]} onChange={(e) => set(String(k), e.target.value)} />
                      </div>
                    ))}
                    <div>
                      <label className={labelClass}>Pin Code <span className="text-red-500 font-bold">*</span></label>
                      <div className="relative">
                        <input className={inputClass} inputMode="numeric" maxLength={6} value={form.pinCode} onChange={(e) => set('pinCode', e.target.value.replace(/\D/g, ''))} placeholder="6-digit PIN" />
                        {pinLooking && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-teal-500">looking up…</span>}
                      </div>
                      {/^\d{6}$/.test(form.pinCode) && (
                        <button type="button" onClick={() => lookupPin(form.pinCode)} className="mt-1.5 text-[11px] font-semibold text-teal-600 hover:underline">Auto-fill Taluka, City, District, State &amp; Country</button>
                      )}
                    </div>
                    {[['taluka', 'Taluka'], ['city', 'City'], ['district', 'District'], ['state', 'State'], ['country', 'Country']].map(([k, l]) => (
                      <div key={k}>
                        <label className={labelClass}>{l}</label>
                        <input className={`${inputClass} ${form.pinCode && /^\d{6}$/.test(form.pinCode) ? 'bg-emerald-50/50' : ''}`} value={form[k]} onChange={(e) => set(k, e.target.value)} />
                      </div>
                    ))}
                  </div>
                  <p className="text-[11.5px] text-thb-text-muted">Tip: try PIN <b className="font-mono text-thb-text-primary">500081</b> (Hyderabad) or <b className="font-mono text-thb-text-primary">411001</b> (Pune) to auto-fill the location.</p>
                </div>
              )}

              {cur === 'contact' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {[['stdCode', 'STD Code', 6], ['phone', 'Phone No.', 20], ['faxNo', 'Fax No.', 13]].map(([k, l, len]) => (
                    <div key={String(k)}>
                      <label className={labelClass}>{l}</label>
                      <input className={inputClass} maxLength={Number(len)} value={form[String(k)]} onChange={(e) => set(String(k), e.target.value)} />
                    </div>
                  ))}
                  <div>
                    <label className={labelClass}>Email Id.</label>
                    <input type="email" className={inputClass} value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="plant@company.com" />
                  </div>
                  <div>
                    <label className={labelClass}>Contact Person</label>
                    <input className={inputClass} maxLength={26} value={form.contactPerson} onChange={(e) => set('contactPerson', e.target.value)} />
                  </div>
                  <div>
                    <label className={labelClass}>Mobile Number</label>
                    <input className={inputClass} inputMode="numeric" maxLength={10} value={form.mobileNumber} onChange={(e) => set('mobileNumber', e.target.value.replace(/\D/g, ''))} placeholder="10-digit mobile" />
                  </div>
                </div>
              )}

              {cur === 'stat' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className={labelClass}>PF Establishment Date</label>
                    <input type="date" className={inputClass} value={form.pfDate} onChange={(e) => set('pfDate', e.target.value)} />
                  </div>
                  {[['pfSubCode', 'PF Sub Code', 15], ['profTaxRegNo', 'Prof. Tax Reg. No.', 15], ['lwfReg', 'LWF Reg.', 13], ['tin', 'TIN Number', 7]].map(([k, l, len]) => (
                    <div key={String(k)}>
                      <label className={labelClass}>{l}</label>
                      <input className={inputClass} maxLength={Number(len)} value={form[String(k)]} onChange={(e) => set(String(k), e.target.value.toUpperCase())} />
                    </div>
                  ))}
                </div>
              )}

              {cur === 'lic' && (
                <div className="space-y-2">
                  <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,2fr)_1fr_1fr] gap-2 px-1 text-[10.5px] font-bold uppercase tracking-wider text-thb-text-muted">
                    <span>Registration</span><span>Number</span><span>From date</span><span>To date</span>
                  </div>
                  {LICENCE_NAMES.map((name) => {
                    const row = licences.find((l) => l.name === name) || { name, number: '', fromDate: '', toDate: '' };
                    const update = (patch: Partial<PlantLicence>) => {
                      setLicences((o) => {
                        const list = [...o];
                        const i = list.findIndex((l) => l.name === name);
                        const merged = { ...row, ...patch };
                        if (i >= 0) list[i] = merged; else list.push(merged);
                        return list;
                      });
                    };
                    return (
                      <div key={name} className="grid grid-cols-[minmax(0,2fr)_minmax(0,2fr)_1fr_1fr] gap-2 items-center">
                        <span className="text-[12.5px] font-medium text-thb-text-primary truncate" title={name}>{name}</span>
                        <input className="px-3 py-2 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20" placeholder="Number" value={row.number} onChange={(e) => update({ number: e.target.value })} />
                        <input type="date" className="px-2 py-2 rounded-lg border border-thb-border text-sm" value={row.fromDate || ''} onChange={(e) => update({ fromDate: e.target.value })} />
                        <input type="date" className="px-2 py-2 rounded-lg border border-thb-border text-sm" value={row.toDate || ''} onChange={(e) => update({ toDate: e.target.value })} />
                      </div>
                    );
                  })}
                  <p className="text-[11.5px] text-thb-text-muted pt-1">Licences with a To Date appear on the dashboard&apos;s &quot;Expiring registrations&quot; card.</p>
                </div>
              )}

              {cur === 'review' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {SECTIONS.filter((s) => s.k !== 'review').map((s) => {
                      const ok = secDone(s.k);
                      const req = s.req.length > 0;
                      return (
                        <button key={s.k} onClick={() => go2(s.k)} className={`flex items-center gap-2 px-3 py-2.5 rounded-lg text-left text-[12.5px] font-medium border ${ok ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : req ? 'border-red-200 bg-red-50 text-red-600' : 'border-slate-200 bg-slate-50 text-thb-text-secondary'}`}>
                          <CoIcon name={ok ? 'check' : req ? 'alert' : 'x'} className="w-3.5 h-3.5" />{s.t}
                          <span className="ml-auto text-[10.5px] font-bold">{ok ? 'Done' : req ? 'Missing' : 'Skipped'}</span>
                        </button>
                      );
                    })}
                  </div>
                  {!form.name && (
                    <div className="flex items-center gap-2 p-3 rounded-lg bg-red-50 text-red-600 text-[12.5px]"><CoIcon name="alert" className="w-4 h-4" />Mandatory fields are still empty — click a red section to fill them in.</div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-4 border-t border-thb-border flex items-center gap-3 bg-slate-50/60">
              <button onClick={() => idx > 0 && go2(SECTIONS[idx - 1].k)} disabled={idx === 0} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-thb-border text-sm font-medium text-thb-text-secondary hover:bg-white disabled:opacity-40">
                <CoIcon name="chevLeft" className="w-3.5 h-3.5" /> Back
              </button>
              <span className="flex-1" />
              {cur === 'review' ? (
                <button onClick={submit} disabled={saving || !form.name || !form.companyId} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-teal-500 text-white text-sm font-medium hover:bg-teal-600 disabled:opacity-50">
                  <CoIcon name="check" className="w-4 h-4" />{saving ? 'Saving…' : `Save plant`}
                </button>
              ) : (
                <button onClick={next} className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-teal-500 text-white text-sm font-medium hover:bg-teal-600">
                  Save &amp; continue <CoIcon name="chevRight" className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Preview card */}
          <div className="space-y-4">
            <div className="thb-card p-5 text-center">
              <div className="flex items-center justify-between text-[10.5px] font-semibold text-thb-text-muted mb-4">
                <span className="inline-flex items-center gap-1.5 text-teal-600"><CoIcon name="factory" className="w-3.5 h-3.5" />PLANT</span>
                <span className="font-mono">{form.code || 'PLT-—'}</span>
              </div>
              <div className="w-16 h-16 mx-auto rounded-2xl bg-teal-50 text-teal-600 flex items-center justify-center ring-4 ring-white shadow-sm ring-1 ring-teal-100">
                <CoIcon name="factory" className="w-7 h-7" />
              </div>
              <h4 className="mt-3 text-[15px] font-bold text-thb-text-primary">{form.name || 'New plant'}</h4>
              <p className="text-xs text-thb-text-muted">{companyOf?.name || 'Linked company'}</p>
              <div className="mt-4 grid grid-cols-2 gap-2 text-left">
                {[['City', form.city || '—'], ['State', form.state || '—'], ['Established', form.establishmentDate || '—'], ['Contact', form.contactPerson || '—']].map(([l, val]) => (
                  <div key={l} className="bg-slate-50 rounded-lg px-2.5 py-2">
                    <p className="text-[10px] text-thb-text-muted">{l}</p>
                    <p className="text-[12px] font-semibold text-thb-text-primary truncate">{val}</p>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex items-center gap-1.5">
                {SECTIONS.filter((s) => s.k !== 'review').map((s) => <i key={s.k} className={`flex-1 h-1.5 rounded-full ${secDone(s.k) ? 'bg-teal-500' : 'bg-slate-200'}`} />)}
              </div>
              <p className="mt-2 text-[11px] text-thb-text-muted">{pct}% ready</p>
            </div>
            <div className="thb-card p-4">
              <p className="text-xs font-bold text-thb-text-primary flex items-center gap-1.5"><CoIcon name="users" className="w-3.5 h-3.5 text-violet-500" />Used in Employee module</p>
              <p className="text-xs text-thb-text-muted mt-1.5 leading-relaxed">Once saved, this plant appears in <b className="text-thb-text-primary">Company Mapping</b> when adding or transferring employees, and branches can be linked to it.</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ─── List view ───
  const statuses = ['All', ...Array.from(new Set(plants.map((p) => p.status || 'active')))];
  const plantsPerCompanyCapReached = companies.some((c) => (perCompanyCounts[c.id] || 0) >= settingsPlants);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-md">
            <CoIcon name="factory" className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">Plants</h1>
            <p className="text-sm text-thb-text-secondary">Manufacturing and operating units · max {settingsPlants} per company</p>
          </div>
        </div>
        {isAdmin && (
          <button onClick={openAdd} className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-500 text-white rounded-lg hover:bg-teal-600 font-medium text-sm shadow-sm shadow-teal-500/25">
            <CoIcon name="plus" className="w-4 h-4" /> Add Plant
          </button>
        )}
      </div>

      {plantsPerCompanyCapReached && (
        <div className="thb-card border-l-4 border-l-amber-400 bg-amber-50/40">
          <div className="p-4 flex items-center gap-3">
            <span className="w-8 h-8 rounded-lg bg-amber-100 text-amber-600 flex items-center justify-center flex-shrink-0"><CoIcon name="alert" className="w-4 h-4" /></span>
            <p className="text-sm text-slate-700 flex-1"><b>Plant limit reached for at least one company.</b> Plant creation is limited to {settingsPlants} per company — change it in <button onClick={() => router.push('/company/settings')} className="font-semibold text-teal-600 hover:underline">Company Settings</button>. Existing plants can still be edited.</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="thb-card p-5">
          <div className="flex items-start justify-between">
            <div><p className="text-xs font-medium text-thb-text-secondary">Total Plants</p><p className="text-2xl font-bold text-thb-text-primary mt-1">{plants.length}</p></div>
            <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center text-blue-600 ring-1 ring-blue-100"><CoIcon name="factory" className="w-5 h-5" /></div>
          </div>
        </div>
        <div className="thb-card p-5">
          <div className="flex items-start justify-between">
            <div><p className="text-xs font-medium text-thb-text-secondary">Linked Branches</p><p className="text-2xl font-bold text-thb-text-primary mt-1">{plants.reduce((n, p) => n + (p._count?.branches || 0), 0)}</p></div>
            <div className="w-10 h-10 rounded-xl bg-green-50 flex items-center justify-center text-green-600 ring-1 ring-green-100"><CoIcon name="pin" className="w-5 h-5" /></div>
          </div>
        </div>
        <div className="thb-card p-5">
          <div className="flex items-start justify-between">
            <div><p className="text-xs font-medium text-thb-text-secondary">Active Licence Registers</p><p className="text-2xl font-bold text-thb-text-primary mt-1">{plants.filter((p) => (p.licences || []).some((l) => l.number)).length}</p></div>
            <div className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center text-amber-600 ring-1 ring-amber-100"><CoIcon name="file" className="w-5 h-5" /></div>
          </div>
        </div>
      </div>

      <div className="thb-card overflow-hidden">
        <div className="px-4 py-3 border-b border-thb-border bg-slate-50/50 flex flex-wrap items-center gap-3">
          <CoIcon name="factory" className="w-4 h-4 text-teal-500" />
          <h3 className="text-sm font-semibold text-thb-text-primary">Plants</h3>
          <span className="text-xs text-thb-text-muted">({filtered.length} of {plants.length} shown)</span>
          <div className="flex-1" />
          <div className="relative w-full sm:w-64">
            <CoIcon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-thb-text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search plants" className="w-full pl-10 pr-4 py-2 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400" />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {statuses.map((s) => (
              <button key={s} onClick={() => setStatusF(s)} className={`px-3 py-1.5 rounded-full text-xs font-semibold ${statusF === s ? 'bg-teal-500 text-white' : 'bg-slate-100 text-thb-text-secondary hover:bg-slate-200'}`}>{s}</button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                {['Plant Name', 'Company', 'Established', 'City', 'Contact Person', 'Branches', 'Status', ''].map((h) => (
                  <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider border-b border-thb-border bg-slate-50/50">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading.plants ? (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-sm text-thb-text-muted">Loading plants…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={8} className="px-4 py-10 text-center">
                  <CoIcon name="factory" className="w-8 h-8 text-thb-text-muted mx-auto mb-2" />
                  <p className="text-sm font-medium text-thb-text-secondary">No plants yet</p>
                  <p className="text-xs text-thb-text-muted mt-1">Plants are operating units under a company — add the first one.</p>
                </td></tr>
              ) : filtered.map((p) => {
                const badge = getStatusBadge(p.status || 'active');
                return (
                  <tr key={p.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3 border-b border-thb-border/50">
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center flex-shrink-0"><CoIcon name="factory" className="w-4 h-4" /></span>
                        <div>
                          <p className="text-sm font-semibold text-thb-text-primary">{p.name}</p>
                          {p.code && <p className="text-[11px] text-thb-text-muted font-mono">{p.code}</p>}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 border-b border-thb-border/50 text-sm text-thb-text-secondary">{p.company?.name || '—'}</td>
                    <td className="px-4 py-3 border-b border-thb-border/50 text-sm text-thb-text-muted">{p.establishmentDate ? fmtDate(p.establishmentDate) : '—'}</td>
                    <td className="px-4 py-3 border-b border-thb-border/50 text-sm text-thb-text-muted">{p.city || '—'}</td>
                    <td className="px-4 py-3 border-b border-thb-border/50 text-sm text-thb-text-muted">{p.contactPerson || '—'}</td>
                    <td className="px-4 py-3 border-b border-thb-border/50 text-sm font-semibold text-thb-text-primary">{p._count?.branches || 0}</td>
                    <td className="px-4 py-3 border-b border-thb-border/50"><span className={badge.className}>{badge.label}</span></td>
                    <td className="px-4 py-3 border-b border-thb-border/50">
                      {deleteId === p.id ? (
                        <div className="flex items-center justify-end gap-2">
                          <button onClick={() => { setDeleteId(null); setDeleteName(''); }} className="px-2.5 py-1 text-xs font-medium rounded-lg border border-thb-border bg-white hover:bg-slate-50">Cancel</button>
                          <button onClick={handleDelete} disabled={deleting} className="px-2.5 py-1 text-xs font-medium rounded-lg bg-red-500 text-white hover:bg-red-600 disabled:opacity-50">{deleting ? '…' : 'Delete'}</button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-end gap-1">
                          {isAdmin && (
                            <>
                              <button onClick={() => openEdit(p)} title="Edit" className="p-1.5 rounded-lg text-thb-text-muted hover:text-teal-500 hover:bg-teal-50"><CoIcon name="pen" className="w-3.5 h-3.5" /></button>
                              <button onClick={() => { setDeleteId(p.id); setDeleteName(p.name); }} title="Delete" className="p-1.5 rounded-lg text-thb-text-muted hover:text-red-500 hover:bg-red-50"><CoIcon name="trash" className="w-3.5 h-3.5" /></button>
                            </>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {deleteId && deleteName && (
          <div className="sm:hidden px-4 py-3 bg-red-50 border-t border-red-100 flex items-center justify-between">
            <span className="text-sm text-red-600">Delete <b>{deleteName}</b>?</span>
            <div className="flex gap-2">
              <button onClick={() => { setDeleteId(null); setDeleteName(''); }} className="px-3 py-1 text-xs rounded-lg border border-thb-border bg-white">Cancel</button>
              <button onClick={handleDelete} disabled={deleting} className="px-3 py-1 text-xs rounded-lg bg-red-500 text-white">{deleting ? '…' : 'Delete'}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
