'use client';

/**
 * punchConfigSections — the four heavy configuration surfaces that used to
 * stack on ONE screen (the reason it felt clumsy). Each lives on its own
 * sub-route now, reached from the Punch Configuration landing cards:
 *
 *   PunchTypeCards      → /attendance/punch-configuration/punch-types
 *   SelfieApprovals     → (on the punch-types screen — face training queue)
 *   EmployeePunchList   → /attendance/punch-configuration/employee-access
 *   FenceMatrix         → /attendance/punch-configuration/geo-fences
 *
 * Every section owns its own load + patch logic (state colocation was the
 * reason the original single page had 1000+ lines).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiCamera, FiWifi, FiKey, FiGrid, FiCheck, FiRefreshCw, FiSave, FiRotateCcw,
  FiSearch, FiAlertTriangle, FiUserCheck, FiShield, FiMapPin, FiPlus, FiX,
  FiInfo, FiUpload, FiRepeat, FiAlertCircle, FiClock, FiChevronLeft,
} from 'react-icons/fi';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { getToken } from '@/lib/token-storage';

export type Config = {
  webPunchEnabled: boolean;
  selfieRequired: 'none' | 'optional' | 'wfh_od' | 'all';
  allowedPunchModes: { web: boolean; mobile: boolean; biometric: boolean; qr: boolean };
  failedVerification: 'block' | 'pending_approval';
  ipRestriction: boolean;
  ipWhitelist: string[];
  autoBypassOnWfh: boolean;
  geofenceEnabled: boolean;
  biometricEnabled: boolean;
  qrPunchEnabled: boolean;
  qrRotateMinutes: number;
  syncIntervalMinutes: number;
  duplicateWindowMinutes: number;
  antiPassback: boolean;
  missedPunchAlert: boolean;
};

export type PermRow = {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  department: string | null;
  designation: string | null;
  webCheckInEnabled: boolean;
  mobileCheckInEnabled: boolean;
  biometricPunchEnabled: boolean;
  qrPunchEnabled: boolean;
  selfieRequired: 'none' | 'optional' | 'mandatory';
};

export type Device = { id: string; name?: string; ipAddress?: string; serialNumber?: string; vendor?: string; isActive?: boolean; lastSyncAt?: string | null; branch?: { name?: string } | null };

export type EnrollmentRow = {
  id: string;
  employeeId: string;
  status: string;
  createdAt: string;
  gpsLat?: number | null;
  gpsLng?: number | null;
  frontImage: string;
  leftImage: string;
  rightImage: string;
  employee?: { employeeId?: string; firstName?: string; lastName?: string; email?: string; department?: { name?: string } | null } | null;
};

export function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? getToken() : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/* ── shared sub-screen header: back to the 3-card landing ── */
export function SubScreenHeader({ title, desc }: { title: string; desc: string }) {
  const router = useRouter();
  return (
    <div className="thb-card px-5 py-4 flex items-center gap-3 flex-wrap">
      <button onClick={() => router.push('/attendance/punch-configuration')}
        title="Back to Punch Configuration"
        className="w-9 h-9 grid place-items-center rounded-[11px] border border-thb-border bg-white text-thb-text-secondary hover:border-emerald-300 hover:text-emerald-600 transition-colors shrink-0">
        <FiChevronLeft className="w-4 h-4" />
      </button>
      <div className="flex-1 min-w-[220px]">
        <h2 className="text-[15px] font-bold text-thb-text-primary m-0">{title}</h2>
        <p className="text-[12px] text-thb-text-muted m-0 mt-0.5">{desc}</p>
      </div>
      <span className="text-[10.5px] font-bold px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100">
        Punch Configuration
      </span>
    </div>
  );
}

function Toggle({ on, onChange, label, small }: { on: boolean; onChange: (v: boolean) => void; label?: string; small?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative rounded-full transition-colors shrink-0 ${small ? 'w-[38px] h-[22px]' : 'w-[46px] h-[26px]'}`}
      style={{ background: on ? '#16a34a' : '#e2e8f0' }}>
      <span className={`absolute top-[3px] rounded-full bg-white shadow transition-all ${small ? 'w-4 h-4' : 'w-5 h-5'}`}
        style={{ left: on ? (small ? '19px' : '23px') : '3px' }} />
    </button>
  );
}

function Chip({ on, label }: { on: boolean; label: string }) {
  return (
    <span className={`text-[9.5px] font-semibold px-1.5 py-0.5 rounded-[6px] border ${on ? 'bg-emerald-50 text-emerald-700 border-emerald-100' : 'bg-slate-50 text-slate-400 border-slate-200 line-through'}`}>
      {label}
    </span>
  );
}

type CardProps = {
  icon: React.ReactNode;
  accent: string;
  title: string;
  desc: string;
  on: boolean;
  onToggle: (v: boolean) => void;
  children: React.ReactNode;
};

function PunchCard({ icon, accent, title, desc, on, onToggle, children }: CardProps) {
  return (
    <div className={`thb-card p-5 relative overflow-hidden transition-all ${on ? '' : 'opacity-[.92]'}`}>
      <span aria-hidden className="absolute left-0 top-0 bottom-0 w-[4px]" style={{ background: accent }} />
      <div className="flex items-start gap-3">
        <span className="w-11 h-11 rounded-[12px] grid place-items-center shrink-0 text-white shadow-md" style={{ background: accent }}>
          {icon}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-thb-text-primary m-0">{title}</h3>
            <span className={`text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded-[6px] ${on ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500'}`}>
              {on ? 'On' : 'Off'}
            </span>
          </div>
          <p className="text-[11px] text-thb-text-muted mt-0.5 mb-0">{desc}</p>
        </div>
        <Toggle on={on} onChange={onToggle} label={`${title} master switch`} />
      </div>
      <div className="mt-3.5 pt-3.5 border-t border-thb-border">{children}</div>
    </div>
  );
}

const SELFIE_LEVELS = [
  { key: 'none', title: 'Disabled', desc: 'No selfie is ever asked for' },
  { key: 'optional', title: 'Optional', desc: 'Employee chooses to add a selfie' },
  { key: 'wfh_od', title: 'Mandatory for WFH / OD', desc: 'Only on approved WFH or On-duty days' },
  { key: 'all', title: 'Mandatory for all', desc: 'Every web punch needs a selfie' },
] as const;

const FALLBACKS = [
  { key: 'block', title: 'Block punch', desc: "Employee can't punch; they must fix the issue or regularize" },
  { key: 'pending_approval', title: 'Allow as "Pending Manager Approval"', desc: 'Punch is recorded and goes to the Approvals inbox' },
] as const;

const EMP_SELFIE = [
  { key: 'none', label: 'None' },
  { key: 'optional', label: 'Opt.' },
  { key: 'mandatory', label: 'Mand.' },
] as const;

/* ════════════════════════════════════════════════════════════════════
 * SECTION 1 — the four punch-type cards + save/reset/sync actions
 * (the "Custom Punch Type" sub-screen)
 * ════════════════════════════════════════════════════════════════════ */
export function PunchTypeCards() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [ipInput, setIpInput] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const [cfgRes, devRes] = await Promise.all([
        fetch('/api/attendance/punch-config', { headers: authHeaders() }),
        fetch('/api/attendance/biometric/devices', { headers: authHeaders() }),
      ]);
      if (cfgRes.ok) {
        const data = await cfgRes.json();
        setCfg({ ...(data.config || {}) } as Config);
      }
      if (devRes.ok) {
        const data = await devRes.json();
        setDevices((data.devices || []).slice(0, 20));
      }
    } catch { /* defaults are fine */ }
    setLoaded(true);
  }, []);

  useEffect(() => { load() }, [load]);

  const set = <K extends keyof Config>(key: K, value: Config[K]) => {
    setCfg(c => (c ? { ...c, [key]: value } : c));
  };
  const setMode = (m: 'web' | 'mobile' | 'biometric' | 'qr', v: boolean) => {
    setCfg(c => (c ? { ...c, allowedPunchModes: { ...c.allowedPunchModes, [m]: v } } : c));
  };
  const selfieOn = cfg ? cfg.selfieRequired !== 'none' : false;
  const toggleSelfie = (v: boolean) => set('selfieRequired', v ? 'wfh_od' : 'none');
  const webOn = cfg ? cfg.webPunchEnabled && cfg.allowedPunchModes.web : false;
  const toggleWeb = (v: boolean) => { set('webPunchEnabled', v); setMode('web', v); };
  const bioOn = cfg ? cfg.biometricEnabled && cfg.allowedPunchModes.biometric : false;
  const toggleBio = (v: boolean) => { set('biometricEnabled', v); setMode('biometric', v); };
  const qrOn = cfg ? cfg.qrPunchEnabled && cfg.allowedPunchModes.qr : false;
  const toggleQr = (v: boolean) => { set('qrPunchEnabled', v); setMode('qr', v); };

  const save = async () => {
    if (!cfg) return;
    setSaving(true);
    try {
      const res = await fetch('/api/attendance/punch-config', {
        method: 'PATCH', headers: authHeaders(), body: JSON.stringify(cfg),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.config) setCfg(data.config);
      toast.success(res.ok ? 'Punch configuration saved & synced' : String(data.error || 'Save failed').slice(0, 140));
    } catch { toast.error('Save failed'); } finally { setSaving(false); }
  };

  const resetSaved = async () => {
    setResetting(true);
    try {
      const res = await fetch('/api/attendance/punch-config', { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.config) { setCfg(data.config); toast.success('Reloaded the saved configuration from the server'); }
      else toast.error('Reload failed');
    } catch { toast.error('Reload failed'); } finally { setResetting(false); }
  };

  const syncDevices = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/attendance/biometric/sync', {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ action: 'sync-now' }),
      });
      toast.success(res.ok ? 'Sync triggered — pulling logs from all devices' : 'Sync scheduled on the next device heartbeat');
      load();
    } catch { toast.error('Sync trigger failed'); } finally { setSyncing(false); }
  };

  const addIp = () => {
    const v = ipInput.trim();
    if (!v) return;
    if (!/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(v)) { toast.error('Enter a valid IPv4 or CIDR (e.g. 192.168.10.5 or 10.0.0.0/24)'); return; }
    setCfg(c => (c && !c.ipWhitelist.includes(v) ? { ...c, ipWhitelist: [...c.ipWhitelist, v] } : c));
    setIpInput('');
  };
  const removeIp = (ip: string) => setCfg(c => (c ? { ...c, ipWhitelist: c.ipWhitelist.filter(i => i !== ip) } : c));

  if (!loaded && !cfg) {
    return <div className="thb-card p-10 text-center text-sm text-thb-text-muted">Loading punch types…</div>;
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* ── SELFIE PUNCH ── */}
        <PunchCard icon={<FiCamera className="w-5 h-5" />} accent="linear-gradient(135deg,#7c3aed,#a855f7)"
          title="Selfie Punch" desc="Live webcam selfie verification for web punches"
          on={selfieOn} onToggle={toggleSelfie}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {SELFIE_LEVELS.map(l => {
              const active = cfg?.selfieRequired === l.key;
              return (
                <button key={l.key} onClick={() => set('selfieRequired', l.key as Config['selfieRequired'])}
                  className={`text-left rounded-[11px] border px-3 py-2 transition-colors ${active ? 'border-violet-300 bg-violet-50/60' : 'border-thb-border bg-white hover:border-violet-200'}`}>
                  <b className="block text-[12px] text-thb-text-primary">{active && <FiCheck className="inline w-3 h-3 mr-1 text-violet-600" />}{l.title}</b>
                  <span className="block text-[10px] text-thb-text-muted mt-0.5">{l.desc}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-3 space-y-1.5">
            <b className="block text-[11.5px] text-thb-text-primary">If a selfie / location check fails</b>
            {FALLBACKS.map(f => {
              const active = cfg?.failedVerification === f.key;
              return (
                <button key={f.key} onClick={() => set('failedVerification', f.key as Config['failedVerification'])}
                  className={`w-full text-left rounded-[10px] border px-3 py-1.5 transition-colors ${active ? 'border-violet-300 bg-violet-50/50' : 'border-thb-border bg-white hover:border-violet-200'}`}>
                  <b className="block text-[11.5px] text-thb-text-primary">{active && <FiCheck className="inline w-3 h-3 mr-1 text-violet-600" />}{f.title}</b>
                  <span className="block text-[9.5px] text-thb-text-muted">{f.desc}</span>
                </button>
              );
            })}
          </div>
        </PunchCard>

        {/* ── WEB PUNCH ── */}
        <PunchCard icon={<FiWifi className="w-5 h-5" />} accent="linear-gradient(135deg,#2563eb,#38bdf8)"
          title="Web Punch" desc="Punch in / out from the browser (Selfie Punch screen)"
          on={webOn} onToggle={toggleWeb}>
          <div className="flex gap-2 flex-wrap items-center">
            <div className="flex-1 min-w-[180px]">
              <b className="block text-[11.5px] text-thb-text-primary">IP / network restriction</b>
              <span className="block text-[10px] text-thb-text-muted">Office web punches only from whitelisted networks</span>
            </div>
            <Toggle on={!!cfg?.ipRestriction} small onChange={v => set('ipRestriction', v)} label="IP restriction" />
          </div>
          <div className="mt-2.5 flex gap-2 flex-wrap items-center">
            <input value={ipInput} onChange={e => setIpInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addIp(); } }}
              placeholder="Add IP or CIDR, e.g. 192.168.10.0/24"
              className="flex-1 min-w-[170px] rounded-[10px] border border-thb-border bg-white px-3 py-1.5 text-[12px] outline-none focus:border-sky-300" />
            <button onClick={addIp}
              className="inline-flex items-center gap-1.5 rounded-[10px] bg-sky-600 text-white px-3 py-1.5 text-[12px] font-bold hover:bg-sky-700 transition-colors">
              <FiPlus className="w-3.5 h-3.5" /> Add IP
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(cfg?.ipWhitelist || []).map(ip => (
              <span key={ip} className="inline-flex items-center gap-1 text-[10.5px] font-mono font-semibold bg-sky-50 text-sky-700 border border-sky-100 rounded-full px-2.5 py-1">
                <FiWifi className="w-3 h-3" /> {ip}
                <button onClick={() => removeIp(ip)} className="text-sky-500 hover:text-red-500" aria-label={`Remove ${ip}`}><FiX className="w-3 h-3" /></button>
              </span>
            ))}
            {cfg && cfg.ipWhitelist.length === 0 && <span className="text-[10.5px] text-thb-text-muted">No IPs whitelisted yet.</span>}
          </div>
          <div className="mt-3 pt-3 border-t border-thb-border flex items-center gap-3">
            <div className="flex-1">
              <b className="block text-[11.5px] text-thb-text-primary">Auto-bypass IP check on approved WFH / OD</b>
              <span className="block text-[10px] text-thb-text-muted">Approved WFH or On-duty employees punch from any network</span>
            </div>
            <Toggle on={!!cfg?.autoBypassOnWfh} small onChange={v => set('autoBypassOnWfh', v)} label="Auto bypass on WFH" />
          </div>
          <div className="mt-2 pt-2 border-t border-thb-border flex items-center gap-3">
            <div className="flex-1">
              <b className="block text-[11.5px] text-thb-text-primary">Geo-fence (mobile app)</b>
              <span className="block text-[10px] text-thb-text-muted">Mobile punches recorded only inside the office radius</span>
            </div>
            <Toggle on={!!cfg?.geofenceEnabled} small onChange={v => set('geofenceEnabled', v)} label="Geofence" />
          </div>
        </PunchCard>

        {/* ── BIOMETRIC ── */}
        <PunchCard icon={<FiKey className="w-5 h-5" />} accent="linear-gradient(135deg,#059669,#34d399)"
          title="Biometric" desc="Office face / finger terminals — the default punch channel"
          on={bioOn} onToggle={toggleBio}>
          <div className="flex flex-wrap gap-1.5 mb-3">
            <Chip on label="Face / finger / card" />
            <Chip on label="Auto log sync" />
            <Chip on label="Device health alerts" />
          </div>
          <div className="flex items-center gap-3 rounded-[10px] border border-thb-border px-3 py-2">
            <FiClock className="w-4 h-4 text-emerald-600 shrink-0" />
            <div className="flex-1">
              <b className="block text-[11.5px] text-thb-text-primary">Auto-sync logs every</b>
              <div className="flex flex-wrap gap-1.5 mt-1">
                {[1, 5, 15, 30, 60].map(v => (
                  <button key={v} onClick={() => set('syncIntervalMinutes', v)}
                    className={`px-2.5 py-1 rounded-[8px] text-[11px] font-semibold border transition-colors ${cfg?.syncIntervalMinutes === v ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-thb-border bg-white text-thb-text-muted hover:border-emerald-200'}`}>
                    {v < 60 ? `${v} min` : '1 hour'}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="mt-2.5 flex items-center gap-3 rounded-[10px] border border-thb-border px-3 py-2">
            <FiShield className="w-4 h-4 text-emerald-600 shrink-0" />
            <div className="flex-1">
              <b className="block text-[11.5px] text-thb-text-primary">Ignore duplicate punches within</b>
              <div className="flex flex-wrap gap-1.5 mt-1">
                {[1, 2, 5, 10, 15].map(v => (
                  <button key={v} onClick={() => set('duplicateWindowMinutes', v)}
                    className={`px-2.5 py-1 rounded-[8px] text-[11px] font-semibold border transition-colors ${cfg?.duplicateWindowMinutes === v ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-thb-border bg-white text-thb-text-muted hover:border-emerald-200'}`}>
                    {v} min
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="mt-2.5 space-y-2">
            <div className="flex items-center gap-3">
              <span className="w-8 h-8 rounded-[9px] bg-amber-50 text-amber-600 grid place-items-center shrink-0"><FiRepeat className="w-4 h-4" /></span>
              <div className="flex-1">
                <b className="block text-[11.5px] text-thb-text-primary">Anti-passback</b>
                <span className="block text-[10px] text-thb-text-muted">Block a second &lsquo;In&rsquo; without an &lsquo;Out&rsquo;</span>
              </div>
              <Toggle on={!!cfg?.antiPassback} small onChange={v => set('antiPassback', v)} label="Anti passback" />
            </div>
            <div className="flex items-center gap-3">
              <span className="w-8 h-8 rounded-[9px] bg-sky-50 text-sky-600 grid place-items-center shrink-0"><FiAlertCircle className="w-4 h-4" /></span>
              <div className="flex-1">
                <b className="block text-[11.5px] text-thb-text-primary">Alert employee on missed punch</b>
                <span className="block text-[10px] text-thb-text-muted">End-of-shift notification with a link to regularize</span>
              </div>
              <Toggle on={!!cfg?.missedPunchAlert} small onChange={v => set('missedPunchAlert', v)} label="Missed punch alert" />
            </div>
          </div>
          <p className="text-[10px] text-thb-text-muted mt-2.5 mb-0">
            {devices.length} device{devices.length === 1 ? '' : 's'} registered · managed from the Biometric Devices master
          </p>
        </PunchCard>

        {/* ── QR CODE PUNCH ── */}
        <PunchCard icon={<FiGrid className="w-5 h-5" />} accent="linear-gradient(135deg,#d97706,#fbbf24)"
          title="QR Code Punch" desc="Scan the office QR code to punch in / out"
          on={qrOn} onToggle={toggleQr}>
          <div className="flex flex-wrap gap-1.5 mb-3">
            <Chip on label="Rotating office QR" />
            <Chip on label="Scan on entry & exit" />
            <Chip on label="Office-only code" />
          </div>
          <div className="flex items-center gap-3 rounded-[10px] border border-thb-border px-3 py-2">
            <FiRefreshCw className="w-4 h-4 text-amber-600 shrink-0" />
            <div className="flex-1">
              <b className="block text-[11.5px] text-thb-text-primary">QR code rotates every</b>
              <div className="flex flex-wrap gap-1.5 mt-1">
                {[1, 5, 10, 15, 30].map(v => (
                  <button key={v} onClick={() => set('qrRotateMinutes', v)}
                    className={`px-2.5 py-1 rounded-[8px] text-[11px] font-semibold border transition-colors ${cfg?.qrRotateMinutes === v ? 'bg-amber-500 border-amber-500 text-white' : 'border-thb-border bg-white text-thb-text-muted hover:border-amber-200'}`}>
                    {v} min
                  </button>
                ))}
              </div>
            </div>
          </div>
          <p className="text-[10px] text-thb-text-muted mt-2.5 mb-0 flex items-start gap-1.5">
            <FiInfo className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            Employees still need the QR punch permission — enable it per employee in Employee Punch Configuration.
          </p>
        </PunchCard>
      </div>

      {/* end actions */}
      <div className="thb-card px-5 py-4 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-start gap-2 text-[11px] text-thb-text-muted">
          <FiInfo className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>Card switches above are the tenant-wide masters; <b>Save &amp; sync</b> persists them for every employee.</span>
        </div>
        <div className="flex gap-2 flex-wrap">
          <button onClick={resetSaved} disabled={resetting}
            className="inline-flex items-center gap-1.5 rounded-[10px] px-4 py-2.5 text-[12.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 disabled:opacity-50 transition-colors">
            <FiRotateCcw className="w-4 h-4" /> {resetting ? 'Reloading…' : 'Reset to saved'}
          </button>
          <button onClick={syncDevices} disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-[10px] px-4 py-2.5 text-[12.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 disabled:opacity-50 transition-colors">
            <FiUpload className={`w-4 h-4 ${syncing ? 'animate-bounce' : ''}`} /> {syncing ? 'Syncing…' : 'Sync devices now'}
          </button>
          <button onClick={save} disabled={saving || !cfg}
            className="inline-flex items-center gap-1.5 rounded-[10px] px-5 py-2.5 text-[12.5px] font-bold text-white shadow-md hover:brightness-105 disabled:opacity-50 transition-all"
            style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 4px 12px rgba(22,163,74,.35)' }}>
            <FiSave className="w-4 h-4" /> {saving ? 'Saving…' : 'Save & sync'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════
 * SECTION 2 — Selfie Punch face-training approvals queue
 * ════════════════════════════════════════════════════════════════════ */
export function SelfieApprovals() {
  const [enrollments, setEnrollments] = useState<EnrollmentRow[]>([]);
  const [enrollBusy, setEnrollBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/attendance/selfie-enrollment?pending=1', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setEnrollments((data.pending || []).slice(0, 10));
      }
    } catch { /* queue renders empty */ }
  }, []);

  useEffect(() => { load() }, [load]);

  const reviewEnrollment = async (row: EnrollmentRow, action: 'approve' | 'reject') => {
    if (action === 'reject' && typeof window !== 'undefined') {
      const reason = window.prompt('Reason the employee will see (they can retrain after this):', 'Face views unclear — please retake in good light.');
      if (reason === null) return;
      if (!reason.trim()) { toast.error('A reject reason is required'); return; }
      setEnrollBusy(row.id);
      try {
        const res = await fetch('/api/attendance/selfie-enrollment', {
          method: 'PATCH', headers: authHeaders(),
          body: JSON.stringify({ id: row.id, action, rejectReason: reason.trim() }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          toast.error(String(data.error || 'Reject failed').slice(0, 130));
        } else {
          toast.success(`Rejected — ${row.employee?.firstName || 'employee'} can retrain`);
        }
      } catch { toast.error('Reject failed'); } finally { setEnrollBusy(null); load(); }
      return;
    }
    setEnrollBusy(row.id);
    try {
      const res = await fetch('/api/attendance/selfie-enrollment', {
        method: 'PATCH', headers: authHeaders(), body: JSON.stringify({ id: row.id, action }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(String(data.error || 'Approve failed').slice(0, 130));
      } else {
        toast.success(`Approved — selfie punch unlocked for ${row.employee?.firstName || 'the employee'}`);
      }
    } catch { toast.error('Approve failed'); } finally { setEnrollBusy(null); load(); }
  };

  return (
    <div className="thb-card overflow-hidden">
      <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <FiCamera className="w-4 h-4 text-violet-500" />
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Selfie punch — face training approvals</h3>
            <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${enrollments.length ? 'bg-amber-50 text-amber-700 border border-amber-100' : 'bg-emerald-50 text-emerald-700 border border-emerald-100'}`}>
              {enrollments.length ? `${enrollments.length} awaiting approval` : 'All done'}
            </span>
          </div>
          <p className="text-xs text-thb-text-muted mt-0.5 mb-0">
            Employees train the software with a 270° face view (front · left · right). Approve the training to unlock selfie punch validation — every punch selfie is then compared against it.
          </p>
        </div>
      </div>
      {enrollments.length ? (
        <div className="p-5 space-y-3">
          {enrollments.map(en => {
            const name = `${en.employee?.firstName || ''} ${en.employee?.lastName || ''}`.trim() || 'Employee';
            return (
              <div key={en.id} className={`rounded-[12px] border border-thb-border p-3.5 flex gap-3 flex-wrap ${enrollBusy === en.id ? 'opacity-60' : ''}`}
                style={{ background: 'linear-gradient(90deg,#faf5ff,white)' }}>
                <div className="grid grid-cols-3 gap-2 w-full sm:w-[300px]">
                  {([['front', en.frontImage], ['left', en.leftImage], ['right', en.rightImage]] as const).map(([view, img]) => (
                    <div key={view} className="rounded-[9px] border border-thb-border overflow-hidden bg-slate-50">
                      <img src={img} alt={`${name} ${view} view`} className="w-full h-[76px] object-cover" />
                      <div className="px-1.5 py-1 text-[9px] font-extrabold uppercase tracking-wider text-thb-text-muted text-center bg-white border-t border-thb-border">{view}</div>
                    </div>
                  ))}
                </div>
                <div className="flex-1 min-w-[220px] flex flex-col">
                  <b className="text-[13px] text-thb-text-primary">{name} <span className="font-normal text-thb-text-muted">· {en.employee?.employeeId || en.employee?.email || ''}</span></b>
                  <span className="text-[11px] text-thb-text-muted mt-0.5">
                    {en.employee?.department?.name || 'No department'} · submitted {new Date(en.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                  </span>
                  <span className="text-[10.5px] text-thb-text-muted mt-1 flex items-center gap-1.5">
                    <FiMapPin className="w-3 h-3" />
                    {en.gpsLat != null && en.gpsLng != null ? `Enrolled at ${Number(en.gpsLat).toFixed(4)}, ${Number(en.gpsLng).toFixed(4)}` : 'No GPS on the training'}
                  </span>
                  <div className="flex gap-2 mt-auto pt-3 flex-wrap">
                    <button onClick={() => reviewEnrollment(en, 'approve')} disabled={enrollBusy === en.id}
                      className="inline-flex items-center gap-1.5 text-white rounded-[10px] px-4 py-2 text-[12px] font-bold shadow-md hover:brightness-105 disabled:opacity-50 transition-all"
                      style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 4px 12px rgba(22,163,74,.35)' }}>
                      <FiCheck className="w-3.5 h-3.5" /> Approve &amp; unlock selfie punch
                    </button>
                    <button onClick={() => reviewEnrollment(en, 'reject')} disabled={enrollBusy === en.id}
                      className="inline-flex items-center gap-1.5 rounded-[10px] px-4 py-2 text-[12px] font-bold border border-red-200 bg-white text-red-600 hover:bg-red-50 disabled:opacity-50 transition-colors">
                      <FiX className="w-3.5 h-3.5" /> Reject with reason
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-8 text-sm text-thb-text-muted">
          <FiCamera className="inline w-5 h-5 mr-1.5 mb-1 text-thb-text-muted/60" />
          No face training awaiting approval. Employees submit their 270° training from the Selfie Punch screen.
        </div>
      )}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════
 * SECTION 3 — Employees & their punch types (the access matrix)
 * ════════════════════════════════════════════════════════════════════ */
export function EmployeePunchList() {
  const [perms, setPerms] = useState<PermRow[]>([]);
  const [permSearch, setPermSearch] = useState('');
  const [permBusy, setPermBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/attendance/remote-permissions', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setPerms((data.employees || []).slice(0, 300));
      }
    } catch { /* empty list */ }
    setLoaded(true);
  }, []);

  useEffect(() => { load() }, [load]);

  const patchPerm = async (row: PermRow, field: 'webCheckInEnabled' | 'mobileCheckInEnabled' | 'biometricPunchEnabled' | 'qrPunchEnabled', value: boolean) => {
    setPermBusy(row.id + field);
    const prev = perms;
    setPerms(list => list.map(e => (e.id === row.id ? { ...e, [field]: value } : e)));
    try {
      const res = await fetch('/api/attendance/remote-permissions', {
        method: 'PATCH', headers: authHeaders(),
        body: JSON.stringify({ employeeId: row.id, [field]: value }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPerms(prev);
        toast.error(String(data.error || 'Update failed').slice(0, 130));
      } else {
        const label = { webCheckInEnabled: 'Web punch', mobileCheckInEnabled: 'Mobile punch', biometricPunchEnabled: 'Biometric punch', qrPunchEnabled: 'QR punch' }[field];
        toast.success(`${row.firstName} ${row.lastName}: ${label} ${value ? 'enabled' : 'disabled'}`);
      }
    } catch {
      setPerms(prev);
      toast.error('Update failed');
    } finally { setPermBusy(null); }
  };

  const patchSelfie = async (row: PermRow, level: 'none' | 'optional' | 'mandatory') => {
    setPermBusy(row.id + 'selfie');
    const prev = perms;
    setPerms(list => list.map(e => (e.id === row.id ? { ...e, selfieRequired: level } : e)));
    try {
      const res = await fetch('/api/attendance/remote-permissions', {
        method: 'PATCH', headers: authHeaders(),
        body: JSON.stringify({ employeeId: row.id, selfieRequired: level }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPerms(prev);
        toast.error(String(data.error || 'Update failed').slice(0, 130));
      } else {
        toast.success(`${row.firstName} ${row.lastName}: selfie ${level}`);
      }
    } catch {
      setPerms(prev);
      toast.error('Update failed');
    } finally { setPermBusy(null); }
  };

  const filteredPerms = useMemo(() => {
    const q = permSearch.trim().toLowerCase();
    const src = perms;
    if (!q) return src.slice(0, 25);
    return src.filter(p =>
      `${p.firstName} ${p.lastName}`.toLowerCase().includes(q) ||
      p.employeeId.toLowerCase().includes(q) ||
      (p.department || '').toLowerCase().includes(q) ||
      (p.designation || '').toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q)).slice(0, 25);
  }, [perms, permSearch]);

  const stats = useMemo(() => ({
    web: perms.filter(p => p.webCheckInEnabled).length,
    mobile: perms.filter(p => p.mobileCheckInEnabled).length,
    biometric: perms.filter(p => p.biometricPunchEnabled).length,
    qr: perms.filter(p => p.qrPunchEnabled).length,
    selfie: perms.filter(p => p.selfieRequired === 'mandatory').length,
  }), [perms]);

  return (
    <div className="thb-card overflow-hidden">
      <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <FiUserCheck className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Employees &amp; their punch types</h3>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600 border border-indigo-100">
              <FiAlertTriangle className="w-3 h-3" /> Enforced on every punch
            </span>
            <span className="text-[11px] text-thb-text-muted">{perms.length} employees</span>
          </div>
          <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Who can punch with Web / Mobile / Biometric / QR — changes apply instantly.</p>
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
            <FiRefreshCw className={`w-3.5 h-3.5 ${loaded ? '' : 'animate-pulse'}`} />
          </button>
        </div>
      </div>

      <div className="px-5 py-2.5 border-b border-thb-border flex gap-2 flex-wrap text-[11px] font-semibold">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-sky-50 text-sky-700 border border-sky-100"><FiWifi className="w-3 h-3" /> Web: {stats.web}</span>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100"><FiMapPin className="w-3 h-3" /> Mobile: {stats.mobile}</span>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-teal-50 text-teal-700 border border-teal-100"><FiKey className="w-3 h-3" /> Biometric: {stats.biometric}</span>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-100"><FiGrid className="w-3 h-3" /> QR: {stats.qr}</span>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-violet-50 text-violet-700 border border-violet-100"><FiCamera className="w-3 h-3" /> Selfie mandatory: {stats.selfie}</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse" style={{ minWidth: 760 }}>
          <thead>
            <tr className="bg-slate-50/70">
              {['Employee', 'Web punch', 'Mobile app', 'Biometric device', 'QR code punch', 'Selfie required'].map(h => (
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
                  <td className="px-4 py-3"><Toggle on={p.webCheckInEnabled} small label={`Web punch for ${fullName}`} onChange={v => patchPerm(p, 'webCheckInEnabled', v)} /></td>
                  <td className="px-4 py-3"><Toggle on={p.mobileCheckInEnabled} small label={`Mobile punch for ${fullName}`} onChange={v => patchPerm(p, 'mobileCheckInEnabled', v)} /></td>
                  <td className="px-4 py-3"><Toggle on={p.biometricPunchEnabled} small label={`Biometric punch for ${fullName}`} onChange={v => patchPerm(p, 'biometricPunchEnabled', v)} /></td>
                  <td className="px-4 py-3"><Toggle on={p.qrPunchEnabled} small label={`QR punch for ${fullName}`} onChange={v => patchPerm(p, 'qrPunchEnabled', v)} /></td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="inline-flex rounded-[10px] border border-thb-border overflow-hidden">
                      {EMP_SELFIE.map(s => (
                        <button key={s.key} disabled={!!busy} onClick={() => patchSelfie(p, s.key)}
                          className={`px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${p.selfieRequired === s.key ? 'bg-indigo-500 text-white' : 'bg-white text-thb-text-muted hover:bg-slate-50'}`}>
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
            {loaded && filteredPerms.length === 0 && (
              <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-thb-text-muted">
                {perms.length === 0 ? 'No active employees found.' : 'No employee matches this search.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════
 * SECTION 4 — Fence Matrix (employee × geofence assignment)
 * ════════════════════════════════════════════════════════════════════ */
type FMatrixFence = { id: string; name: string; centerLat: number; centerLng: number; radiusMeters: number; polygon?: unknown };

export function FenceMatrix() {
  const [perms, setPerms] = useState<PermRow[]>([]);
  const [fmFences, setFmFences] = useState<FMatrixFence[]>([]);
  const [fmAssignments, setFmAssignments] = useState<Record<string, string[]>>({});
  const [fmCounts, setFmCounts] = useState<Record<string, number>>({});
  const [fmSearch, setFmSearch] = useState('');
  const [fmBusy, setFmBusy] = useState<string | null>(null);
  const [fmGroupBy, setFmGroupBy] = useState<'department' | 'designation' | 'grade'>('department');
  const [fmGroupValue, setFmGroupValue] = useState('');
  const [fmGroupFences, setFmGroupFences] = useState<Record<string, boolean>>({});

  const loadPerms = useCallback(async () => {
    try {
      const res = await fetch('/api/attendance/remote-permissions', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setPerms((data.employees || []).slice(0, 300));
      }
    } catch { /* empty list */ }
  }, []);

  const loadFenceMatrix = useCallback(async () => {
    try {
      const res = await fetch('/api/attendance/geofence-assignments', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setFmFences(data.fences || []);
        setFmAssignments(Object.fromEntries(
          Object.entries(data.assignments || {}).map(([eid, a]) => [eid, (a as { fenceIds?: string[] }).fenceIds || []]),
        ));
        setFmCounts(data.fenceCounts || {});
      }
    } catch { /* the matrix section simply renders empty */ }
  }, []);

  useEffect(() => { loadPerms(); loadFenceMatrix(); }, [loadPerms, loadFenceMatrix]);

  const fmGroups = useMemo(() => {
    const by = { department: new Set<string>(), designation: new Set<string>(), grade: new Set<string>() };
    perms.forEach(p => {
      if (p.department) by.department.add(p.department);
      if (p.designation) by.designation.add(p.designation);
    });
    return {
      department: [...by.department].sort(),
      designation: [...by.designation].sort(),
      grade: [...by.designation].sort(),
    } as Record<string, string[]>;
  }, [perms]);

  const fmFilteredPerms = useMemo(() => {
    const q = fmSearch.trim().toLowerCase();
    const src = perms;
    if (!q) return src.slice(0, 25);
    return src.filter(p =>
      `${p.firstName} ${p.lastName}`.toLowerCase().includes(q) ||
      p.employeeId.toLowerCase().includes(q) ||
      (p.department || '').toLowerCase().includes(q) ||
      (p.designation || '').toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q)).slice(0, 25);
  }, [perms, fmSearch]);

  const fmAssigned = perms.filter(p => (fmAssignments[p.id] || []).length > 0).length;

  const fmToggle = async (empId: string, fenceId: string) => {
    const current = fmAssignments[empId] || [];
    const next = current.includes(fenceId) ? current.filter(f => f !== fenceId) : [...current, fenceId];
    setFmAssignments(a => ({ ...a, [empId]: next }));
    setFmBusy(`cell:${empId}:${fenceId}`);
    try {
      const res = await fetch('/api/attendance/geofence-assignments', {
        method: 'PUT', headers: authHeaders(),
        body: JSON.stringify({ employeeIds: [empId], fenceIds: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFmAssignments(a => ({ ...a, [empId]: current }));
        toast.error(String(data.error || 'Could not update the fence assignment').slice(0, 140));
      } else {
        toast.success(next.length === 0
          ? `${(perms.find(p => p.id === empId)?.firstName || 'Employee')} now validates against ALL active fences`
          : `${(perms.find(p => p.id === empId)?.firstName || 'Employee')} → ${next.length} fence${next.length > 1 ? 's' : ''}`);
      }
    } catch {
      setFmAssignments(a => ({ ...a, [empId]: current }));
      toast.error('Network error — fence assignment reverted');
    } finally { setFmBusy(null); }
  };

  const fmClearEmp = async (empId: string) => {
    const current = fmAssignments[empId] || [];
    if (current.length === 0) return;
    setFmAssignments(a => ({ ...a, [empId]: [] }));
    setFmBusy(`emp:${empId}`);
    try {
      const res = await fetch('/api/attendance/geofence-assignments', {
        method: 'PUT', headers: authHeaders(),
        body: JSON.stringify({ employeeIds: [empId], fenceIds: [] }),
      });
      if (!res.ok) { setFmAssignments(a => ({ ...a, [empId]: current })); toast.error('Could not clear the assignment'); }
      else toast.success('Assignment cleared — all active fences apply');
    } catch { setFmAssignments(a => ({ ...a, [empId]: current })); }
    finally { setFmBusy(null); }
  };

  const fmGroupApply = async () => {
    const fenceIds = Object.entries(fmGroupFences).filter(([, on]) => on).map(([id]) => id);
    if (!fmGroupValue) { toast.error('Pick a group value first (department / designation / grade)'); return; }
    if (fenceIds.length === 0) { toast.error('Select at least one fence for the group'); return; }
    setFmBusy('group');
    try {
      const res = await fetch('/api/attendance/geofence-assignments', {
        method: 'PUT', headers: authHeaders(),
        body: JSON.stringify({ groupBy: fmGroupBy, groupValue: fmGroupValue, fenceIds }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(String(data.error || 'Group assignment failed').slice(0, 140)); return; }
      toast.success(`Fences applied to ${data.appliedTo} employee(s) in ${fmGroupBy} "${fmGroupValue}"`);
      setFmGroupFences({});
      await loadFenceMatrix();
    } catch { toast.error('Network error — group assignment failed'); }
    finally { setFmBusy(null); }
  };

  return (
    <div className="thb-card overflow-hidden" style={{ borderColor: 'rgba(13,148,136,.35)', boxShadow: '0 8px 28px rgba(13,148,136,.12)' }}>
      <div className="px-5 py-4 border-b border-thb-border flex items-center gap-3 flex-wrap"
        style={{ background: 'linear-gradient(90deg,#f0fdfa,white)' }}>
        <span className="w-10 h-10 rounded-[12px] grid place-items-center text-white shrink-0" style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)' }}>
          <FiMapPin className="w-4.5 h-4.5" />
        </span>
        <div className="flex-1 min-w-[200px]">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Fence Matrix</h3>
            <span className="text-[10px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded-[6px] bg-teal-50 text-teal-700 border border-teal-100">Geo assignment</span>
            <span className="text-[11px] text-thb-text-muted">
              {fmAssigned > 0 ? `${fmAssigned} employee${fmAssigned > 1 ? 's' : ''} scoped` : 'unscoped — all active fences apply to everyone'}
            </span>
          </div>
          <p className="text-[11.5px] text-thb-text-muted m-0 mt-0.5">Tick the fence(s) each employee must punch from — leave all empty and every active fence validates them (today&rsquo;s behavior). Create fences in <b>Configuration → Geo Fencing</b>.</p>
        </div>
        <button onClick={loadFenceMatrix} disabled={fmBusy === 'group'}
          className="inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[11.5px] font-bold border border-teal-200 bg-white text-teal-700 hover:bg-teal-50 disabled:opacity-50">
          <FiRefreshCw className={`w-3.5 h-3.5 ${fmBusy === 'group' ? 'animate-spin' : ''}`} /> Reload matrix
        </button>
      </div>

      {fmFences.length === 0 ? (
        <div className="p-8 text-center">
          <FiMapPin className="w-6 h-6 mx-auto text-thb-text-muted/50 mb-2" />
          <b className="block text-[13px] text-thb-text-muted">No active fences yet</b>
          <span className="block text-[11.5px] text-thb-text-muted/80 mt-0.5">Create the office fence(s) in Configuration → Geo Fencing first; they appear here for assignment.</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[300px_1fr]">
          <div className="border-b lg:border-b-0 lg:border-r border-thb-border p-4 space-y-3.5 bg-slate-50/60">
            <div className="text-[10.5px] font-extrabold uppercase tracking-wide text-thb-text-muted">Fences · coverage</div>
            <div className="space-y-2">
              {fmFences.map(f => {
                const isPoly = (() => { try { const p = f.polygon as Record<string, unknown> | undefined; const geo = p?.type === 'Feature' ? p?.geometry : p; return (geo as Record<string, unknown> | undefined)?.type === 'Polygon'; } catch { return false; } })();
                const n = fmCounts[f.id] || 0;
                return (
                  <div key={f.id} className="rounded-xl border border-thb-border bg-white px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className={`w-7 h-7 rounded-[9px] grid place-items-center shrink-0 ${isPoly ? 'bg-violet-50 text-violet-600' : 'bg-teal-50 text-teal-600'}`}>
                        {isPoly ? <FiGrid className="w-3.5 h-3.5" /> : <FiMapPin className="w-3.5 h-3.5" />}
                      </span>
                      <b className="flex-1 min-w-0 text-[12.5px] text-thb-text-primary truncate">{f.name}</b>
                    </div>
                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                      <span className="text-[10px] font-mono text-thb-text-muted">{f.centerLat.toFixed(3)}, {f.centerLng.toFixed(3)}{isPoly ? ' · area' : ` · r=${f.radiusMeters}m`}</span>
                      <span className={`ml-auto inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full ${n ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-slate-50 text-slate-400 border border-slate-200'}`}>
                        <FiUserCheck className="w-2.5 h-2.5" /> {n} assigned
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="rounded-2xl border border-dashed border-teal-300 bg-white p-3.5 space-y-2.5" style={{ background: 'linear-gradient(140deg,#f0fdfa,#ffffff)' }}>
              <div className="flex items-center gap-1.5">
                <FiAlertCircle className="w-3.5 h-3.5 text-teal-600" />
                <b className="text-[11.5px] text-thb-text-primary">Group applicator</b>
                <span className="text-[9.5px] text-thb-text-muted">bulk</span>
              </div>
              <p className="text-[10.5px] text-thb-text-muted leading-snug m-0">Assign a set of fences to an entire department, designation or grade in one shot.</p>
              <div className="grid grid-cols-2 gap-2">
                <select value={fmGroupBy} onChange={e => { setFmGroupBy(e.target.value as 'department' | 'designation' | 'grade'); setFmGroupValue(''); }}
                  className="rounded-[9px] border border-thb-border bg-white px-2 py-1.5 text-[11.5px] font-semibold text-thb-text-primary outline-none focus:border-teal-300">
                  <option value="department">Department</option>
                  <option value="designation">Designation</option>
                  <option value="grade">Grade</option>
                </select>
                <select value={fmGroupValue} onChange={e => setFmGroupValue(e.target.value)}
                  className="rounded-[9px] border border-thb-border bg-white px-2 py-1.5 text-[11.5px] text-thb-text-primary outline-none focus:border-teal-300">
                  <option value="">— pick {fmGroupBy} —</option>
                  {(fmGroups[fmGroupBy] || []).map(g => <option key={g} value={g}>{g}</option>)}
                </select>
              </div>
              <div className="space-y-1.5 max-h-[130px] overflow-y-auto pr-0.5">
                {fmFences.map(f => (
                  <label key={f.id} className="flex items-center gap-2 rounded-[9px] border border-thb-border bg-white px-2.5 py-1.5 cursor-pointer hover:border-teal-300">
                    <input type="checkbox" checked={!!fmGroupFences[f.id]}
                      onChange={e => setFmGroupFences(s => ({ ...s, [f.id]: e.target.checked }))}
                      className="accent-teal-600 w-3.5 h-3.5" />
                    <span className="text-[11px] font-semibold text-thb-text-primary truncate">{f.name}</span>
                  </label>
                ))}
              </div>
              <button onClick={fmGroupApply} disabled={fmBusy === 'group' || !fmGroupValue}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-[10px] px-3 py-2 text-[11.5px] font-bold text-white shadow-sm hover:brightness-105 disabled:opacity-50 transition-all"
                style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)' }}>
                {fmBusy === 'group' ? 'Applying…' : <><FiCheck className="w-3.5 h-3.5" /> Apply to whole group</>}
              </button>
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center gap-2 mb-3 flex-wrap">
              <div className="relative flex-1 min-w-[180px] max-w-[300px]">
                <FiSearch className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-thb-text-muted" />
                <input value={fmSearch} onChange={e => setFmSearch(e.target.value)}
                  placeholder="Filter employees for the matrix…"
                  className="w-full rounded-[10px] border border-thb-border bg-white pl-8 pr-3 py-2 text-[12px] outline-none focus:border-teal-300" />
              </div>
              <span className="text-[10.5px] text-thb-text-muted">showing {fmFilteredPerms.length} of {perms.length} · click cells to toggle · empty row = all fences</span>
            </div>
            <div className="overflow-x-auto rounded-xl border border-thb-border">
              <table className="w-full text-left border-collapse" style={{ minWidth: 720 }}>
                <thead>
                  <tr className="bg-slate-50">
                    <th className="px-3 py-2.5 text-[10.5px] font-extrabold uppercase tracking-wide text-thb-text-muted border-b border-thb-border sticky left-0 bg-slate-50 z-10" style={{ minWidth: 210 }}>Employee</th>
                    {fmFences.map(f => (
                      <th key={f.id} className="px-2.5 py-2.5 text-[10px] font-bold text-thb-text-secondary border-b border-thb-border text-center" style={{ minWidth: 90 }}>
                        <span className="block truncate max-w-[90px] mx-auto" title={f.name}>{f.name}</span>
                      </th>
                    ))}
                    <th className="px-2.5 py-2.5 text-[10px] font-extrabold uppercase tracking-wide text-thb-text-muted border-b border-thb-border text-center" style={{ minWidth: 70 }}>All</th>
                  </tr>
                </thead>
                <tbody>
                  {fmFilteredPerms.map((p, idx) => {
                    const rowAssigned = fmAssignments[p.id] || [];
                    return (
                      <tr key={p.id} className={idx % 2 ? 'bg-slate-50/50' : 'bg-white'}>
                        <td className="px-3 py-2 border-b border-slate-100 sticky left-0 z-10 bg-inherit">
                          <b className="block text-[11.5px] text-thb-text-primary leading-tight">{p.firstName} {p.lastName}</b>
                          <span className="block text-[9.5px] text-thb-text-muted font-mono">{p.employeeId} · {p.department || '—'}</span>
                        </td>
                        {fmFences.map(f => {
                          const on = rowAssigned.includes(f.id);
                          const cellBusy = fmBusy === `cell:${p.id}:${f.id}`;
                          return (
                            <td key={f.id} className="px-2.5 py-2 border-b border-slate-100 text-center">
                              <button role="switch" aria-checked={on} aria-label={`${f.name} for ${p.firstName} ${p.lastName}`}
                                onClick={() => fmToggle(p.id, f.id)} disabled={cellBusy || fmBusy === 'group'}
                                className={`w-[30px] h-[30px] mx-auto rounded-[9px] grid place-items-center transition-all border ${on
                                  ? 'bg-teal-500 border-teal-500 text-white shadow-sm hover:bg-teal-600'
                                  : 'bg-white border-slate-200 text-slate-300 hover:border-teal-300 hover:text-teal-400'} ${cellBusy ? 'animate-pulse' : ''}`}>
                                {on ? <FiCheck className="w-3.5 h-3.5" /> : <FiX className="w-3 h-3 opacity-40" />}
                              </button>
                            </td>
                          );
                        })}
                        <td className="px-2.5 py-2 border-b border-slate-100 text-center">
                          <button onClick={() => fmClearEmp(p.id)} disabled={rowAssigned.length === 0 || fmBusy === `emp:${p.id}`}
                            title="Clear assignment → all active fences apply"
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[9.5px] font-bold border transition-colors ${rowAssigned.length === 0
                              ? 'bg-slate-50 text-slate-300 border-slate-200'
                              : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'}`}>
                            {rowAssigned.length === 0 ? <FiCheck className="w-2.5 h-2.5" /> : <FiX className="w-2.5 h-2.5" />}
                            {rowAssigned.length === 0 ? 'auto' : `${rowAssigned.length} → clear`}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {fmFilteredPerms.length === 0 && (
                    <tr><td colSpan={fmFences.length + 2} className="px-4 py-8 text-center text-[12px] text-thb-text-muted">No employee matches this filter.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex items-start gap-1.5 mt-2.5 text-[10.5px] text-thb-text-muted">
              <FiInfo className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="leading-snug">Green tick = the employee&rsquo;s punch validates against that fence only. <b>auto</b> (no ticks) = every active fence — the tenant default. Assignments apply to web &amp; selfie punches instantly; biometric punches stay device-bound.</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════
 * SECTION 5 — QR Pass Policies (owner's scenarios 2026-12-24)
 *   • Which punch channel validates an approved hourly permission
 *     (selfie / biometric / web / QR).
 *   • When QR: selfie MANDATORY toggle — a shared QR still fails the
 *     colleague's face verification (anti pass-sharing loophole).
 *   • Visitor gate passes: selfie proof (entry selfie captured, compared
 *     at exit) + default QR validity in minutes.
 * LIVES at /attendance/punch-configuration/qr-policies (tenant-admin only)
 * via ../qr-policies. Persisted through /api/attendance/punch-config.
 * ═══════════════════════════════════════════════════════════════════════ */
type QrPolicyConfig = {
  permissionPunchType?: 'selfie' | 'biometric' | 'web' | 'qr';
  permissionQrSelfieMandatory?: boolean;
  visitorSelfieProof?: boolean;
  visitorQrDefaultMinutes?: number;
};

const PUNCH_TYPE_OPTIONS: { key: NonNullable<QrPolicyConfig['permissionPunchType']>; title: string; desc: string }[] = [
  { key: 'selfie', title: 'Selfie', desc: 'The employee self-punches with a verified selfie' },
  { key: 'biometric', title: 'Biometric', desc: 'Fingerprint / face terminal at the office' },
  { key: 'web', title: 'Web', desc: 'Browser punch from the office network' },
  { key: 'qr', title: 'QR', desc: 'Admin issues a gate QR pass beside the approved request' },
];

export function QrPolicyCards() {
  const [cfg, setCfg] = useState<QrPolicyConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/attendance/punch-config', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setCfg({
          permissionPunchType: data.config?.permissionPunchType || 'web',
          permissionQrSelfieMandatory: !!data.config?.permissionQrSelfieMandatory,
          visitorSelfieProof: data.config?.visitorSelfieProof !== false,
          visitorQrDefaultMinutes: Number(data.config?.visitorQrDefaultMinutes) || 240,
        });
      }
    } catch { /* defaults are fine */ }
    setLoaded(true);
  }, []);
  useEffect(() => { load() }, [load]);

  const set = <K extends keyof QrPolicyConfig>(key: K, value: QrPolicyConfig[K]) =>
    setCfg(c => (c ? { ...c, [key]: value } : c));

  const save = async () => {
    if (!cfg) return;
    setSaving(true);
    try {
      const res = await fetch('/api/attendance/punch-config', {
        method: 'PATCH', headers: authHeaders(), body: JSON.stringify(cfg),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.config) {
        setCfg({
          permissionPunchType: data.config.permissionPunchType,
          permissionQrSelfieMandatory: !!data.config.permissionQrSelfieMandatory,
          visitorSelfieProof: data.config.visitorSelfieProof !== false,
          visitorQrDefaultMinutes: Number(data.config.visitorQrDefaultMinutes) || 240,
        });
      }
      toast.success(res.ok ? 'QR pass policies saved' : String(data.error || 'Save failed').slice(0, 140));
    } catch { toast.error('Save failed'); } finally { setSaving(false); }
  };

  if (!loaded || !cfg) {
    return <div className="thb-card p-6 text-sm text-slate-400">Loading QR pass policies…</div>;
  }

  const permIsQr = cfg.permissionPunchType === 'qr';

  return (
    <div className="space-y-4">
      {/* Policy 1 — hourly permission validation channel */}
      <div className="thb-card p-5">
        <h3 className="text-sm font-bold text-thb-text-primary mb-1">Hourly permission — gate validation</h3>
        <p className="text-xs text-thb-text-muted mb-3">
          When an hourly permission is approved, this is the punch that validates it at the gate.
          Choose <b>QR</b> to issue a QR pass beside the approved request.
        </p>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          {PUNCH_TYPE_OPTIONS.map(o => (
            <button key={o.key} type="button" onClick={() => set('permissionPunchType', o.key)}
              className={`p-3 rounded-xl border-2 text-left transition-all ${
                cfg.permissionPunchType === o.key
                  ? 'border-violet-400 bg-violet-50 shadow-sm'
                  : 'border-slate-200 bg-white hover:border-violet-200'}`}
              aria-pressed={cfg.permissionPunchType === o.key}>
              <span className="block text-sm font-bold text-thb-text-primary">{o.title}</span>
              <span className="block text-[10.5px] text-thb-text-muted mt-0.5 leading-snug">{o.desc}</span>
            </button>
          ))}
        </div>

        {/* Anti pass-sharing toggle — only meaningful when QR is chosen */}
        <label className={`mt-3 flex items-start gap-2.5 p-3 rounded-xl border-2 transition-all ${
          permIsQr ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50 opacity-60'}`}>
          <input
            type="checkbox" checked={!!cfg.permissionQrSelfieMandatory} disabled={!permIsQr}
            onChange={e => set('permissionQrSelfieMandatory', e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-amber-600"
          />
          <span>
            <span className="block text-xs font-bold text-thb-text-primary">Selfie mandatory on permission QR scans</span>
            <span className="block text-[10.5px] text-thb-text-muted mt-0.5 leading-snug">
              Closes the sharing loophole: an employee who forwards the QR to a colleague still fails
              the face verification at the gate — every scan is checked against the requester&apos;s
              enrolled face.
            </span>
          </span>
        </label>
      </div>

      {/* Policy 2 — visitor gate pass selfie proof */}
      <div className="thb-card p-5">
        <h3 className="text-sm font-bold text-thb-text-primary mb-1">Visitor gate passes</h3>
        <p className="text-xs text-thb-text-muted mb-3">
          Visitor QRs are generated per visitor beside the approved gate pass request, with an
          optional time validity set at issue.
        </p>
        <label className="flex items-start gap-2.5 p-3 rounded-xl border-2 border-emerald-200 bg-emerald-50">
          <input
            type="checkbox" checked={cfg.visitorSelfieProof !== false}
            onChange={e => set('visitorSelfieProof', e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-emerald-600"
          />
          <span>
            <span className="block text-xs font-bold text-thb-text-primary">Selfie proof on visitor QRs</span>
            <span className="block text-[10.5px] text-thb-text-muted mt-0.5 leading-snug">
              The visitor&apos;s selfie is captured at ENTRY and stored on their QR; the EXIT scan
              compares a fresh selfie against it — a different person cannot walk out with the pass.
              Mismatch → retry.
            </span>
          </span>
        </label>
        <div className="mt-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
          <span className="block text-xs font-bold text-thb-text-primary">QR expiry rule</span>
          <span className="block text-[10.5px] text-thb-text-muted mt-0.5 leading-snug">
            A QR gets a time limit ONLY when the admin types a validity while issuing it (beside the
            request). With no validity, the QR never times out — it stays usable until its punches
            are consumed (first punch = IN, second punch = OUT) and then it is dead and can never be
            scanned again.
          </span>
        </div>
      </div>

      {/* Save */}
      <div className="flex justify-end gap-2">
        <button onClick={load} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50">Reload</button>
        <button onClick={save} disabled={saving}
          className="px-5 py-2 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save QR Policies'}
        </button>
      </div>
    </div>
  );
}
