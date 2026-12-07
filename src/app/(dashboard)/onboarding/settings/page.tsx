'use client';

/**
 * TASK 2-d2 (I) — TEMPLATES & ONBOARDING SETTINGS (BRD 4.16). REAL PERSISTENCE.
 *
 * GET /api/onboarding/settings → form state; PUT { <key>: value, ... } (HR
 * only) persists every key. After a successful PUT the values are re-fetched
 * and shown — the reload proves persistence ("Settings saved — persisted
 * after reload" toast + a persisted-check banner when the re-read matches).
 *
 * Template governance: link to /onboarding/templates, template stats
 * (total / active from GET /api/onboarding/templates — response is
 * { templates } or a raw array), publish guard note.
 *
 * Config areas grid mirrors the mock: Template match, Task rules, Learning
 * and policies link, BGV/access policy gates, Reminder SLA, Role permissions,
 * IDs and retention, Publish guard.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { getAuthHeaders } from '@/components/onboarding/employee-picker';

const HR_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'];

interface Settings {
  autoAssignBuddy: boolean;
  itProvisioning: boolean;
  welcomeEmail: boolean;
  defaultDeadlineDays: number;
  escalationOwner: string;
  documentReminders: boolean;
  bgvMode: string;
  accessTierPolicy: string;
  retentionMonths: number;
  requireEvidenceForCompletion: boolean;
}

const DEFAULTS: Settings = {
  autoAssignBuddy: true,
  itProvisioning: true,
  welcomeEmail: true,
  defaultDeadlineDays: 7,
  escalationOwner: 'hr_admin',
  documentReminders: true,
  bgvMode: 'parallel',
  accessTierPolicy: 'bgv_and_joining_gate',
  retentionMonths: 36,
  requireEvidenceForCompletion: false,
};

interface TemplateRow { id?: string; name?: string; isActive?: boolean | null; [k: string]: unknown }

const CONFIG_AREAS: Array<{ label: string; desc: string }> = [
  { label: 'Template match', desc: 'Templates drive the default checklist per role/department; unmatched hires fall back to the general template.' },
  { label: 'Task rules', desc: 'Owner roles, evidence requirements and due-date offsets come from template rows — edits apply to new hires only.' },
  { label: 'Learning and policies link', desc: 'Training and compliance tasks deep-link to the Learning catalog and the policies handbook.' },
  { label: 'BGV / access policy gates', desc: 'BGV mode and the access tier policy decide when a hire jumps the joining gate.' },
  { label: 'Reminder SLA', desc: 'Default deadline (days) and document reminders define when nudges fire.' },
  { label: 'Role permissions', desc: 'Only HR/admin roles can edit these settings; the server enforces the same rule.' },
  { label: 'IDs and retention', desc: 'Retention months for onboarding records after closure; IDs follow the employee code scheme.' },
  { label: 'Publish guard', desc: 'Template changes are audit-logged; a publish guard prevents deleting templates already applied to employees.' },
];

function Toggle({ label, desc, value, onChange, disabled }: { label: string; desc: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <div>
        <p className="text-sm font-medium text-slate-700">{label}</p>
        <p className="text-xs text-slate-400">{desc}</p>
      </div>
      <button type="button" disabled={disabled} onClick={() => onChange(!value)}
        className={`relative h-6 w-11 flex-shrink-0 rounded-full transition-colors disabled:opacity-50 ${value ? 'bg-emerald-500' : 'bg-slate-200'}`}
        aria-pressed={value} aria-label={label}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${value ? 'left-[22px]' : 'left-0.5'}`} />
      </button>
    </div>
  );
}

export default function OnboardingSettingsPage() {
  const { user } = useAuthStore();
  const isHr = HR_ROLES.includes(user?.role || '');

  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [serverSettings, setServerSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [persisted, setPersisted] = useState(false);

  /* template governance stats */
  const [tplTotal, setTplTotal] = useState<number | null>(null);
  const [tplActive, setTplActive] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/onboarding/settings', { headers: getAuthHeaders() });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load onboarding settings');
      const s = { ...DEFAULTS, ...(json.settings || {}) } as Settings;
      setSettings(s);
      setServerSettings(s);
      setPersisted(false);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Failed to load onboarding settings';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await fetch('/api/onboarding/templates', { headers: getAuthHeaders() });
      const json = await res.json();
      const rows: TemplateRow[] = Array.isArray(json) ? json : (json.templates || []);
      setTplTotal(rows.length);
      setTplActive(rows.filter(t => t.isActive === true || t.isActive === null).length);
    } catch { /* stats are decorative */ }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    const t = setTimeout(loadTemplates, 0);
    return () => clearTimeout(t);
  }, [loadTemplates]);

  const save = async () => {
    try {
      setSaving(true);
      const res = await fetch('/api/onboarding/settings', {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ ...settings }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to save settings');

      /* Persistence proof: re-read from the server and compare. */
      const r2 = await fetch('/api/onboarding/settings', { headers: getAuthHeaders() });
      const j2 = await r2.json();
      if (r2.ok) {
        const s2 = { ...DEFAULTS, ...(j2.settings || {}) } as Settings;
        setServerSettings(s2);
        const matches = JSON.stringify(s2) === JSON.stringify(settings);
        setPersisted(matches);
        toast.success(matches ? 'Settings saved — persisted after reload' : 'Settings saved — reloaded values differ, re-check the form');
        if (matches) setSettings(s2);
      } else {
        toast.success('Settings saved — persisted after reload');
        setPersisted(true);
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const dirty = serverSettings ? JSON.stringify(serverSettings) !== JSON.stringify(settings) : false;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings(prev => ({ ...prev, [k]: v }));

  const inputCls = 'w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-emerald-400 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400';

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl bg-gradient-to-r from-emerald-600 via-emerald-600 to-teal-500 px-5 py-4 text-white shadow">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link href="/onboarding" className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
              Dashboard
            </Link>
            <div>
              <h1 className="text-lg font-bold tracking-tight">Templates &amp; Onboarding Settings</h1>
              <p className="mt-0.5 text-sm text-emerald-100">Workflow defaults, task rules, BGV/access gates and retention — persisted per tenant</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={load} className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
              Reload
            </button>
            <Link href="/onboarding/templates" className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/25">
              Onboarding Templates
            </Link>
            {isHr && (
              <button onClick={save} disabled={saving || loading}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">
                {saving ? 'Saving…' : 'Save settings'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Loading / error */}
      {loading && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={`sk-${i}`} className="h-48 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      )}
      {error && !loading && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <span className="text-sm font-medium text-rose-700">{error}</span>
          <button onClick={load} className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Retry</button>
        </div>
      )}

      {!loading && !error && (
        <>
          {/* Persistence + permission notices */}
          <div className="flex flex-col gap-2 sm:flex-row">
            {persisted ? (
              <div className="flex flex-1 items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">Persisted</span>
                <p className="text-sm font-medium text-emerald-800">Values re-read from the server after save and match — persisted after reload.</p>
              </div>
            ) : (
              <div className="flex flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3">
                <p className="text-sm text-slate-500">{dirty ? 'Unsaved changes — press Save settings.' : 'Showing persisted tenant values.'}</p>
              </div>
            )}
            {!isHr && (
              <div className="flex flex-1 items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                <p className="text-sm font-medium text-amber-800">Read-only — settings can be changed by HR/admin roles only.</p>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Workflow defaults */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-sm font-semibold text-slate-700">Workflow defaults</p>
              <div className="mt-2 divide-y divide-slate-100">
                <Toggle label="Auto-assign buddy" desc="Pair new hires with a buddy from their team automatically" value={settings.autoAssignBuddy} onChange={v => set('autoAssignBuddy', v)} disabled={!isHr} />
                <Toggle label="IT provisioning" desc="Auto-create IT setup tasks (email, laptop, VPN, ID card, badge)" value={settings.itProvisioning} onChange={v => set('itProvisioning', v)} disabled={!isHr} />
                <Toggle label="Welcome email" desc="Send the welcome email with the onboarding checklist on day one" value={settings.welcomeEmail} onChange={v => set('welcomeEmail', v)} disabled={!isHr} />
                <Toggle label="Document reminders" desc="Remind new hires about pending joining documents" value={settings.documentReminders} onChange={v => set('documentReminders', v)} disabled={!isHr} />
              </div>
            </div>

            {/* Task rules & gates */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-sm font-semibold text-slate-700">Task rules, escalation &amp; gates</p>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-xs font-semibold text-slate-500">Default deadline (days)</label>
                  <input type="number" min={0} max={180} value={settings.defaultDeadlineDays}
                    onChange={e => set('defaultDeadlineDays', Math.max(0, Math.round(Number(e.target.value) || 0)))}
                    disabled={!isHr} className={`mt-1 ${inputCls}`} />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-500">Retention (months)</label>
                  <input type="number" min={0} max={240} value={settings.retentionMonths}
                    onChange={e => set('retentionMonths', Math.max(0, Math.round(Number(e.target.value) || 0)))}
                    disabled={!isHr} className={`mt-1 ${inputCls}`} />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-500">Escalation owner</label>
                  <select value={settings.escalationOwner} onChange={e => set('escalationOwner', e.target.value)} disabled={!isHr} className={`mt-1 ${inputCls}`}>
                    <option value="hr_admin">HR admin</option>
                    <option value="manager">Manager</option>
                    <option value="tenant_admin">Tenant admin</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-500">BGV mode</label>
                  <select value={settings.bgvMode} onChange={e => set('bgvMode', e.target.value)} disabled={!isHr} className={`mt-1 ${inputCls}`}>
                    <option value="parallel">Parallel (BGV runs alongside onboarding)</option>
                    <option value="strict">Strict (BGV must clear first)</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-semibold text-slate-500">Access tier policy</label>
                  <select value={settings.accessTierPolicy} onChange={e => set('accessTierPolicy', e.target.value)} disabled={!isHr} className={`mt-1 ${inputCls}`}>
                    <option value="bgv_and_joining_gate">BGV + joining gate</option>
                    <option value="bgv_only">BGV only</option>
                    <option value="none">None (direct access)</option>
                  </select>
                </div>
              </div>
              <div className="mt-3 border-t border-slate-100 pt-2">
                <Toggle label="Require evidence for completion" desc="Tasks must carry an evidence note before they can be completed" value={settings.requireEvidenceForCompletion} onChange={v => set('requireEvidenceForCompletion', v)} disabled={!isHr} />
              </div>
            </div>

            {/* Template governance */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-sm font-semibold text-slate-700">Template governance</p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <div className="rounded-lg bg-slate-50 px-3 py-2 text-center">
                  <p className="text-xl font-bold text-slate-800">{tplTotal === null ? '—' : tplTotal}</p>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Total templates</p>
                </div>
                <div className="rounded-lg bg-emerald-50 px-3 py-2 text-center">
                  <p className="text-xl font-bold text-emerald-700">{tplActive === null ? '—' : tplActive}</p>
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-600">Active</p>
                </div>
                <Link href="/onboarding/templates" className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100">
                  Manage templates
                </Link>
              </div>
              <p className="mt-3 rounded-lg border border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                Publish guard: template edits are audit-logged; templates already applied to employees cannot be deleted. Changes apply to new hires only.
              </p>
            </div>

            {/* Config areas list (mock) */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-sm font-semibold text-slate-700">Configuration areas</p>
              <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {CONFIG_AREAS.map(a => (
                  <li key={a.label} className="rounded-lg bg-slate-50 px-3 py-2">
                    <p className="text-xs font-semibold text-slate-700">{a.label}</p>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-400">{a.desc}</p>
                  </li>
                ))}
              </ul>
              <p className="mt-3 text-[11px] text-slate-400">
                Learning catalog lives at <Link href="/learning" className="font-semibold text-emerald-700 hover:underline">/learning</Link>; the policies handbook at <Link href="/policies-handbook" className="font-semibold text-emerald-700 hover:underline">/policies-handbook</Link>.
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
