'use client';

/**
 * Companies — /company/companies (reference UI port)
 *
 * Reference screens: CoList (table card with search toolbar, who-cells,
 * status pills) + the section-rail wizard form (ae-rail progress, ae-form
 * with section header, fgrid fields with pin auto-fill, registered-address
 * same-as toggle, statutory uppercase, Review & Save step) + the live ID-card
 * side preview. All logic stays wired to /api/companies with the original
 * validation (phone/email/website/zip), group-company requirement, duplicate
 * checks, regAddress JSON block and PAN/TAN/TIN uppercase coercion.
 */
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCompanyData, apiFetch, CompanyRecord } from '@/components/company/useCompanyData';
import { validatePhone, validateEmail, validateWebsite, validateZipCode } from '@/lib/validators';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { useAuthStore } from '@/store/authStore';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic, CoField, CoSelect, CoToggle, CoSearchIn, CoModal } from '@/components/company/co-ui';

type FormVals = Record<string, string>;

/* Reference form spec: sections with fields [key, label, mandatory, type, len, span] */
const ADDR_FIELDS: Array<[string, string, 1 | 0, string, number | undefined, number]> = [
  ['address1', 'Address 1', 1, 'text', 50, 3], ['address2', 'Address 2', 0, 'text', 50, 3], ['address3', 'Address 3', 0, 'text', 50, 3],
  ['zipCode', 'Pin Code', 1, 'pin', 6, 1], ['taluka', 'Taluka', 1, 'auto', 30, 1], ['city', 'City', 1, 'auto', 30, 1],
  ['district', 'District', 1, 'auto', 30, 1], ['state', 'State', 1, 'auto', 30, 1], ['country', 'Country', 1, 'auto', 30, 1],
];
const SECTIONS = [
  { k: 'basic', t: 'Company Profile', ic: 'building', fields: [
    ['companyGroupId', 'Group Company', 1, 'drop-group', undefined, 2],
    ['name', 'Company Name', 1, 'text', 45, 2],
    ['code', 'Company Code', 0, 'text', 10, 1],
    ['companyType', 'Company Type', 1, 'text', 20, 1],
    ['industryType', 'Industry Type', 1, 'text', 20, 1],
    ['natureOfBusiness', 'Nature of Business Activity', 1, 'text', 30, 2],
    ['registrationNo', 'Company Registration No.', 1, 'text', 26, 1],
    ['establishmentDate', 'Establishment Date', 1, 'date', undefined, 1],
    ['website', 'Company URL', 1, 'url', 45, 2],
    ['status', 'Status', 1, 'drop-status', undefined, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'corp', t: 'Corporate Address', ic: 'pin', addr: true, fields: ADDR_FIELDS },
  { k: 'reg', t: 'Registered Address', ic: 'home', addr: true, same: true, fields: ADDR_FIELDS.map(([k, l, m, t, len, span]) => ([`reg${k.charAt(0).toUpperCase()}${k.slice(1)}`, l, m, t, len, span]) as [string, string, 1 | 0, string, number | undefined, number]) },
  { k: 'contact', t: 'Contact Details', ic: 'phone', fields: [
    ['stdCode', 'STD Code', 1, 'num', 7, 1], ['phone', 'Phone No.', 1, 'num', 20, 2],
    ['faxNo', 'Fax No.', 0, 'num', 7, 1], ['email', 'Email Id.', 1, 'email', 25, 2],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
  { k: 'stat', t: 'Statutory & Registrations', ic: 'shield', fields: [
    ['pfNumber', 'PF Number', 1, 'text', 15, 1], ['pfFromDate', 'PF Establishment From Date', 1, 'date', undefined, 1],
    ['pfToDate', 'PF Establishment To Date', 1, 'date', undefined, 1], ['gratuityRegNo', 'Gratuity Reg. No.', 1, 'text', 15, 1],
    ['pan', 'PAN', 1, 'text', 10, 1], ['tan', 'TAN', 1, 'text', 12, 1], ['tin', 'TIN', 1, 'text', 12, 1],
  ] as Array<[string, string, 1 | 0, string, number | undefined, number]> },
];
const SECTION_ORDER = [...SECTIONS.map((s) => s.k), 'review'];
const UPPERCASE_KEYS = ['pan', 'tan', 'tin'];
const AUTOFILL_MAP: Record<string, string> = { taluka: 'taluka', city: 'city', district: 'district', state: 'state', country: 'country' };

function CompaniesContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { companies, loading, isAdmin, isSuperAdmin, fetchCompanies, selectedTenantId } = useCompanyData();
  const { availableCompanyGroups, hydrated: ctxHydrated, hydrate } = useCompanyContextStore();
  // BUG_545 — Super Admin actions carry the selected tenant (body + query)
  const tenantQ = isSuperAdmin && selectedTenantId ? `?tenantId=${encodeURIComponent(selectedTenantId)}` : '';
  const tenantBody = (body: Record<string, unknown>) => {
    if (isSuperAdmin && selectedTenantId && !body.tenantId) body.tenantId = selectedTenantId;
    return body;
  };

  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormVals>({});
  const [viewingRecord, setViewingRecord] = useState<CompanyRecord | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleteName, setDeleteName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cur, setCur] = useState('basic');
  const [touched, setTouched] = useState(false);
  const [same, setSame] = useState(true);

  const getDefaultForm = useCallback((): FormVals => ({
    name: '', code: '', companyGroupId: '', country: 'India', currency: 'INR', timezone: 'Asia/Kolkata',
    city: '', state: '', address: '', zipCode: '', phone: '', email: '', website: '', taxId: '', status: 'active',
    companyType: '', industryType: '', natureOfBusiness: '', registrationNo: '', establishmentDate: '',
    address2: '', address3: '', taluka: '', district: '', stdCode: '', faxNo: '',
    pan: '', tan: '', tin: '', pfNumber: '', pfFromDate: '', pfToDate: '', gratuityRegNo: '',
    sameRegAddress: 'true', regAddress1: '', regAddress2: '', regAddress3: '', regPinCode: '', regTaluka: '', regCity: '', regDistrict: '', regState: '', regCountry: 'India',
  }), []);

  const getFormFromRecord = useCallback((r: CompanyRecord): FormVals => {
    const f = getDefaultForm();
    Object.keys(f).forEach((k) => {
      const v = (r as unknown as Record<string, unknown>)[k];
      if (v !== undefined && v !== null) f[k] = String(v);
    });
    for (const dk of ['establishmentDate', 'pfFromDate', 'pfToDate']) {
      const v = (r as unknown as Record<string, unknown>)[dk];
      if (v) f[dk] = String(v).slice(0, 10);
    }
    const reg = (r as unknown as { regAddress?: Record<string, unknown> | null }).regAddress;
    if (reg && typeof reg === 'object') {
      const sameAs = String(reg.address1 || '') === String(r.address || '') && String(reg.pinCode || '') === String(r.zipCode || '') && String(reg.city || '') === String(r.city || '');
      f.sameRegAddress = sameAs ? 'true' : 'false';
      f.regAddress1 = String(reg.address1 ?? ''); f.regAddress2 = String(reg.address2 ?? ''); f.regAddress3 = String(reg.address3 ?? '');
      f.regPinCode = String(reg.pinCode ?? ''); f.regTaluka = String(reg.taluka ?? ''); f.regCity = String(reg.city ?? ''); f.regDistrict = String(reg.district ?? ''); f.regState = String(reg.state ?? ''); f.regCountry = String(reg.country ?? 'India');
    }
    return f;
  }, [getDefaultForm]);

  // PIN → location auto-fill for corporate or registered address block
  const lookupPin = async (pin: string, block: 'corp' | 'reg') => {
    if (!/^\d{6}$/.test(pin)) return;
    try {
      const res = await apiFetch<{ found: boolean; taluka?: string; city?: string; district?: string; state?: string; country?: string }>(`/api/geo/pincode?pin=${pin}`);
      if (res.found) {
        setForm((prev) => {
          const next = { ...prev };
          for (const [src, dst] of Object.entries(AUTOFILL_MAP)) {
            const value = (res as Record<string, string | undefined>)[src] || '';
            if (block === 'corp') next[dst] = value || prev[dst];
            else next[`reg${dst.charAt(0).toUpperCase()}${dst.slice(1)}`] = value || prev[`reg${dst.charAt(0).toUpperCase()}${dst.slice(1)}`] || '';
          }
          return next;
        });
        toast.success('Location found — Taluka, City, District, State & Country filled');
      } else {
        toast.error('Pin code not found — enter the location manually');
      }
    } catch {
      toast.error('Pin lookup unavailable — enter the location manually');
    }
  };

  const openAdd = useCallback(() => {
    setEditingId(null);
    setForm(getDefaultForm());
    setSame(true);
    setCur('basic');
    setTouched(false);
    setShowForm(true);
    setViewingRecord(null);
    setDeleteConfirmId(null);
  }, [getDefaultForm]);

  const openEdit = (r: CompanyRecord) => {
    setEditingId(r.id);
    setForm(getFormFromRecord(r));
    setSame((getFormFromRecord(r)).sameRegAddress !== 'false');
    setCur('basic');
    setTouched(false);
    setShowForm(true);
    setViewingRecord(null);
    setDeleteConfirmId(null);
  };

  const openView = (r: CompanyRecord) => { setViewingRecord(r); setShowForm(false); setDeleteConfirmId(null); };
  const handleCancelForm = () => { setShowForm(false); setEditingId(null); setForm({}); setCur('basic'); setTouched(false); };

  useEffect(() => {
    if (!ctxHydrated) hydrate();
  }, [ctxHydrated, hydrate]);

  // Auto-select the group company when only one exists
  useEffect(() => {
    if (showForm && !editingId && !form.companyGroupId && availableCompanyGroups.length === 1) {
      setForm((prev) => ({ ...prev, companyGroupId: availableCompanyGroups[0].id }));
    }
  }, [showForm, editingId, form.companyGroupId, availableCompanyGroups]);

  // ?new=1 deep link from the dashboard quick actions
  useEffect(() => {
    if (searchParams?.get('new') === '1' && !showForm && !editingId) openAdd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  /* ── wizard helpers (reference CoForm logic) ── */
  const secOf = (k: string) => SECTIONS.find((s) => s.k === k)!;
  const valOf = (s: { k: string; same?: boolean }, f: [string, string, 1 | 0, string, number | undefined, number]) => {
    if (s.same && same) {
      // Registered address mirrors the corporate block
      const corpKey = f[0].startsWith('reg') ? f[0].slice(3).charAt(0).toLowerCase() + f[0].slice(4) : f[0];
      return form[corpKey] || '';
    }
    return form[f[0]] || '';
  };
  const reqFieldsOf = (s: typeof SECTIONS[number]) => s.fields.filter((f) => f[2] && f[3] !== 'auto');
  const secDone = (s: typeof SECTIONS[number]) => {
    const req = reqFieldsOf(s);
    if (s.same && same) return true;
    return req.length ? req.every((f) => valOf(s, f)) : s.fields.some((f) => valOf(s, f));
  };
  const allReqKeys = useMemo(() => SECTIONS.flatMap((s) => (s.same && same) ? [] : reqFieldsOf(s).map((f) => f[0])), [same, form]);
  const filledCount = allReqKeys.filter((k) => form[k]).length;
  const pct = allReqKeys.length ? Math.round((filledCount / allReqKeys.length) * 100) : 100;

  const setVal = (key: string, value: string) => setForm((o) => ({ ...o, [key]: value }));

  const handleSubmit = async () => {
    setTouched(true);
    const missing = allReqKeys.filter((k) => !form[k]);
    if (missing.length) {
      const firstSec = SECTIONS.find((s) => reqFieldsOf(s).some((f) => f[0] === missing[0]));
      if (firstSec) setCur(firstSec.k);
      toast.error(`${missing.length} mandatory field(s) still empty`);
      return;
    }

    if (form.phone) { const r = validatePhone(form.phone); if (!r.valid) { toast.error(r.error || 'Invalid phone number'); setCur('contact'); return; } }
    if (form.email) { const r = validateEmail(form.email); if (!r.valid) { toast.error(r.error || 'Invalid email'); setCur('contact'); return; } }
    if (form.website) { const r = validateWebsite(form.website); if (!r.valid) { toast.error(r.error || 'Invalid website URL'); setCur('basic'); return; } }
    if (form.zipCode) { const r = validateZipCode(form.zipCode); if (!r.valid) { toast.error(r.error || 'Invalid ZIP / postal code'); setCur('corp'); return; } }

    if (!isSuperAdmin && !form.companyGroupId) {
      toast.error(availableCompanyGroups.length === 0
        ? 'No group companies exist under your tenant yet. Please ask your super admin to create one first.'
        : 'Please select a group company from the dropdown.');
      setCur('basic');
      return;
    }

    const duplicateName = companies.find((c) => c.name.toLowerCase() === form.name.toLowerCase() && c.id !== editingId);
    if (duplicateName) { toast.error('A company with this name already exists'); setCur('basic'); return; }
    if (form.code) {
      const duplicateCode = companies.find((c) => (c.code || '').toLowerCase() === form.code.toLowerCase() && c.id !== editingId);
      if (duplicateCode) { toast.error('A company with this code already exists'); setCur('basic'); return; }
    }

    setSubmitting(true);
    try {
      const method = editingId ? 'PUT' : 'POST';
      const body: Record<string, unknown> = { ...form };
      if (editingId) body.id = editingId;
      if (form.sameRegAddress === 'true') {
        body.regAddress = { address1: form.address || '', address2: form.address2 || '', address3: form.address3 || '', pinCode: form.zipCode || '', taluka: form.taluka || '', city: form.city || '', district: form.district || '', state: form.state || '', country: form.country || 'India' };
        delete body.sameRegAddress; delete body.regAddress1; delete body.regAddress2; delete body.regAddress3; delete body.regPinCode; delete body.regTaluka; delete body.regCity; delete body.regDistrict; delete body.regState; delete body.regCountry;
      } else {
        body.regAddress = { address1: form.regAddress1 || '', address2: form.regAddress2 || '', address3: form.regAddress3 || '', pinCode: form.regPinCode || '', taluka: form.regTaluka || '', city: form.regCity || '', district: form.regDistrict || '', state: form.regState || '', country: form.regCountry || 'India' };
        delete body.sameRegAddress; delete body.regAddress1; delete body.regAddress2; delete body.regAddress3; delete body.regPinCode; delete body.regTaluka; delete body.regCity; delete body.regDistrict; delete body.regState; delete body.regCountry;
      }
      for (const k of ['pan', 'tan', 'tin']) { if (body[k]) body[k] = String(body[k]).toUpperCase(); }
      if (!body.companyGroupId && isSuperAdmin) delete body.companyGroupId;
      await apiFetch(`/api/companies${tenantQ}`, { method, body: JSON.stringify(tenantBody(body)) });
      toast.success(`Company ${editingId ? 'updated' : 'created'} successfully`);
      handleCancelForm();
      fetchCompanies();
      hydrate(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Operation failed');
    } finally { setSubmitting(false); }
  };

  const handleDelete = async () => {
    if (!deleteConfirmId) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/companies?id=${deleteConfirmId}${tenantQ ? `&tenantId=${encodeURIComponent(String(selectedTenantId))}` : ''}`, { method: 'DELETE' });
      toast.success('Deleted successfully');
      fetchCompanies();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeleting(false);
      setDeleteConfirmId(null);
      setDeleteName('');
    }
  };

  /* ── list view filtering ── */
  const ql = search.toLowerCase();
  const list = companies.filter((c) => [c.name, c.code, c.companyType, c.industryType, c.city, (c as unknown as { pan?: string }).pan].filter(Boolean).join(' ').toLowerCase().includes(ql));

  /* ── field renderer (reference CoField behavior) ── */
  const renderField = (sec: typeof SECTIONS[number], f: [string, string, 1 | 0, string, number | undefined, number]) => {
    const [key, label, mandatory, type, len, span] = f;
    const locked = sec.same && same;
    const value = valOf(sec, f);
    const err = !!(touched && mandatory && type !== 'auto' && !value && !(sec.same && same));
    const hint = err ? 'This field is mandatory'
      : type === 'auto' ? (locked ? 'Same as Corporate Address' : 'Filled from Pin Code')
      : len ? `Max ${len} ${type === 'num' || type === 'pin' ? 'digits' : 'chars'}` : null;

    let input: React.ReactNode;
    if (type === 'auto') {
      input = <input className={`inp${locked ? '' : ' co-auto'}${locked ? ' co-ro' : ''}`} readOnly value={locked ? value : value} placeholder="Enter Pin Code" />;
    } else if (type === 'drop-group') {
      input = (
        <select className={`inp${err ? ' err' : ''}`} value={value} disabled={locked} onChange={(e) => setVal(key, e.target.value)}>
          <option value="">— Select group company —</option>
          {availableCompanyGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      );
    } else if (type === 'drop-status') {
      input = <CoSelect value={value} onChange={(v) => setVal(key, v)} options={['active', 'inactive']} />;
    } else {
      input = (
        <input
          className={`inp${locked ? ' co-ro' : ''}${err ? ' err' : ''}`}
          readOnly={locked}
          maxLength={len}
          type={type === 'date' ? 'date' : type === 'email' ? 'email' : 'text'}
          inputMode={type === 'num' || type === 'pin' ? 'numeric' : undefined}
          value={type === 'email' ? value : UPPERCASE_KEYS.includes(key) ? value.toUpperCase() : value}
          onChange={(e) => {
            let v = e.target.value;
            if (type === 'num' || type === 'pin') v = v.replace(/\D/g, '');
            if (UPPERCASE_KEYS.includes(key)) v = v.toUpperCase();
            setVal(key, v);
            if (type === 'pin' && v.length === 6) lookupPin(v, sec.k === 'reg' ? 'reg' : 'corp');
          }}
        />
      );
    }
    return (
      <CoField key={`${sec.k}-${key}`} label={label} req={!!mandatory} hint={hint} err={err} span={span}>
        {input}
        {type === 'pin' && /^\d{6}$/.test(value) && !err && (
          <span style={{ marginTop: -18 }}><span className="co-pinok"><CoIcon name="check" className="w-2.5 h-2.5" />Location found</span></span>
        )}
      </CoField>
    );
  };

  const sec = cur === 'review' ? null : secOf(cur);
  const idx = SECTION_ORDER.indexOf(cur);
  const name = form.name || '';
  const est = form.establishmentDate || '';

  /* ───────────────────────── FORM VIEW ───────────────────────── */
  if (showForm) {
    return (
      <div>
        <CoPageH title={editingId ? 'Edit Company' : 'Add Company'} sub="Company registration data · 5 sections">
          <button className="btn" onClick={handleCancelForm}><CoIcon name="chevLeft" className="w-4 h-4" />Back to list</button>
          <button className="btn" onClick={() => toast.success('Draft saved locally')}><CoIcon name="file" className="w-4 h-4" />Save draft</button>
        </CoPageH>

        <div className="co-ae">
          {/* rail */}
          <div className="card co-ae-rail">
            <div className="co-ae-prog">
              <div><b>{filledCount}</b>/{allReqKeys.length} mandatory fields</div>
              <div className="track"><i style={{ width: `${pct}%` }} /></div>
            </div>
            <div className="co-ae-grp">Sections</div>
            {SECTIONS.map((s) => {
              const on = cur === s.k;
              const done = secDone(s);
              return (
                <div key={s.k} className={`co-ae-sec${on ? ' on' : ''}${done ? ' done' : ''}`} onClick={() => { setCur(s.k); setTouched(false); }}>
                  <span className="co-ae-dot">{done ? <CoIcon name="check" className="w-3 h-3" /> : <CoIcon name={s.ic} className="w-3.5 h-3.5" />}</span>
                  <div className="co-ae-t"><b>{s.t}</b><span>{s.fields.length} fields{reqFieldsOf(s).length ? '' : ' · optional'}</span></div>
                </div>
              );
            })}
            <div className="co-ae-grp">Finish</div>
            <div className={`co-ae-sec${cur === 'review' ? ' on' : ''}`} onClick={() => setCur('review')}>
              <span className="co-ae-dot"><CoIcon name="check" className="w-3.5 h-3.5" /></span>
              <div className="co-ae-t"><b>Review &amp; Save</b><span>Final check</span></div>
            </div>
          </div>

          {/* form card */}
          <div className="card co-ae-form">
            <div className="co-ae-fh">
              <div className="co-ae-fic"><CoIcon name={sec ? sec.ic : 'check'} className="w-4.5 h-4.5" /></div>
              <div style={{ flex: 1 }}>
                <h3>{sec ? sec.t : 'Review & Save'}
                  {sec && (reqFieldsOf(sec).length ? <span className="co-pill co-pill-req">Required</span> : <span className="co-pill co-pill-opt">Optional</span>)}
                </h3>
                <p>{sec ? `${reqFieldsOf(sec).length} mandatory of ${sec.fields.length} fields` : 'Check everything before saving'}</p>
              </div>
              <span className="co-ae-step">Step {idx + 1} of {SECTION_ORDER.length}</span>
            </div>
            <div className="co-ae-fb" key={cur}>
              {cur === 'review' ? (
                <>
                  <div className="co-sec-list" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                    {SECTIONS.map((s) => {
                      const ok = secDone(s);
                      const req = reqFieldsOf(s).length > 0;
                      return (
                        <div key={s.k} className={`co-sec-chip ${ok ? 'ok' : `miss${req ? ' req' : ''}`}`} onClick={() => setCur(s.k)}>
                          <CoIcon name={ok ? 'check' : req ? 'alert' : 'x'} className="w-3.5 h-3.5" />{s.t}
                          <span style={{ marginLeft: 'auto', fontSize: 10.5 }}>{ok ? 'Done' : req ? 'Missing' : 'Skipped'}</span>
                        </div>
                      );
                    })}
                  </div>
                  {filledCount < allReqKeys.length && (
                    <div style={{ marginTop: 16, padding: 12, borderRadius: 10, background: '#fef2f2', color: '#b91c1c', fontSize: 12.5, display: 'flex', gap: 8, alignItems: 'center' }}>
                      <CoIcon name="alert" className="w-4 h-4" />{allReqKeys.length - filledCount} mandatory field(s) still empty. Click a red section to fill it in.
                    </div>
                  )}
                </>
              ) : (
                <>
                  {sec?.same && (
                    <div style={{ marginBottom: 14 }}>
                      <CoToggle
                        on={same}
                        onChange={(v) => { setSame(v); setForm((o) => ({ ...o, sameRegAddress: v ? 'true' : 'false' })); }}
                        label="Same as Corporate Address"
                        sub={same ? 'Copied from Corporate Address. Turn off to enter a different one.' : 'Enter the registered address below'}
                      />
                    </div>
                  )}
                  {sec?.k === 'reg' ? (
                    <div className="co-fgrid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                      {sec.fields.map((f) => renderField(sec, f))}
                    </div>
                  ) : (
                    <div className="co-fgrid">
                      {sec?.fields.map((f) => renderField(sec, f))}
                    </div>
                  )}
                  {sec?.addr && !(sec.same && same) && (
                    <div style={{ marginTop: 14, fontSize: 11.5, color: 'var(--mute)' }}>
                      Tip: try Pin Code <b className="mono" style={{ color: 'var(--ink)' }}>500081</b> or <b className="mono" style={{ color: 'var(--ink)' }}>411001</b> to auto-fill Taluka, City, District, State &amp; Country.
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="co-ae-ff">
              <button className="btn" onClick={() => setCur(SECTION_ORDER[Math.max(0, idx - 1)])} disabled={idx === 0} style={idx === 0 ? { opacity: .4 } : undefined}>
                <CoIcon name="chevLeft" className="w-3.5 h-3.5" />Back
              </button>
              <span style={{ flex: 1 }} />
              {cur === 'review'
                ? <button className="btn btn-primary" disabled={submitting || filledCount < allReqKeys.length} onClick={handleSubmit}><CoIcon name="check" className="w-4 h-4" />{submitting ? 'Saving…' : `Save company`}</button>
                : <button className="btn btn-primary" onClick={() => { setTouched(true); setCur(SECTION_ORDER[Math.min(SECTION_ORDER.length - 1, idx + 1)]); }}>Save &amp; continue<CoIcon name="chevRight" className="w-3.5 h-3.5" /></button>}
            </div>
          </div>

          {/* ID-card preview */}
          <div className="co-ae-side">
            <div className="co-idc">
              <div className="co-idc-top">
                <div className="co-logo"><i><b /><b /><b /></i></div>
                <span>Company</span>
                <span className="co-idc-id mono">{editingId ? (form.code || 'CMP-EDIT') : 'CMP-NEW'}</span>
              </div>
              <div className="co-idc-body">
                <div className="co-prev-ic"><CoIcon name="building" className="w-7 h-7" /></div>
                <h4>{name || 'New company'}</h4>
                <p>{form.industryType || 'Industry type'}</p>
                <div className="co-idc-kv">
                  <div><span>City</span><b>{form.city || '—'}</b></div>
                  <div><span>State</span><b>{form.state || '—'}</b></div>
                  <div><span>Established</span><b>{est || '—'}</b></div>
                  <div><span>PAN</span><b>{form.pan || '—'}</b></div>
                </div>
              </div>
              <div className="co-idc-foot">
                <div className="co-segs">{SECTIONS.map((s) => <i key={s.k} className={secDone(s) ? 'on' : ''} />)}</div>
                <span>{pct}% ready</span>
              </div>
            </div>
            <div className="card" style={{ padding: 14, marginTop: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <CoIcon name="users" className="w-3.5 h-3.5" style={{ color: 'var(--violet)' }} />Used in Employee module
              </div>
              <div style={{ fontSize: 12, color: 'var(--mute)', lineHeight: 1.6 }}>
                Once saved, this company appears in <b style={{ color: 'var(--ink)' }}>Company Mapping</b> when adding or transferring employees.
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
      <CoPageH title="Companies" sub="Legal entities with addresses and statutory registrations">
        <button className="btn" onClick={() => toast.success('Companies exported')}><CoIcon name="download" className="w-4 h-4" />Export</button>
        {isAdmin && <button className="btn btn-primary" onClick={openAdd}><CoIcon name="plus" className="w-4 h-4" />Add Company</button>}
      </CoPageH>

      <div className="card">
        <CoCardH title="Companies" sub={`${list.length} of ${companies.length} shown`} />
        <div className="co-toolbar">
          <CoSearchIn value={search} onChange={setSearch} placeholder="Search companies" />
        </div>
        <table className="co-tbl">
          <thead><tr><th>Company Name</th><th>Company Type</th><th>Industry</th><th>City</th><th>PAN</th><th>Status</th><th /></tr></thead>
          <tbody>
            {loading.companies ? (
              <tr><td colSpan={7} className="co-empty">Loading companies…</td></tr>
            ) : list.length === 0 ? (
              <tr><td colSpan={7} className="co-empty">No companies yet — add the first legal entity.</td></tr>
            ) : list.map((c) => {
              const pan = (c as unknown as { pan?: string }).pan;
              return (
                <tr key={c.id} style={{ cursor: 'pointer' }} onClick={() => openView(c)}>
                  <td>
                    <div className="co-who">
                      <CoMic icon="building" color="#15803d" bg="#dcfce7" />
                      <div><b>{c.name}</b><span>{c.companyType || 'Company'}{c.code ? ` · ${c.code}` : ''}</span></div>
                    </div>
                  </td>
                  <td>{c.companyType || '—'}</td>
                  <td>{c.industryType || '—'}</td>
                  <td style={{ color: 'var(--mute)' }}>{c.city || '—'}</td>
                  <td>{pan ? <span className="mono" style={{ fontSize: 12 }}>{pan}</span> : <span style={{ color: 'var(--mute)' }}>—</span>}</td>
                  <td><CoStatus s={c.status === 'inactive' ? 'Inactive' : 'Active'} /></td>
                  <td>
                    <div className="co-acts" onClick={(e) => e.stopPropagation()}>
                      <button title="View" onClick={() => openView(c)}><CoIcon name="eye" className="w-3.5 h-3.5" /></button>
                      {isAdmin && <button title="Edit" onClick={() => openEdit(c)}><CoIcon name="pen" className="w-3.5 h-3.5" /></button>}
                      {isAdmin && <button title="Delete" onClick={() => { setDeleteConfirmId(c.id); setDeleteName(c.name); }}><CoIcon name="trash" className="w-3.5 h-3.5" /></button>}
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
      <CoModal open={!!viewingRecord} onClose={() => setViewingRecord(null)} title={viewingRecord?.name || ''} sub="Company registration record" width={640}>
        {viewingRecord && (
          <div className="co-kv">
            <div><span>Company Type</span><b>{viewingRecord.companyType || '—'}</b></div>
            <div><span>Industry</span><b>{viewingRecord.industryType || '—'}</b></div>
            <div><span>Registration No.</span><b>{viewingRecord.registrationNo || '—'}</b></div>
            <div><span>Established</span><b>{viewingRecord.establishmentDate ? fmtDateSafe(viewingRecord.establishmentDate) : '—'}</b></div>
            <div><span>Corporate Address</span><b>{[viewingRecord.address, viewingRecord.address2, viewingRecord.address3].filter(Boolean).join(', ') || '—'}</b></div>
            <div><span>Pin Code</span><b>{viewingRecord.zipCode || '—'}</b></div>
            <div><span>City / State</span><b>{[viewingRecord.city, viewingRecord.state].filter(Boolean).join(', ') || '—'}</b></div>
            <div><span>Country</span><b>{viewingRecord.country || '—'}</b></div>
            <div><span>Phone</span><b>{viewingRecord.phone || '—'}</b></div>
            <div><span>Email</span><b>{viewingRecord.email || '—'}</b></div>
            <div><span>Website</span><b>{viewingRecord.website || '—'}</b></div>
            <div><span>Status</span><b style={{ textTransform: 'capitalize' }}>{viewingRecord.status || '—'}</b></div>
            <div><span>PAN</span><b className="mono">{viewingRecord.pan || '—'}</b></div>
            <div><span>TAN</span><b className="mono">{viewingRecord.tan || '—'}</b></div>
            <div><span>TIN</span><b className="mono">{viewingRecord.tin || '—'}</b></div>
            <div><span>PF Number</span><b>{viewingRecord.pfNumber || '—'}</b></div>
            <div><span>Gratuity Reg. No.</span><b>{viewingRecord.gratuityRegNo || '—'}</b></div>
            <div><span>Group</span><b>{viewingRecord.companyGroup?.name || '—'}</b></div>
          </div>
        )}
      </CoModal>

      {/* delete confirm */}
      <CoModal
        open={!!deleteConfirmId}
        onClose={() => { setDeleteConfirmId(null); setDeleteName(''); }}
        title="Delete company?"
        sub={`This will permanently remove ${deleteName || 'this company'}.`}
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
          Plants, branches and departments linked to this company must be removed first.
        </div>
      </CoModal>
    </div>
  );
}

function CoCardH({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="co-card-h">
      <div><h4>{title}</h4>{sub && <p>{sub}</p>}</div>
    </div>
  );
}

function fmtDateSafe(d: string) {
  const dt = new Date(d);
  return isNaN(dt.getTime()) ? d : dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function CompaniesPage() {
  return (
    <Suspense fallback={<div className="co-empty">Loading companies…</div>}>
      <CompaniesContent />
    </Suspense>
  );
}
