'use client';

/**
 * Company Settings — /company/settings (reference UI port)
 *
 * Reference CoSettings screen: the st layout (sticky st-nav with four tabs —
 * General / ID formats / Mandatory fields / Validations) + st-body cards.
 * Persisted per tenant via /api/company-settings
 * (EmployeeModuleSetting section='company_module').
 */
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { apiFetch } from '@/components/company/useCompanyData';
import {
  useWorldCountries, useWorldTimezones, countryGroups, currencyLabel, currencyOptions,
  findCountry, tzLabel, withCurrent,
} from '@/lib/world-data';
import { COMPANY_MASTERS } from '@/components/company/masters-config';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoField, CoToggle, CoSeg } from '@/components/company/co-ui';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';

type Settings = {
  plantsPerCompany: number;
  branchMustLinkPlant: boolean;
  enableSubDepartments: boolean;
  enableCostCenters: boolean;
  enableContractor: boolean;
  orgDefaults: { fyStart: string; baseCurrency: string; defaultCountry: string; dateFormat: string; timezone: string; weekStartsOn: string };
  idFormats: Record<string, { prefix: string; separator: string; digits: number }>;
  validations: Record<string, boolean | number | string>;
};

const DEFAULTS: Settings = {
  plantsPerCompany: 2,
  branchMustLinkPlant: true,
  enableSubDepartments: true,
  enableCostCenters: true,
  enableContractor: true,
  orgDefaults: { fyStart: 'April', baseCurrency: 'Indian Rupee (INR)', defaultCountry: 'India', dateFormat: 'dd/mm/yyyy', timezone: '(GMT+5:30) Asia/Kolkata', weekStartsOn: 'Monday' },
  idFormats: {},
  validations: {},
};

const FIELD_MATRIX: Array<{ name: string; items: Array<[string, string, boolean]> }> = [
  { name: 'Company', items: [
    ['Company Profile', 'Company Name', true], ['Company Profile', 'Company Type', true], ['Company Profile', 'Industry Type', true], ['Company Profile', 'Nature of Business Activity', true],
    ['Company Profile', 'Company Registration No.', true], ['Company Profile', 'Establishment Date', true], ['Company Profile', 'Company URL', true],
    ['Corporate Address', 'Address 1', true], ['Corporate Address', 'Address 2', false], ['Corporate Address', 'Address 3', false], ['Corporate Address', 'Pin Code', true], ['Corporate Address', 'City', true], ['Corporate Address', 'State', true], ['Corporate Address', 'Country', true],
    ['Contact Details', 'STD Code', true], ['Contact Details', 'Phone No.', true], ['Contact Details', 'Fax No.', false], ['Contact Details', 'Email Id.', true],
    ['Statutory & Registrations', 'PF Number', true], ['Statutory & Registrations', 'PAN', true], ['Statutory & Registrations', 'TAN', true], ['Statutory & Registrations', 'TIN', true], ['Statutory & Registrations', 'Gratuity Reg. No.', true],
  ] },
  { name: 'Plant', items: [
    ['Plant Details', 'Plant Name', true], ['Plant Details', 'Establishment Date', true],
    ['Plant Address', 'Address 1', true], ['Plant Address', 'Pin Code', true], ['Plant Address', 'Taluka', true], ['Plant Address', 'City', true], ['Plant Address', 'District', true], ['Plant Address', 'State', true], ['Plant Address', 'Country', true],
    ['Contact', 'STD Code', true], ['Contact', 'Phone No.', true], ['Contact', 'Email Id.', true], ['Contact', 'Contact Person', true], ['Contact', 'Mobile Number', true],
    ['Statutory', 'PF Sub Code', true], ['Statutory', 'Prof. Tax Reg. No.', true], ['Statutory', 'LWF Reg.', true], ['Statutory', 'TIN Number', true],
    ['Licences & Policies', 'Licence Numbers', false],
  ] },
  { name: 'Branch', items: [
    ['Branch Details', 'Branch Code', true], ['Branch Details', 'Branch Name', true], ['Branch Details', 'Linked Plant', true], ['Branch Details', 'Establishment Date', true],
    ['Branch Address', 'Address 1', true], ['Branch Address', 'Pin Code', true], ['Branch Address', 'City', true], ['Branch Address', 'State', true], ['Branch Address', 'Country', true],
    ['Contact', 'Phone No.', true], ['Contact', 'Email Id.', true], ['Contact', 'Contact Person', true], ['Contact', 'Mobile Number', true],
    ['Statutory', 'ESI Number', false], ['Statutory', 'Prof Tax Registration Number', false], ['Statutory', 'GST Number', false], ['Statutory', 'Shops & Establishment Number', false],
  ] },
];

export default function CompanySettingsPage() {
  // BUG_545 / BUG_553 — settings are per tenant; a Super Admin carries the
  // selected tenant so the Employee module (GET /api/company-settings) reads
  // the same ID formats / toggles / validations the admin saved here.
  const { user } = useAuthStore();
  const isSuperAdmin = (user?.role || 'employee').toLowerCase() === 'super_admin';
  const { selectedTenantId, tenant, availableTenants } = useCompanyContextStore();
  const tenantLabel = tenant?.name || (isSuperAdmin && selectedTenantId ? (availableTenants.find((t) => t.id === selectedTenantId)?.name || '') : '');
  const settingsUrl = () => {
    const p = new URLSearchParams();
    if (isSuperAdmin && selectedTenantId) p.set('tenantId', selectedTenantId);
    const qs = p.toString();
    return qs ? `/api/company-settings?${qs}` : '/api/company-settings';
  };
  const [tab, setTab] = useState<'general' | 'ids' | 'fields' | 'val'>('general');
  const [m, setM] = useState('Company');
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  // World reference data — countries & currencies from the free dr5hn dataset
  // (via /api/world/countries with a bundled fallback), time zones from the
  // browser's own Intl IANA database. Built client-side after hydration so
  // SSR markup stays identical.
  const { countries, state: worldState } = useWorldCountries();
  const tzGroups = useWorldTimezones();
  const countryOpts = useMemo(() => countryGroups(countries), [countries]);
  const selCountry = findCountry(countries, s.orgDefaults.defaultCountry);
  const curCount = useMemo(() => new Set(countries.map((c) => c.cur).filter(Boolean)).size, [countries]);
  const currencyOpts = useMemo(
    () => withCurrent(currencyOptions(countries), s.orgDefaults.baseCurrency),
    [countries, s.orgDefaults.baseCurrency]
  );
  const tzAll = useMemo(() => tzGroups.flatMap((g) => g.zones), [tzGroups]);
  const tzKnown = tzAll.includes(s.orgDefaults.timezone);
  const worldHint = (() => {
    if (worldState === 'error') return 'World dataset unavailable — keeping the saved value';
    if (worldState !== 'ready' || !countries.length) return 'Loading world countries…';
    if (selCountry) return `${selCountry.em} ${selCountry.n} · calling code ${selCountry.ph} · auto-syncs currency & time zone below`;
    return `${countries.length} world countries — picking one auto-syncs currency & time zone`;
  })();

  // Picking a country auto-syncs the base currency and the primary time zone
  // (both stay freely editable afterwards). Saved value shapes never change.
  const onCountryChange = (name: string) => {
    const c = findCountry(countries, name);
    setS((o) => {
      const od = { ...o.orgDefaults, defaultCountry: name };
      if (c) {
        const cur = currencyLabel(c.cur, c.curN);
        if (cur) od.baseCurrency = cur;
        const zl = tzLabel(c.tz);
        if (zl) od.timezone = zl;
      }
      return { ...o, orgDefaults: od };
    });
    if (c) toast(`Currency & time zone synced from ${c.n} — Save changes to keep them`);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch<{ settings: Settings }>(settingsUrl());
        if (cancelled) return;
        setS({ ...DEFAULTS, ...res.settings, orgDefaults: { ...DEFAULTS.orgDefaults, ...(res.settings?.orgDefaults || {}) }, idFormats: { ...(res.settings?.idFormats || {}) }, validations: { ...(res.settings?.validations || {}) } });
      } catch {
        if (!cancelled) toast.error('Failed to load settings — showing defaults');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // settingsUrl depends on the selected tenant (Super Admin) — reload on switch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTenantId, isSuperAdmin]);

  const save = async () => {
    setSaving(true);
    try {
      await apiFetch(settingsUrl(), { method: 'PUT', body: JSON.stringify({ ...s, mandatoryOverrides: overrides }) });
      toast.success('Settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const setIdFormat = (key: string, patch: Partial<{ prefix: string; separator: string; digits: number }>, def?: { prefix: string; separator: string; digits: number }) => {
    setS((o) => {
      const base = o.idFormats?.[key] || def || { prefix: 'CC', separator: '-', digits: 3 };
      return { ...o, idFormats: { ...o.idFormats, [key]: { ...base, ...patch } } };
    });
  };

  const idMasters = COMPANY_MASTERS.filter((mm) => mm.fields.some((f) => f.type === 'auto'));

  return (
    <div>
      <CoPageH title="Company Settings" sub={`ID formats, structure limits, mandatory fields and validations${tenantLabel ? ` · ${tenantLabel}` : ''}`}>
        <button className="btn btn-primary" onClick={save} disabled={saving || loading}><CoIcon name="check" className="w-4 h-4" />{saving ? 'Saving…' : 'Save changes'}</button>
      </CoPageH>

      <div className="co-st">
        <div className="card co-st-nav">
          {([
            ['general', 'General', 'settings'],
            ['ids', 'ID formats', 'hash'],
            ['fields', 'Mandatory fields', 'check'],
            ['val', 'Validations', 'shield'],
          ] as Array<['general' | 'ids' | 'fields' | 'val', string, string]>).map(([k, l, ic]) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              <CoIcon name={ic} className="w-4 h-4" />{l}
            </button>
          ))}
        </div>

        <div className="co-st-body">
          {tab === 'general' && (
            <>
              <div className="card">
                <div className="co-card-h"><div><h4>Organisation defaults</h4><p>World dataset · used by every module unless overridden{worldState === 'ready' && countries.length ? ` · ${countries.length} countries / ${curCount} currencies / ${tzAll.length || '…'} time zones` : ' · loading world data…'}</p></div></div>
                <div className="co-card-b"><div className="co-fgrid">
                  <CoField label="Financial year starts" req>
                    <select className="inp" value={s.orgDefaults.fyStart} onChange={(e) => setS((o) => ({ ...o, orgDefaults: { ...o.orgDefaults, fyStart: e.target.value } }))}>
                      {['April', 'January', 'July', 'October'].map((o) => <option key={o}>{o}</option>)}
                    </select>
                  </CoField>
                  <CoField label="Base currency" req hint={selCountry ? 'Auto-synced from the selected country — override freely' : 'All world currencies (ISO 4217)'}>
                    <select className="inp" value={s.orgDefaults.baseCurrency} onChange={(e) => setS((o) => ({ ...o, orgDefaults: { ...o.orgDefaults, baseCurrency: e.target.value } }))}>
                      {currencyOpts.map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  </CoField>
                  <CoField label="Default country" req hint={worldHint}>
                    <select className="inp" value={s.orgDefaults.defaultCountry} onChange={(e) => onCountryChange(e.target.value)}>
                      {!countryOpts.length && <option value={s.orgDefaults.defaultCountry}>{s.orgDefaults.defaultCountry}</option>}
                      {countryOpts.map((g) => (
                        <optgroup key={g.region} label={`${g.region} · ${g.items.length}`}>
                          {g.items.map((c) => <option key={c.c2} value={c.n}>{`${c.em} ${c.n}`}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  </CoField>
                  <CoField label="Date format" req>
                    <select className="inp" value={s.orgDefaults.dateFormat} onChange={(e) => setS((o) => ({ ...o, orgDefaults: { ...o.orgDefaults, dateFormat: e.target.value } }))}>
                      {['dd/mm/yyyy', 'dd MMM yyyy', 'mm/dd/yyyy'].map((o) => <option key={o}>{o}</option>)}
                    </select>
                  </CoField>
                  <CoField label="Time zone" req hint={tzGroups.length ? `${tzAll.length} world time zones (IANA) · grouped by GMT offset` : 'Loading world time zones…'}>
                    <select className="inp" value={s.orgDefaults.timezone} onChange={(e) => setS((o) => ({ ...o, orgDefaults: { ...o.orgDefaults, timezone: e.target.value } }))}>
                      {!tzKnown && <option value={s.orgDefaults.timezone}>{s.orgDefaults.timezone}</option>}
                      {tzGroups.map((g) => (
                        <optgroup key={g.offsetLabel} label={g.offsetLabel}>
                          {g.zones.map((z) => <option key={z} value={z}>{z}</option>)}
                        </optgroup>
                      ))}
                    </select>
                  </CoField>
                  <CoField label="Week starts on">
                    <select className="inp" value={s.orgDefaults.weekStartsOn} onChange={(e) => setS((o) => ({ ...o, orgDefaults: { ...o.orgDefaults, weekStartsOn: e.target.value } }))}>
                      {['Monday', 'Sunday'].map((o) => <option key={o}>{o}</option>)}
                    </select>
                  </CoField>
                </div></div>
              </div>
              <div className="card">
                <div className="co-card-h"><div><h4>Structure limits</h4><p>How many entities each company may hold</p></div></div>
                <div className="co-card-b">
                  <div className="co-tog-row" style={{ cursor: 'default' }}>
                    <div><div className="co-tog-l">Maximum plants per company</div><div className="co-tog-s">Applies when creating plants — existing plants stay editable</div></div>
                    <CoSeg value={String(s.plantsPerCompany)} onChange={(v) => setS((o) => ({ ...o, plantsPerCompany: Number(v) }))} options={['1', '2', '3', '5']} />
                  </div>
                  <CoToggle locked on label="Branch must be linked to a plant" sub="Locked: branches always link to a plant" onChange={() => {}} />
                  <CoToggle on={s.enableSubDepartments} onChange={(v) => setS((o) => ({ ...o, enableSubDepartments: v }))} label="Enable sub departments" />
                  <CoToggle on={s.enableCostCenters} onChange={(v) => setS((o) => ({ ...o, enableCostCenters: v }))} label="Enable cost centers" sub="Used by Payroll costing" />
                  <CoToggle on={s.enableContractor} onChange={(v) => setS((o) => ({ ...o, enableContractor: v }))} label="Enable contractor master" sub="For contract labour supplied by vendors" />
                </div>
              </div>
            </>
          )}

          {tab === 'ids' && (
            <div className="card">
              <div className="co-card-h"><div><h4>Auto-generated IDs</h4><p>Format for every master with a system ID · max length 10</p></div></div>
              <table className="co-tbl flat">
                <thead><tr><th>Master</th><th>Prefix</th><th>Separator</th><th>Digits</th><th>Next ID</th></tr></thead>
                <tbody>
                  {idMasters.map((mm) => {
                    const cfg = s.idFormats?.[mm.key] || { prefix: mm.prefix, separator: '-', digits: 3 };
                    const id = `${cfg.prefix}${cfg.separator}${'1'.padStart(cfg.digits, '0')}`;
                    const bad = id.length > 10;
                    return (
                      <tr key={mm.key}>
                        <td><b>{mm.one}</b></td>
                        <td><input className="inp mono co-mini-in" maxLength={4} value={cfg.prefix} onChange={(e) => setIdFormat(mm.key, { prefix: e.target.value.toUpperCase() }, { prefix: mm.prefix, separator: '-', digits: 3 })} /></td>
                        <td>
                          <div className="co-mini-seg">
                            {[['-', '-'], ['/', '/'], ['', 'none']].map(([val, l]) => (
                              <button key={l} className={cfg.separator === val ? 'on' : ''} onClick={() => setIdFormat(mm.key, { separator: val }, { prefix: mm.prefix, separator: '-', digits: 3 })}>{l}</button>
                            ))}
                          </div>
                        </td>
                        <td>
                          <div className="co-mini-seg">
                            {['3', '4', '5'].map((d) => (
                              <button key={d} className={String(cfg.digits) === d ? 'on' : ''} onClick={() => setIdFormat(mm.key, { digits: Number(d) }, { prefix: mm.prefix, separator: '-', digits: 3 })}>{d}</button>
                            ))}
                          </div>
                        </td>
                        <td>
                          <span className="co-idb" style={bad ? { color: '#dc2626', background: '#fef2f2', borderColor: '#fecaca' } : undefined}>{id}</span>
                          {bad && <span style={{ fontSize: 11, color: '#dc2626', marginLeft: 6 }}>exceeds 10</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'fields' && (
            <div className="card">
              <div className="co-card-h">
                <div><h4>Mandatory fields</h4><p>Fields marked M in the master document are locked as mandatory</p></div>
                <CoSeg value={m} onChange={setM} options={FIELD_MATRIX.map((f) => f.name)} />
              </div>
              <table className="co-tbl flat">
                <thead><tr><th>Section</th><th>Field</th><th>Doc</th><th>Mandatory</th></tr></thead>
                <tbody>
                  {FIELD_MATRIX.find((f) => f.name === m)!.items.map(([section, field, docMandatory]) => {
                    const key = `${m}.${field}`;
                    const on = docMandatory || !!overrides[key];
                    return (
                      <tr key={key}>
                        <td style={{ color: 'var(--mute)', fontSize: 12 }}>{section}</td>
                        <td>
                          <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: 600 }}>
                            {docMandatory && <CoIcon name="lock" className="w-3 h-3" style={{ color: 'var(--mute-2)' }} />}{field}
                          </span>
                        </td>
                        <td><span className="co-pill" style={docMandatory ? { background: '#fef2f2', color: '#dc2626' } : { background: 'var(--line-2)', color: 'var(--mute)' }}>{docMandatory ? 'M' : 'NM'}</span></td>
                        <td>
                          <span
                            className={`co-tog${on ? ' on' : ''}`}
                            style={{ opacity: docMandatory ? .55 : 1, cursor: docMandatory ? 'not-allowed' : 'pointer', display: 'inline-block' }}
                            onClick={() => !docMandatory && setOverrides((o) => ({ ...o, [key]: !on }))}
                          ><i /></span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'val' && (
            <>
              <div className="card">
                <div className="co-card-h"><div><h4>Address</h4><p>Pin-code auto-fill behaviour</p></div></div>
                <div className="co-card-b">
                  <CoToggle locked on label="Auto-fill Taluka, City, District, State, Country from Pin Code" sub="Locked" onChange={() => {}} />
                  <CoToggle on={s.validations.allowManualLocation !== false} onChange={(v) => setS((o) => ({ ...o, validations: { ...o.validations, allowManualLocation: v } }))} label="Allow manual edit of auto-filled location" sub="When the pin code lookup finds no match" />
                  <CoToggle on={s.validations.offerSameAsCorporate !== false} onChange={(v) => setS((o) => ({ ...o, validations: { ...o.validations, offerSameAsCorporate: v } }))} label="Offer 'Same as Corporate Address'" sub="Copies corporate address to registered address" />
                </div>
              </div>
              <div className="card">
                <div className="co-card-h"><div><h4>Format validation</h4><p>Applied when saving Company / Plant / Branch records</p></div></div>
                <div className="co-card-b">
                  {[['PAN', 'AAAAA9999A · 10 chars'], ['TAN', 'AAAA99999A'], ['GST Number', '15 chars · state code check'], ['IFSC Code', 'AAAA0XXXXXX · 11 chars'], ['Email Id.', 'Valid domain'], ['Mobile Number', '10 digits']].map(([l, d]) => (
                    <CoToggle key={l} on={s.validations[l] !== false} onChange={(v) => setS((o) => ({ ...o, validations: { ...o.validations, [l]: v } }))} label={l} sub={d} />
                  ))}
                </div>
              </div>
              <div className="card">
                <div className="co-card-h"><div><h4>Registration expiry</h4><p>Reminders for licences & registrations with a To Date</p></div></div>
                <div className="co-card-b"><div className="co-fgrid two">
                  <CoField label="Remind before To Date">
                    <select className="inp" value={String(s.validations.expiryReminderDays ?? 30)} onChange={(e) => setS((o) => ({ ...o, validations: { ...o.validations, expiryReminderDays: Number(e.target.value) } }))}>
                      <option value="15">15 days</option><option value="30">30 days</option><option value="60">60 days</option>
                    </select>
                  </CoField>
                  <CoField label="Notify">
                    <select className="inp" value={String(s.validations.expiryNotify ?? 'Tenant Admin + HR Admin')} onChange={(e) => setS((o) => ({ ...o, validations: { ...o.validations, expiryNotify: e.target.value } }))}>
                      <option>Tenant Admin + HR Admin</option><option>Tenant Admin</option><option>Plant contact person</option>
                    </select>
                  </CoField>
                </div></div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
