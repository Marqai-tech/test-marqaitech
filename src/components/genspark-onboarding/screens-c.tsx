'use client';

/**
 * GENSPARK ONBOARDING — screens C (ported 1:1 from the approved prototype).
 *
 *  · GOReportsScreen — screen 13 "Onboarding reports": grouped sidebar with
 *    the 15 standard reports, KPI cards, completions chart, hbar comparisons,
 *    data table and a real CSV export. Data: GET /api/genspark-onboarding/reports.
 *  · GOMyScreen — screen 14 "My onboarding": employee self-view with welcome
 *    hero, pending tasks (checkbox → POST), journey timeline, people, coming-up
 *    schedule and setup checklist. Data: GET /api/genspark-onboarding/my.
 */
import { useState, type CSSProperties, type ReactNode } from 'react';
import {
  Avatar, Badge, Card, Emp, GoScope, Kpi, PH, ProgCell, Sel, StageCell, STAGE_LABEL,
  bad, fmtS, goPost, ok, useGoApi,
} from './bits';

// ─── payload contracts ─────────────────────────────────────────
export interface GoReportHbar {
  label: string;
  value: number;
  display?: string;
  over?: boolean;
  target?: number;
}
export interface GoReportDef {
  key: string;
  group: string;
  name: string;
  desc: string;
  kpis?: Array<[string, string | number]>;
  chart?: Array<{ month: string; count: number }>;
  hbars?: GoReportHbar[];
  rows: Array<Array<string | number>>;
  cols: string[];
}
export interface GoReportsPayload {
  groups: string[];
  reports: GoReportDef[];
}

export interface GoMyTask { goTaskId: string; title: string; category: string; dueDate: string }
export interface GoMyJourneyStep { phase: string; desc: string; status: string }
export interface GoMyPerson { name: string; relation: string }
export interface GoMyEvent { date: string; title: string; time: string }
export interface GoMySetupItem { item: string; status: string }
export interface GoMyEmployee {
  goId: string; name: string; role: string; department: string;
  day: number; progress: number; buddy: string; manager: string; overdue: number;
}
export interface GoMyPayload {
  employee: GoMyEmployee;
  pendingCount: number;
  completedCount: number;
  tasks: GoMyTask[];
  journey: GoMyJourneyStep[];
  people: GoMyPerson[];
  comingUp: GoMyEvent[];
  setup: GoMySetupItem[];
}
export type GoMyResponse = GoMyPayload | { notOnboarding: true };

// ─── shared helpers ────────────────────────────────────────────
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]|$)/;
const NUMERIC = /^[-+−]?\d+(\.\d+)?$/;
const NUM_DAYS = /^\d+(\.\d+)?d$/;
const RATIO = /^\d+ \/ \d+$/;
const PERCENT = /^(\d+)%$/;

/** Renders one generic report table cell, reproducing the prototype's
 *  cell styling (dates, stage cells, badges, tags, progress, mono numbers). */
function reportCell(col: string, v: string | number): ReactNode {
  if (typeof v === 'number') return <span className="mono">{v}</span>;
  if (ISO_DATE.test(v)) return fmtS(v);
  if (v in STAGE_LABEL) return <StageCell s={v} />;
  if (col === 'Employee') return <Emp e={{ name: v }} size={24} />;
  if (col === 'Status') return <Badge s={v} />;
  if (col === 'SLA') return <Badge s={v === 'On time' ? 'On track' : v}>{v}</Badge>;
  if (col === 'Category') return <span className="tag">{v}</span>;
  const pc = PERCENT.exec(v);
  if (pc) return <ProgCell v={Number(pc[1])} />;
  if (NUMERIC.test(v) || NUM_DAYS.test(v) || RATIO.test(v)) {
    const color =
      col === 'Variance' ? (v.startsWith('+') ? 'var(--bad)' : 'var(--ok)')
        : col === 'Days overdue' ? 'var(--bad)'
          : undefined;
    return <span className="mono" style={color ? { color } : undefined}>{v}</span>;
  }
  if (col.endsWith(' ID')) return <span className="mono muted" style={{ fontSize: 12 }}>{v}</span>;
  return v;
}

/** Builds a CSV from the report's cols + rows and triggers a Blob download. */
function exportReportCsv(r: GoReportDef): void {
  const esc = (v: string | number): string => {
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [r.cols.map(esc).join(',')];
  for (const row of r.rows) lines.push(row.map(esc).join(','));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${r.name}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  ok(`Exported ${r.name}.csv`);
}

/** Sidebar report button — inline "nav-item" look (go.css has no .nav-item). */
function navStyle(selected: boolean): CSSProperties {
  return {
    display: 'flex',
    gap: 10,
    width: '100%',
    border: 0,
    background: selected ? 'var(--accent-soft)' : 'none',
    padding: '7px 8px',
    borderRadius: 7,
    cursor: 'pointer',
    textAlign: 'left',
    fontWeight: selected ? 500 : 400,
    color: selected ? 'var(--ink)' : 'var(--ink2)',
  };
}

// ─── screen 13: reports ────────────────────────────────────────
export function GOReportsScreen() {
  const { data, loading, error, reload } = useGoApi<GoReportsPayload>('/api/genspark-onboarding/reports');
  const [k, setK] = useState<string>('');

  if (loading && !data) {
    return (
      <GoScope>
        <PH title="Onboarding reports" desc="15 standard reports. Filter, preview and export to CSV / Excel / PDF." />
        <div className="g" style={{ gridTemplateColumns: '260px minmax(0,1fr)', alignItems: 'start' }}>
          <div className="card" style={{ padding: 8 }}>
            <div className="stripe-ph" style={{ height: 420 }}>Loading…</div>
          </div>
          <div className="col" style={{ gap: 16 }}>
            <div className="stripe-ph" style={{ height: 96 }}>Loading…</div>
            <div className="stripe-ph" style={{ height: 300 }}>Loading…</div>
          </div>
        </div>
      </GoScope>
    );
  }

  if (error && !data) {
    return (
      <GoScope>
        <PH title="Onboarding reports" desc="15 standard reports. Filter, preview and export to CSV / Excel / PDF." />
        <div className="card">
          <div className="empty">
            {error}
            {' '}·{' '}
            <button className="link" type="button" onClick={() => void reload()}>Retry</button>
          </div>
        </div>
      </GoScope>
    );
  }

  if (!data) return null;

  const idxMap = new Map<string, number>(data.reports.map((x, i): [string, number] => [x.key, i]));
  const r = data.reports.find(x => x.key === k) ?? data.reports[0];

  if (!r) {
    return (
      <GoScope>
        <PH title="Onboarding reports" desc="15 standard reports. Filter, preview and export to CSV / Excel / PDF." />
        <div className="card"><div className="empty">No reports available.</div></div>
      </GoScope>
    );
  }

  const isTat = r.hbars?.some(h => h.display != null) ?? false;
  const hbMax = r.hbars && r.hbars.length > 0
    ? Math.max(1, ...r.hbars.map(h => Math.max(h.value, h.target ?? 0)))
    : 1;

  return (
    <GoScope>
      <PH title="Onboarding reports" desc="15 standard reports. Filter, preview and export to CSV / Excel / PDF." />
      <div className="g" style={{ gridTemplateColumns: '260px minmax(0,1fr)', alignItems: 'start' }}>
        <div className="card" style={{ padding: 8 }}>
          {data.groups.map(g => (
            <div key={g} style={{ marginBottom: 6 }}>
              <div className="section-t" style={{ margin: '8px 8px 4px' }}>{g}</div>
              {data.reports.filter(x => x.group === g).map(x => {
                const selected = x.key === r.key;
                return (
                  <button
                    key={x.key}
                    type="button"
                    style={navStyle(selected)}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => setK(x.key)}
                  >
                    <span className="mono faint" style={{ fontSize: 11.5, flex: 'none' }}>
                      {String((idxMap.get(x.key) ?? 0) + 1).padStart(2, '0')}
                    </span>
                    <span>{x.name.replace(' Report', '')}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="col" style={{ gap: 16 }}>
          <div className="card" style={{ padding: 16 }}>
            <div className="row">
              <div>
                <h2 style={{ fontSize: 17 }}>{r.name}</h2>
                <p className="muted" style={{ marginTop: 3 }}>{r.desc}</p>
              </div>
              <span className="sp" />
              <button className="btn sm" type="button" onClick={() => ok('Report scheduled · weekly on Monday')}>Schedule</button>
              <button className="btn sm primary" type="button" onClick={() => exportReportCsv(r)}>Export ▾</button>
            </div>
            <div className="row mt12" style={{ flexWrap: 'wrap' }}>
              <Sel sm style={{ width: 170 }} opts={['All companies', 'Tech Globe India', 'Tech Globe UK', 'Tech Globe EU']} />
              <Sel sm style={{ width: 170 }} opts={['All departments', 'Engineering', 'Sales', 'Design']} />
              <Sel sm style={{ width: 150 }} opts={['All types', 'Full-time', 'Contract', 'Intern']} />
              <Sel sm style={{ width: 170 }} opts={['01 Nov – 18 Dec 2026', 'This quarter', 'Last 90 days']} />
            </div>
          </div>
          {r.kpis && r.kpis.length > 0 && (
            <div className="g c3">
              {r.kpis.map(([l, v]) => <Kpi key={l} l={l} v={v} />)}
            </div>
          )}
          {r.chart && r.chart.length > 0 && (
            <Card title="Completions per month">
              <div className="cols">
                {r.chart.map(c => (
                  <div className="c" key={c.month}>
                    <span className="bv">{c.count}</span>
                    <div className="bar" style={{ height: c.count * 11 }} />
                    <span className="lbl">{c.month}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}
          {r.hbars && r.hbars.length > 0 && (
            <Card title={isTat ? 'Average days vs target' : 'Average progress by department'}>
              {r.hbars.map(h => {
                const pct = isTat ? (h.value / hbMax) * 100 : Math.min(100, h.value);
                return (
                  <div className="hbar" key={h.label} style={{ gridTemplateColumns: '170px 1fr 50px' }}>
                    <span>{h.label}</span>
                    <div className="track">
                      <div style={{ width: `${pct}%`, background: isTat && h.over ? 'var(--bad)' : 'var(--accent)' }} />
                    </div>
                    <span className="val">{isTat ? (h.display ?? `${h.value}d`) : `${h.value}%`}</span>
                  </div>
                );
              })}
            </Card>
          )}
          <Card np title="Data" sub={`${r.rows.length} rows`}>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>{r.cols.map(c => <th key={c}>{c}</th>)}</tr>
                </thead>
                <tbody>
                  {r.rows.length === 0 ? (
                    <tr><td colSpan={r.cols.length} className="empty">No data to show</td></tr>
                  ) : (
                    r.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((cell, j) => (
                          <td key={r.cols[j] ?? j}>{reportCell(r.cols[j] ?? '', cell)}</td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      </div>
    </GoScope>
  );
}

// ─── screen 14: my onboarding (employee self-view) ─────────────
export function GOMyScreen() {
  const { data, loading, error, reload } = useGoApi<GoMyResponse>('/api/genspark-onboarding/my');
  const [done, setDone] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  if (loading && !data) {
    return (
      <GoScope>
        <div style={{ maxWidth: 1080, margin: '0 auto' }}>
          <div className="stripe-ph" style={{ height: 128 }}>Loading…</div>
          <div className="g mt16" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', alignItems: 'start' }}>
            <div className="stripe-ph" style={{ height: 280 }}>Loading…</div>
            <div className="stripe-ph" style={{ height: 280 }}>Loading…</div>
          </div>
        </div>
      </GoScope>
    );
  }

  if (error && !data) {
    return (
      <GoScope>
        <div className="card">
          <div className="empty">
            {error}
            {' '}·{' '}
            <button className="link" type="button" onClick={() => void reload()}>Retry</button>
          </div>
        </div>
      </GoScope>
    );
  }

  if (!data) return null;

  if ('notOnboarding' in data) {
    return (
      <GoScope>
        <div className="card"><div className="empty">You are not in an onboarding plan.</div></div>
      </GoScope>
    );
  }

  const d = data;
  const emp = d.employee;
  const firstName = emp.name.split(' ')[0] ?? '';
  const remaining = d.tasks.filter(t => !done.has(t.goTaskId)).length;

  async function toggleTask(t: GoMyTask, completed: boolean): Promise<void> {
    setBusy(t.goTaskId);
    try {
      await goPost('/api/genspark-onboarding/my', { goTaskId: t.goTaskId, completed });
      if (completed) {
        ok('Nice — task completed');
        setDone(prev => new Set(prev).add(t.goTaskId));
        void reload();
      } else {
        setDone(prev => {
          const next = new Set(prev);
          next.delete(t.goTaskId);
          return next;
        });
      }
    } catch (e) {
      bad(e instanceof Error ? e.message : 'Failed to update task');
    } finally {
      setBusy(null);
    }
  }

  return (
    <GoScope>
      <div style={{ maxWidth: 1080, margin: '0 auto' }}>
        <div
          className="card"
          style={{
            padding: 24, display: 'flex', gap: 24, alignItems: 'center',
            background: 'var(--side)', color: '#fff', border: 0,
          }}
        >
          <Avatar e={{ name: emp.name, hue: 258 }} size={60} />
          <div style={{ flex: 1 }}>
            <div style={{ color: '#aab1ba', fontSize: 12.5 }}>Day {emp.day} at Tech Globe</div>
            <h1 style={{ fontSize: 22, marginTop: 4, color: '#fff' }}>
              Welcome, {firstName}. You&apos;re {emp.progress}% through onboarding.
            </h1>
            <div style={{ color: '#aab1ba', marginTop: 6 }}>
              {d.pendingCount} tasks left · {emp.overdue > 0 ? `${emp.overdue} overdue` : 'nothing overdue'} · next session {d.comingUp[0]?.title ?? 'soon'}
            </div>
          </div>
          <div style={{ width: 200 }}>
            <div className="row" style={{ fontSize: 12, color: '#aab1ba' }}>
              <span>Progress</span>
              <span className="sp" />
              <span className="mono" style={{ color: '#fff' }}>{emp.progress}%</span>
            </div>
            <div className="prog mt8" style={{ background: '#2a2f37' }}>
              <div style={{ width: `${Math.min(100, emp.progress)}%`, background: 'oklch(0.72 0.13 258)' }} />
            </div>
          </div>
        </div>
        <div className="g mt16" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', alignItems: 'start' }}>
          <div className="col" style={{ gap: 16 }}>
            <Card title="Your pending tasks" sub={`${remaining} remaining`} np>
              {d.tasks.length === 0 && <div className="empty">No pending tasks — all caught up.</div>}
              {d.tasks.map(t => {
                const isDone = done.has(t.goTaskId);
                return (
                  <label key={t.goTaskId} className="list-row" style={{ cursor: 'pointer', opacity: isDone ? 0.5 : 1 }}>
                    <input
                      type="checkbox"
                      checked={isDone}
                      disabled={busy === t.goTaskId}
                      onChange={e => { void toggleTask(t, e.target.checked); }}
                      style={{ accentColor: 'var(--accent)', width: 16, height: 16 }}
                    />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 500, textDecoration: isDone ? 'line-through' : 'none' }}>{t.title}</div>
                      <div className="muted" style={{ fontSize: 12 }}>{t.category}</div>
                    </div>
                    <span className="mono muted" style={{ fontSize: 11.5 }}>Due {fmtS(t.dueDate)}</span>
                  </label>
                );
              })}
            </Card>
            <Card title="Your onboarding journey">
              {d.journey.map((s, i) => (
                <div key={s.phase} className="row" style={{ alignItems: 'flex-start', gap: 14 }}>
                  <div className="col" style={{ alignItems: 'center' }}>
                    <StageCell s={s.status} />
                    {i < d.journey.length - 1 && (
                      <div style={{ width: 2, height: 30, background: s.status === 'done' ? 'var(--ok)' : 'var(--line)' }} />
                    )}
                  </div>
                  <div style={{ flex: 1, paddingBottom: 10 }}>
                    <div style={{ fontWeight: 500 }}>{s.phase}</div>
                    <div className="muted" style={{ fontSize: 12.5 }}>{s.desc}</div>
                  </div>
                  <Badge s={s.status} />
                </div>
              ))}
            </Card>
          </div>
          <div className="col" style={{ gap: 16 }}>
            <Card title="Your people">
              {d.people.map(p => (
                <div key={`${p.name}|${p.relation}`} className="row" style={{ padding: '6px 0' }}>
                  <Emp e={{ name: p.name }} sub={p.relation} size={32} />
                  <span className="sp" />
                  <button className="btn sm" type="button" onClick={() => ok(`Message sent to ${p.name}`)}>Message</button>
                </div>
              ))}
            </Card>
            <Card title="Coming up">
              {d.comingUp.length === 0 && <div className="empty">Nothing scheduled.</div>}
              {d.comingUp.map(ev => (
                <div key={`${ev.date}|${ev.title}`} className="row" style={{ padding: '7px 0', borderBottom: '1px solid var(--line2)' }}>
                  <span className="mono muted" style={{ fontSize: 11.5, width: 82, flex: 'none' }}>{fmtS(ev.date)}</span>
                  <span style={{ flex: 1 }}>{ev.title}</span>
                  <span className="mono muted" style={{ fontSize: 11.5 }}>{ev.time}</span>
                </div>
              ))}
            </Card>
            <Card title="Your setup">
              {d.setup.map(s => (
                <div key={s.item} className="row" style={{ padding: '6px 0' }}>
                  <StageCell s={s.status} />
                  <span style={{ flex: 1 }}>{s.item}</span>
                </div>
              ))}
            </Card>
          </div>
        </div>
      </div>
    </GoScope>
  );
}
