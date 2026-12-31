'use client';
import { useState, useEffect, useMemo, useRef, useCallback, type ChangeEvent } from 'react';
import {
  Icon, Btn, PageHeader, Card, Stat, Table, Input, Badge, toast, getAuthHeaders, apiUrl, useCompanyOptionsWithIds,
} from '@/components/emp-ui';
import {
  REPORT_TYPES,
  REPORT_META,
  PERIOD_OPTIONS,
  periodForPreset,
  fmtKey,
  exportSheets,
  toCsv,
  toSpreadsheetXml,
  type ReportType,
  type ReportPayload,
  type ReportColumn,
  type CellValue,
  type SeriesPoint,
  type BreakdownSection,
  type PeriodPreset,
} from '@/lib/employee-reports';
import '../emp-styles.css';

/**
 * Employees → Reports — every card is computed from the database through
 * GET /api/employees/reports (type + period + department/branch filters).
 * Clicking a report card selects it and scrolls the details card into view.
 */

const REFETCH_RETRY_MS = 10000;

function isNetworkOrServerError(e: unknown): boolean {
  const status = (e as { status?: number }).status;
  // No HTTP status at all = the request never completed (offline / dev-server
  // compile reset); 5xx = the route was recompiling or restarted mid-request.
  return status === undefined || status >= 500;
}

/** Fetch one report with cancellation and a single delayed retry when the dev server is recompiling. */
function useReport(type: ReportType, from: string, to: string, dept: string, branch: string) {
  const [data, setData] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((a) => a + 1), []);

  useEffect(() => {
    const ctl = new AbortController();
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    setLoading(true);
    setError('');
    setRetrying(false);

    const params = new URLSearchParams({ type, from, to });
    if (dept) params.set('departmentId', dept);
    if (branch) params.set('branchId', branch);

    const run = async (isRetry: boolean) => {
      try {
        const res = await fetch(apiUrl(`/api/employees/reports?${params.toString()}`), { headers: getAuthHeaders(), signal: ctl.signal });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          const err = new Error(body.error || `Request failed (${res.status})`) as Error & { status?: number };
          err.status = res.status;
          throw err;
        }
        const json = (await res.json()) as ReportPayload;
        if (cancelled) return;
        setData(json);
        setLoading(false);
        setRetrying(false);
      } catch (e) {
        if (cancelled || (e as Error).name === 'AbortError') return;
        if (!isRetry && isNetworkOrServerError(e)) {
          // Compile reset / warm-up: keep the skeleton, retry once after 10 s.
          if (!cancelled) setRetrying(true);
          retryTimer = setTimeout(() => run(true), REFETCH_RETRY_MS);
          return;
        }
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load the report');
          setLoading(false);
          setRetrying(false);
        }
      }
    };
    run(false);

    return () => {
      cancelled = true;
      ctl.abort();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [type, from, to, dept, branch, attempt]);

  return { data, loading, retrying, error, reload };
}

// ─── Formatting ──────────────────────────────────────────────────────────────
type StatTone = 'gray' | 'green' | 'red' | 'amber' | 'blue' | 'purple';
type StatFormat = 'number' | 'percent' | 'years' | 'signed';

interface StatSpec {
  key: string;
  label: string;
  tone?: StatTone;
  format?: StatFormat;
}

const STAT_CARDS: Record<ReportType, StatSpec[]> = {
  headcount: [
    { key: 'headcount', label: 'Current headcount', tone: 'green' },
    { key: 'active', label: 'Active', tone: 'green' },
    { key: 'onLeave', label: 'On leave', tone: 'blue' },
    { key: 'probation', label: 'On probation', tone: 'amber' },
    { key: 'notice', label: 'Notice period', tone: 'amber' },
    { key: 'inactive', label: 'Inactive', tone: 'gray' },
    { key: 'notYetJoined', label: 'Not joined yet', tone: 'blue' },
    { key: 'terminated', label: 'Terminated', tone: 'red' },
    { key: 'resigned', label: 'Resigned', tone: 'red' },
    { key: 'departments', label: 'Departments', tone: 'blue' },
    { key: 'total', label: 'Employee records', tone: 'gray' },
  ],
  department: [
    { key: 'headcount', label: 'Headcount', tone: 'green' },
    { key: 'departments', label: 'Departments', tone: 'blue' },
    { key: 'managers', label: 'Managers', tone: 'purple' },
    { key: 'avgTenure', label: 'Avg tenure', tone: 'gray', format: 'years' },
    { key: 'avgDepartmentSize', label: 'Avg department size', tone: 'gray', format: 'years' },
    { key: 'joiners', label: 'Joiners in period', tone: 'green' },
    { key: 'leavers', label: 'Leavers in period', tone: 'red' },
  ],
  demographics: [
    { key: 'employees', label: 'Active employees', tone: 'green' },
    { key: 'male', label: 'Male', tone: 'blue' },
    { key: 'female', label: 'Female', tone: 'purple' },
    { key: 'under35', label: 'Under 35', tone: 'amber' },
    { key: 'avgAge', label: 'Average age', tone: 'gray', format: 'years' },
    { key: 'avgTenure', label: 'Average tenure', tone: 'gray', format: 'years' },
  ],
  turnover: [
    { key: 'leavers', label: 'Leavers in period', tone: 'red' },
    { key: 'voluntary', label: 'Voluntary', tone: 'amber' },
    { key: 'involuntary', label: 'Involuntary', tone: 'red' },
    { key: 'turnoverRate', label: 'Turnover rate', tone: 'red', format: 'percent' },
    { key: 'avgHeadcount', label: 'Average headcount', tone: 'blue' },
    { key: 'avgTenureOfLeavers', label: 'Avg tenure of leavers', tone: 'gray', format: 'years' },
  ],
  attrition: [
    { key: 'turnoverRate', label: 'Attrition rate', tone: 'red', format: 'percent' },
    { key: 'leavers', label: 'Leavers in period', tone: 'red' },
    { key: 'earlyExits', label: 'Exits within 1 year', tone: 'amber' },
    { key: 'retentionRate', label: 'Retention rate', tone: 'green', format: 'percent' },
    { key: 'voluntary', label: 'Voluntary', tone: 'amber' },
    { key: 'involuntary', label: 'Involuntary', tone: 'red' },
  ],
  joiners_leavers: [
    { key: 'joiners', label: 'Joiners', tone: 'green' },
    { key: 'leavers', label: 'Leavers', tone: 'red' },
    { key: 'net', label: 'Net change', tone: 'blue', format: 'signed' },
    { key: 'attritionRate', label: 'Attrition rate', tone: 'amber', format: 'percent' },
    { key: 'headcount', label: 'Headcount at period end', tone: 'gray' },
    { key: 'avgMonthlyNet', label: 'Avg monthly net', tone: 'gray', format: 'signed' },
  ],
  probation: [
    { key: 'onProbation', label: 'On probation', tone: 'amber' },
    { key: 'dueIn15Days', label: 'Due in 15 days', tone: 'blue' },
    { key: 'overdue', label: 'Overdue', tone: 'red' },
    { key: 'confirmedInPeriod', label: 'Confirmed in period', tone: 'green' },
    { key: 'extendedInPeriod', label: 'Extended in period', tone: 'purple' },
    { key: 'noReviewRow', label: 'Without a review', tone: 'gray' },
  ],
  login_activity: [
    { key: 'events', label: 'Login events in period', tone: 'blue' },
    { key: 'uniqueLogins', label: 'Unique users signed in', tone: 'green' },
    { key: 'active7d', label: 'Active in last 7 days', tone: 'green' },
    { key: 'failedAttempts', label: 'Failed attempts', tone: 'red' },
    { key: 'neverLoggedIn', label: 'Never logged in', tone: 'red' },
    { key: 'inactive31d', label: 'Inactive 31+ days', tone: 'amber' },
    { key: 'mustChangePassword', label: 'Must change password', tone: 'amber' },
    { key: 'suspendedAccounts', label: 'Non-active accounts', tone: 'gray' },
  ],
};

const SERIES_TITLE: Record<ReportType, string> = {
  headcount: 'Headcount trend (month end)',
  department: '',
  demographics: '',
  turnover: 'Exits by month',
  attrition: 'Exits by month',
  joiners_leavers: 'Joiners vs leavers by month',
  probation: '',
  login_activity: 'Logins per day (last 30 days of the period)',
};

/** x-axis unit of each report's series — used in the chart's accessible name. */
const SERIES_UNIT: Record<ReportType, string> = {
  headcount: 'month',
  department: 'month',
  demographics: 'month',
  turnover: 'month',
  attrition: 'month',
  joiners_leavers: 'month',
  probation: 'month',
  login_activity: 'day',
};

function fmtStat(v: number | string | undefined, format?: StatFormat): string | number {
  if (v === undefined) return '—';
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (format === 'percent') return `${n}%`;
  if (format === 'years') return `${n} yrs`;
  if (format === 'signed') return n > 0 ? `+${n}` : `${n}`.replace('-', '−');
  return n;
}

function statusTone(s: string): StatTone {
  const v = s.toLowerCase();
  if (/confirmed|^active$|completed|^success$/.test(v)) return 'green';
  if (/pending|progress|extended|no account|not created|probation/.test(v)) return 'amber';
  if (/terminated|suspend|inactive|disabled|locked|overdue|^failed$/.test(v)) return 'red';
  return 'gray';
}

function renderCell(v: CellValue | undefined, c: ReportColumn) {
  if (v === null || v === undefined || v === '') return <span className="muted">—</span>;
  switch (c.format) {
    case 'date':
      return fmtKey(String(v));
    case 'percent':
      return `${v}%`;
    case 'years':
      return `${v} yrs`;
    case 'days': {
      const n = Number(v);
      if (n < 0) return <Badge tone="red">{Math.abs(n)} days overdue</Badge>;
      if (n === 0) return <Badge tone="amber">Due today</Badge>;
      if (n <= 15) return <Badge tone="amber">{n} days</Badge>;
      return <span>{n} days</span>;
    }
    case 'status':
      return <Badge tone={statusTone(String(v))}>{String(v)}</Badge>;
    case 'number':
      return Number(v).toLocaleString('en-IN');
    default:
      return String(v);
  }
}

// ─── Building blocks ─────────────────────────────────────────────────────────
function DataTable({ columns, rows, barKey, compact, emptyText }: { columns: ReportColumn[]; rows: Array<Record<string, CellValue>>; barKey?: string; compact?: boolean; emptyText?: string }) {
  const total = barKey ? Math.max(1, ...rows.map((r) => Number(r[barKey]) || 0)) : 0;
  const cols = columns.map((c) => ({
    k: c.key,
    h: c.label,
    align: c.align,
    r: (row: Record<string, CellValue>) => {
      if (barKey && c.key === 'share' && row[barKey] !== undefined) {
        const share = Number(row[barKey]) / total * 100;
        return (
          <div className="row g8 rep-share">
            <div className="bar" style={{ width: compact ? 90 : 150 }}><i style={{ width: `${share}%` }} /></div>
            <span className="xs muted">{row.share != null ? `${row.share}%` : `${Math.round(share)}%`}</span>
          </div>
        );
      }
      return renderCell(row[c.key], c);
    },
  }));
  if (!rows.length) {
    return (
      <div className="tbl-wrap">
        <table className="tbl">
          <thead><tr>{columns.map((c) => <th key={c.key} style={{ textAlign: c.align }}>{c.label}</th>)}</tr></thead>
          <tbody><tr><td colSpan={columns.length} className="rep-empty">{emptyText || 'Not available'}</td></tr></tbody>
        </table>
      </div>
    );
  }
  return <Table cols={cols} rows={rows} />;
}

function BreakdownTable({ section }: { section: BreakdownSection }) {
  return (
    <section className="rep-section" aria-label={section.title}>
      <h4>{section.title}</h4>
      <div className="rep-scroll"><DataTable columns={section.columns} rows={section.rows} barKey={section.barKey} compact /></div>
    </section>
  );
}

/**
 * Generic series chart.
 *   pair    — two bars side by side per point (joiners vs leavers), optional net number
 *   single  — one bar + a secondary number (headcount + net change)
 *   stacked — `b` stacked on top of `a` (daily logins with failed attempts on top)
 * Dense series (daily, > 16 points) switch to narrow columns and thin the x labels.
 */
function BarChart({ series, labels, kind, unit = 'month' }: { series: SeriesPoint[]; labels: { a: string; b: string }; kind: 'pair' | 'single' | 'stacked'; unit?: string }) {
  const stacked = kind === 'stacked';
  const max = Math.max(1, ...series.map((p) => (stacked ? p.a + Math.max(0, p.b) : Math.max(p.a, kind === 'pair' ? p.b : 0))));
  const dense = series.length > 16;
  const labelStep = Math.max(1, Math.ceil(series.length / 12));
  const heightOf = (n: number) => (n > 0 ? Math.max(3, (n / max) * 120) : 0);
  return (
    <div className="rep-chart" role="img" aria-label={`${labels.a}${kind === 'pair' || stacked ? ` and ${labels.b}` : ''} by ${unit}`}>
      <div className="rep-legend">
        <span><i className="a" />{labels.a}</span>
        {(kind === 'pair' || stacked) && <span><i className="b" />{labels.b}</span>}
        {kind === 'single' && <span><i className="d" />{labels.b}</span>}
      </div>
      <div className={`jl-chart rep-bars${dense ? ' dense' : ''}`}>
        {series.map((p, i) => {
          const showA = p.a > 0;
          const showB = p.b > 0;
          const delta = kind === 'pair' ? p.net : kind === 'single' ? p.b : undefined;
          const title = `${p.label} · ${labels.a}: ${p.a} · ${labels.b}: ${p.b}`;
          return (
            <div key={p.label} className="jl-col" title={title}>
              <span className="rep-val">{(kind === 'pair' || stacked) ? (showA ? p.a : '') : p.a}</span>
              <div className={`jl-bars${stacked ? ' stack' : ''}`}>
                {showA && <i className="g" style={{ height: heightOf(p.a) }} />}
                {kind === 'pair' && showB && <i className="r" style={{ height: heightOf(p.b) }} />}
                {stacked && showB && <i className="r" style={{ height: heightOf(p.b) }} />}
              </div>
              {delta !== undefined && (
                <span className={`rep-net ${delta > 0 ? 'pos' : delta < 0 ? 'neg' : ''}`}>{delta > 0 ? '+' : ''}{String(delta).replace('-', '−')}</span>
              )}
              {stacked && <span className={`rep-net rep-failed${showB ? ' neg' : ''}`}>{showB ? `${p.b} failed` : ''}</span>}
              <span>{i % labelStep === 0 || i === series.length - 1 ? p.label : ''}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="rep-skel" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading report…</span>
      <div className="stats4">{[0, 1, 2, 3].map((i) => <div key={i} className="rep-skel-block" style={{ height: 74 }} />)}</div>
      <div className="rep-skel-block" style={{ height: 180, marginBottom: 16 }} />
      <div className="rep-skel-block" style={{ height: 260 }} />
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rep-error" role="alert">
      <span className="rep-error-ic"><Icon name="alert" size={18} /></span>
      <div className="f1">
        <b>Couldn&apos;t load this report</b>
        <p>{message}</p>
      </div>
      <Btn variant="primary" icon="refresh" onClick={onRetry}>Retry</Btn>
    </div>
  );
}

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function fileStamp(report: ReportPayload): string {
  return `${report.type}_${report.to}`;
}

function exportCsv(report: ReportPayload) {
  download(`report_${fileStamp(report)}.csv`, toCsv(exportSheets(report)), 'text/csv;charset=utf-8');
  toast('CSV exported');
}

function exportExcel(report: ReportPayload) {
  download(`report_${fileStamp(report)}.xls`, toSpreadsheetXml(exportSheets(report)), 'application/vnd.ms-excel');
  toast('Excel workbook exported');
}

function fmtGenerated(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ─── Page ────────────────────────────────────────────────────────────────────
export default function ReportsPage() {
  const [type, setType] = useState<ReportType>('headcount');
  const [preset, setPreset] = useState<PeriodPreset>('this_month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [dept, setDept] = useState('');
  const [branch, setBranch] = useState('');
  const detailsRef = useRef<HTMLDivElement>(null);
  const { departments, branches } = useCompanyOptionsWithIds();

  const period = useMemo(
    () => periodForPreset(preset, new Date(), { from: customFrom || null, to: customTo || null }),
    [preset, customFrom, customTo],
  );
  const { data, loading, retrying, error, reload } = useReport(type, period.from, period.to, dept, branch);
  const meta = REPORT_META[type];
  const canExport = !!data && !loading && !error;

  const selectReport = (t: ReportType) => {
    setType(t);
    // Scroll on the next frame so the details card already shows the new selection.
    requestAnimationFrame(() => detailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const statCards = data ? STAT_CARDS[type] : [];
  const scopeLabel = (data as { scope?: string } | null)?.scope === 'team' ? 'your team' : 'the whole organisation';

  return (
    <div className="content-in rep-page">
      <PageHeader
        icon="file"
        title="Employee Reports"
        sub={`Workforce analytics computed live from the employee database · ${period.label}`}
        actions={<>
          <button type="button" className="exp csv" onClick={() => data && exportCsv(data)} disabled={!canExport} title="Download CSV">CSV</button>
          <button type="button" className="exp xls" onClick={() => data && exportExcel(data)} disabled={!canExport} title="Download Excel workbook">Excel</button>
          <button type="button" className="exp pdf" onClick={() => window.print()} disabled={!canExport} title="Print / save as PDF">PDF</button>
        </>}
      />

      <div className="rgrid" aria-label="Report types">
        {REPORT_TYPES.map((t) => {
          const m = REPORT_META[t];
          const selected = t === type;
          return (
            <button
              key={t}
              type="button"
              aria-pressed={selected}
              className={`rcard ${selected ? 'on' : ''}`}
              onClick={() => selectReport(t)}
            >
              <span className="ric"><Icon name={m.icon} size={17} /></span>
              <b>{m.title}</b>
              <p>{m.description}</p>
            </button>
          );
        })}
      </div>

      <div ref={detailsRef} className="rep-details rep-print">
        <Card
          className="rep-card"
          title={<>{meta.title} <small className="muted">{period.label}</small></>}
          sub={meta.description}
          actions={
            <div className="rep-filters">
              <div className="sel">
                <select className="inp" value={preset} onChange={(e) => setPreset(e.target.value as PeriodPreset)} aria-label="Report period">
                  {PERIOD_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <Icon name="calendar" size={14} />
              </div>
              {preset === 'custom' && (
                <>
                  <Input type="date" className="inp rep-date" value={customFrom} max={customTo || undefined} onChange={(e: ChangeEvent<HTMLInputElement>) => setCustomFrom(e.target.value)} aria-label="From date" />
                  <span className="muted xs">to</span>
                  <Input type="date" className="inp rep-date" value={customTo} min={customFrom || undefined} onChange={(e: ChangeEvent<HTMLInputElement>) => setCustomTo(e.target.value)} aria-label="To date" />
                </>
              )}
              <div className="sel">
                <select className="inp" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Filter by department">
                  <option value="">All departments</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
              <div className="sel">
                <select className="inp" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Filter by branch">
                  <option value="">All branches</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
                <Icon name="down" size={14} />
              </div>
            </div>
          }
        >
          {loading ? (
            <>
              {retrying && <div className="rep-retrying"><span className="spin" /> Server is warming up — retrying automatically…</div>}
              <Skeleton />
            </>
          ) : error ? (
            <ErrorState message={error} onRetry={reload} />
          ) : data ? (
            <>
              <div className="stats4">
                {statCards.map((s) => {
                  const v = data.summary[s.key];
                  return <Stat key={s.key} label={s.label} value={fmtStat(v, s.format)} tone={s.tone || 'gray'} />;
                })}
              </div>

              {data.series && data.seriesLabels && SERIES_TITLE[type] && (
                <section className="rep-section" aria-label={SERIES_TITLE[type]}>
                  <h4>{SERIES_TITLE[type]}</h4>
                  <BarChart series={data.series} labels={data.seriesLabels} kind={data.seriesKind || 'pair'} unit={SERIES_UNIT[type]} />
                </section>
              )}

              <section className="rep-section" aria-label={`${meta.title} details`}>
                <h4>{data.tableTitle || 'Details'}</h4>
                <div className="rep-scroll"><DataTable columns={data.columns} rows={data.rows} barKey="headcount" emptyText={data.emptyText} /></div>
              </section>

              {/* chartOnly sections (e.g. the daily login counts) are exported with the workbook but drawn as the chart above */}
              {data.breakdown?.filter((b) => !b.chartOnly).map((b) => <BreakdownTable key={b.key} section={b} />)}

              {data.notes.map((n) => <p key={n} className="rep-note"><Icon name="info" size={13} /> {n}</p>)}
              <div className="rep-foot muted xs">
                Generated just now · DB: live · {fmtGenerated(data.generatedAt)} · Scope: {scopeLabel}
              </div>
            </>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
