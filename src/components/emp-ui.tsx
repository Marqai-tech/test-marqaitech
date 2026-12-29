'use client';
import React, { useState, useEffect, useRef } from 'react';
import { fileToProfilePhotoDataUrl } from '@/lib/profile-photo';
// HRMS_BUG_556 — shared lifecycle / section status tones for the <Status> badge.
import { LIFECYCLE_STATUS_TONES, SECTION_STATUS_TONES } from '@/lib/status-tones';
import { duplicateKeyOf } from '@/lib/master-duplicates';

// ─── Auth helpers ───
export function getAuthHeaders(): Record<string, string> {
  const t = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) };
}
export function scopeQuery(): string {
  if (typeof window === 'undefined') return '';
  try {
    const raw = localStorage.getItem('tb_company_ctx_v3');
    if (!raw) return '';
    const st = JSON.parse(raw)?.state; if (!st) return '';
    const r = (st.role || 'employee').toLowerCase(); const p = new URLSearchParams();
    if (r === 'super_admin' || r === 'tenant_admin' || r === 'ceo') {
      if (st.selectedTenantId) p.set('tenantId', st.selectedTenantId);
      if (st.selectedCompanyId) p.set('companyId', st.selectedCompanyId);
    } else { if (st.selectedCompanyId) p.set('companyId', st.selectedCompanyId); }
    return p.toString();
  } catch { return ''; }
}
export function apiUrl(path: string): string {
  const sq = scopeQuery();
  if (!sq) return path;
  return path + (path.includes('?') ? '&' : '?') + sq;
}
export function toast(msg: string, tone: 'green' | 'red' | 'blue' = 'green') {
  if (typeof window !== 'undefined') { import('react-hot-toast').then(t => { if (tone === 'red') t.default.error(msg); else if (tone === 'blue') t.default(msg, { icon: 'ℹ' }); else t.default.success(msg); }); }
}

// ─── Icons ───
const IP: Record<string, string> = {
  check: 'M20 6L9 17l-5-5',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 18l6-6-6-6',
  x: 'M18 6L6 18|M6 6l12 12',
  minus: 'M5 12h14',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M22 21v-2a4 4 0 0 0-3-3.87|M16 3.13a4 4 0 0 1 0 7.75',
  user: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2|M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  userPlus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M19 8v6|M22 11h-6',
  userCheck: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M16 11l2 2 4-4',
  userMinus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M22 11h-6',
  userX: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2|M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z|M17 8l5 5|M22 8l-5 5',
  rejoin: 'M3 12a9 9 0 1 0 3-6.7L3 8|M3 3v5h5|M12 8v4l3 2',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z|M14 2v6h6|M16 13H8|M16 17H8|M10 9H8',
  edit: 'M12 20h9|M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4|M16 17l5-5-5-5|M21 12H9',
  list: 'M8 6h13|M8 12h13|M8 18h13|M3 6h.01|M3 12h.01|M3 18h.01',
  briefcase: 'M20 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z|M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16',
  dashboard: 'M3 3h7v9H3z|M14 3h7v5h-7z|M14 12h7v9h-7z|M3 16h7v5H3z',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2|M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z|M12 6v6l4 2',
  transfer: 'M17 3l4 4-4 4|M3 7h18|M7 21l-4-4 4-4|M21 17H3',
  org: 'M9 2h6v6H9z|M2 16h6v6H2z|M16 16h6v6h-6z|M5 16v-4h14v4|M12 8v4',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  sliders: 'M4 21v-7|M4 10V3|M12 21v-9|M12 8V3|M20 21v-5|M20 12V3|M1 14h6|M9 8h6|M17 16h6',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4|M17 8l-5-5-5 5|M12 3v12',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4|M7 10l5 5 5-5|M12 15V3',
  workflow: 'M3 3h6v6H3z|M15 15h6v6h-6z|M6 9v3a3 3 0 0 0 3 3h6',
  chart: 'M3 3v18h18|M8 17V11|M13 17V7|M18 17v-4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z|M21 21l-4.35-4.35',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9|M13.73 21a2 2 0 0 1-3.46 0',
  mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M22 6l-10 7L2 6',
  chat: 'M21 11.5a8.4 8.4 0 0 1-9 8.4 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5z',
  down: 'M6 9l6 6 6-6', left: 'M15 18l-6-6 6-6', right: 'M9 18l6-6-6-6',
  plus: 'M12 5v14|M5 12h14', x: 'M18 6L6 18|M6 6l12 12', check: 'M20 6L9 17l-5-5',
  globe: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z|M2 12h20|M12 2c2.7 2.7 4 6.3 4 10s-1.3 7.3-4 10c-2.7-2.7-4-6.3-4-10s1.3-7.3 4-10z',
  filter: 'M22 3H2l8 9.46V19l4 2v-8.54z',
  trash: 'M3 6h18|M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6|M10 11v6|M14 11v6|M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
  eye: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z|M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  calendar: 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z|M16 2v4|M8 2v4|M3 10h18',
  building: 'M4 22V4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v18|M2 22h20|M9 6h1|M14 6h1|M9 10h1|M14 10h1|M9 14h1|M14 14h1|M10 22v-4h4v4',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  grid: 'M3 3h7v7H3z|M14 3h7v7h-7z|M14 14h7v7h-7z|M3 14h7v7H3z',
  more: 'M12 12h.01|M19 12h.01|M5 12h.01',
  menu: 'M3 12h18|M3 6h18|M3 18h18',
  expand: 'M15 3h6v6|M9 21H3v-6|M21 3l-7 7|M3 21l7-7',
  paperclip: 'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z|M12 16v-4|M12 8h.01',
  alert: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z|M12 9v4|M12 17h.01',
  sparkle: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
  // feat(promotion rating) — 5-star performance rating (pass fill="currentColor" for a filled star).
  star: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z',
  trend: 'M23 6l-9.5 9.5-5-5L1 18|M17 6h6v6',
  phone: 'M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z',
  cake: 'M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8|M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1|M2 21h20|M7 8v3|M12 8v3|M17 8v3',
  drag: 'M9 5h.01|M9 12h.01|M9 19h.01|M15 5h.01|M15 12h.01|M15 19h.01',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z|M21 21l-4.35-4.35|M11 8v6|M8 11h6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z|M21 21l-4.35-4.35|M8 11h6',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z|M7 11V7a5 5 0 0 1 10 0v4',
  key: 'M21 2l-2 2|M15.5 7.5l3 3L22 7l-3-3|M11.39 11.61a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78z|M11.4 11.6L19 4',
  laptop: 'M4 5h16v11H4z|M2 20h20',
  send: 'M22 2L11 13|M22 2l-7 20-4-9-9-4z',
  hourglass: 'M5 22h14|M5 2h14|M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22|M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2',
  idcard: 'M3 5h18v14H3z|M7 10a2 2 0 1 0 4 0 2 2 0 0 0-4 0|M5.5 16c.5-1.5 1.8-2 3.5-2s3 .5 3.5 2|M15 10h3|M15 14h3',
  refresh: 'M23 4v6h-6|M1 20v-6h6|M3.51 9a9 9 0 0 1 14.85-3.36L23 10|M1 14l4.64 4.36A9 9 0 0 0 20.49 15',
  link: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71|M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  camera: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z|M12 9a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
};
export function Icon({ name, size = 16, stroke = 1.8, style, className, ...p }: any) {
  const d = (IP[name] || IP.file).split('|');
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" style={style} className={className} {...p}>{d.map((p: string, i: number) => <path key={i} d={p} />)}</svg>;
}

// ─── Primitives ───
const AVC = ['#16a34a', '#0ea5e9', '#8b5cf6', '#f59e0b', '#ef4444', '#14b8a6', '#ec4899', '#6366f1'];
// Avatar renders the employee's real profile photo when one is available
// (bug-sheet request: "where the profile pic is required to show it, show it
// there") and falls back to colour-coded initials otherwise. `photo` accepts
// a data URL or the /api/employees/{id}/photo URL returned by the list APIs.
export function Avatar({ name, size = 30, photo, style, className }: any) {
  const [broken, setBroken] = useState(false);
  const s = name || '?'; const ini = s.split(' ').map((x: string) => x[0]).slice(0, 2).join('').toUpperCase();
  const c = AVC[s.charCodeAt(0) % AVC.length];
  const src = typeof photo === 'string' && photo.trim() !== '' ? photo : null;
  if (src && !broken) {
    return (
      <img
        src={src}
        alt={s}
        className={className}
        onError={() => setBroken(true)}
        style={{
          width: size, height: size, borderRadius: '50%', objectFit: 'cover',
          display: 'inline-block', flexShrink: 0, background: c + '1f', ...style,
        }}
      />
    );
  }
  return <span className={`av ${className || ''}`} style={{ width: size, height: size, fontSize: size * 0.38, background: c + '1f', color: c, ...style }}>{ini}</span>;
}
// ─── Profile photo avatar with real upload (client-side compressed) ───
// Renders the employee's photo when one exists, initials otherwise. The
// camera badge opens a file picker, compresses the image (max 5MB source,
// auto-resized JPEG data URL) and hands it to the caller via onUpload.
export function ProfileAvatar({
  name, photo, canEdit = true, uploading = false, onUpload, onRemove, className = '', style,
}: any) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const n = (name || '?').trim();
  const initials = n.split(/\s+/).map((x: string) => x[0]).slice(0, 2).join('').toUpperCase();
  const working = busy || uploading;
  const pick = () => { if (canEdit && !working) inputRef.current?.click(); };
  const handleFile = async (e: any) => {
    const file: File | undefined = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const res = await fileToProfilePhotoDataUrl(file);
      if (!res.ok) { toast(res.error, 'red'); return; }
      await onUpload(res.dataUrl);
    } catch (err: any) {
      toast(err?.message || 'Upload failed', 'red');
    } finally { setBusy(false); }
  };
  return (
    <div className={`pf-av ${photo ? 'has-photo' : ''} ${className}`} style={style}>
      {photo ? <img src={photo} alt={n} /> : <span>{initials}</span>}
      {canEdit && (
        <span className="cam" title={photo ? 'Change photo' : 'Upload photo'} onClick={pick}>
          {working ? <span className="mini-spin" /> : <Icon name="camera" size={14} />}
        </span>
      )}
      {canEdit && photo && onRemove && !working && (
        <span className="rm" title="Remove photo" onClick={() => { if (confirm('Remove this photo?')) onRemove(); }}>
          <Icon name="x" size={12} stroke={2.6} />
        </span>
      )}
      <input ref={inputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFile} />
    </div>
  );
}

export function Badge({ tone = 'gray', children }: any) { return <span className={`badge b-${tone}`}>{children}</span>; }
const ST: Record<string, string> = { Active: 'green', Probation: 'amber', 'Notice Period': 'red', Pending: 'amber', Approved: 'green', Rejected: 'red', Draft: 'gray', Completed: 'green', Scheduled: 'blue', 'In Review': 'blue', Extended: 'purple', Confirmed: 'green', Inactive: 'gray', applied: 'amber', approved: 'green', rejected: 'red', cancelled: 'gray', pending: 'amber', Withdrawn: 'gray', 'Auto-applied': 'blue',
  // BUG_424 — document-version + section statuses rendered gray before
  // BUG_301 — Submitted / Resubmitted are completed-ish states → green (amber
  // is reserved for genuinely WAITING states: pending / under review).
  // HRMS_BUG_556 — lifecycle + section keys come from the ONE shared map
  // ('active' is green there; 'withdrawn'/'Withdrawn' fall back to gray anyway).
  superseded: 'gray',
  // HRMS_BUG_595 — a lifecycle request I already acted on still awaits a later level
  'In Progress': 'blue',
  // termination revoke flow — a revoked termination / lifecycle request is a closed, neutral state
  revoked: 'gray', Revoked: 'gray',
  ...LIFECYCLE_STATUS_TONES, ...SECTION_STATUS_TONES };
export function Status({ s }: any) { return <Badge tone={ST[s] || 'gray'}>{s}</Badge>; }
export function Btn({ variant = 'default', icon, children, small, ...p }: any) { return <button className={`btn btn-${variant} ${small ? 'btn-sm' : ''}`} {...p}>{icon && <Icon name={icon} size={small ? 13 : 15} />}{children}</button>; }
export function PageHeader({ icon, title, sub, actions }: any) { return <div className="ph"><div><h1>{icon && <span className="ph-ic"><Icon name={icon} size={20} /></span>}{title}</h1>{sub && <p>{sub}</p>}</div><div className="ph-act">{actions}</div></div>; }
export function Card({ title, sub, actions, children, pad = true, className = '', style }: any) { return <div className={`card ${className}`} style={style}>{(title || actions) && <div className="card-h"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div><div className="row g8">{actions}</div></div>}<div className={pad ? 'card-b' : ''}>{children}</div></div>; }
export function Field({ label, req, hint, span = 1, children }: any) { return <label className="field" style={{ gridColumn: `span ${span}` }}><span className="lbl">{label}{req && <em>*</em>}</span>{children}{hint && <span className="hint">{hint}</span>}</label>; }
export const Input = (p: any) => <input className="inp" {...p} />;
export const Textarea = (p: any) => <textarea className="inp" rows={p.rows || 3} {...p} />;
// Controlled when `value` is passed; otherwise uncontrolled (defaultValue).
export function Select({ options = [], placeholder = 'Select', ...p }: any) { const controlled = p.value !== undefined && p.value !== null; return <div className="sel"><select className="inp" {...(controlled ? {} : { defaultValue: p.defaultValue ?? '' })} {...p}><option value="" disabled>{placeholder}</option>{options.map((o: string) => <option key={o} value={o}>{o}</option>)}</select><Icon name="down" size={14} /></div>; }
export function Grid({ cols = 3, children, gap = 16 }: any) { return <div className="fgrid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gap }}>{children}</div>; }
export function Section({ title, sub, children, right }: any) { return <div className="fsec"><div className="fsec-h"><div><h4>{title}</h4>{sub && <p>{sub}</p>}</div>{right}</div>{children}</div>; }
export function Toggle({ on: init = false, label, sub }: any) { const [on, set] = useState(init); return <div className="tgl-row" onClick={() => set(!on)}><div><div className="tgl-l">{label}</div>{sub && <div className="tgl-s">{sub}</div>}</div><span className={`tgl ${on ? 'on' : ''}`}><i /></span></div>; }
// Controlled when `on` is passed (report via onChange); otherwise self-contained.
export function Check({ label, def = false, on, onChange }: any) { const [internal, setInternal] = useState(def); const isOn = on !== undefined ? on : internal; return <span className="chk" onClick={(e: any) => { e.stopPropagation(); if (on === undefined) setInternal(!internal); if (onChange) onChange(!isOn); }}><span className={`cbx ${isOn ? 'on' : ''}`}>{isOn && <Icon name="check" size={11} stroke={3} />}</span>{label}</span>; }
export function Radio({ options, def, value, onChange }: any) { const [v, set] = useState(def ?? options[0]); const cur = value !== undefined ? value : v; const choose = (o: string) => { set(o); if (onChange) onChange(o); }; return <div className="radios">{options.map((o: string) => <span key={o} className={`rad ${cur === o ? 'on' : ''}`} onClick={() => choose(o)}><i />{o}</span>)}</div>; }
export function Tabs({ tabs, value, onChange }: any) { return <div className="tabs">{tabs.map((t: any) => { const [k, n] = Array.isArray(t) ? t : [t]; return <button key={k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{k}{n != null && <span>{n}</span>}</button>; })}</div>; }
export function CountUp({ to, dur = 900 }: any) { const [v, set] = useState(0); useEffect(() => { let s: any = null, raf: any; const f = (t: number) => { if (s == null) s = t; const p = Math.min(1, (t - s) / dur); set(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) raf = requestAnimationFrame(f); }; raf = requestAnimationFrame(f); return () => cancelAnimationFrame(raf); }, [to]); return <>{v.toLocaleString('en-IN')}</>; }
export function Stat({ label, value, tone = 'gray', sub }: any) { const num = typeof value === 'number' ? value : (/^\d+$/.test(String(value)) ? +value : null); return <div className={`stat st-${tone}`}><span>{label}</span><b>{num != null ? <CountUp to={num} /> : value}</b>{sub && <small>{sub}</small>}</div>; }
export function Modal({ open, onClose, title, sub, children, footer, w = 560 }: any) { if (!open) return null; return <div className="mdl-bg" onClick={onClose}><div className="mdl" style={{ width: w }} onClick={(e: any) => e.stopPropagation()}><div className="card-h"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div><Btn small variant="ghost" icon="x" onClick={onClose} /></div><div className="card-b">{children}</div>{footer && <div className="mdl-f">{footer}</div>}</div></div>; }
/** Circular progress ring (draws the .ring/.arc classes from emp-styles.css).
 * Used by the Notice Period Tracker and the Growth Path History page. */
export function Ring({ value, max, size = 120, color = '#16a34a', label, sub }: { value: number; max: number; size?: number; color?: string; label?: React.ReactNode; sub?: React.ReactNode }) {
  const r = (size - 14) / 2, c = 2 * Math.PI * r;
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const off = c * (1 - ratio);
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef2f0" strokeWidth="10" />
        <circle className="arc" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={off} />
      </svg>
      <div className="rv-in"><b>{label}</b>{sub && <span>{sub}</span>}</div>
    </div>
  );
}
export function LockedInput({ value, hint }: any) { return <div className="locked" title={hint || 'System-generated · not editable'}><Icon name="lock" size={13} /><span>{value}</span></div>; }
export function Table({ cols, rows, onRow }: any) { return <div className="tbl-wrap"><table className="tbl"><thead><tr>{cols.map((c: any) => <th key={c.k} style={{ width: c.w, textAlign: c.align }}>{c.h}</th>)}</tr></thead><tbody>{rows.map((r: any, i: number) => <tr key={i} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? 'click' : ''}>{cols.map((c: any) => <td key={c.k} style={{ textAlign: c.align }}>{c.r ? c.r(r) : r[c.k]}</td>)}</tr>)}</tbody></table></div>; }
/* BUG_536 — show the PUBLIC Employee ID (e.g. TECH-055), never the internal row cuid: e.id (the DB primary key) used to win the priority and leaked cmxq0hfx… strings into list columns; duplicates with the same name are now distinguishable via the code. */
export function EmpCell({ e }: any) { const name = e.name || `${e.firstName || ''} ${e.lastName || ''}`.trim() || '—'; const id = e.employeeId || e.employeeCode || e.id || ''; const desig = e.desig || e.designation?.title || e.designation || ''; return <div className="row g10"><Avatar name={name} /><div><div className="strong">{name}</div><div className="muted xs">{id}{desig ? ` · ${desig}` : ''}</div></div></div>; }
export function Dropzone({ label = 'Drag & drop files or browse', sub = 'PDF, JPG, PNG up to 5 MB' }: any) { return <div className="dz"><Icon name="upload" size={20} /><div><b>{label}</b><span>{sub}</span></div></div>; }
export function SearchBox({ placeholder = 'Search…', w = 260, value, onChange }: any) { return <div className="sbox" style={{ width: w }}><Icon name="search" size={14} /><input placeholder={placeholder} value={value} onChange={onChange} /></div>; }
export function FormFooter({ primary = 'Submit', secondary = 'Save as Draft', note }: any) { return <div className="ffoot"><span className="muted xs">{note || <>Fields marked <em className="req">*</em> are mandatory</>}</span><div className="row g8"><Btn>Cancel</Btn><Btn>{secondary}</Btn><Btn variant="primary" icon="check">{primary}</Btn></div></div>; }
export function Timeline({ items }: any) { return <div className="tl">{items.map((it: any, i: number) => <div key={i} className={`tl-i ${it.state || ''}`}><i /><div><div className="strong sm">{it.t}</div><div className="muted xs">{it.s}</div></div></div>)}</div>; }

// ─── Hooks ───
export function useCompanyOptions() {
  const [departments, setDepartments] = useState<string[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [designations, setDesignations] = useState<string[]>([]);
  useEffect(() => {
    const h = getAuthHeaders();
    fetch(apiUrl('/api/departments?limit=200'), { headers: h }).then(r => r.json()).then(d => { const list = d.data || d.departments || []; setDepartments(list.map((x: any) => x.name || x.title || '').filter(Boolean)); }).catch(() => {});
    fetch(apiUrl('/api/branches?limit=200'), { headers: h }).then(r => r.json()).then(d => { const list = d.data || d.branches || []; setBranches(list.map((x: any) => x.name || x.title || '').filter(Boolean)); }).catch(() => {});
    fetch(apiUrl('/api/designations?limit=500'), { headers: h }).then(r => r.json()).then(d => { const list = d.data || d.designations || []; setDesignations(list.map((x: any) => x.title || x.name || '').filter(Boolean)); }).catch(() => {});
  }, []);
  return { departments, branches, designations };
}

// BUG-01 fix: Hook that returns objects with id + name so the Add Employee
// form can send UUIDs directly to the API instead of relying on name resolution.
// Company module parity: this reads the SAME APIs the Company pages use
// (Company → Branches / Departments / Designations). Designations are fetched
// with noDedupe=1 so every department sees its complete designation list, and
// the row keeps `level` (+ salary range) so the Add Employee form can derive
// Grades exactly like the Company → Grades page does (E1/E2/E3/M1 by level).
export function useCompanyOptionsWithIds() {
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [designations, setDesignations] = useState<{ id: string; title: string; departmentId?: string; level?: number; minSalary?: number | null; maxSalary?: number | null }[]>([]);
  useEffect(() => {
    const h = getAuthHeaders();
    fetch(apiUrl('/api/departments?limit=500'), { headers: h }).then(r => r.json()).then(d => {
      const list = d.data || d.departments || [];
      setDepartments(list.map((x: any) => ({ id: x.id, name: x.name || x.title || '' })).filter((x: any) => x.name));
    }).catch(() => {});
    fetch(apiUrl('/api/branches?limit=500'), { headers: h }).then(r => r.json()).then(d => {
      const list = d.data || d.branches || [];
      setBranches(list.map((x: any) => ({ id: x.id, name: x.name || x.title || '' })).filter((x: any) => x.name));
    }).catch(() => {});
    fetch(apiUrl('/api/designations?limit=500&noDedupe=1'), { headers: h }).then(r => r.json()).then(d => {
      const list = d.data || d.designations || [];
      setDesignations(list.map((x: any) => ({ id: x.id, title: x.title || x.name || '', departmentId: x.departmentId, level: x.level, minSalary: x.minSalary, maxSalary: x.maxSalary })).filter((x: any) => x.title));
    }).catch(() => {});
  }, []);
  return { departments, branches, designations };
}

// BUG-07 fix: Hook to load leave policies from the Leave module
export function useLeavePolicies() {
  const [policies, setPolicies] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/leave-policy-rules?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.data || d.policies || d.rules || [];
        setPolicies(list.map((x: any) => ({ id: x.id, name: x.name || x.title || '' })).filter((x: any) => x.name));
      })
      .catch(() => {});
  }, []);
  return policies;
}

// BUG-08 fix: Hook to load asset categories from the Asset module
export function useAssetCategories() {
  const [assets, setAssets] = useState<string[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/assets?limit=500'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.assets || d.data || [];
        const cats = new Set<string>();
        list.forEach((x: any) => { if (x.category) cats.add(x.category); if (x.name) cats.add(x.name); });
        // Also extract unique asset names
        list.forEach((x: any) => { if (x.name) cats.add(x.name); });
        setAssets(Array.from(cats));
      })
      .catch(() => {});
  }, []);
  return assets;
}

// ─── Master data hooks for Add Employee dropdowns ───

// Hook to load companies (legal entities) from /api/companies
export function useCompanies() {
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/companies?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.companies || d.data || [];
        setCompanies(list.map((x: any) => ({ id: x.id, name: x.name || x.legalName || '' })).filter((x: any) => x.name));
      })
      .catch(() => {});
  }, []);
  return companies;
}

// Hook to load shifts from /api/shifts
export function useShifts() {
  const [shifts, setShifts] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/shifts?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.shifts || d.data || [];
        setShifts(list.map((x: any) => ({ id: x.id, name: x.name || x.title || '' })).filter((x: any) => x.name));
      })
      .catch(() => {});
  }, []);
  return shifts;
}

// Hook to load holiday calendars from /api/holidays (returns unique holiday list names)
export function useHolidayCalendars() {
  const [holidays, setHolidays] = useState<string[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/holidays?limit=500'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.holidays || d.data || [];
        // Extract unique holiday list/calendar names
        const calSet = new Set<string>();
        list.forEach((x: any) => {
          if (x.name) calSet.add(x.name);
          if (x.type) calSet.add(x.type);
          if (x.region) calSet.add(`India — ${x.region}`);
        });
        // Bug sheet issue 9 — no dummy fallback: when no calendars are
        // configured the dropdown stays empty and the form shows a hint.
        setHolidays(Array.from(calSet));
      })
      .catch(() => {});
  }, []);
  return holidays;
}

// Hook to load attendance policy rules from /api/attendance-policy-rules
export function useAttendancePolicies() {
  const [policies, setPolicies] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/attendance-policy-rules?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.data || d.rules || d.policies || [];
        setPolicies(list.map((x: any) => ({ id: x.id, name: x.name || x.title || '' })).filter((x: any) => x.name));
      })
      .catch(() => {});
  }, []);
  return policies;
}

// Hook to load vendors (contractors) from /api/vendors
export function useVendors() {
  const [vendors, setVendors] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/vendors?limit=200'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.vendors || d.data || [];
        setVendors(list.map((x: any) => ({ id: x.id, name: x.name || x.companyName || '' })).filter((x: any) => x.name));
      })
      .catch(() => {});
  }, []);
  return vendors;
}

// Hook to load sub-departments (child departments) for a given department
export function useSubDepartments(departmentName: string, departments: { id: string; name: string }[]) {
  const [subDepts, setSubDepts] = useState<string[]>([]);
  useEffect(() => {
    if (!departmentName) { setSubDepts([]); return; }
    // Try to find child departments via the API
    const dept = departments.find(d => d.name === departmentName);
    if (!dept) { setSubDepts(['General']); return; }
    fetch(apiUrl(`/api/departments?limit=500`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.data || d.departments || [];
        // Find departments whose parentDepartmentId matches the selected department
        const children = list.filter((x: any) => x.parentDepartmentId === dept.id);
        if (children.length > 0) {
          setSubDepts(children.map((x: any) => x.name).filter(Boolean));
        } else {
          // No child departments — show a general option
          setSubDepts(['General']);
        }
      })
      .catch(() => setSubDepts(['General']));
  }, [departmentName, departments]);
  return subDepts;
}

// Hook to load designations filtered by department
export function useDesignationsByDepartment(departmentName: string, departments: { id: string; name: string }[], allDesignations: { id: string; title: string; departmentId?: string }[]) {
  const [filtered, setFiltered] = useState<string[]>([]);
  useEffect(() => {
    // Designations are fetched with noDedupe=1 (complete lists per department),
    // so de-duplicate titles before feeding a dropdown.
    const uniq = (arr: string[]) => Array.from(new Set(arr));
    if (!departmentName) { setFiltered([]); return; }
    const dept = departments.find(d => d.name === departmentName);
    if (!dept) { setFiltered(uniq(allDesignations.map(d => d.title))); return; }
    // Filter designations by the selected department's ID
    const matches = allDesignations.filter(d => d.departmentId === dept.id);
    setFiltered(matches.length > 0 ? uniq(matches.map(d => d.title)) : uniq(allDesignations.map(d => d.title)));
  }, [departmentName, departments, allDesignations]);
  return filtered;
}

// BUG-22: Hook to load approval workflows from the workflow-config API
export function useApprovalWorkflows() {
  const [workflows, setWorkflows] = useState<{ id: string; name: string; type: string; tierCount: number }[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/employees/workflow-config'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.configs || [];
        setWorkflows(list.map((c: any) => ({
          id: c.id,
          name: c.name || c.workflowType || 'Unnamed Workflow',
          type: c.workflowType || 'unknown',
          tierCount: c.parsedConfig?.tiers?.length || 0,
        })));
      })
      .catch(() => {});
  }, []);
  return workflows;
}
export function useEmployeeOptions() {
  const [empOptions, setEmpOptions] = useState<string[]>([]);
  const [managers, setManagers] = useState<string[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/employees?limit=500'), { headers: getAuthHeaders() }).then(r => r.json()).then(d => {
      const list = d.employees || d.data || []; setEmployees(list);
      setEmpOptions(list.map((e: any) => `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim() + ' · ' + (e.employeeId || e.id || '')).filter((x: string) => !x.startsWith(' · ')));
      const mgrSet = new Set<string>();
      list.forEach((e: any) => { const role = e.user?.role || ''; if (['manager', 'admin', 'hr_admin', 'tenant_admin', 'super_admin', 'ceo'].includes(role) || e.isManagement) { const name = `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim(); if (name) mgrSet.add(name); } });
      list.forEach((e: any) => { if (e.reportingManager) { const name = `${e.reportingManager.firstName || ''} ${e.reportingManager.lastName || ''}`.trim(); if (name) mgrSet.add(name); } });
      setManagers(Array.from(mgrSet));
    }).catch(() => {});
  }, []);
  return { empOptions, managers, employees };
}
export function useCompanyInfo() {
  const [companyName, setCompanyName] = useState<string>('');
  const [companyId, setCompanyId] = useState<string>('');
  const [tenantId, setTenantId] = useState<string>('');
  useEffect(() => {
    try {
      const raw = localStorage.getItem('tb_company_ctx_v3');
      if (!raw) return;
      const st = JSON.parse(raw)?.state;
      if (!st) return;
      setCompanyId(st.selectedCompanyId || st.ownCompanyId || '');
      setTenantId(st.selectedTenantId || st.tenantId || '');
      const name = st.ownCompany?.name || st.tenant?.name || '';
      setCompanyName(name);
    } catch {}
  }, []);
  return { companyName, companyId, tenantId };
}
export function useRoles() {
  // Bug sheet issue 4 — the Employee Role dropdown must show ONLY the roles
  // configured under Tenant Management (RBAC Role table). No hardcoded
  // fallback: until the fetch resolves (or when the tenant has no roles yet)
  // the list stays empty and the form shows an explicit empty-state hint
  // instead of dummy roles.
  const [roles, setRoles] = useState<{ key: string; name: string; label: string; description?: string }[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    fetch(apiUrl('/api/rbac/roles?limit=100'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.roles || d.data || [];
        if (Array.isArray(list) && list.length > 0) {
          const mapped = list
            .filter((r: any) => (r.key || r.name) && String(r.status || 'active').toLowerCase() !== 'inactive')
            .map((r: any) => {
              const key = String(r.key || r.name || '');
              const name = String(r.name || r.key || '');
              const desc = r.description ? String(r.description).slice(0, 60) : '';
              return { key, name, label: desc ? `${name} — ${desc}` : name, description: r.description || '' };
            })
            .filter((r: any) => r.key);
          if (mapped.length > 0) setRoles(mapped);
        }
      })
      .catch(() => { /* stay empty — no dummy roles */ })
      .finally(() => setLoading(false));
  }, []);
  return { roles, loading };
}

/* ─── WP-D (Task 4-d) masters wiring — appended hooks, existing exports untouched ─── */

export interface EmployeeMasterItem {
  id: string;
  name: string;
  code: string | null;
  extra: string | null;
}

// Hook to load Employee Configuration masters (grade, employment_type,
// exit_reason, cost_center, sub_department, bank, country, currency, …)
// from /api/employee-masters?type=X. Returns the raw items plus a plain
// name list for dropdowns; inactive rows (when a status column is present)
// are filtered out. `loaded` turns true once the fetch settled (success or
// failure) so callers can distinguish "still loading" from "empty master".
// HRMS_BUG_288 / HRMS_BUG_289 — dropdown de-duplication: one option per name
// (sub departments / sub types: one per parent). Keeps the first occurrence.
function dedupeMasterItems<T extends { name: string; extra?: string | null }>(type: string, items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(it => {
    const k = duplicateKeyOf(type, it.name, it.extra);
    if (!k) return true;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function useEmployeeMasters(type: string) {
  const [items, setItems] = useState<EmployeeMasterItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl(`/api/employee-masters?type=${encodeURIComponent(type)}&limit=500`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        const list: Array<{ id?: unknown; name?: unknown; code?: unknown; extra?: unknown; status?: unknown }> = d.items || [];
        // HRMS_BUG_288 / HRMS_BUG_289 — the API already hides duplicate rows; keep a
        // client-side guard so a dropdown never shows the same name twice even
        // when a stale/legacy response still carries duplicates.
        setItems(
          dedupeMasterItems(
            type,
            list
              .filter(x => !!x.name && (!x.status || String(x.status).toLowerCase() === 'active'))
              .map(x => ({ id: String(x.id ?? ''), name: String(x.name), code: x.code != null ? String(x.code) : null, extra: x.extra != null ? String(x.extra) : null })),
          ),
        );
      })
      .catch(() => { if (!cancelled) setItems([]); })
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [type]);
  const names = items.map(x => x.name);
  return { items, names, loaded };
}

/* ─── WP-A (Task 5-a) masters wiring — appended hook, existing exports untouched ─── */

export interface PlantItem {
  id: string;
  name: string;
  code: string | null;
  city: string | null;
}

// Hook to load Plants (Company Mapping card on Add Employee) from /api/plants.
// Mirrors useEmployeeMasters/useVendors: JWT-authed fetch, raw items plus a
// plain name list for dropdowns. `loaded` turns true once the fetch settled so
// callers can distinguish "still loading" from "no plants configured".
export function usePlants() {
  const [plants, setPlants] = useState<PlantItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/plants?limit=500'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        const list: Array<Record<string, unknown>> = Array.isArray(d.plants) ? d.plants : (Array.isArray(d.data) ? d.data : []);
        setPlants(
          list
            .map(p => ({
              id: String(p.id ?? ''),
              name: String(p.name ?? ''),
              code: p.code != null ? String(p.code) : null,
              city: p.city != null ? String(p.city) : null,
            }))
            .filter(p => p.id && p.name),
        );
      })
      .catch(() => { if (!cancelled) setPlants([]); })
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, []);
  const names = plants.map(p => p.name);
  return { plants, names, loaded };
}
