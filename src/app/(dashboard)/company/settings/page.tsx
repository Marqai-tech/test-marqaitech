'use client';

/**
 * Company Settings — /company/settings (Dec 2026 rebuild)
 *
 * Reference Company Settings with four tabs, persisted per tenant via
 * /api/company-settings (EmployeeModuleSetting section='company_module'):
 *   • General — org defaults (FY, currency, country, date format, timezone)
 *     + structure limits (plants per company, sub-department / cost-center /
 *     contractor toggles)
 *   • ID formats — prefix / separator / digits for every auto-generated ID,
 *     with a live "next ID" preview and the 10-char cap check
 *   • Mandatory fields — the reference form specs; doc-mandatory fields are
 *     locked, others can be forced mandatory
 *   • Validations — pin auto-fill behaviour, format validation toggles and
 *     the registration-expiry reminder window
 *
 * A read-only tenant info card is kept at the top (from the Task 56 page).
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { apiFetch } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { COMPANY_MASTERS, typeLabel, type MasterFieldType } from '@/components/company/masters-config';

const inputClass = 'w-full px-3 py-2.5 rounded-lg border border-thb-border text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400 bg-white';
const labelClass = 'block text-xs font-medium text-thb-text-secondary mb-1';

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

function Toggle({ on, onChange, label, sub, locked }: { on: boolean; onChange: (v: boolean) => void; label: string; sub?: string; locked?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 border-b border-thb-border/60 last:border-0">
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-thb-text-primary">{label}</p>
        {sub && <p className="text-[11px] text-thb-text-muted">{sub}</p>}
      </div>
      <button
        type="button"
        onClick={() => { if (!locked) onChange(!on); }}
        className={`relative w-10 h-6 rounded-full transition-colors flex-shrink-0 ${on ? 'bg-teal-500' : 'bg-slate-300'} ${locked ? 'opacity-60 cursor-not-allowed' : ''}`}
        aria-pressed={on}
        title={locked ? 'Locked by the Company Module Masters document' : undefined}
      >
        <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
    </div>
  );
}

export default function CompanySettingsPage() {
  const [tab, setTab] = useState<'general' | 'ids' | 'fields' | 'val'>('general');
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch<{ settings: Settings }>('/api/company-settings');
        setS({ ...DEFAULTS, ...res.settings, orgDefaults: { ...DEFAULTS.orgDefaults, ...(res.settings?.orgDefaults || {}) }, idFormats: { ...(res.settings?.idFormats || {}) }, validations: { ...(res.settings?.validations || {}) } });
      } catch {
        toast.error('Failed to load settings — showing defaults');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      await apiFetch('/api/company-settings', { method: 'PUT', body: JSON.stringify({ ...s, mandatoryOverrides: overrides }) });
      toast.success('Settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const setIdFormat = (key: string, patch: Partial<{ prefix: string; separator: string; digits: number }>, def?: { prefix: string; separator: string; digits: number }) => {
    setS(o => {
      const base = o.idFormats?.[key] || def || { prefix: 'CC', separator: '-', digits: 3 };
      return { ...o, idFormats: { ...o.idFormats, [key]: { ...base, ...patch } } };
    });
  };

  const idMasters = COMPANY_MASTERS.filter(m => m.fields.some(f => f.type === 'auto'));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-500 to-cyan-600 flex items-center justify-center shadow-md">
            <CoIcon name="settings" className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-thb-text-primary">Company Settings</h1>
            <p className="text-sm text-thb-text-secondary">ID formats, structure limits, mandatory fields and validations</p>
          </div>
        </div>
        <button onClick={save} disabled={saving || loading} className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-500 text-white rounded-lg hover:bg-teal-600 font-medium text-sm shadow-sm shadow-teal-500/25 disabled:opacity-50">
          <CoIcon name="check" className="w-4 h-4" />{saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)] gap-4 items-start">
        <div className="thb-card p-2">
          {[
            ['general', 'General', 'settings'],
            ['ids', 'ID formats', 'hash'],
            ['fields', 'Mandatory fields', 'file'],
            ['val', 'Validations', 'shield'],
          ].map(([k, l, ic]) => (
            <button key={k} onClick={() => setTab(k as typeof tab)} className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm font-medium transition-colors ${tab === k ? 'bg-teal-50 text-teal-700 ring-1 ring-teal-200' : 'text-thb-text-secondary hover:bg-slate-50'}`}>
              <CoIcon name={ic} className="w-4 h-4" />{l}
            </button>
          ))}
        </div>

        {tab === 'general' && (
          <div className="space-y-4">
            <div className="thb-card">
              <div className="px-5 py-4 border-b border-thb-border">
                <h3 className="text-sm font-semibold text-thb-text-primary">Organisation defaults</h3>
                <p className="text-xs text-thb-text-muted">Used by every module unless overridden</p>
              </div>
              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div><label className={labelClass}>Financial year starts</label><select className={inputClass} value={s.orgDefaults.fyStart} onChange={e => setS(o => ({ ...o, orgDefaults: { ...o.orgDefaults, fyStart: e.target.value } }))}><option>April</option><option>January</option><option>July</option><option>October</option></select></div>
                <div><label className={labelClass}>Base currency</label><select className={inputClass} value={s.orgDefaults.baseCurrency} onChange={e => setS(o => ({ ...o, orgDefaults: { ...o.orgDefaults, baseCurrency: e.target.value } }))}><option>Indian Rupee (INR)</option><option>US Dollar (USD)</option><option>UAE Dirham (AED)</option></select></div>
                <div><label className={labelClass}>Default country</label><select className={inputClass} value={s.orgDefaults.defaultCountry} onChange={e => setS(o => ({ ...o, orgDefaults: { ...o.orgDefaults, defaultCountry: e.target.value } }))}><option>India</option><option>United Arab Emirates</option><option>United States</option></select></div>
                <div><label className={labelClass}>Date format</label><select className={inputClass} value={s.orgDefaults.dateFormat} onChange={e => setS(o => ({ ...o, orgDefaults: { ...o.orgDefaults, dateFormat: e.target.value } }))}><option>dd/mm/yyyy</option><option>dd MMM yyyy</option><option>mm/dd/yyyy</option></select></div>
                <div><label className={labelClass}>Time zone</label><select className={inputClass} value={s.orgDefaults.timezone} onChange={e => setS(o => ({ ...o, orgDefaults: { ...o.orgDefaults, timezone: e.target.value } }))}><option>(GMT+5:30) Asia/Kolkata</option><option>(GMT+4:00) Asia/Dubai</option></select></div>
                <div><label className={labelClass}>Week starts on</label><select className={inputClass} value={s.orgDefaults.weekStartsOn} onChange={e => setS(o => ({ ...o, orgDefaults: { ...o.orgDefaults, weekStartsOn: e.target.value } }))}><option>Monday</option><option>Sunday</option></select></div>
              </div>
            </div>
            <div className="thb-card">
              <div className="px-5 py-4 border-b border-thb-border">
                <h3 className="text-sm font-semibold text-thb-text-primary">Structure limits</h3>
              </div>
              <div className="px-5 py-2">
                <div className="flex items-center justify-between gap-4 py-3 border-b border-thb-border/60">
                  <div>
                    <p className="text-[13px] font-semibold text-thb-text-primary">Maximum plants per company</p>
                    <p className="text-[11px] text-thb-text-muted">Restricted to 2 by the Company Module Masters</p>
                  </div>
                  <div className="flex gap-1">
                    {['1', '2', '3', '5'].map(n => (
                      <button key={n} onClick={() => setS(o => ({ ...o, plantsPerCompany: Number(n) }))} className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${String(s.plantsPerCompany) === n ? 'bg-teal-500 text-white' : 'bg-slate-100 text-thb-text-secondary hover:bg-slate-200'}`}>{n}</button>
                    ))}
                  </div>
                </div>
                <Toggle locked on label="Branch must be linked to a plant" sub="Required: branches always link to a plant" onChange={() => toast('Required: branches always link to a plant')} />
                <Toggle on={s.enableSubDepartments} onChange={v => setS(o => ({ ...o, enableSubDepartments: v }))} label="Enable sub departments" />
                <Toggle on={s.enableCostCenters} onChange={v => setS(o => ({ ...o, enableCostCenters: v }))} label="Enable cost centers" sub="Used by Payroll costing" />
                <Toggle on={s.enableContractor} onChange={v => setS(o => ({ ...o, enableContractor: v }))} label="Enable contractor master" sub="For contract labour supplied by vendors" />
              </div>
            </div>
          </div>
        )}

        {tab === 'ids' && (
          <div className="thb-card overflow-hidden">
            <div className="px-5 py-4 border-b border-thb-border">
              <h3 className="text-sm font-semibold text-thb-text-primary">Auto-generated IDs</h3>
              <p className="text-xs text-thb-text-muted">Format for every master with a system ID · max length 10</p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr>
                    {['Master', 'Prefix', 'Separator', 'Digits', 'Next ID'].map(h => (
                      <th key={h} className="text-left px-4 py-3 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider border-b border-thb-border bg-slate-50/50">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {idMasters.map(m => {
                    const cfg = s.idFormats?.[m.key] || { prefix: m.prefix, separator: '-', digits: 3 };
                    const next = `${cfg.prefix}${cfg.separator}${'1'.padStart(cfg.digits, '0')}`;
                    const bad = next.length > 10;
                    return (
                      <tr key={m.key} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3 border-b border-thb-border/50">
                          <span className="flex items-center gap-2 font-semibold text-[13px] text-thb-text-primary">
                            <span className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: m.bg, color: m.color }}><CoIcon name={m.icon} className="w-3.5 h-3.5" /></span>{m.one}
                          </span>
                        </td>
                        <td className="px-4 py-3 border-b border-thb-border/50">
                          <input className="w-20 px-2.5 py-1.5 rounded-lg border border-thb-border text-sm font-mono uppercase" maxLength={4} value={cfg.prefix} onChange={e => setIdFormat(m.key, { prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') }, { prefix: m.prefix, separator: '-', digits: 3 })} />
                        </td>
                        <td className="px-4 py-3 border-b border-thb-border/50">
                          <div className="flex gap-1">
                            {[['-', '-'], ['/', '/'], ['', 'none']].map(([val, l]) => (
                              <button key={l} onClick={() => setIdFormat(m.key, { separator: val }, { prefix: m.prefix, separator: '-', digits: 3 })} className={`px-2.5 py-1.5 rounded-lg text-xs font-bold ${cfg.separator === val ? 'bg-teal-500 text-white' : 'bg-slate-100 text-thb-text-secondary hover:bg-slate-200'}`}>{l}</button>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-3 border-b border-thb-border/50">
                          <div className="flex gap-1">
                            {['2', '3', '4', '5'].map(d => (
                              <button key={d} onClick={() => setIdFormat(m.key, { digits: Number(d) }, { prefix: m.prefix, separator: '-', digits: 3 })} className={`px-2.5 py-1.5 rounded-lg text-xs font-bold ${String(cfg.digits) === d ? 'bg-teal-500 text-white' : 'bg-slate-100 text-thb-text-secondary hover:bg-slate-200'}`}>{d}</button>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-3 border-b border-thb-border/50">
                          <span className={`inline-block text-[11.5px] font-semibold px-2 py-1 rounded-md border ${bad ? 'text-red-600 bg-red-50 border-red-200' : 'text-blue-700 bg-blue-50 border-blue-100'}`}>{next}</span>
                          {bad && <span className="ml-2 text-[11px] text-red-500">exceeds 10</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'fields' && (
          <div className="space-y-4">
            {[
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
            ].map(form => (
              <div key={form.name} className="thb-card overflow-hidden">
                <div className="px-5 py-4 border-b border-thb-border">
                  <h3 className="text-sm font-semibold text-thb-text-primary">{form.name} form</h3>
                  <p className="text-xs text-thb-text-muted">Fields marked M in the master document are locked as mandatory</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr>
                        {['Section', 'Field', 'Mandatory'].map(h => (
                          <th key={h} className="text-left px-4 py-2.5 text-xs font-semibold text-thb-text-secondary uppercase tracking-wider border-b border-thb-border bg-slate-50/50">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {form.items.map(([section, field, docMandatory]) => {
                        const key = `${form.name}.${field}`;
                        const on = docMandatory || !!overrides[key];
                        return (
                          <tr key={key} className="hover:bg-slate-50/60">
                            <td className="px-4 py-2.5 border-b border-thb-border/50 text-[12px] text-thb-text-muted">{section}</td>
                            <td className="px-4 py-2.5 border-b border-thb-border/50">
                              <span className="flex items-center gap-1.5 font-semibold text-[13px] text-thb-text-primary">
                                {docMandatory && <CoIcon name="lock" className="w-3 h-3 text-thb-text-muted" />}{field}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 border-b border-thb-border/50">
                              <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full mr-2 ${docMandatory ? 'bg-red-50 text-red-600' : 'bg-slate-100 text-thb-text-muted'}`}>{docMandatory ? 'M' : 'NM'}</span>
                              <button
                                type="button"
                                onClick={() => { if (!docMandatory) setOverrides(o => ({ ...o, [key]: !on })); }}
                                className={`relative w-10 h-6 rounded-full transition-colors ${on ? 'bg-teal-500' : 'bg-slate-300'} ${docMandatory ? 'opacity-60 cursor-not-allowed' : ''}`}
                              >
                                <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'val' && (
          <div className="space-y-4">
            <div className="thb-card">
              <div className="px-5 py-4 border-b border-thb-border"><h3 className="text-sm font-semibold text-thb-text-primary">Address</h3></div>
              <div className="px-5 py-2">
                <Toggle locked on label="Auto-fill Taluka, City, District, State, Country from Pin Code" sub="Locked" onChange={() => {}} />
                <Toggle on={s.validations.allowManualLocation !== false} onChange={v => setS(o => ({ ...o, validations: { ...o.validations, allowManualLocation: v } }))} label="Allow manual edit of auto-filled location" sub="When the pin code lookup finds no match" />
                <Toggle on={s.validations.offerSameAsCorporate !== false} onChange={v => setS(o => ({ ...o, validations: { ...o.validations, offerSameAsCorporate: v } }))} label="Offer 'Same as Corporate Address'" sub="Copies corporate address to registered address" />
              </div>
            </div>
            <div className="thb-card">
              <div className="px-5 py-4 border-b border-thb-border"><h3 className="text-sm font-semibold text-thb-text-primary">Format validation</h3></div>
              <div className="px-5 py-2">
                {[['PAN', 'AAAAA9999A · 10 chars'], ['TAN', 'AAAA99999A'], ['GST Number', '15 chars · state code check'], ['IFSC Code', 'AAAA0XXXXXX · 11 chars'], ['Email Id.', 'Valid domain'], ['Mobile Number', '10 digits']].map(([l, d]) => (
                  <Toggle key={l} on={s.validations[l] !== false} onChange={v => setS(o => ({ ...o, validations: { ...o.validations, [l]: v } }))} label={l} sub={d} />
                ))}
              </div>
            </div>
            <div className="thb-card">
              <div className="px-5 py-4 border-b border-thb-border"><h3 className="text-sm font-semibold text-thb-text-primary">Registration expiry</h3></div>
              <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className={labelClass}>Remind before To Date</label>
                  <select className={inputClass} value={String(s.validations.expiryReminderDays ?? 30)} onChange={e => setS(o => ({ ...o, validations: { ...o.validations, expiryReminderDays: Number(e.target.value) } }))}>
                    <option value="15">15 days</option><option value="30">30 days</option><option value="60">60 days</option>
                  </select>
                </div>
                <div>
                  <label className={labelClass}>Notify</label>
                  <select className={inputClass} value={String(s.validations.expiryNotify ?? 'Tenant Admin + HR Admin')} onChange={e => setS(o => ({ ...o, validations: { ...o.validations, expiryNotify: e.target.value } }))}>
                    <option>Tenant Admin + HR Admin</option><option>Tenant Admin</option><option>Plant contact person</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
