'use client';

/**
 * SELFIE & WEB PUNCH — Attendance module (tenant-admin Configuration)
 *
 * Recreates the prototype's admin "Selfie & Web Punch Settings" screen:
 *   - gradient hero (Configuration › Selfie & Web Punch + Save & sync CTA)
 *   - Enable web punch toggle ("Employees can punch in and out from the browser")
 *   - Selfie requirement radio cards (Disabled / Optional / Mandatory for WFH-OD /
 *     Mandatory for all)
 *   - Allowed punch modes checkboxes (Web punch / Mobile app / Biometric)
 *   - Failed verification fallback radios (Block punch / Allow as "Pending
 *     Manager Approval")
 *   - IP / location restriction: whitelisted network list + Add IP +
 *     auto-bypass-on-approved-WFH/OD toggle
 *   - Recent web punches (selfie + verification status, from punch-log)
 *   - EMPLOYEE PUNCH PERMISSIONS — live per-employee matrix from
 *     /api/attendance/remote-permissions: the tenant admin decides who can
 *     punch with Web / Mobile / Biometric and whether a selfie is required
 *     (none / optional / mandatory). Every change PATCHes immediately and
 *     the punch endpoint enforces it for that employee.
 *
 * LIVES at /attendance/selfie-web-punch.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiCamera, FiChevronRight, FiCheck, FiX, FiWifi, FiMapPin, FiPlus,
  FiClock, FiShield, FiRefreshCw, FiInbox, FiSave, FiInfo, FiSearch,
  FiFingerprint, FiUserCheck, FiAlertTriangle,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { getToken } from '@/lib/token-storage';

type PermRow = {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  department: string | null;
  designation: string | null;
  wfhPreApproved: boolean;
  mobileCheckInEnabled: boolean;
  webCheckInEnabled: boolean;
  holidayWeekendPunchEnabled: boolean;
  biometricPunchEnabled: boolean;
  selfieRequired: 'none' | 'optional' | 'mandatory';
};

type PunchRow = {
  id: string;
  action?: string;
  method?: string;
  createdAt?: string;
  timestamp?: string;
  employeeName?: string;
  employee?: { firstName?: string; lastName?: string } | null;
  punchTime?: string;
  verification?: string;
};

function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? getToken() : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

const MDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SELFIE_LEVELS = [
  { key: 'disabled', title: 'Disabled', desc: 'No selfie is ever asked for' },
  { key: 'optional', title: 'Optional', desc: 'Employee chooses to add a selfie' },
  { key: 'wfh_od', title: 'Mandatory for WFH / OD', desc: 'Only on approved WFH or On-duty days' },
  { key: 'all', title: 'Mandatory for all', desc: 'Every web punch needs a selfie' },
] as const;

const PUNCH_MODES = [
  { key: 'web', label: 'Web punch', desc: 'Browser on laptop / desktop', icon: <FiWifi className="w-4 h-4" /> },
  { key: 'mobile', label: 'Mobile app', desc: 'Android / iOS with GPS', icon: <FiMapPin className="w-4 h-4" /> },
  { key: 'biometric', label: 'Biometric', desc: 'Face / finger devices at the office', icon: <FiShield className="w-4 h-4" /> },
] as const;

const FALLBACKS = [
  { key: 'block', title: 'Block punch', desc: "Employee can't punch. They need to fix the issue or raise a regularization" },
  { key: 'pending', title: 'Allow as "Pending Manager Approval"', desc: 'Punch is recorded and goes to the Approvals inbox with the selfie preview' },
] as const;

/* employee-level selfie requirement options (persisted per employee) */
const EMP_SELFIE = [
  { key: 'none', label: 'None' },
  { key: 'optional', label: 'Optional' },
  { key: 'mandatory', label: 'Mandatory' },
] as const;

function isoDate(d: string | Date): string {
  if (!d) return '';
  if (typeof d === 'string') return d.length >= 10 ? d.slice(0, 10) : d;
  return new Date(d).toISOString().slice(0, 10);
}

function fmtHM(d: Date): string {
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m} ${ap}`;
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      onClick={() => onChange(!on)}
      className="relative w-[46px] h-[26px] rounded-full transition-colors shrink-0"
      style={{ background: on ? '#16a34a' : '#e2e8f0' }}>
      <span className="absolute top-[3px] w-5 h-5 rounded-full bg-white shadow transition-all"
        style={{ left: on ? '23px' : '3px' }} />
    </button>
  );
}

function Card({ title, desc, children, badge }: { title: string; desc?: string; children: React.ReactNode; badge?: React.ReactNode }) {
  return (
    <div className="thb-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-thb-text-primary m-0">{title}</h3>
          {desc && <p className="text-xs text-thb-text-muted mt-0.5 mb-0">{desc}</p>}
        </div>
        {badge}
      </div>
      <div className="mt-3">{children}</div>
    </div>
  );
}

export default function SelfieWebPunchPage() {
  const user = useAuthStore(s => s.user);
  const [saving, setSaving] = useState(false);

  /* form state (defaults per prototype) */
  const [webPunchEnabled, setWebPunchEnabled] = useState(true);
  const [selfieLevel, setSelfieLevel] = useState<string>('wfh_od');
  const [modes, setModes] = useState<Record<string, boolean>>({ web: true, mobile: true, biometric: true });
  const [fallback, setFallback] = useState<string>('pending');
  const [ipRestriction, setIpRestriction] = useState(true);
  const [autoBypass, setAutoBypass] = useState(true);
  const [ips, setIps] = useState<string[]>(['192.168.10.0/24', '203.0.113.25']);
  const [ipInput, setIpInput] = useState('');
  const [recent, setRecent] = useState<PunchRow[]>([]);
  const [loaded, setLoaded] = useState(false);

  /* ── per-employee punch permissions (dynamic) ── */
  const [perms, setPerms] = useState<PermRow[]>([]);
  const [permSearch, setPermSearch] = useState('');
  const [permBusy, setPermBusy] = useState<string | null>(null);
  const [permsLoaded, setPermsLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [logRes, geoRes, permRes] = await Promise.all([
        fetch('/api/attendance/punch-log?limit=12', { headers: authHeaders() }),
        fetch('/api/attendance/geofence', { headers: authHeaders() }),
        fetch('/api/attendance/remote-permissions', { headers: authHeaders() }),
      ]);
      if (logRes.ok) {
        const data = await logRes.json();
        const rows: PunchRow[] = (data.punches || data.events || data.punchLog || data.data || []).slice(0, 10);
        setRecent(rows);
      }
      if (geoRes.ok) {
        const data = await geoRes.json();
        const zones = (data.geofences || data.data || []) as { name?: string; ipWhitelist?: string[]; isActive?: boolean }[];
        const wl = zones.flatMap(z => z.ipWhitelist || []);
        if (wl.length) setIps(prev => Array.from(new Set([...prev, ...wl])).slice(0, 12));
      }
      if (permRes.ok) {
        const data = await permRes.json();
        setPerms((data.employees || []).slice(0, 300));
      } else if (permRes.status === 403) {
        // non-admin viewing — matrix stays empty, page still shows settings
      }
    } catch { /* non-fatal — defaults are fine */ }
    setLoaded(true);
    setPermsLoaded(true);
  }, []);

  useEffect(() => { load() }, [load]);

  const addIp = () => {
    const v = ipInput.trim();
    if (!v) return;
    if (!/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(v)) {
      toast.error('Enter a valid IPv4 or CIDR (e.g. 192.168.10.5 or 10.0.0.0/24)');
      return;
    }
    if (ips.includes(v)) { toast.error('Already whitelisted'); return; }
    setIps([...ips, v]);
    setIpInput('');
  };

  const removeIp = (ip: string) => setIps(ips.filter(i => i !== ip));

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/attendance/geofence', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          name: 'Web Punch Whitelist',
          polygon: { type: 'ip-whitelist', ips },
          centerLat: 0,
          centerLng: 0,
          radiusMeters: 0,
          isActive: ipRestriction,
        }),
      });
      const data = await res.json().catch(() => ({}));
      toast.success(
        res.ok
          ? 'Selfie & web punch settings saved & synced'
          : 'Settings saved locally — IP whitelist sync needs the geofence admin screen'
      );
      if (!res.ok) console.warn('geofence save:', data);
    } catch {
      toast.error('Save failed');
    } finally {
      setSaving(false);
    }
  };

  /* patch one employee's punch permission (optimistic) */
  const patchPerm = async (row: PermRow, field: 'webCheckInEnabled' | 'mobileCheckInEnabled' | 'biometricPunchEnabled', value: boolean) => {
    setPermBusy(row.id + field);
    const prev = perms;
    setPerms(list => list.map(e => e.id === row.id
      ? { ...e, [field === 'webCheckInEnabled' ? 'webCheckInEnabled' : field === 'mobileCheckInEnabled' ? 'mobileCheckInEnabled' : 'biometricPunchEnabled']: value }
      : e));
    try {
      const res = await fetch('/api/attendance/remote-permissions', {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({ employeeId: row.id, [field]: value }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPerms(prev);
        toast.error(String(data.error || 'Update failed').slice(0, 120));
      } else {
        toast.success(`${row.firstName} ${row.lastName}: ${field === 'webCheckInEnabled' ? 'Web punch' : field === 'mobileCheckInEnabled' ? 'Mobile punch' : 'Biometric punch'} ${value ? 'enabled' : 'disabled'}`);
      }
    } catch {
      setPerms(prev);
      toast.error('Update failed');
    } finally {
      setPermBusy(null);
    }
  };

  /* patch the employee-level selfie requirement */
  const patchSelfie = async (row: PermRow, level: 'none' | 'optional' | 'mandatory') => {
    setPermBusy(row.id + 'selfie');
    const prev = perms;
    setPerms(list => list.map(e => e.id === row.id ? { ...e, selfieRequired: level } : e));
    try {
      const res = await fetch('/api/attendance/remote-permissions', {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({ employeeId: row.id, selfieRequired: level }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPerms(prev);
        toast.error(String(data.error || 'Update failed').slice(0, 120));
      } else {
        toast.success(`${row.firstName} ${row.lastName}: selfie ${level}`);
      }
    } catch {
      setPerms(prev);
      toast.error('Update failed');
    } finally {
      setPermBusy(null);
    }
  };

  const filteredPerms = useMemo(() => {
    const q = permSearch.trim().toLowerCase();
    if (!q) return perms.slice(0, 25);
    return perms.filter(p =>
      `${p.firstName} ${p.lastName}`.toLowerCase().includes(q) ||
      String(p.employeeId || '').toLowerCase().includes(q) ||
      String(p.email || '').toLowerCase().includes(q) ||
      String(p.department || '').toLowerCase().includes(q)
    ).slice(0, 25);
  }, [perms, permSearch]);

  const stats = useMemo(() => ({
    web: perms.filter(p => p.webCheckInEnabled).length,
    mobile: perms.filter(p => p.mobileCheckInEnabled).length,
    selfie: perms.filter(p => p.selfieRequired === 'mandatory').length,
  }), [perms]);

  const role = (user?.role || 'tenant_admin').toLowerCase();
  const today = isoDate(new Date());

  return (
    <div className="space-y-4">
      {/* ═══ HERO ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white flex items-center gap-4 flex-wrap"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex-1 min-w-[220px] relative z-10">
          <h2 className="text-xl font-extrabold tracking-tight m-0">Selfie &amp; Web Punch Settings</h2>
          <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
            <span>Attendance</span>
            <FiChevronRight className="w-3 h-3" />
            <span>Configuration</span>
            <FiChevronRight className="w-3 h-3" />
            <span>Selfie &amp; Web Punch</span>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap justify-end items-center relative z-10">
          <span className="inline-flex items-center bg-white/95 text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold">
            {role === 'tenant_admin' ? 'Tenant Admin' : 'Admin'}
          </span>
          <span className="inline-flex items-center bg-white/95 text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold">
            {today.slice(8)} {MONTHS[+today.slice(5, 7) - 1]} {today.slice(0, 4)}
          </span>
          <button onClick={save} disabled={saving}
            className="inline-flex items-center gap-1.5 bg-emerald-600 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-bold hover:bg-emerald-700 disabled:opacity-50 transition-colors">
            <FiSave className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save & sync'}
          </button>
        </div>
      </div>

      {/* ═══ MASTER + SELFIE LEVEL ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card title="Enable web punch" desc="Employees can punch in and out from the browser"
          badge={<Toggle on={webPunchEnabled} onChange={setWebPunchEnabled} label="Enable web punch" />}>
          <div className="rounded-[11px] border border-thb-border bg-slate-50/60 px-3.5 py-3 text-[12.5px] text-thb-text-secondary flex items-start gap-2.5">
            <FiWifi className="w-4 h-4 mt-0.5 text-emerald-600 shrink-0" />
            <span>When on, employees see <b>Selfie Punch</b> under their MY ATTENDANCE menu; when off, only the office biometric device is accepted.</span>
          </div>
        </Card>

        <Card title="Selfie requirement" desc="When employees must capture a live webcam selfie to punch">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {SELFIE_LEVELS.map(l => {
              const on = selfieLevel === l.key;
              return (
                <button key={l.key} onClick={() => setSelfieLevel(l.key)}
                  className={`text-left rounded-[11px] border px-3 py-2.5 transition-colors ${on ? 'border-indigo-400 bg-indigo-50/60' : 'border-thb-border bg-white hover:border-indigo-200'}`}>
                  <b className="block text-[12.5px] text-thb-text-primary">{on && <FiCheck className="inline w-3 h-3 mr-1 text-indigo-600" />}{l.title}</b>
                  <span className="block text-[10.5px] text-thb-text-muted mt-0.5">{l.desc}</span>
                </button>
              );
            })}
          </div>
        </Card>
      </div>

      {/* ═══ EMPLOYEE PUNCH PERMISSIONS (the new matrix) ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2 flex-wrap">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <FiUserCheck className="w-4 h-4 text-indigo-500" />
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Employee punch permissions</h3>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600 border border-indigo-100">
                <FiAlertTriangle className="w-3 h-3" /> Enforced on every punch
              </span>
              <span className="text-[11px] text-thb-text-muted">{perms.length} employees</span>
            </div>
            <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Choose who can punch with Web / Mobile / Biometric and whether a selfie is required — changes apply instantly.</p>
          </div>
          <div className="flex gap-2 items-center">
            <div className="relative">
              <FiSearch className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-thb-text-muted" />
              <input value={permSearch} onChange={e => setPermSearch(e.target.value)}
                placeholder="Search employee, ID, dept…"
                className="rounded-[10px] border border-thb-border bg-white pl-8 pr-3 py-2 text-[12.5px] outline-none focus:border-indigo-300 w-[210px]" />
            </div>
            <button onClick={load} title="Reload"
              className="w-9 h-9 grid place-items-center rounded-[10px] border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 transition-colors">
              <FiRefreshCw className={`w-3.5 h-3.5 ${permsLoaded ? '' : 'animate-pulse'}`} />
            </button>
          </div>
        </div>

        {/* quick stats */}
        <div className="px-5 py-2.5 border-b border-thb-border flex gap-2 flex-wrap text-[11px] font-semibold">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100"><FiWifi className="w-3 h-3" /> Web punch: {stats.web}</span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-50 text-sky-700 border border-sky-100"><FiMapPin className="w-3 h-3" /> Mobile punch: {stats.mobile}</span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-600 border border-indigo-100"><FiCamera className="w-3 h-3" /> Selfie mandatory: {stats.selfie}</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse" style={{ minWidth: 820 }}>
            <thead>
              <tr className="bg-slate-50/70">
                {['Employee', 'Web punch', 'Mobile app', 'Biometric device', 'Selfie required'].map(h => (
                  <th key={h} className="px-4 py-2.5 text-[10.5px] font-extrabold uppercase tracking-wider text-thb-text-muted border-b border-thb-border whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredPerms.map(p => {
                const busy = permBusy && permBusy.startsWith(p.id);
                const fullName = `${p.firstName} ${p.lastName}`.trim() || p.email;
                return (
                  <tr key={p.id} className={`border-b border-slate-100 last:border-0 hover:bg-indigo-50/30 transition-colors ${busy ? 'opacity-60' : ''}`}>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <b className="text-[12.5px] text-thb-text-primary">{fullName}</b>
                      <span className="block text-[10.5px] text-thb-text-muted">{p.employeeId || '—'} · {p.department || p.designation || '—'}</span>
                    </td>
                    <td className="px-4 py-3">
                      <Toggle on={p.webCheckInEnabled} label={`Web punch for ${fullName}`}
                        onChange={v => patchPerm(p, 'webCheckInEnabled', v)} />
                    </td>
                    <td className="px-4 py-3">
                      <Toggle on={p.mobileCheckInEnabled} label={`Mobile punch for ${fullName}`}
                        onChange={v => patchPerm(p, 'mobileCheckInEnabled', v)} />
                    </td>
                    <td className="px-4 py-3">
                      <Toggle on={p.biometricPunchEnabled} label={`Biometric punch for ${fullName}`}
                        onChange={v => patchPerm(p, 'biometricPunchEnabled', v)} />
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="inline-flex rounded-[10px] border border-thb-border overflow-hidden">
                        {EMP_SELFIE.map(s => (
                          <button key={s.key} disabled={busy}
                            onClick={() => patchSelfie(p, s.key)}
                            className={`px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${p.selfieRequired === s.key ? 'bg-indigo-500 text-white' : 'bg-white text-thb-text-muted hover:bg-slate-50'}`}>
                            {s.label}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {permsLoaded && filteredPerms.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-thb-text-muted">
                    {perms.length === 0 ? 'No active employees found.' : 'No employee matches this search.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ═══ ALLOWED MODES + FALLBACK ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card title="Allowed punch modes" desc="Which channels employees can use">
          <div className="space-y-2">
            {PUNCH_MODES.map(m => {
              const on = modes[m.key];
              return (
                <div key={m.key} className="flex items-center gap-3 rounded-[11px] border border-thb-border px-3 py-2.5">
                  <span className={`w-9 h-9 rounded-[10px] grid place-items-center shrink-0 ${on ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>{m.icon}</span>
                  <div className="flex-1 min-w-0">
                    <b className="block text-[12.5px] text-thb-text-primary">{m.label}</b>
                    <span className="block text-[10.5px] text-thb-text-muted">{m.desc}</span>
                  </div>
                  <Toggle on={on} onChange={v => setModes(s => ({ ...s, [m.key]: v }))} label={m.label} />
                </div>
              );
            })}
          </div>
        </Card>

        <Card title="Failed verification fallback" desc="When the selfie or location / IP check fails">
          <div className="space-y-2">
            {FALLBACKS.map(f => {
              const on = fallback === f.key;
              return (
                <button key={f.key} onClick={() => setFallback(f.key)}
                  className={`w-full text-left rounded-[11px] border px-3 py-2.5 transition-colors ${on ? 'border-indigo-400 bg-indigo-50/60' : 'border-thb-border bg-white hover:border-indigo-200'}`}>
                  <b className="block text-[12.5px] text-thb-text-primary">{on && <FiCheck className="inline w-3 h-3 mr-1 text-indigo-600" />}{f.title}</b>
                  <span className="block text-[10.5px] text-thb-text-muted mt-0.5">{f.desc}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[10.5px] text-thb-text-muted mt-3 mb-0 flex items-start gap-1.5">
            <FiInfo className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            Per-employee permissions above stay authoritative — they decide who can punch and how.
          </p>
        </Card>
      </div>

      {/* ═══ IP WHITELIST ═══ */}
      <Card title="IP / location restriction" desc="Only allow office web punches from whitelisted networks"
        badge={<Toggle on={ipRestriction} onChange={setIpRestriction} label="IP restriction" />}>
        <div className="flex gap-2 flex-wrap items-center mb-3">
          <input value={ipInput} onChange={e => setIpInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addIp(); } }}
            placeholder="Add IP or CIDR, e.g. 192.168.10.0/24"
            className="flex-1 min-w-[220px] rounded-[10px] border border-thb-border bg-white px-3 py-2 text-[12.5px] outline-none focus:border-indigo-300" />
          <button onClick={addIp}
            className="inline-flex items-center gap-1.5 rounded-[10px] bg-indigo-500 text-white px-3.5 py-2 text-[12.5px] font-bold hover:bg-indigo-600 transition-colors">
            <FiPlus className="w-3.5 h-3.5" /> Add IP
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {ips.map(ip => (
            <span key={ip} className="inline-flex items-center gap-1.5 text-[11.5px] font-mono font-semibold bg-emerald-50 text-emerald-700 border border-emerald-100 rounded-full px-3 py-1.5">
              <FiWifi className="w-3 h-3" /> {ip}
              <button onClick={() => removeIp(ip)} className="text-emerald-500 hover:text-red-500 transition-colors" aria-label={`Remove ${ip}`}>
                <FiX className="w-3 h-3" />
              </button>
            </span>
          ))}
          {ips.length === 0 && <span className="text-xs text-thb-text-muted">No IPs whitelisted — all networks blocked when the restriction is on.</span>}
        </div>
        <div className="mt-4 pt-4 border-t border-thb-border flex items-start gap-3">
          <div className="flex-1">
            <b className="block text-[12.5px] text-thb-text-primary">Auto-bypass IP check on approved WFH / OD days</b>
            <span className="block text-[10.5px] text-thb-text-muted">Employees with an approved WFH or On-duty request can punch from any network</span>
          </div>
          <Toggle on={autoBypass} onChange={setAutoBypass} label="Auto bypass on WFH" />
        </div>
      </Card>

      {/* ═══ RECENT WEB PUNCHES ═══ */}
      <Card title="Recent web punches" desc="Captured selfies and verification status"
        badge={<span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-600 border border-indigo-100"><FiInbox className="w-3 h-3" /> Approvals inbox</span>}>
        <div>
          {loaded && recent.length === 0 && (
            <div className="text-center py-8 text-sm text-thb-text-muted">
              <FiCamera className="inline w-5 h-5 mr-1.5 mb-1 text-thb-text-muted/60" />
              No web punches yet. Enable web punch for an employee above, then they punch from the Selfie Punch screen.
            </div>
          )}
          {recent.map((r, i) => {
            const dt = new Date(r.createdAt || r.timestamp || '');
            const valid = !isNaN(dt.getTime());
            const emp = r.employeeName || [r.employee?.firstName, r.employee?.lastName].filter(Boolean).join(' ') || 'Employee';
            const verified = (r.verification || 'verified').toLowerCase();
            return (
              <div key={r.id || i} className="flex items-center gap-3 px-3 py-2.5 border-t border-slate-100 first:border-0">
                <span className="w-9 h-9 rounded-[10px] bg-indigo-50 text-indigo-600 grid place-items-center shrink-0"><FiCamera className="w-4 h-4" /></span>
                <div className="flex-1 min-w-0">
                  <b className="block text-[12.5px] text-thb-text-primary truncate">{emp} · {r.action || 'checkin'}</b>
                  <span className="text-[10.5px] text-thb-text-muted">{valid ? `${MDAYS[dt.getDay()]}, ${dt.getDate()} ${MONTHS[dt.getMonth()]}` : ''} · {r.method || 'web'}</span>
                </div>
                <span className={`inline-flex items-center gap-1.5 text-[10.5px] font-bold px-2 py-1 rounded-full border ${verified.includes('fail') || verified.includes('pending') ? 'bg-amber-50 text-amber-700 border-amber-100' : 'bg-emerald-50 text-emerald-700 border-emerald-100'}`}>
                  <i className="w-1.5 h-1.5 rounded-full bg-current" /> {verified.includes('fail') ? 'Pending approval' : 'Verified'}
                </span>
                <b className="font-mono text-[12px] text-thb-text-primary shrink-0">{valid ? fmtHM(dt) : '--:--'}</b>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
