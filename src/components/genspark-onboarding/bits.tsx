'use client';

/**
 * GENSPARK ONBOARDING — shared UI primitives, ported 1:1 from the
 * approved Genspark prototype (ob-ui.jsx) to React/TypeScript. Every
 * screen wraps its content in <GoScope> which imports go.css and
 * applies the .go-scope class. Also exports the API fetch helpers
 * (same per-tab token convention as every other module).
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import './go.css';

// ─── auth headers + fetch helper ───────────────────────────────
export function getAuthHeaders(): HeadersInit {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

export function useGoApi<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(url, { headers: getAuthHeaders(), cache: 'no-store' });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || 'Request failed');
      setData(payload as T);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    const t = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(t);
  }, [load]);

  return { data, loading, error, reload: load };
}

export async function goPost<T = { ok: boolean }>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error || 'Request failed');
  return payload as T;
}

// ─── scope wrapper ─────────────────────────────────────────────
export function GoScope({ children }: { children: ReactNode }) {
  return <div className="go-scope">{children}</div>;
}

// ─── avatar / employee cell ────────────────────────────────────
export interface AvEmp { name: string; initials?: string; hue?: number }
function initialsOf(name: string) {
  return name.split(' ').map(s => s[0]).slice(0, 2).join('').toUpperCase();
}
export function Avatar({ e, size = 30 }: { e: AvEmp; size?: number }) {
  const h = e.hue ?? 258;
  return (
    <div
      className="av"
      style={{
        width: size, height: size, fontSize: Math.max(9, size * 0.38),
        background: `oklch(0.93 0.04 ${h})`, color: `oklch(0.42 0.12 ${h})`,
      }}
    >
      {e.initials ?? initialsOf(e.name)}
    </div>
  );
}
export function Emp({ e, sub, size = 28 }: { e: AvEmp; sub?: string; size?: number }) {
  return (
    <div className="emp">
      <Avatar e={e} size={size} />
      <div style={{ minWidth: 0 }}>
        <b>{e.name}</b>
        <span>{sub ?? ''}</span>
      </div>
    </div>
  );
}

// ─── badges / stages / progress ────────────────────────────────
const STATUS_CLS: Record<string, string> = {
  'On track': 'b-ok', 'Completed': 'b-ok', 'Done': 'b-ok', done: 'b-ok',
  'Acknowledged': 'b-ok', 'Active': 'b-ok', 'Allocated': 'b-ok', 'Cleared': 'b-ok',
  'Complete': 'b-ok', 'Configured': 'b-ok', 'Verified': 'b-ok', 'Attended': 'b-ok',
  'Published': 'b-ok', 'Ready': 'b-ok', 'acknowledged': 'b-ok',
  'At risk': 'b-warn', 'In progress': 'b-info', progress: 'b-info', 'Pending': 'b-warn',
  pending: '', 'Not started': '', 'Scheduled': 'b-vio', scheduled: 'b-vio',
  'Requested': 'b-warn', 'Awaiting': 'b-warn', 'In transit': 'b-info', 'Draft': '',
  'Completing': 'b-vio', 'Registered': 'b-info', 'Synced': 'b-ok', 'Connected': 'b-ok',
  'Overdue': 'b-bad', overdue: 'b-bad', 'Blocked': 'b-bad', 'Not acknowledged': 'b-bad',
  'Missed': 'b-bad', 'Failed': 'b-bad', Late: 'b-bad', Inactive: '',
};
export const STAGE_LABEL: Record<string, string> = {
  done: 'Done', progress: 'In progress', pending: 'Not started',
  overdue: 'Overdue', scheduled: 'Scheduled',
};
export function Badge({ s, children }: { s?: string; children?: ReactNode }) {
  const key = s ?? '';
  return <span className={'badge ' + (STATUS_CLS[key] ?? '')}><i />{children ?? STAGE_LABEL[key] ?? key}</span>;
}
export function Prog({ v, tone, w }: { v: number; tone?: string; w?: number | string }) {
  const t = tone ?? (v >= 85 ? 'ok' : v < 30 ? 'warn' : '');
  return (
    <div className={'prog ' + t} style={{ width: w }}>
      <div style={{ width: `${Math.min(100, v)}%` }} />
    </div>
  );
}
export function ProgCell({ v, tone }: { v: number; tone?: string }) {
  return (
    <div className="row" style={{ gap: 10 }}>
      <Prog v={v} tone={tone} w={90} />
      <span className="mono" style={{ fontSize: 12, width: 34 }}>{v}%</span>
    </div>
  );
}
export function StageCell({ s }: { s: string }) {
  const map: Record<string, [string, string]> = {
    done: ['cs-ok', '✓'], progress: ['cs-info', '…'], pending: ['cs-no', '–'],
    overdue: ['cs-bad', '!'], scheduled: ['cs-info', '◷'],
  };
  const [c, t] = map[s] || map.pending;
  return <span className={'cell-st ' + c} title={STAGE_LABEL[s]}>{t}</span>;
}

// ─── layout blocks ─────────────────────────────────────────────
export function Kpi({ l, v, unit, f, tone }: {
  l: string; v: string | number; unit?: string; f?: ReactNode; tone?: string;
}) {
  return (
    <div className={'card kpi ' + (tone || '')}>
      <div className="l">{l}</div>
      <div className="v">{v}{unit && <small>{unit}</small>}</div>
      {f && <div className="f">{f}</div>}
    </div>
  );
}
export function Card({ title, sub, acts, children, np, style, className }: {
  title?: string; sub?: ReactNode; acts?: ReactNode; children?: ReactNode;
  np?: boolean; style?: React.CSSProperties; className?: string;
}) {
  return (
    <div className={'card ' + (className || '')} style={style}>
      {title && (
        <div className="card-h">
          <h3>{title}</h3>
          {sub && <span className="sub">{sub}</span>}
          {acts && <div className="acts">{acts}</div>}
        </div>
      )}
      <div className={'card-b' + (np ? ' np' : '')}>{children}</div>
    </div>
  );
}
export function PH({ title, desc, acts }: { title: string; desc?: string; acts?: ReactNode }) {
  return (
    <div className="ph">
      <div>
        <h1>{title}</h1>
        {desc && <p>{desc}</p>}
      </div>
      {acts && <div className="acts">{acts}</div>}
    </div>
  );
}
export function Fld({ label, hint, children, span }: {
  label?: string; hint?: string; children: ReactNode; span?: number;
}) {
  return (
    <div className="fld" style={span ? { gridColumn: `span ${span}` } : undefined}>
      {label && <label>{label}</label>}
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}
export function Sel({ opts, value, onChange, sm, style, className }: {
  opts: string[]; value?: string; onChange?: (v: string) => void;
  sm?: boolean; style?: React.CSSProperties; className?: string;
}) {
  return (
    <select
      className={(sm ? 'sel sm' : 'sel') + (className ? ' ' + className : '')}
      value={value}
      onChange={e => onChange?.(e.target.value)}
      style={style}
    >
      {opts.map(o => <option key={o} value={o}>{o}</option>)}
    </select>
  );
}
export function Toggle({ on, onChange }: { on: boolean; onChange?: (v: boolean) => void }) {
  const [v, setV] = useState(on);
  return (
    <button
      type="button"
      className={'tgl' + (v ? ' on' : '')}
      onClick={() => { setV(!v); onChange?.(!v); }}
    />
  );
}
export function Tabs({ items, value, onChange }: {
  items: Array<[string, string] | [string, string, number]>; value: string; onChange: (k: string) => void;
}) {
  return (
    <div className="tabs">
      {items.map(it => {
        const [k, l, c] = it;
        return (
          <button key={k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>
            {l}{c != null && <span className="cnt">{c}</span>}
          </button>
        );
      })}
    </div>
  );
}
export function Seg({ items, value, onChange }: {
  items: string[]; value: string; onChange: (v: string) => void;
}) {
  return (
    <div className="seg">
      {items.map(i => (
        <button key={i} className={value === i ? 'on' : ''} onClick={() => onChange(i)}>{i}</button>
      ))}
    </div>
  );
}
export function Chips({ items, value, onChange }: {
  items: string[]; value: string; onChange: (v: string) => void;
}) {
  return (
    <div className="chips">
      {items.map(i => (
        <button key={i} className={'chip' + (value === i ? ' on' : '')} onClick={() => onChange(i)}>{i}</button>
      ))}
    </div>
  );
}
export function Drawer({ open, onClose, width = 560, head, children, foot }: {
  open: boolean; onClose: () => void; width?: number;
  head: ReactNode; children: ReactNode; foot?: ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      <div className="ov" onClick={onClose} />
      <div className="drawer" style={{ width: Math.min(width, typeof window !== 'undefined' ? window.innerWidth - 40 : width) }}>
        <div className="drawer-h">
          {head}
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="drawer-b">{children}</div>
        {foot && <div className="drawer-f">{foot}</div>}
      </div>
    </>
  );
}
export function Modal({ open, onClose, width = 560, title, sub, children, foot }: {
  open: boolean; onClose: () => void; width?: number; title?: string; sub?: string;
  children: ReactNode; foot?: ReactNode;
}) {
  if (!open) return null;
  return (
    <>
      <div className="ov" onClick={onClose} />
      <div className="modal" style={{ width: Math.min(width, typeof window !== 'undefined' ? window.innerWidth - 40 : width) }}>
        <div className="drawer-h">
          <div>
            <h3 style={{ fontSize: 16 }}>{title}</h3>
            {sub && <p className="muted" style={{ marginTop: 3, fontSize: 12.5 }}>{sub}</p>}
          </div>
          <button className="x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="drawer-b">{children}</div>
        {foot && <div className="drawer-f">{foot}</div>}
      </div>
    </>
  );
}
export function Filters({ children }: { children: ReactNode }) {
  return <div className="row" style={{ gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>{children}</div>;
}
export function SearchInp({ ph = 'Search…', value, onChange, w = 240 }: {
  ph?: string; value: string; onChange: (v: string) => void; w?: number;
}) {
  return (
    <input
      className="inp sm" placeholder={ph} value={value}
      onChange={e => onChange(e.target.value)} style={{ width: w }}
    />
  );
}

// ─── date formatting (same formats as the prototype) ───────────
export function fmtD(iso: string) {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
export function fmtS(iso: string) {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

// ─── shared context: employee profile drawer host ──────────────
interface ProfileCtx { open: (goId: string) => void }
export const GoProfileContext = createContext<ProfileCtx>({ open: () => {} });
export function useGoProfile() { return useContext(GoProfileContext); }

// ─── tiny toast wrapper so screens can fire feedback ───────────
export function ok(msg: string) { toast.success(msg); }
export function bad(msg: string) { toast.error(msg); }
