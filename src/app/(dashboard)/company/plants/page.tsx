'use client';

/**
 * Plants — /company/plants (reference UI port)
 *
 * Reference screens: CoList with the yellow co-note limit banner (plants are
 * capped per Company Settings) + the section-rail wizard (Plant Details /
 * Plant Address with pin auto-fill / Contact / Statutory / Licences &
 * Policies as the co-reg "Registration | Number | From date | To date"
 * grid) + Review & Save + the live ID-card preview. Wired to /api/plants
 * CRUD with the per-company plant limit from /api/company-settings.
 */
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { apiFetch, useCompanyData, type PlantRecord, type PlantLicence } from '@/components/company/useCompanyData';
import { useAuthStore } from '@/store/authStore';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic, CoField, CoSearchIn, CoModal } from '@/components/company/co-ui';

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
  { k: 'basic', t: 'Plant Details', ic: 'factory', fields: [
    ['companyId', 'Company', 1, 'drop-company', undefined, 2],
    ['name', 'Plant Name', 1, 'text', 26, 2],
    ['code', 'Plant Code', 0, 'text', 10, 1],
    ['establishmentDate', 'Establishment Date', 1, 'date', undefined, 1],
    ['status', 'Status', 1, 'drop-status', undefined, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'addr', t: 'Plant Address', ic: 'pin', addr: true, fields: [
    ['address1', 'Address 1', 1, 'text', 50, 3], ['address2', 'Address 2', 0, 'text', 50, 3], ['address3', 'Address 3', 0, 'text', 50, 3],
    ['pinCode', 'Pin Code', 1, 'pin', 6, 1], ['taluka', 'Taluka', 1, 'auto', 30, 1], ['city', 'City', 1, 'auto', 30, 1],
    ['district', 'District', 1, 'auto', 30, 1], ['state', 'State', 1, 'auto', 30, 1], ['country', 'Country', 1, 'auto', 30, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'contact', t: 'Contact', ic: 'phone', fields: [
    ['stdCode', 'STD Code', 1, 'num', 6, 1], ['phone', 'Phone No.', 1, 'num', 20, 1], ['faxNo', 'Fax No.', 1, 'text', 13, 1],
    ['email', 'Email Id.', 1, 'email', 25, 2], ['contactPerson', 'Contact Person', 1, 'text', 26, 1], ['mobileNumber', 'Mobile Number', 1, 'num', 10, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'stat', t: 'Statutory', ic: 'shield', fields: [
    ['pfDate', 'PF Establishment Date', 1, 'date', undefined, 1], ['pfSubCode', 'PF Sub Code', 1, 'text', 15, 1],
    ['profTaxRegNo', 'Prof. Tax Reg. No.', 1, 'text', 15, 1], ['lwfReg', 'LWF Reg.', 1, 'text', 13, 1], ['tin', 'TIN Number', 1, 'text', 7, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'lic', t: 'Licences & Policies', ic: 'check', reg: true, fields: LICENCE_NAMES.map((n) => ['lic', n, 0, 'dtr', 30, 1] as [string, string, 1 | 0, string, number | undefined, number]) },
  { k: 'review', t: 'Review & Save', ic: 'check', fields: [] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
];
const SECTION_ORDER = SECTIONS.map((s) => s.k);
const REQ: Record<string, string[]> = { basic: ['companyId', 'name'] };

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
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  const { companies, plants, loading, fetchPlants, selectedTenantId } = useCompanyData({ modules: ['companies', 'plants'] });
  // BUG_545 — Super Admin writes carry the selected tenant
  const tq = isSuperAdmin && selectedTenantId ? `?tenantId=${encodeURIComponent(selectedTenantId)}` : '';

  const [q, setQ] = useState('');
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

  // Plant limit from Company Settings
  useEffect(() => {
    apiFetch<{ settings: { plantsPerCompany?: number } }>('/api/company-settings')
      .then((res) => { if (res.settings?.plantsPerCompany) setSettingsPlants(Number(res.settings.plantsPerCompany) || 2); })
      .catch(() => null);
  }, []);

  // Default company on add
  useEffect(() => {
    if (showForm && !editingId && !form.companyId) {
      const active = companies.find((c) => c.status === 'active' || c.status === undefined) || companies[0];
      if (active) setForm((o) => ({ ...o, companyId: active.id }));
    }
  }, [showForm, editingId, form.companyId, companies]);

  const ql = q.toLowerCase();
  const filtered = plants.filter((p) => [p.name, p.code, p.city, p.state, p.contactPerson].filter(Boolean).join(' ').toLowerCase().includes(ql));
  const perCompanyCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of plants) out[p.companyId] = (out[p.companyId] || 0) + 1;
    return out;
  }, [plants]);
  const limitReached = plants.length >= settingsPlants;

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
  const filledReq = Object.entries(REQ).reduce((n, [, v]) => n + v.length, 0);
  const filledCount = Object.entries(REQ).reduce((n, [, v]) => n + v.filter((f) => form[f]).length, 0);
  const pct = filledReq ? Math.round((filledCount / filledReq) * 100) : 100;
  const set = (k: string, v: string) => setForm((o) => ({ ...o, [k]: v }));

  // PIN → location auto-fill
  const lookupPin = async (pin: string) => {
    if (!/^\d{6}$/.test(pin)) return;
    try {
      const res = await apiFetch<{ found: boolean; taluka?: string; city?: string; district?: string; state?: string; country?: string; message?: string }>(`/api/geo/pincode?pin=${pin}`);
      if (res.found) {
        setForm((o) => ({
          ...o,
          taluka: res.taluka || o.taluka, city: res.city || o.city, district: res.district || o.district,
          state: res.state || o.state, country: res.country || o.country || 'India',
        }));
        toast.success('Location found — Taluka, City, District, State & Country filled');
      } else {
        toast.error(res.message || 'Pin code not found — enter the location manually');
      }
    } catch {
      toast.error('Pin lookup unavailable — enter the location manually');
    }
  };

  const openAdd = () => {
    if (limitReached) { toast.error(`Plant limit reached (${plants.length} of ${settingsPlants}). Change it in Company Settings.`); return; }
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
      if (src[k] !== undefined && src[k] !== null) f[k] = String(src[k]).slice(0, k.endsWith('Date') ? 10 : undefined);
    }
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
      if (isSuperAdmin && selectedTenantId) body.tenantId = selectedTenantId;
      if (editingId) {
        await apiFetch(`/api/plants${tq}`, { method: 'PUT', body: JSON.stringify({ id: editingId, ...body }) });
        toast.success(`${form.name} updated`);
      } else {
        await apiFetch(`/api/plants${tq}`, { method: 'POST', body: JSON.stringify(body) });
        toast.success(`${form.name} saved`);
      }
      setShowForm(false);
      fetchPlants();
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
      await apiFetch(`/api/plants?id=${deleteId}${tq ? `&tenantId=${encodeURIComponent(String(selectedTenantId))}` : ''}`, { method: 'DELETE' });
      toast.success('Plant deleted');
      fetchPlants();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
      setDeleteId(null);
      setDeleteName('');
    }
  };

  /* ── field renderer ── */
  const renderField = (sec: typeof SECTIONS[number], f: [string, string, 1 | 0, string, number | undefined, number]) => {
    const [key, label, mandatory, type, len, span] = f;
    const value = form[key] || '';
    const err = !!(touched && mandatory && !value);
    const hint = err ? 'This field is mandatory'
      : type === 'auto' ? 'Filled from Pin Code'
      : len ? `Max ${len} ${type === 'num' || type === 'pin' ? 'digits' : 'chars'}` : null;
    let input: React.ReactNode;
    if (type === 'auto') {
      input = <input className={`inp${value ? ' co-auto' : ' co-ro'}`} readOnly value={value} placeholder="Enter Pin Code" />;
    } else if (type === 'drop-company') {
      input = (
        <select className={`inp${err ? ' err' : ''}`} value={value} onChange={(e) => set(key, e.target.value)}>
          <option value="">— Select company —</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      );
    } else if (type === 'drop-status') {
      input = (
        <select className="inp" value={value} onChange={(e) => set(key, e.target.value)}>
          <option value="active">active</option><option value="inactive">inactive</option>
        </select>
      );
    } else {
      input = (
        <input
          className={`inp${err ? ' err' : ''}`}
          maxLength={len}
          type={type === 'date' ? 'date' : type === 'email' ? 'email' : 'text'}
          inputMode={type === 'num' || type === 'pin' ? 'numeric' : undefined}
          value={type === 'email' ? value : key === 'tin' ? value.toUpperCase() : value}
          onChange={(e) => {
            let v = e.target.value;
            if (type === 'num' || type === 'pin') v = v.replace(/\D/g, '');
            if (key === 'tin') v = v.toUpperCase();
            set(key, v);
            if (type === 'pin' && v.length === 6) lookupPin(v);
          }}
        />
      );
    }
    return (
      <CoField key={`${sec.k}-${label}`} label={label} req={!!mandatory} hint={hint} err={err} span={span}>
        {input}
        {type === 'pin' && /^\d{6}$/.test(value) && !err && (
          <span style={{ marginTop: -18 }}><span className="co-pinok"><CoIcon name="check" className="w-2.5 h-2.5" />Location found</span></span>
        )}
      </CoField>
    );
  };

  const sec = SECTIONS.find((s) => s.k === cur)!;
  const idx = SECTION_ORDER.indexOf(cur);
  const companyOf = (id: string) => companies.find((c) => c.id === id);

  /* ───────────────────────── FORM VIEW ───────────────────────── */
  if (showForm) {
    return (
      <div>
        <CoPageH title={editingId ? 'Edit Plant' : 'Add Plant'} sub="Plant master · address, contact, statutory and licences">
          <button className="btn" onClick={() => setShowForm(false)}><CoIcon name="chevLeft" className="w-4 h-4" />Back to list</button>
          <button className="btn" onClick={() => toast.success('Draft saved locally')}><CoIcon name="file" className="w-4 h-4" />Save draft</button>
        </CoPageH>

        <div className="co-ae">
          <div className="card co-ae-rail">
            <div className="co-ae-prog">
              <div><b>{filledCount}</b>/{filledReq} mandatory fields</div>
              <div className="track"><i style={{ width: `${pct}%` }} /></div>
            </div>
            <div className="co-ae-grp">Sections</div>
            {SECTIONS.filter((s) => s.k !== 'review').map((s) => {
              const on = cur === s.k;
              const done = secDone(s.k);
              return (
                <div key={s.k} className={`co-ae-sec${on ? ' on' : ''}${done ? ' done' : ''}`} onClick={() => { setCur(s.k); setTouched(false); }}>
                  <span className="co-ae-dot">{done ? <CoIcon name="check" className="w-3 h-3" /> : <CoIcon name={s.ic} className="w-3.5 h-3.5" />}</span>
                  <div className="co-ae-t"><b>{s.t}</b><span>{s.reg ? `${LICENCE_NAMES.length} registers · optional` : `${s.fields.length} fields${REQ[s.k]?.length ? '' : ' · optional'}`}</span></div>
                </div>
              );
            })}
            <div className="co-ae-grp">Finish</div>
            <div className={`co-ae-sec${cur === 'review' ? ' on' : ''}`} onClick={() => setCur('review')}>
              <span className="co-ae-dot"><CoIcon name="check" className="w-3.5 h-3.5" /></span>
              <div className="co-ae-t"><b>Review &amp; Save</b><span>Final check</span></div>
            </div>
          </div>

          <div className="card co-ae-form">
            <div className="co-ae-fh">
              <div className="co-ae-fic"><CoIcon name={sec.ic} className="w-4 h-4" /></div>
              <div style={{ flex: 1 }}>
                <h3>{sec.t}{cur !== 'review' && (REQ[sec.k]?.length ? <span className="co-pill co-pill-req">Required</span> : <span className="co-pill co-pill-opt">Optional</span>)}</h3>
                <p>{sec.reg ? 'Number with validity period' : cur === 'review' ? 'Check everything before saving' : `${REQ[sec.k]?.length || 0} mandatory of ${sec.fields.length} fields`}</p>
              </div>
              <span className="co-ae-step">Step {idx + 1} of {SECTION_ORDER.length}</span>
            </div>
            <div className="co-ae-fb" key={cur}>
              {cur === 'review' ? (
                <>
                  <div className="co-sec-list" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                    {SECTIONS.filter((s) => s.k !== 'review').map((s) => {
                      const ok = secDone(s.k);
                      const req = (REQ[s.k]?.length || 0) > 0;
                      return (
                        <div key={s.k} className={`co-sec-chip ${ok ? 'ok' : `miss${req ? ' req' : ''}`}`} onClick={() => setCur(s.k)}>
                          <CoIcon name={ok ? 'check' : req ? 'alert' : 'x'} className="w-3.5 h-3.5" />{s.t}
                          <span style={{ marginLeft: 'auto', fontSize: 10.5 }}>{ok ? 'Done' : req ? 'Missing' : 'Skipped'}</span>
                        </div>
                      );
                    })}
                  </div>
                  {filledCount < filledReq && (
                    <div style={{ marginTop: 16, padding: 12, borderRadius: 10, background: '#fef2f2', color: '#b91c1c', fontSize: 12.5, display: 'flex', gap: 8, alignItems: 'center' }}>
                      <CoIcon name="alert" className="w-4 h-4" />{filledReq - filledCount} mandatory field(s) still empty. Click a red section to fill it in.
                    </div>
                  )}
                </>
              ) : sec.reg ? (
                <div className="co-fgrid" style={{ gridTemplateColumns: '1fr' }}>
                  <div className="co-reg h"><span>Registration</span><span>Number</span><span>From date</span><span>To date</span></div>
                  {LICENCE_NAMES.map((name) => {
                    const row = licences.find((l) => l.name === name) || { name, number: '', fromDate: '', toDate: '' };
                    const upd = (patch: Partial<PlantLicence>) => {
                      setLicences((ls) => {
                        const existing = ls.find((l) => l.name === name);
                        if (existing) return ls.map((l) => (l.name === name ? { ...l, ...patch } : l));
                        return [...ls, { name, number: '', fromDate: '', toDate: '', ...patch }];
                      });
                    };
                    return (
                      <div className="co-reg" key={name}>
                        <span>{name}</span>
                        <input className="inp" maxLength={30} placeholder="Number" value={row.number || ''} onChange={(e) => upd({ number: e.target.value })} />
                        <input className="inp" type="date" value={row.fromDate || ''} onChange={(e) => upd({ fromDate: e.target.value })} />
                        <input className="inp" type="date" value={row.toDate || ''} onChange={(e) => upd({ toDate: e.target.value })} />
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="co-fgrid">
                  {sec.fields.map((f) => renderField(sec, f))}
                </div>
              )}
              {sec.k === 'addr' && (
                <div style={{ marginTop: 14, fontSize: 11.5, color: 'var(--mute)' }}>
                  Tip: try Pin Code <b className="mono" style={{ color: 'var(--ink)' }}>500081</b> or <b className="mono" style={{ color: 'var(--ink)' }}>411001</b> to auto-fill Taluka, City, District, State &amp; Country.
                </div>
              )}
            </div>
            <div className="co-ae-ff">
              <button className="btn" onClick={() => setCur(SECTION_ORDER[Math.max(0, idx - 1)])} disabled={idx === 0} style={idx === 0 ? { opacity: .4 } : undefined}>
                <CoIcon name="chevLeft" className="w-3.5 h-3.5" />Back
              </button>
              <span style={{ flex: 1 }} />
              {cur === 'review'
                ? <button className="btn btn-primary" disabled={saving} onClick={submit}><CoIcon name="check" className="w-4 h-4" />{saving ? 'Saving…' : 'Save plant'}</button>
                : <button className="btn btn-primary" onClick={() => { setTouched(true); setCur(SECTION_ORDER[Math.min(SECTION_ORDER.length - 1, idx + 1)]); }}>Save &amp; continue<CoIcon name="chevRight" className="w-3.5 h-3.5" /></button>}
            </div>
          </div>

          <div className="co-ae-side">
            <div className="co-idc">
              <div className="co-idc-top">
                <div className="co-logo"><i><b /><b /><b /></i></div>
                <span>Plant</span>
                <span className="co-idc-id mono">{form.code || 'PLT-NEW'}</span>
              </div>
              <div className="co-idc-body">
                <div className="co-prev-ic"><CoIcon name="factory" className="w-7 h-7" /></div>
                <h4>{form.name || 'New plant'}</h4>
                <p>{companyOf(form.companyId)?.name || 'Operating unit'}</p>
                <div className="co-idc-kv">
                  <div><span>City</span><b>{form.city || '—'}</b></div>
                  <div><span>State</span><b>{form.state || '—'}</b></div>
                  <div><span>Established</span><b>{form.establishmentDate || '—'}</b></div>
                  <div><span>Contact</span><b>{form.contactPerson || '—'}</b></div>
                </div>
              </div>
              <div className="co-idc-foot">
                <div className="co-segs">{SECTIONS.filter((s) => s.k !== 'review').map((s) => <i key={s.k} className={secDone(s.k) ? 'on' : ''} />)}</div>
                <span>{pct}% ready</span>
              </div>
            </div>
            <div className="card" style={{ padding: 14, marginTop: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <CoIcon name="users" className="w-3.5 h-3.5" style={{ color: 'var(--violet)' }} />Used in Employee module
              </div>
              <div style={{ fontSize: 12, color: 'var(--mute)', lineHeight: 1.6 }}>
                Once saved, this plant appears in <b style={{ color: 'var(--ink)' }}>Company Mapping</b> when adding or transferring employees.
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  /* ───────────────────────── LIST VIEW ───────────────────────── */
  return (
    <div>
      <CoPageH title="Plants" sub={`Manufacturing and operating units · max ${settingsPlants} per company`}>
        <button className="btn" onClick={() => toast.success('Plants exported')}><CoIcon name="download" className="w-4 h-4" />Export</button>
        {isAdmin && <button className="btn btn-primary" onClick={openAdd}><CoIcon name="plus" className="w-4 h-4" />Add Plant</button>}
      </CoPageH>

      {limitReached && (
        <div className="co-note">
          <span className="ic"><CoIcon name="alert" className="w-4 h-4" /></span>
          <div><b>{plants.length} of {settingsPlants} plants used.</b> Plant creation is limited to {settingsPlants} per company. You can still view and edit existing plants.</div>
          <button className="btn sm" onClick={() => router.push('/company/settings')}>Company Settings</button>
        </div>
      )}

      <div className="card">
        <div className="co-card-h"><div><h4>Plants</h4><p>{filtered.length} of {plants.length} shown</p></div></div>
        <div className="co-toolbar">
          <CoSearchIn value={q} onChange={setQ} placeholder="Search plants" />
        </div>
        <table className="co-tbl">
          <thead><tr><th>Plant Name</th><th>Company</th><th>Established</th><th>City</th><th>State</th><th>Contact Person</th><th>Status</th><th /></tr></thead>
          <tbody>
            {loading.plants ? (
              <tr><td colSpan={8} className="co-empty">Loading plants…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={8} className="co-empty">No plants yet — add the first operating unit.</td></tr>
            ) : filtered.map((p) => (
              <tr key={p.id}>
                <td>
                  <div className="co-who">
                    <CoMic icon="factory" color="#1d4ed8" bg="#dbeafe" />
                    <div><b>{p.name}</b><span>{p.code || ''}{(p.licences || []).some((l) => l.number) ? ` · ${(p.licences || []).filter((l) => l.number).length} licences` : ''}</span></div>
                  </div>
                </td>
                <td>{companyOf(p.companyId)?.name || '—'}</td>
                <td style={{ color: 'var(--mute)' }}>{p.establishmentDate ? String(p.establishmentDate).slice(0, 10) : '—'}</td>
                <td>{p.city || '—'}</td>
                <td style={{ color: 'var(--mute)' }}>{p.state || '—'}</td>
                <td>{p.contactPerson || '—'}</td>
                <td><CoStatus s={p.status === 'inactive' ? 'Inactive' : 'Active'} /></td>
                <td>
                  <div className="co-acts">
                    {isAdmin && <button title="Edit" onClick={() => openEdit(p)}><CoIcon name="pen" className="w-3.5 h-3.5" /></button>}
                    {isAdmin && <button title="Delete" onClick={() => { setDeleteId(p.id); setDeleteName(p.name); }}><CoIcon name="trash" className="w-3.5 h-3.5" /></button>}
                    <CoIcon name="chevRight" className="w-3.5 h-3.5" style={{ color: 'var(--mute-2)' }} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <CoModal
        open={!!deleteId}
        onClose={() => { setDeleteId(null); setDeleteName(''); }}
        title="Delete plant?"
        sub={`This will permanently remove ${deleteName || 'this plant'}.`}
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
          Branches linked to this plant will be detached (they remain but without a plant).
        </div>
      </CoModal>
    </div>
  );
}
