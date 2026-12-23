'use client';

/**
 * Company Module — shared UI primitives ported 1:1 from the reference
 * "Company Module" mock (emp/ui.jsx + emp/shell.jsx + co/co-shell.jsx).
 * Every component renders the reference CSS vocabulary from co-module.css:
 * field/inp, seg, tog, pill, card-h/card-b, page-h, drawer, modal, chips…
 */

import React, { useState } from 'react';
import { CoIcon } from '@/components/company/co-icons';

/* ── status pill (Active / Inactive / …) ── */
const STATUS_STYLE: Record<string, [string, string]> = {
  Active: ['#15803d', '#dcfce7'], Probation: ['#b45309', '#fef3c7'], Notice: ['#c2410c', '#ffedd5'],
  Inactive: ['#475569', '#f1f5f9'], Locked: ['#b91c1c', '#fee2e2'], Expired: ['#a16207', '#fef9c3'], Draft: ['#64748b', '#f1f5f9'],
};
export function CoStatus({ s = 'Active' }: { s?: string }) {
  const [c, bg] = STATUS_STYLE[s] || STATUS_STYLE[s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()] || ['#334155', '#f1f5f9'];
  return <span className="co-pill" style={{ color: c, background: bg }}><i style={{ background: c }} />{s}</span>;
}

/* ── colored module icon chip ── */
export function CoMic({ icon, color, bg, size = 15, style }: { icon: string; color: string; bg: string; size?: number; style?: React.CSSProperties }) {
  return (
    <span className="co-mic" style={{ '--mbg': bg, '--mc': color, ...style } as React.CSSProperties}>
      <CoIcon name={icon} className="w-4 h-4" />
    </span>
  );
}

/* ── field wrapper (label + req star + hint) ── */
export function CoField({ label, req, hint, err, children, span, className }: {
  label: string; req?: boolean; hint?: string | null; err?: boolean; children: React.ReactNode; span?: number; className?: string;
}) {
  return (
    <label className={`co-field${className ? ` ${className}` : ''}`} style={span ? { gridColumn: `span ${span}` } : undefined}>
      <span className="co-flabel">{label}{req && <b>*</b>}</span>
      {children}
      {hint && <span className={`co-fhint${err ? ' err' : ''}`}>{hint}</span>}
    </label>
  );
}

/* ── select with chevron ── */
export function CoSelect({ options, value, onChange, disabled, className }: {
  options: string[]; value?: string; onChange?: (v: string) => void; disabled?: boolean; className?: string;
}) {
  return (
    <div className="co-selwrap">
      <select className={`inp${className ? ` ${className}` : ''}`} value={value || ''} disabled={disabled} onChange={(e) => onChange?.(e.target.value)}>
        {options.map((o) => <option key={o} value={o}>{o === '' ? '— Select —' : o}</option>)}
      </select>
      <CoIcon name="chevDown" className="w-3.5 h-3.5" />
    </div>
  );
}

/* ── segmented control ── */
export function CoSeg({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: string[] }) {
  return (
    <div className="co-seg">
      {options.map((o) => (
        <button key={o} type="button" className={value === o ? 'on' : ''} onClick={() => onChange(o)}>{o}</button>
      ))}
    </div>
  );
}

/* ── toggle row ── */
export function CoToggle({ on, onChange, label, sub, locked }: {
  on: boolean; onChange: (v: boolean) => void; label: string; sub?: string; locked?: boolean;
}) {
  return (
    <div className="co-tog-row" style={locked ? { cursor: 'default' } : undefined} onClick={() => !locked && onChange(!on)}>
      <div><div className="co-tog-l">{label}</div>{sub && <div className="co-tog-s">{sub}</div>}</div>
      <span className={`co-tog${on ? ' on' : ''}`} style={locked ? { opacity: .55, cursor: 'not-allowed' } : undefined}><i /></span>
    </div>
  );
}

/* ── search input for toolbars ── */
export function CoSearchIn({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="co-search-in">
      <CoIcon name="search" className="w-4 h-4" />
      <input placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/* ── page header (title + sub + action buttons) ── */
export function CoPageH({ title, sub, children }: { title: string; sub: string; children?: React.ReactNode }) {
  return (
    <div className="co-page-h">
      <div><h2>{title}</h2><p>{sub}</p></div>
      <div className="acts">{children}</div>
    </div>
  );
}

/* ── breadcrumb (Home › Company › …) ── */
export function CoCrumb({ items, onNav }: { items: Array<[string, string | null]>; onNav?: (route: string) => void }) {
  return (
    <div className="co-crumb">
      {items.map(([label, route], i) => (
        <React.Fragment key={i}>
          {i > 0 && <span>›</span>}
          {route ? <a onClick={() => onNav?.(route)}>{label}</a> : <span>{label}</span>}
        </React.Fragment>
      ))}
    </div>
  );
}

/* ── dark hero drawer (create/edit masters) ── */
export function CoDrawer({ open, onClose, title, sub, icon, color, children, footer, width = 460 }: {
  open: boolean; onClose: () => void; title: string; sub: string; icon: string; color?: string;
  children: React.ReactNode; footer?: React.ReactNode; width?: number;
}) {
  if (!open) return null;
  return (
    <>
      <div className="co-drawer-bg" onClick={onClose} />
      <div className="co-drawer" style={{ width }} role="dialog" aria-modal="true">
        <div className="co-dr-hero">
          <button className="close" onClick={onClose}><CoIcon name="x" className="w-4 h-4" /></button>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', position: 'relative', zIndex: 1 }}>
            <span className="co-mic" style={{ '--mbg': 'rgba(255,255,255,.1)', '--mc': color || '#4ade80', width: 44, height: 44, borderRadius: 12 } as React.CSSProperties}>
              <CoIcon name={icon} className="w-5 h-5" />
            </span>
            <div><h3 style={{ margin: 0 }}>{title}</h3><p>{sub}</p></div>
          </div>
        </div>
        <div className="co-dr-body">{children}</div>
        {footer && <div className="modal-f co-modal-f" style={{ borderRadius: 0 }}>{footer}</div>}
      </div>
    </>
  );
}

/* ── centered modal ── */
export function CoModal({ open, onClose, title, sub, children, footer, width = 560 }: {
  open: boolean; onClose: () => void; title: string; sub?: string; children: React.ReactNode; footer?: React.ReactNode; width?: number;
}) {
  if (!open) return null;
  return (
    <div className="co-modal-bg" onClick={onClose}>
      <div className="co-modal" style={{ width, maxWidth: '94vw' }} onClick={(e) => e.stopPropagation()}>
        <div className="co-modal-h">
          <div><h3>{title}</h3>{sub && <p>{sub}</p>}</div>
          <button className="icon-btn" onClick={onClose}><CoIcon name="x" className="w-4 h-4" /></button>
        </div>
        <div className="co-modal-b">{children}</div>
        {footer && <div className="co-modal-f">{footer}</div>}
      </div>
    </div>
  );
}

/* ── card header helper ── */
export function CoCardH({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="co-card-h">
      <div><h4>{title}</h4>{sub && <p>{sub}</p>}</div>
      {children}
    </div>
  );
}

/* ── pin-code → location hook (shared by Company/Plant/Branch forms) ── */
export function usePinLookup() {
  const [cache, setCache] = useState<Record<string, { taluka: string; city: string; district: string; state: string; country: string } | null>>({});
  const lookup = async (pin: string) => {
    if (!pin || pin.length !== 6) return null;
    if (pin in cache) return cache[pin];
    try {
      const res = await fetch(`/api/geo/pincode?pin=${pin}`);
      if (!res.ok) { setCache((c) => ({ ...c, [pin]: null })); return null; }
      const j = await res.json();
      const loc = j && j.city ? { taluka: j.taluka || '', city: j.city || '', district: j.district || '', state: j.state || '', country: j.country || 'India' } : null;
      setCache((c) => ({ ...c, [pin]: loc }));
      return loc;
    } catch { setCache((c) => ({ ...c, [pin]: null })); return null; }
  };
  return { lookup, cache };
}
