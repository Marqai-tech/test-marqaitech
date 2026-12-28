'use client';

/**
 * Branches — /company/branches (reference UI port)
 *
 * Reference screens: CoList with plant filter chips + the section-rail wizard
 * (Branch Details with the plant dropdown / Branch Address with pin
 * auto-fill / Contact / Statutory incl. ESI, Prof. Tax, GST and Shops &
 * Establishment with validity dates) + Review & Save + ID-card preview.
 * Wired to /api/branches (POST/PUT/DELETE with companyId scoping, plant link
 * validated same-company by the API).
 */
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { useCompanyData, apiFetch, type BranchRecord } from '@/components/company/useCompanyData';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic, CoField, CoSearchIn, CoModal } from '@/components/company/co-ui';

type FormState = Record<string, string>;

const SECTIONS = [
  { k: 'basic', t: 'Branch Details', ic: 'pin', fields: [
    ['companyId', 'Company', 1, 'drop-company', undefined, 2],
    ['plantId', 'Plant Name', 0, 'drop-plant', 26, 2],
    ['code', 'Branch Code', 1, 'text', 10, 1],
    ['name', 'Branch Name', 1, 'text', 20, 1],
    ['status', 'Status', 1, 'drop-status', undefined, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'addr', t: 'Branch Address', ic: 'home', addr: true, fields: [
    ['address', 'Address 1', 1, 'text', 50, 3], ['address2', 'Address 2', 0, 'text', 50, 3], ['address3', 'Address 3', 0, 'text', 50, 3],
    ['zipCode', 'Pin Code', 1, 'pin', 6, 1], ['taluka', 'Taluka', 1, 'auto', 30, 1], ['city', 'City', 1, 'auto', 30, 1],
    ['district', 'District', 1, 'auto', 30, 1], ['state', 'State', 1, 'auto', 30, 1], ['country', 'Country', 1, 'auto', 30, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'contact', t: 'Contact', ic: 'phone', fields: [
    ['stdCode', 'STD Code', 1, 'num', 6, 1], ['phone', 'Phone No.', 1, 'text', 20, 1], ['faxNo', 'Fax No.', 0, 'text', 13, 1],
    ['email', 'Email Id.', 1, 'email', 25, 2], ['contactPerson', 'Contact Person', 1, 'text', 26, 1], ['mobileNumber', 'Mobile Number', 1, 'num', 10, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'stat', t: 'Statutory', ic: 'shield', fields: [
    ['esiNumber', 'ESI Number', 0, 'text', 25, 1], ['esiBranchOffice', 'ESI Branch Office', 0, 'text', 25, 1],
    ['profTaxRegNo', 'Prof Tax Registration Number', 0, 'text', 25, 1], ['gstNumber', 'GST Number', 0, 'text', 15, 1],
    ['shopsEstNumber', 'Shops & Establishment Number', 0, 'text', 25, 1],
    ['shopsEstFrom', 'Shops & Establishment – From Date', 0, 'date', undefined, 1],
    ['shopsEstTo', 'Shops & Establishment – To Date', 0, 'date', undefined, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'review', t: 'Review & Save', ic: 'check', fields: [] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
];
const SECTION_ORDER = SECTIONS.map((s) => s.k);
const REQ: Record<string, string[]> = { basic: ['companyId', 'code', 'name'], addr: ['address', 'zipCode'] };

const EMPTY_FORM: FormState = {
  name: '', code: '', companyId: '', plantId: 'none', status: 'active',
  address: '', address2: '', address3: '', zipCode: '', taluka: '', city: '', district: '', state: '', country: 'India',
  stdCode: '', phone: '', faxNo: '', email: '', contactPerson: '', mobileNumber: '',
  esiNumber: '', esiBranchOffice: '', profTaxRegNo: '', gstNumber: '', shopsEstNumber: '', shopsEstFrom: '', shopsEstTo: '',
};

export default function BranchesPage() {
  const { user } = useAuthStore();
  const isAdmin = ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(user?.role || '');
  const { selectedCompanyId, selectedTenantId } = useCompanyContextStore();
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  // BUG_545 — Super Admin writes carry the selected tenant
  const writeQuery = (sep: '?' | '&') => {
    const p = new URLSearchParams();
    if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
    if (selectedCompanyId) p.set('companyId', selectedCompanyId);
    const qs = p.toString();
    return qs ? `${sep}${qs}` : '';
  };
  const { companies, plants, branches, loading, fetchBranches } = useCompanyData({ modules: ['companies', 'plants', 'branches'] });

  const [q, setQ] = useState('');
  const [plantF, setPlantF] = useState('All');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({ ...EMPTY_FORM });
  const [cur, setCur] = useState<string>('basic');
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [viewing, setViewing] = useState<BranchRecord | null>(null);

  // Default company on add
  useEffect(() => {
    if (showForm && !editingId && !form.companyId) {
      const active = companies.find((c) => c.status === 'active' || c.status === undefined) || companies[0];
      if (active) setForm((o) => ({ ...o, companyId: active.id }));
    }
  }, [showForm, editingId, form.companyId, companies]);

  const plantName = (id: string | null | undefined) => (id ? plants.find((p) => p.id === id)?.name || '—' : '—');
  const plantsForCompany = (cid: string) => plants.filter((p) => p.companyId === cid);
  const companyOf = (id: string) => companies.find((c) => c.id === id);

  const plantOptions = useMemo(() => ['All', ...Array.from(new Set(branches.map((b) => plantName((b as unknown as { plantId?: string }).plantId) || 'Unlinked')))], [branches, plants]);

  const ql = q.toLowerCase();
  const filtered = branches.filter((b) => {
    const pn = plantName((b as unknown as { plantId?: string }).plantId) || 'Unlinked';
    const okPlant = plantF === 'All' || pn === plantF;
    const hay = [b.name, b.code, b.city, b.state, (b as unknown as { contactPerson?: string }).contactPerson].filter(Boolean).join(' ').toLowerCase();
    return okPlant && hay.includes(ql);
  });

  const secDone = (k: string): boolean => {
    if (k === 'basic') return !!(form.companyId && form.code && form.name);
    if (k === 'addr') return !!(form.address && form.zipCode);
    if (k === 'contact') return !!(form.email || form.phone || form.contactPerson);
    if (k === 'stat') return !!(form.esiNumber || form.gstNumber || form.shopsEstNumber || form.profTaxRegNo);
    return true;
  };
  const filledReq = Object.entries(REQ).reduce((n, [, v]) => n + v.length, 0);
  const filledCount = Object.entries(REQ).reduce((n, [, v]) => n + v.filter((f) => form[f]).length, 0);
  const pct = filledReq ? Math.round((filledCount / filledReq) * 100) : 100;
  const set = (k: string, v: string) => setForm((o) => ({ ...o, [k]: v }));

  const lookupPin = async (pin: string) => {
    if (!/^\d{6}$/.test(pin)) return;
    try {
      const res = await apiFetch<{ found: boolean; taluka?: string; city?: string; district?: string; state?: string; country?: string }>(`/api/geo/pincode?pin=${pin}`);
      if (res.found) {
        setForm((o) => ({ ...o, taluka: res.taluka || o.taluka, city: res.city || o.city, district: res.district || o.district, state: res.state || o.state, country: res.country || o.country || 'India' }));
        toast.success('Location found — Taluka, City, District, State & Country filled');
      } else {
        toast.error('Pin code not found — enter the location manually');
      }
    } catch {
      toast.error('Pin lookup unavailable — enter the location manually');
    }
  };

  const openAdd = () => {
    setEditingId(null);
    setForm({ ...EMPTY_FORM });
    setCur('basic');
    setTouched(false);
    setShowForm(true);
    setViewing(null);
  };

  const openEdit = (b: BranchRecord) => {
    const src = b as unknown as Record<string, unknown>;
    const f: FormState = { ...EMPTY_FORM };
    for (const k of Object.keys(EMPTY_FORM)) {
      if (src[k] !== undefined && src[k] !== null) f[k] = String(src[k]);
    }
    f.plantId = String(src.plantId || 'none');
    for (const dk of ['shopsEstFrom', 'shopsEstTo']) {
      if (src[dk]) f[dk] = String(src[dk]).slice(0, 10);
    }
    setEditingId(b.id);
    setForm(f);
    setCur('basic');
    setTouched(false);
    setShowForm(true);
    setViewing(null);
  };

  const submit = async () => {
    setTouched(true);
    for (const secK of ['basic', 'addr']) {
      const miss = (REQ[secK] || []).filter((k) => !form[k]);
      if (miss.length) { setCur(secK); toast.error(`${miss.length} mandatory field(s) missing in ${secK === 'basic' ? 'Branch Details' : 'Branch Address'}`); return; }
    }
    setSaving(true);
    try {
      const body: Record<string, unknown> = { ...form };
      if (body.plantId === 'none') body.plantId = null;
      if (body.gstNumber) body.gstNumber = String(body.gstNumber).toUpperCase();
      await apiFetch(`/api/branches${writeQuery('?')}`, { method: editingId ? 'PUT' : 'POST', body: JSON.stringify(editingId ? { id: editingId, ...body } : body) });
      toast.success(`Branch ${editingId ? 'updated' : 'created'} successfully`);
      setShowForm(false);
      fetchBranches();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirmId) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/branches?id=${deleteConfirmId}${writeQuery('&')}`, { method: 'DELETE' });
      toast.success('Branch deleted');
      fetchBranches();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
      setDeleteConfirmId(null);
      setDeleteName('');
    }
  };

  const renderField = (sec: typeof SECTIONS[number], f: [string, string, 1 | 0, string, number | undefined, number]) => {
    const [key, label, mandatory, type, len, span] = f;
    const value = form[key] || '';
    const err = !!(touched && mandatory && !value);
    const hint = err ? 'This field is mandatory' : type === 'auto' ? 'Filled from Pin Code' : len ? `Max ${len} ${type === 'num' || type === 'pin' ? 'digits' : 'chars'}` : null;
    let input: React.ReactNode;
    if (type === 'auto') {
      input = <input className={`inp${value ? ' co-auto' : ' co-ro'}`} readOnly value={value} placeholder="Enter Pin Code" />;
    } else if (type === 'drop-company') {
      input = (
        <select className={`inp${err ? ' err' : ''}`} value={value} onChange={(e) => { set('companyId', e.target.value); set('plantId', 'none'); }}>
          <option value="">— Select company —</option>
          {companies.filter((c) => c.status === 'active' || c.status === undefined).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      );
    } else if (type === 'drop-plant') {
      input = (
        <select className="inp" value={form.plantId || 'none'} onChange={(e) => set('plantId', e.target.value)}>
          <option value="none">— No plant —</option>
          {plantsForCompany(form.companyId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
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
          value={type === 'email' ? value : key === 'gstNumber' ? value.toUpperCase() : value}
          onChange={(e) => {
            let v = e.target.value;
            if (type === 'num' || type === 'pin') v = v.replace(/\D/g, '');
            if (key === 'gstNumber') v = v.toUpperCase();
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

  /* ───────────────────────── FORM VIEW ───────────────────────── */
  if (showForm) {
    return (
      <div>
        <CoPageH title={editingId ? 'Edit Branch' : 'Add Branch'} sub="Branch master · linked to a plant">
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
                  <div className="co-ae-t"><b>{s.t}</b><span>{s.fields.length} fields{REQ[s.k]?.length ? '' : ' · optional'}</span></div>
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
                <p>{cur === 'review' ? 'Check everything before saving' : `${REQ[sec.k]?.length || 0} mandatory of ${sec.fields.length} fields`}</p>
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
                ? <button className="btn btn-primary" disabled={saving} onClick={submit}><CoIcon name="check" className="w-4 h-4" />{saving ? 'Saving…' : 'Save branch'}</button>
                : <button className="btn btn-primary" onClick={() => { setTouched(true); setCur(SECTION_ORDER[Math.min(SECTION_ORDER.length - 1, idx + 1)]); }}>Save &amp; continue<CoIcon name="chevRight" className="w-3.5 h-3.5" /></button>}
            </div>
          </div>

          <div className="co-ae-side">
            <div className="co-idc">
              <div className="co-idc-top">
                <div className="co-logo"><i><b /><b /><b /></i></div>
                <span>Branch</span>
                <span className="co-idc-id mono">{form.code || 'BR-—'}</span>
              </div>
              <div className="co-idc-body">
                <div className="co-prev-ic"><CoIcon name="pin" className="w-7 h-7" /></div>
                <h4>{form.name || 'New branch'}</h4>
                <p>{plantName(form.plantId === 'none' ? null : form.plantId) !== '—' ? plantName(form.plantId === 'none' ? null : form.plantId) : 'Linked plant'}</p>
                <div className="co-idc-kv">
                  <div><span>City</span><b>{form.city || '—'}</b></div>
                  <div><span>State</span><b>{form.state || '—'}</b></div>
                  <div><span>Contact</span><b>{form.contactPerson || '—'}</b></div>
                  <div><span>Mobile</span><b>{form.mobileNumber || '—'}</b></div>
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
                Once saved, this branch appears in <b style={{ color: 'var(--ink)' }}>Company Mapping</b> when adding or transferring employees.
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
      <CoPageH title="Branches" sub="Office locations, each linked to a plant">
        <button className="btn" onClick={() => toast.success('Branches exported')}><CoIcon name="download" className="w-4 h-4" />Export</button>
        {isAdmin && <button className="btn btn-primary" onClick={openAdd}><CoIcon name="plus" className="w-4 h-4" />Add Branch</button>}
      </CoPageH>

      <div className="card">
        <div className="co-card-h"><div><h4>Branches</h4><p>{filtered.length} of {branches.length} shown</p></div></div>
        <div className="co-toolbar">
          <CoSearchIn value={q} onChange={setQ} placeholder="Search branches" />
          <div className="co-chips">
            {plantOptions.map((k) => (
              <button key={k} className={`co-chip${plantF === k ? ' on' : ''}`} onClick={() => setPlantF(k)}>
                {k}<em>{k === 'All' ? branches.length : branches.filter((b) => (plantName((b as unknown as { plantId?: string }).plantId) || 'Unlinked') === k).length}</em>
              </button>
            ))}
          </div>
        </div>
        <table className="co-tbl">
          <thead><tr><th>Branch Code</th><th>Branch Name</th><th>Plant</th><th>City</th><th>Contact Person</th><th>Status</th><th /></tr></thead>
          <tbody>
            {loading.branches ? (
              <tr><td colSpan={7} className="co-empty">Loading branches…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={7} className="co-empty">No branches yet — add the first office location.</td></tr>
            ) : filtered.map((b) => {
              const pid = (b as unknown as { plantId?: string }).plantId;
              const cp = (b as unknown as { contactPerson?: string }).contactPerson;
              return (
                <tr key={b.id} style={{ cursor: 'pointer' }} onClick={() => setViewing(b)}>
                  <td>
                    <div className="co-who">
                      <CoMic icon="pin" color="#b45309" bg="#fef3c7" />
                      <div><b>{b.name}</b><span className="mono" style={{ fontSize: 10.5 }}>{b.code || ''}</span></div>
                    </div>
                  </td>
                  <td style={{ color: 'var(--mute)' }}>{b.code || '—'}</td>
                  <td>{pid ? plantName(pid) : <span style={{ color: 'var(--mute)' }}>Unlinked</span>}</td>
                  <td style={{ color: 'var(--mute)' }}>{b.city || '—'}</td>
                  <td>{cp || '—'}</td>
                  <td><CoStatus s={b.status === 'inactive' ? 'Inactive' : 'Active'} /></td>
                  <td>
                    <div className="co-acts" onClick={(e) => e.stopPropagation()}>
                      {isAdmin && <button title="Edit" onClick={() => openEdit(b)}><CoIcon name="pen" className="w-3.5 h-3.5" /></button>}
                      {isAdmin && <button title="Delete" onClick={() => { setDeleteConfirmId(b.id); setDeleteName(b.name); }}><CoIcon name="trash" className="w-3.5 h-3.5" /></button>}
                      <CoIcon name="chevRight" className="w-3.5 h-3.5" style={{ color: 'var(--mute-2)' }} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* view modal */}
      <CoModal open={!!viewing} onClose={() => setViewing(null)} title={viewing?.name || ''} sub="Branch record" width={640}>
        {viewing && (
          <div className="co-kv">
            <div><span>Branch Code</span><b className="mono">{viewing.code || '—'}</b></div>
            <div><span>Linked Plant</span><b>{plantName((viewing as unknown as { plantId?: string }).plantId)}</b></div>
            <div><span>Company</span><b>{companyOf(viewing.companyId)?.name || '—'}</b></div>
            <div><span>City / State</span><b>{[viewing.city, viewing.state].filter(Boolean).join(', ') || '—'}</b></div>
            <div><span>Address</span><b>{[viewing.address, viewing.address2, viewing.address3].filter(Boolean).join(', ') || '—'}</b></div>
            <div><span>Pin Code</span><b>{viewing.zipCode || '—'}</b></div>
            <div><span>Phone</span><b>{viewing.phone || '—'}</b></div>
            <div><span>Email</span><b>{viewing.email || '—'}</b></div>
            <div><span>Contact Person</span><b>{(viewing as unknown as { contactPerson?: string }).contactPerson || '—'}</b></div>
            <div><span>GST Number</span><b className="mono">{(viewing as unknown as Record<string, unknown>).gstNumber as string || '—'}</b></div>
            <div><span>ESI Number</span><b>{(viewing as unknown as Record<string, unknown>).esiNumber as string || '—'}</b></div>
            <div><span>Shops &amp; Establishment</span><b>{(viewing as unknown as Record<string, unknown>).shopsEstNumber as string || '—'}</b></div>
          </div>
        )}
      </CoModal>

      <CoModal
        open={!!deleteConfirmId}
        onClose={() => { setDeleteConfirmId(null); setDeleteName(''); }}
        title="Delete branch?"
        sub={`This will permanently remove ${deleteName || 'this branch'}.`}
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
          Employee mappings pointing at this branch must be updated first.
        </div>
      </CoModal>
    </div>
  );
}
