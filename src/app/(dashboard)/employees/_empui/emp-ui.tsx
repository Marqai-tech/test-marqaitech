'use client'

/**
 * Employee Module — Configuration & Settings UI kit.
 *
 * Ported 1:1 from the Genspark "Employee Module" reference design
 * (emp/shell.jsx primitives + set/common.jsx settings helpers) with
 * controlled-mode support so the pages can drive everything from the
 * /api/employee-module/config state. All class names live in ./emp-ui.css
 * and are scoped under `.empui`.
 */

import React, { useEffect, useState } from 'react'

/* ══════════════ Icons (lucide-style line icons) ══════════════ */
const ICON_PATHS: Record<string, string> = {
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
}

export function Icon({ name, size = 16, stroke = 1.8, style, className }: { name: string; size?: number; stroke?: number; style?: React.CSSProperties; className?: string }) {
  const d = (ICON_PATHS[name] || ICON_PATHS.file).split('|')
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
      strokeLinecap="round" strokeLinejoin="round" style={style} className={className}>
      {d.map((p, i) => <path key={i} d={p} />)}
    </svg>
  )
}

/* Extended icon set from set/common.jsx */
const XI: Record<string, string> = {
  hash: 'M4 9h16|M4 15h16|M10 3L8 21|M16 3l-2 18',
  layers: 'M12 2L2 7l10 5 10-5-10-5z|M2 17l10 5 10-5|M2 12l10 5 10-5',
  pin: 'M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z|M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  factory: 'M2 20h20|M4 20V9l5 3V9l5 3V9l5 3v8|M17 4h2v5h-2z',
  coins: 'M8 8a6 3 0 1 0 0 .01|M2 8v4c0 1.7 2.7 3 6 3s6-1.3 6-3V8|M10 15.9V18c0 1.7 2.7 3 6 3s6-1.3 6-3v-6c0-1.7-2.7-3-6-3-.7 0-1.4.1-2 .2',
  bank: 'M3 21h18|M3 10h18|M5 6l7-3 7 3|M4 10v11|M20 10v11|M8 14v3|M12 14v3|M16 14v3',
  globe: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z|M2 12h20|M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10z',
  award: 'M12 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z|M8.2 13.2L7 22l5-3 5 3-1.2-8.8',
  tag: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z|M7 7h.01',
  wallet: 'M20 12V8H6a2 2 0 0 1 0-4h12v4|M4 6v12a2 2 0 0 0 2 2h14v-4|M18 12a2 2 0 0 0 0 4h4v-4z',
  hardhat: 'M2 18h20v2H2z|M4 18v-4a8 8 0 0 1 16 0v4|M10 6V4h4v2',
  split: 'M16 3h5v5|M8 3H3v5|M21 3l-7 7|M3 3l7 7|M12 22V12',
  fileCheck: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z|M14 2v6h6|M9 15l2 2 4-4',
  db: 'M12 2c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3z|M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5|M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  wand: 'M15 4V2|M15 16v-2|M8 9h2|M20 9h2|M17.8 11.8L19 13|M17.8 6.2L19 5|M12.2 6.2L11 5|M3 21l9-9',
  fingerprint: 'M12 11v4|M8 8a6 6 0 0 1 10 4.5V14|M6 12a6 6 0 0 1 .5-2.5|M8.5 20a10 10 0 0 0 1.5-6v-2a2 2 0 0 1 4 0v2a14 14 0 0 1-1 5|M17.5 18a16 16 0 0 0 .5-4',
  home: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z|M9 22V12h6v10',
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z|M17 21v-8H7v8|M7 3v5h8',
  copy: 'M9 9h11a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  arrowR: 'M5 12h14|M12 5l7 7-7 7',
}

export function Ic({ name, size = 16, stroke = 1.8, style }: { name: string; size?: number; stroke?: number; style?: React.CSSProperties }) {
  if (!XI[name]) return <Icon name={name} size={size} stroke={stroke} style={style} />
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" style={style}>
      {XI[name].split('|').map((d, i) => <path key={i} d={d} />)}
    </svg>
  )
}

/* ══════════════ Base primitives (shell.jsx) ══════════════ */
const AV_COLORS = ['#16a34a', '#0ea5e9', '#8b5cf6', '#f59e0b', '#ef4444', '#14b8a6', '#ec4899', '#6366f1']
export function Avatar({ name, size = 30 }: { name: string; size?: number }) {
  const ini = name.split(' ').map(s => s[0]).slice(0, 2).join('').toUpperCase()
  const c = AV_COLORS[name.charCodeAt(0) % AV_COLORS.length]
  return <span className="av" style={{ width: size, height: size, fontSize: size * 0.38, background: c + '1f', color: c }}>{ini}</span>
}

export function Badge({ tone = 'gray', children }: { tone?: string; children: React.ReactNode }) {
  return <span className={`badge b-${tone}`}>{children}</span>
}
const STATUS_TONE: Record<string, string> = { Active: 'green', Probation: 'amber', 'Notice Period': 'red', Pending: 'amber', Approved: 'green', Rejected: 'red', Draft: 'gray', Completed: 'green', Scheduled: 'blue', 'In Review': 'blue', Extended: 'purple', Confirmed: 'green', Inactive: 'gray' }
export function Status({ s }: { s: string }) { return <Badge tone={STATUS_TONE[s] || 'gray'}>{s}</Badge> }

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'ghost'; icon?: string; small?: boolean }
export function Btn({ variant = 'default', icon, children, small, ...p }: BtnProps) {
  return <button className={`btn btn-${variant} ${small ? 'btn-sm' : ''}`} {...p}>{icon && <Icon name={icon} size={small ? 13 : 15} />}{children}</button>
}

type CardProps = { title?: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; pad?: boolean; className?: string; style?: React.CSSProperties }
export function Card({ title, sub, actions, children, pad = true, className = '', style }: CardProps) {
  return (
    <div className={`card ${className}`} style={style}>
      {(title || actions) && <div className="card-h"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div><div className="row g8">{actions}</div></div>}
      <div className={pad ? 'card-b' : ''}>{children}</div>
    </div>
  )
}

type FieldProps = { label?: React.ReactNode; req?: boolean; hint?: React.ReactNode; span?: number; children?: React.ReactNode }
export function Field({ label, req, hint, span = 1, children }: FieldProps) {
  return (
    <label className="field" style={{ gridColumn: `span ${span}` }}>
      <span className="lbl">{label}{req && <em>*</em>}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  )
}

export const Input = (p: React.InputHTMLAttributes<HTMLInputElement>) => <input className="inp" {...p} />
export const Textarea = (p: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea className="inp" rows={3} {...p} />

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & { options: (string | [string, string])[]; placeholder?: string }
export function Select({ options = [], placeholder, ...p }: SelectProps) {
  return (
    <div className="sel">
      <select className="inp" {...p}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return <option key={String(v)} value={String(v)}>{l}</option> })}
      </select>
      <span className="selarrow"><Icon name="down" size={14} /></span>
    </div>
  )
}

export function Grid({ cols = 3, children, gap = 16 }: { cols?: number; children?: React.ReactNode; gap?: number }) {
  return <div className="fgrid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))`, gap }}>{children}</div>
}

export type Col = { k: string | number; h: string; w?: number | string; align?: 'left' | 'center' | 'right'; r?: (row: any) => React.ReactNode }
export function Table({ cols, rows, onRow }: { cols: Col[]; rows: any[][] | Record<string, any>[]; onRow?: (row: any) => void }) {
  const get = (r: any, k: string | number) => Array.isArray(r) ? r[k as number] : r[k]
  return (
    <div className="tbl-wrap"><table className="tbl">
      <thead><tr>{cols.map(c => <th key={c.k} style={{ width: c.w, textAlign: c.align }}>{c.h}</th>)}</tr></thead>
      <tbody>
        {rows.length === 0 && <tr><td colSpan={cols.length}><div className="muted xs" style={{ padding: '14px 0', textAlign: 'center' }}>No records yet</div></td></tr>}
        {rows.map((r, i) => (
          <tr key={i} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? 'click' : ''}>
            {cols.map(c => <td key={c.k} style={{ textAlign: c.align }}>{c.r ? c.r(r) : get(r, c.k)}</td>)}
          </tr>
        ))}
      </tbody>
    </table></div>
  )
}

export function FormFooter({ primary = 'Submit', secondary, note, onPrimary, onSecondary, busy }: { primary?: string; secondary?: string; note?: React.ReactNode; onPrimary?: () => void; onSecondary?: () => void; busy?: boolean }) {
  return (
    <div className="ffoot">
      <span className="muted xs">{note || <>Fields marked <em className="req">*</em> are mandatory</>}</span>
      <div className="row g8">
        {secondary && <Btn onClick={onSecondary} disabled={busy}>{secondary}</Btn>}
        <Btn variant="primary" icon="check" onClick={onPrimary} disabled={busy}>{busy ? 'Saving…' : primary}</Btn>
      </div>
    </div>
  )
}

/* ══════════════ Controlled settings primitives (set/common.jsx) ══════════════ */
export function Sw({ on, set, lock }: { on: boolean; set: (v: boolean) => void; lock?: boolean }) {
  return (
    <span className={`sw ${on ? 'on' : ''} ${lock ? 'lock' : ''}`}
      onClick={e => { e.stopPropagation(); if (!lock) set(!on) }}>
      <i />
    </span>
  )
}

export function Seg({ value, set, options, mono }: { value: string | number; set: (v: any) => void; options: (string | number | [string, string])[]; mono?: boolean }) {
  return (
    <div className={`segc ${mono ? 'mono' : ''}`}>
      {options.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return <button key={String(v)} type="button" className={value === v ? 'on' : ''} onClick={() => set(v)}>{l}</button> })}
    </div>
  )
}

export function SRow({ label, sub, children }: { label: React.ReactNode; sub?: React.ReactNode; children?: React.ReactNode }) {
  return <div className="srow"><div><div className="l">{label}</div>{sub && <div className="s">{sub}</div>}</div><div className="row g8">{children}</div></div>
}

/** Toggle row that can run controlled (on/set given) or uncontrolled (def). */
export function SwRow({ label, sub, def = false, lock, on, set }: { label: React.ReactNode; sub?: React.ReactNode; def?: boolean; lock?: boolean; on?: boolean; set?: (v: boolean) => void }) {
  const [inner, innerSet] = useState(def)
  const v = on ?? inner
  const s = set ?? innerSet
  return <SRow label={label} sub={sub}><Sw on={v} set={s} lock={lock} /></SRow>
}

export function Chips({ options, value, set }: { options: string[]; value?: string[]; set?: (v: string[]) => void; def?: string[] }) {
  const [v0, s0] = useState<string[]>([])
  const v = value ?? v0, s = set ?? s0
  const tog = (o: string) => s(v.includes(o) ? v.filter(x => x !== o) : [...v, o])
  return (
    <div className="chips">
      {options.map(o => (
        <span key={o} className={`chip ${v.includes(o) ? 'on' : ''}`} onClick={() => tog(o)}>
          {v.includes(o) && <Icon name="check" size={11} stroke={3} />}{o}
        </span>
      ))}
    </div>
  )
}

export function Check({ label, def = false, on, set }: { label?: React.ReactNode; def?: boolean; on?: boolean; set?: (v: boolean) => void }) {
  const [inner, innerSet] = useState(def)
  const v = on ?? inner
  const s = set ?? innerSet
  return (
    <span className="chk" onClick={() => s(!v)}>
      <span className={`cbx ${v ? 'on' : ''}`}>{v && <Icon name="check" size={11} stroke={3} />}</span>{label}
    </span>
  )
}

/** Radio pills — controlled (value/set) or uncontrolled (def). */
export function Radio({ options, value, set, def }: { options: string[]; value?: string; set?: (v: string) => void; def?: string }) {
  const [inner, innerSet] = useState(def ?? options[0])
  const v = value ?? inner
  const s = set ?? innerSet
  return (
    <div className="radios">
      {options.map(o => <span key={o} className={`rad ${v === o ? 'on' : ''}`} onClick={() => s(o)}><i />{o}</span>)}
    </div>
  )
}

export function Drawer({ open, onClose, title, sub, children, footer, w = 460 }: { open: boolean; onClose: () => void; title: React.ReactNode; sub?: React.ReactNode; children?: React.ReactNode; footer?: React.ReactNode; w?: number }) {
  if (!open) return null
  return (
    <div className="drw-bg" onClick={onClose}>
      <div className="drw" style={{ width: w }} onClick={e => e.stopPropagation()}>
        <div className="card-h"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div><Btn small variant="ghost" icon="x" onClick={onClose} /></div>
        <div className="card-b">{children}</div>
        {footer && <div className="drw-f">{footer}</div>}
      </div>
    </div>
  )
}

export function Note({ tone = '', icon = 'info', children }: { tone?: '' | 'g' | 'a'; icon?: string; children: React.ReactNode }) {
  return <div className={`note ${tone}`}><Icon name={icon} size={15} style={{ flex: 'none', marginTop: 1 }} /><div>{children}</div></div>
}

/* ══════════════ Settings shell (hero + left nav + sticky save) ══════════════ */
export type ShellItem = { k: string; l: string; s: string; ic: string }
export type ShellGroup = { g?: string; items: ShellItem[] }

export function SettingsShell({
  hero, heroTone = 'green', crumb, groups, cur, setCur, children,
  onSave, onReset, dirty, saving, canSave,
}: {
  hero: string; heroTone?: string; crumb: string; groups: ShellGroup[];
  cur: string; setCur: (k: string) => void; children: React.ReactNode;
  onSave?: () => void; onReset?: () => void; dirty?: boolean; saving?: boolean;
  /** Explicit override (optional). When omitted the Save button follows `dirty`:
   *  enabled only while the current section has unsaved changes (BUG_434), so a
   *  click can never land on the dead "Nothing to save" toast. Pass `true` to
   *  keep the button always enabled (sections that save themselves). */
  canSave?: boolean;
}) {
  const item = groups.flatMap(g => g.items).find(i => i.k === cur)
  const [today] = useState(() => new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }))
  const saveDisabled = saving || (canSave !== undefined ? !canSave : dirty === false)
  return (
    <>
      <div className={`hero ${heroTone}`}>
        <h1>{hero}</h1>
        <div className="bc"><Icon name="home" size={12} /> / {crumb} / <b>{item?.l}</b></div>
        <span className="hero-date"><Icon name="calendar" size={13} />{today}</span>
      </div>
      <div className="sset">
        <nav className="snav">
          {groups.map(g => (
            <div key={g.g || 'root'}>
              {g.g && <div className="sg">{g.g}</div>}
              {g.items.map(i => (
                <a key={i.k} className={cur === i.k ? 'on' : ''} onClick={() => setCur(i.k)}>
                  <span className="ic"><Ic name={i.ic} size={15} /></span>
                  <div><b>{i.l}</b><span>{i.s}</span></div>
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="stack" key={cur}>
          {children}
          <div className="stickyfoot">
            <span className="legend">
              <span><i style={{ background: 'var(--red)' }} />Mandatory</span>
              <span><i style={{ background: '#cfd9d5' }} />Optional</span>
              <span className="row g4"><Icon name="lock" size={12} />System-locked</span>
              {dirty && <span className="badge b-amber">Unsaved changes</span>}
            </span>
            <div className="row g8">
              <Btn icon="refresh" onClick={onReset} disabled={saving}>Reset</Btn>
              {/* BUG_434 — Save is enabled only when the current section has
                  unsaved changes (dirty), so the click never yields "Nothing to
                  save"; sections that persist themselves pass canSave. */}
              <Btn variant="primary" icon="check" onClick={onSave} disabled={saveDisabled}>{saving ? 'Saving…' : 'Save Changes'}</Btn>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

/* ══════════════ Data helpers ══════════════ */
export function getAuthHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null
  return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' }
}

/** Legacy localStorage mirror — the Add Employee form reads `3boxes_hrms_settings`. */
export function mirrorLegacySettings(patch: Record<string, unknown>) {
  if (typeof window === 'undefined') return
  try {
    for (const key of ['3boxes_hrms_settings', '3boxes_hrms_employee_settings']) {
      const raw = localStorage.getItem(key)
      const obj = raw ? JSON.parse(raw) : {}
      localStorage.setItem(key, JSON.stringify({ ...obj, ...patch }))
    }
  } catch { /* ignore */ }
}
