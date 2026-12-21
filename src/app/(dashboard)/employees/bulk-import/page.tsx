'use client';

/**
 * Bulk Import — Employees (redesigned per the approved reference UI).
 *
 * Flow: mode (Add New / Update Existing) → Upload File → Map Fields →
 * Validate (server-side against the live DB) → Import (same service as
 * Add Employee: dynamic Employee ID from Settings, probation & confirmation
 * from Employee Configuration, invitations) → persistent Import History.
 *
 * Backend: /api/import/schema · /template · /existing · /validate · /bulk
 *          /batch (history) · /companies
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Icon, Badge, Btn, PageHeader, Card, Field, Grid, SearchBox, Modal, toast,
  useCompanyInfo, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import { autoMap, cleanHeader, type MappingRow, type ImportSection, type ImportField } from '@/lib/import-schema';
import '../emp-styles.css';
import './bi.css';

/* ────────────────────────────── types ────────────────────────────── */

interface SchemaCounts { fields: number; sections: number; mandatory: number; conditional: number }
interface SchemaData { version: number; sections: ImportSection[]; counts: SchemaCounts; masters: Record<string, string[]> }
interface CompanyOpt { id: string; name: string }
interface ParsedSheet { sheet: string; headers: string[]; rows: string[][]; headerRow: number }
interface ParsedFile { name: string; size: number; kind: 'XLSX' | 'CSV'; sheets: ParsedSheet[] }
interface Issue { field?: string; type: string; sev: 'Error' | 'Warning'; value?: string; error: string; expected?: string; fix?: string }
interface RowResult { row: number; employeeId: string; name: string; status: 'valid' | 'warning' | 'error' | 'duplicate'; issues: Issue[]; changes: { key: string; label: string; section: string; old: string; nu: string; sensitive: boolean }[]; include: boolean }
interface ValidateSum { total: number; valid: number; errors: number; warnings: number; duplicates: number; unchanged: number }
interface ImportInvitation { id: string; name: string; email: string; status: string; sentAt?: string | null; reason?: string }
interface ImportRes {
  batchId: string; mode: 'new' | 'update'; success: number; created: number; updated: number; failed: number;
  total: number; errors: { row: number; employeeId?: string; name?: string; field?: string; value?: string; error: string; expected?: string; fix?: string; type?: string; sev?: string }[];
  credentials?: { row: number; employeeId: string; name: string; email: string; role: string; password: string; emailSent: boolean; emailError?: string }[];
  invitations: ImportInvitation[];
  changes: { emp: string; name: string; section: string; field: string; old: string; nu: string; state: string }[];
  companyName?: string | null;
}
interface BatchRecord {
  id: string; file: string; mode: 'new' | 'update'; by: string; at: string;
  total: number; success: number; failed: number; updated: number; skipped: number;
  warnings: number; duplicates: number; invites: number; status: string;
  errors: { row: number; employeeId?: string; name?: string; field?: string; value?: string; error: string; expected?: string; fix?: string; type?: string; sev?: string }[];
  changes: { emp: string; name: string; section: string; field: string; old: string; nu: string; state: string }[];
  invitations: ImportInvitation[];
}

/* ────────────────────────────── helpers ────────────────────────────── */

const STEPS = ['Upload File', 'Map Fields', 'Validate', 'Import'];
const MAP_TONE: Record<string, [string, string]> = {
  matched: ['green', 'Matched'], attention: ['amber', 'Needs Attention'],
  unmatched: ['red', 'Unmatched'], skipped: ['gray', 'Skipped'],
};
const STATUS_TONE: Record<string, string> = {
  Completed: 'green', 'Completed with errors': 'amber', Failed: 'red',
  'Validated — not imported': 'blue',
};
const INV_TONE: Record<string, string> = { Sent: 'green', Failed: 'red', Scheduled: 'blue', 'Not Sent': 'gray', Sending: 'blue' };

function fmtDT(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso || '—');
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]} ${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function downloadBlob(res: Response, fallbackName: string) {
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename="?([^";]+)"?/);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = m ? m[1] : fallbackName;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(v.getDate())}-${p(v.getMonth() + 1)}-${v.getFullYear()}`;
  }
  return String(v).trim();
}

/* ────────────────────────────── page ────────────────────────────── */

export default function BulkImportPage() {
  const { companyName } = useCompanyInfo();

  const [mode, setMode] = useState<'new' | 'update'>('new');
  const [step, setStep] = useState(0);
  const [schema, setSchema] = useState<SchemaData | null>(null);
  const [companies, setCompanies] = useState<CompanyOpt[]>([]);
  const [companyId, setCompanyId] = useState('');
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [mapping, setMapping] = useState<MappingRow[]>([]);
  const [val, setVal] = useState<{ results: RowResult[]; sum: ValidateSum } | null>(null);
  const [res, setRes] = useState<ImportRes | null>(null);
  const [busy, setBusy] = useState(false);
  const [histV, setHistV] = useState(0);
  const [showCfg, setShowCfg] = useState(false);

  const sheet = file ? file.sheets[sheetIdx] : null;

  // ── schema + companies on mount ──
  useEffect(() => {
    fetch(apiUrl('/api/import/schema'), { headers: getAuthHeaders() })
      .then((r) => r.json())
      .then((d: SchemaData) => { if (d?.sections) setSchema(d); })
      .catch(() => toast('Could not load the employee field configuration', 'red'));
    fetch(apiUrl('/api/import/companies'), { headers: getAuthHeaders() })
      .then((r) => r.json())
      .then((d) => {
        const list: CompanyOpt[] = d.companies || d.data || d.items || [];
        setCompanies(list);
        if (list.length) setCompanyId((prev) => prev || list[0].id);
      })
      .catch(() => { /* company list optional — schema names still shown */ });
  }, []);

  // effective company: explicit selection → the signed-in admin's own company → first listed
  const effCompanyId = companyId || companies.find((c) => c.name === companyName)?.id || companies[0]?.id || '';

  const reset = (m: 'new' | 'update' = mode) => {
    setStep(0); setFile(null); setMapping([]); setVal(null); setRes(null); setSheetIdx(0); setMode(m);
  };

  const loadSheet = useCallback((f: ParsedFile, idx: number, m: 'new' | 'update') => {
    const sh = f.sheets[idx];
    let preset: Record<string, string> | null = null;
    try {
      const raw = localStorage.getItem(`hrms_map_preset_${m}`);
      if (raw) preset = JSON.parse(raw);
    } catch { preset = null; }
    const fields = (schema?.sections || []).flatMap((s) => s.fields);
    setMapping(autoMap(sh.headers, fields, preset));
    setVal(null);
  }, [schema]);

  const onFile = async (f: File) => {
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) { toast('File is larger than 10 MB', 'red'); return; }
    setBusy(true);
    try {
      const XLSX = await import('xlsx');
      const isCsv = f.name.toLowerCase().endsWith('.csv');
      let headers: string[] = [];
      let rows: string[][] = [];
      let sheets: ParsedSheet[] = [];
      if (isCsv) {
        const text = await f.text();
        const wb = XLSX.read(text, { type: 'string', raw: false });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const aoa: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
        headers = (aoa[0] || []).map((h) => cleanHeader(cellText(h)));
        rows = aoa.slice(1).map((r) => r.map((v) => cellText(v)));
        sheets = [{ sheet: f.name, headers, rows, headerRow: 1 }];
      } else {
        const buf = await f.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        for (const name of wb.SheetNames) {
          const ws = wb.Sheets[name];
          const aoa: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
          // skip the Instructions / Dropdown Values sheets of our own template
          if (/^instructions$|^dropdown values$/i.test(name)) continue;
          const first = aoa.find((r) => (r || []).some((v) => cellText(v) !== '')) || [];
          const h = first.map((v) => cleanHeader(cellText(v)));
          const idx = aoa.findIndex((r) => r === first);
          if (!h.some((x) => x !== '')) continue;
          sheets.push({
            sheet: name,
            headers: h,
            rows: aoa.slice(idx + 1).map((r) => r.map((v) => cellText(v))).filter((r) => r.some((v) => v !== '')),
            headerRow: idx + 1,
          });
        }
      }
      if (!sheets.length) throw new Error('No readable data sheet found in the file');
      const main = sheets[0];
      if (!main.headers.length) throw new Error('No column headers found in the first rows of the file');
      if (!main.rows.length) throw new Error('The file has headers but no employee rows');
      if (main.rows.length > 5000) throw new Error(`File has ${main.rows.length} rows — maximum is 5,000 per import`);
      const nf: ParsedFile = { name: f.name, size: f.size, kind: isCsv ? 'CSV' : 'XLSX', sheets };
      setFile(nf);
      setSheetIdx(0);
      loadSheet(nf, 0, mode);
      setRes(null);
      toast(`${f.name} read — ${main.rows.length} rows, ${main.headers.length} columns`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not read the file', 'red');
    } finally {
      setBusy(false);
    }
  };

  // ── step navigation guards ──
  const canGo = (i: number) =>
    i === 0 ||
    (i === 1 && !!file) ||
    (i === 2 && !!file && mapping.some((m) => m.key && m.key !== '__skip'));

  const goNext = async () => {
    if (step === 0) {
      if (!file) { toast('Upload an Excel or CSV file first', 'red'); return; }
      setStep(1);
    } else if (step === 1) {
      const active = mapping.filter((m) => m.key && m.key !== '__skip');
      if (!active.length) { toast('Map at least one column', 'red'); return; }
      const att = mapping.filter((m) => m.status === 'attention');
      if (att.length) { toast(`Confirm or change ${att.length} column(s) marked "Needs Attention"`, 'red'); return; }
      if (mode === 'update' && !active.some((m) => m.key === 'employeeId')) {
        toast('Map the Employee ID column — it identifies existing employees', 'red');
        return;
      }
      setStep(2);
    } else if (step === 2) {
      if (!val) { toast('Run validation first', 'red'); return; }
      const n = val.results.filter((r) => r.include && (r.status === 'valid' || r.status === 'warning') && (mode === 'new' || r.changes.length)).length;
      if (!n) { toast('No valid records selected for import — fix errors and re-upload', 'red'); return; }
      setStep(3);
    }
  };

  // ── mapped records: rows → field-key objects (sent to validate + import) ──
  const buildRecords = useCallback((): Record<string, string>[] => {
    if (!sheet) return [];
    const active = mapping.filter((m) => m.key && m.key !== '__skip');
    return sheet.rows.map((r, ri) => {
      const rec: Record<string, string> = { __row: String(ri + 1) };
      for (const m of active) rec[m.key] = (r[m.col] ?? '').trim();
      return rec;
    });
  }, [sheet, mapping]);

  // ── validation ──
  const runValidate = async (clearBlanks = false) => {
    if (!sheet) return;
    setVal({ results: [], sum: { total: sheet.rows.length, valid: 0, errors: 0, warnings: 0, duplicates: 0, unchanged: 0 } });
    try {
      const r = await fetch(apiUrl('/api/import/validate'), {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode, companyId: effCompanyId, clearBlanks,
          records: buildRecords(),
          schema: schema?.sections || [],
          masters: schema?.masters || {},
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Validation failed');
      setVal({ results: d.results || [], sum: d.sum });
      const bad = d.sum.errors + d.sum.duplicates;
      toast(bad ? `Validation complete — ${bad} record(s) need correction` : `All ${d.sum.total} records passed validation`, bad ? 'blue' : 'green');
    } catch (e) {
      setVal(null);
      toast(e instanceof Error ? e.message : 'Validation failed', 'red');
    }
  };

  // run validation automatically when entering step 2 (deferred so the
  // spinner state renders first and the setState stays outside the effect)
  useEffect(() => {
    if (step !== 2) return;
    const t = setTimeout(() => { if (!val) runValidate(); }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // ── final import ──
  const runImport = async () => {
    if (!val || !file) return;
    setBusy(true);
    try {
      const selected = val.results
        .filter((r) => r.include && (r.status === 'valid' || r.status === 'warning') && (mode === 'new' || r.changes.length))
        .map((r) => r.row);
      const r = await fetch(apiUrl('/api/import/bulk'), {
        method: 'POST',
        headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode, companyId: effCompanyId, fileName: file.name, selected,
          records: buildRecords(),
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Import failed');
      setRes(d);
      setHistV((v) => v + 1);
      if (d.success === 0) toast('Import failed — no records were saved. See the error report.', 'red');
      else if (d.failed) toast(`${d.success} saved, ${d.failed} rejected — see the report`, 'blue');
      else toast(mode === 'new' ? `${d.success} employees created in batch ${d.batchId}` : `${d.updated} employees updated in batch ${d.batchId}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Import failed', 'red');
    } finally {
      setBusy(false);
    }
  };

  // ── template / sample / existing downloads ──
  const dlTemplate = async () => {
    setBusy(true);
    try {
      const r = await fetch(apiUrl('/api/import/template?module=employees'), { headers: getAuthHeaders() });
      if (!r.ok) throw new Error((await r.json()).error || 'Download failed');
      await downloadBlob(r, 'Employee_Import_Template.xlsx');
      toast(`Template downloaded — ${schema?.counts.fields ?? ''} fields across ${schema?.counts.sections ?? ''} sections (${schema?.counts.mandatory ?? ''} mandatory)`);
    } catch (e) { toast(e instanceof Error ? e.message : 'Download failed', 'red'); } finally { setBusy(false); }
  };
  const dlSample = async () => {
    setBusy(true);
    try {
      const r = await fetch(apiUrl('/api/import/template?module=employees&sample=1'), { headers: getAuthHeaders() });
      if (!r.ok) throw new Error((await r.json()).error || 'Download failed');
      await downloadBlob(r, 'Employee_Import_Sample.xlsx');
      toast('Sample file downloaded — upload it to try the flow');
    } catch (e) { toast(e instanceof Error ? e.message : 'Download failed', 'red'); } finally { setBusy(false); }
  };
  const dlExisting = async () => {
    setBusy(true);
    try {
      const r = await fetch(apiUrl('/api/import/existing'), { headers: getAuthHeaders() });
      if (!r.ok) throw new Error((await r.json()).error || 'Download failed');
      await downloadBlob(r, 'Existing_Employees.xlsx');
      toast(`${r.headers.get('X-Export-Count') || ''} employee records downloaded`);
    } catch (e) { toast(e instanceof Error ? e.message : 'Download failed', 'red'); } finally { setBusy(false); }
  };

  // ── error report (validation or batch) ──
  const dlErrorReport = async (
    rows: { row: number; employeeId?: string; name?: string; field?: string; value?: string; error: string; expected?: string; fix?: string; type?: string; sev?: string }[],
    meta: Record<string, unknown>,
  ) => {
    try {
      const XLSX = await import('xlsx');
      const header = ['Row', 'Employee ID', 'Name', 'Field', 'Value', 'Issue Type', 'Severity', 'Error', 'Expected', 'How to Fix'];
      const body = rows.map((e) => [e.row, e.employeeId || '', e.name || '', e.field || '', e.value || '', e.type || '', e.sev || 'Error', e.error, e.expected || '', e.fix || '']);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ['BULK IMPORT — ERROR REPORT'], [''],
        ...Object.entries(meta).map(([k, v]) => [`${k}:`, String(v)]),
        [''], header, ...body,
      ]), 'Error Report');
      const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      a.download = `Error_Report_${String(meta.batchId || 'VALIDATION')}.xlsx`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
      toast(`Error report downloaded (${rows.length} issues)`);
    } catch { toast('Could not build the error report', 'red'); }
  };

  return (
    <div className="content-in">
      <PageHeader
        icon="upload"
        title="Bulk Import"
        sub="Create or update employees in bulk from Excel / CSV — uses the same fields, rules and workflows as Add Employee"
        actions={
          <>
            <Btn icon="sliders" onClick={() => setShowCfg(true)}>Field Configuration</Btn>
            {mode === 'new' ? (
              <Btn variant="primary" icon="download" disabled={busy} onClick={dlTemplate}>Download Template</Btn>
            ) : (
              <Btn variant="primary" icon="download" disabled={busy} onClick={dlExisting}>Download Existing Employees</Btn>
            )}
          </>
        }
      />

      {/* ── mode cards ── */}
      <div className="bi-modes">
        {([
          ['new', 'userPlus', 'Add New Employees', 'Create employee records and send invitations'],
          ['update', 'edit', 'Update Existing Employees', 'Download live records, edit in Excel, review changes'],
        ] as const).map(([k, ic, t, s]) => (
          <button key={k} type="button" className={`bi-mode ${mode === k ? 'on' : ''}`} onClick={() => { if (mode !== k) reset(k); }}>
            <span className="ic"><Icon name={ic} size={17} /></span>
            <div><b>{t}</b><small>{s}</small></div>
          </button>
        ))}
      </div>

      {/* ── stepper ── */}
      <div className="steps" style={{ marginBottom: 14 }}>
        {STEPS.map((s, i) => {
          const ok = canGo(i);
          return (
            <div
              key={s}
              className={`stp ${i === step ? 'on' : ''} ${i < step ? 'done' : ''} ${!ok && i !== step ? 'locked' : ''}`}
              onClick={() => { if (ok && i <= step) setStep(i); }}
            >
              <span>{i < step ? <Icon name="check" size={12} stroke={3} /> : i + 1}</span>
              {s}
            </div>
          );
        })}
      </div>

      <Card>
        {/* ── STEP 1 · Upload ── */}
        {step === 0 && (
          <UploadStep
            mode={mode}
            schema={schema}
            companies={companies}
            companyId={effCompanyId}
            setCompanyId={setCompanyId}
            file={file}
            sheetIdx={sheetIdx}
            busy={busy}
            onFile={onFile}
            setSheet={(i) => { setSheetIdx(i); if (file) loadSheet(file, i, mode); }}
            clear={() => { setFile(null); setMapping([]); setVal(null); }}
            dlTemplate={dlTemplate}
            dlSample={dlSample}
            dlExisting={dlExisting}
            companyName={companyName}
          />
        )}

        {/* ── STEP 2 · Map ── */}
        {step === 1 && sheet && (
          <MapStep
            mode={mode}
            sheet={sheet}
            schema={schema}
            mapping={mapping}
            setMapping={setMapping}
          />
        )}

        {/* ── STEP 3 · Validate ── */}
        {step === 2 && sheet && (
          <ValidateStep
            mode={mode}
            sheet={sheet}
            val={val}
            file={file}
            onRevalidate={() => runValidate()}
            onToggleInclude={(row) => setVal((v) => v ? {
              ...v,
              results: v.results.map((r) => r.row === row ? { ...r, include: !r.include } : r),
            } : v)}
            onReport={(rows) => dlErrorReport(rows, { File: file.name, Mode: mode === 'new' ? 'New employees' : 'Update existing', Status: 'Validated — not imported' })}
          />
        )}

        {/* ── STEP 4 · Import ── */}
        {step === 3 && val && file && (
          <ImportStep
            mode={mode}
            val={val}
            file={file}
            companyId={effCompanyId}
            companies={companies}
            schema={schema}
            records={buildRecords()}
            res={res}
            busy={busy}
            onRun={runImport}
            onReport={(rows) => dlErrorReport(rows, { Batch: res?.batchId || '—', File: file.name, Mode: mode === 'new' ? 'New employees' : 'Update existing', Status: res?.failed ? 'Completed with errors' : 'Completed' })}
            onNew={() => reset()}
            onDone={() => setHistV((v) => v + 1)}
          />
        )}

        {/* ── footer ── */}
        {!(step === 3 && res) && (
          <div className="ffoot">
            <Btn icon="left" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Btn>
            {step < 3 && (
              <Btn variant="primary" onClick={goNext}>
                {['Continue to Mapping', 'Continue to Validation', 'Review & Import'][step]}
                <Icon name="right" size={14} />
              </Btn>
            )}
          </div>
        )}
      </Card>

      <ImportHistoryCard key={histV} onDownloadReport={(b) => dlErrorReport(b.errors, { Batch: b.id, File: b.file, Mode: b.mode === 'new' ? 'New employees' : 'Update existing', Status: b.status })} />

      {showCfg && (
        <FieldConfigDrawer
          schema={schema}
          onClose={() => setShowCfg(false)}
        />
      )}
    </div>
  );
}

/* ───────────────────────── STEP 1 · Upload ───────────────────────── */

function UploadStep(p: {
  mode: 'new' | 'update';
  schema: SchemaData | null;
  companies: CompanyOpt[];
  companyId: string;
  setCompanyId: (v: string) => void;
  file: ParsedFile | null;
  sheetIdx: number;
  busy: boolean;
  onFile: (f: File) => void;
  setSheet: (i: number) => void;
  clear: () => void;
  dlTemplate: () => void;
  dlSample: () => void;
  dlExisting: () => void;
  companyName?: string | null;
}) {
  const inp = useRef<HTMLInputElement | null>(null);
  const [over, setOver] = useState(false);
  const [dept, setDept] = useState('All departments');
  const [st, setSt] = useState('All statuses');
  const schema = p.schema;
  const sheet = p.file ? p.file.sheets[p.sheetIdx] : null;
  const counts = schema?.counts;

  const handle = (f?: File | null) => {
    if (f) p.onFile(f);
    if (inp.current) inp.current.value = '';
  };

  return (
    <div className="stack" style={{ gap: 16 }}>
      {p.mode === 'new' ? (
        <div className="bi-sync">
          <div>
            <h4><Icon name="file" size={15} />Employee import template</h4>
            <p>
              Generated live from Employee Settings (config v{schema?.version ?? 1}):{' '}
              <b>{counts?.fields ?? '—'} fields</b> in <b>{counts?.sections ?? '—'} sections</b>,{' '}
              <b>{counts?.mandatory ?? '—'} mandatory</b>, {counts?.conditional ?? '—'} conditional.{' '}
              Sheets: Employee Details · Instructions · Dropdown Values.
            </p>
            <div className="bi-chips">
              {(schema?.sections || []).map((s) => (
                <span key={s.title} className="bi-chip">{s.title}<b>{s.fields.length}</b></span>
              ))}
              {!schema && <span className="bi-chip">Loading Employee Settings…</span>}
            </div>
          </div>
          <div className="bi-sync-btns">
            <Btn variant="primary" icon="download" disabled={p.busy} onClick={p.dlTemplate}>Download Template</Btn>
            <Btn small icon="file" disabled={p.busy} onClick={p.dlSample}>Sample test file</Btn>
          </div>
        </div>
      ) : (
        <div className="bi-sync">
          <div>
            <h4><Icon name="users" size={15} />Download existing employee details</h4>
            <p>
              Exports live HRMS records with all {counts?.fields ?? '—'} Add Employee fields. Edit in Excel and upload
              here — employees are matched by Employee ID, changes are shown old → new before anything is saved.
            </p>
            <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <div className="bi-sel" style={{ width: 210 }}>
                <select className="inp" value={dept} onChange={(e) => setDept(e.target.value)}>
                  {['All departments', ...(p.schema?.masters.departments || [])].map((d) => <option key={d}>{d}</option>)}
                </select>
                <Icon name="down" size={13} />
              </div>
              <div className="bi-sel" style={{ width: 170 }}>
                <select className="inp" value={st} onChange={(e) => setSt(e.target.value)}>
                  {['All statuses', 'Pending Joining', 'Probation', 'Confirmed', 'Contract'].map((s) => <option key={s}>{s}</option>)}
                </select>
                <Icon name="down" size={13} />
              </div>
            </div>
          </div>
          <div className="bi-sync-btns">
            <Btn variant="primary" icon="download" disabled={p.busy} onClick={p.dlExisting}>Download Existing Employees</Btn>
          </div>
        </div>
      )}

      <Grid cols={3}>
        <Field label="Legal Entity" req>
          {p.companies.length ? (
            <div className="bi-sel">
              <select className="inp" value={p.companyId} onChange={(e) => p.setCompanyId(e.target.value)}>
                {p.companies.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <Icon name="down" size={14} />
            </div>
          ) : (
            <div className="bi-sel"><select className="inp" disabled><option>{p.companyName || 'No companies yet'}</option></select><Icon name="down" size={14} /></div>
          )}
        </Field>
        <Field label="Import Type">
          <div className="bi-sel"><select className="inp ro" disabled>
            <option>{p.mode === 'new' ? 'New employees (create)' : 'Update existing (match on Employee ID)'}</option>
          </select></div>
        </Field>
        <Field label="Approval Workflow" hint="From Approval Workflows">
          <div className="bi-sel"><select className="inp ro" disabled>
            <option>{p.mode === 'new' ? 'New Employee Activation · 1 level' : 'Direct update'}</option>
          </select></div>
        </Field>
      </Grid>

      <input ref={inp} type="file" accept=".xlsx,.csv" style={{ display: 'none' }} onChange={(e) => handle(e.target.files?.[0])} />

      {!p.file ? (
        <div
          className={`bi-dz ${over ? 'over' : ''}`}
          onClick={() => inp.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); handle(e.dataTransfer.files?.[0]); }}
        >
          <span className="ic">{p.busy ? <span className="bi-spin" /> : <Icon name="upload" size={20} />}</span>
          <b>{p.busy ? 'Reading file…' : 'Drop your .xlsx or .csv file here, or click to browse'}</b>
          <span>Excel (.xlsx) or CSV (UTF-8) · max 5,000 rows · 10 MB · header row is detected automatically</span>
        </div>
      ) : (
        <>
          <div className="bi-file">
            <span className={`fi ${p.file.kind === 'CSV' ? 'csv' : ''}`}>{p.file.kind}</span>
            <div style={{ flex: 1 }}>
              <b>{p.file.name}</b>
              <div className="muted xs">
                {sheet?.rows.length ?? 0} rows · {sheet?.headers.length ?? 0} columns · header on row {sheet?.headerRow ?? 1} · {(p.file.size / 1024).toFixed(1)} KB
              </div>
            </div>
            {p.file.sheets.length > 1 && (
              <div className="bi-sel" style={{ width: 220 }}>
                <select className="inp" value={p.sheetIdx} onChange={(e) => p.setSheet(Number(e.target.value))}>
                  {p.file.sheets.map((s, i) => (
                    <option key={i} value={i}>{s.sheet} ({s.rows.length} rows)</option>
                  ))}
                </select>
                <Icon name="down" size={13} />
              </div>
            )}
            <Badge tone="green">Ready</Badge>
            <Btn small onClick={() => inp.current?.click()}>Replace</Btn>
            <Btn small variant="ghost" icon="trash" onClick={p.clear} />
          </div>
          {p.mode === 'update' && (
            <div className="bi-banner info">
              <Icon name="info" size={14} />
              <span><b>Update mode:</b> employees are matched by the <b>Employee ID</b> column — download the existing-employee file above to start from live data. Unmapped columns keep their current values.</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ───────────────────────── STEP 2 · Map ───────────────────────── */

function MapStep(p: {
  mode: 'new' | 'update';
  sheet: ParsedSheet;
  schema: SchemaData | null;
  mapping: MappingRow[];
  setMapping: (m: MappingRow[]) => void;
}) {
  const [f, setF] = useState('All');
  const [presetName, setPresetName] = useState('');
  const schema = p.schema;
  const all = (schema?.sections || []).flatMap((s) => s.fields);
  const used = new Map(p.mapping.filter((m) => m.key && m.key !== '__skip').map((m) => [m.key, m.col]));

  const setKey = (col: number, key: string) => {
    p.setMapping(p.mapping.map((m) => m.col !== col ? m : {
      ...m,
      key,
      status: key === '__skip' ? 'skipped' : key ? 'matched' : 'unmatched',
      how: key === '__skip' ? 'Skipped by HR' : key ? 'Mapped manually' : 'No HRMS field selected',
    }));
  };
  const confirm = (col: number) => {
    p.setMapping(p.mapping.map((m) => m.col === col ? { ...m, status: 'matched', how: 'Confirmed by HR' } : m));
  };

  const counts: Record<string, number> = {
    All: p.mapping.length,
    Matched: p.mapping.filter((m) => m.status === 'matched').length,
    'Needs Attention': p.mapping.filter((m) => m.status === 'attention').length,
    Unmatched: p.mapping.filter((m) => m.status === 'unmatched').length,
    Skipped: p.mapping.filter((m) => m.status === 'skipped').length,
  };
  const stMap: Record<string, string> = { Matched: 'matched', 'Needs Attention': 'attention', Unmatched: 'unmatched', Skipped: 'skipped' };
  const rows = f === 'All' ? p.mapping : p.mapping.filter((m) => m.status === stMap[f]);

  const usedKeys = new Set(p.mapping.filter((m) => m.key && m.key !== '__skip').map((m) => m.key));
  // Employee ID is exempt — blank cells are auto-generated from the Settings series
  const missing = p.mode === 'new'
    ? all.filter((x) => x.req && !x.cond && !usedKeys.has(x.key) && x.key !== 'employeeId')
    : [];

  const samples = (col: number) =>
    p.sheet.rows.slice(0, 3).map((r) => r[col]).filter((v) => v !== '' && v != null).slice(0, 3);

  const savePreset = () => {
    const n = presetName.trim();
    if (!n) { toast('Enter a preset name', 'red'); return; }
    const o: Record<string, string> = {};
    p.mapping.forEach((m) => { o[m.header] = m.key || '__skip'; });
    localStorage.setItem(`hrms_map_preset_${p.mode}`, JSON.stringify(o));
    try {
      const names = JSON.parse(localStorage.getItem('hrms_map_preset_names') || '[]');
      localStorage.setItem('hrms_map_preset_names', JSON.stringify([...new Set([...names, n])]));
    } catch { /* ignore */ }
    setPresetName('');
    toast(`Mapping saved as preset "${n}"`);
  };
  const applyPreset = () => {
    const raw = localStorage.getItem(`hrms_map_preset_${p.mode}`);
    if (!raw) { toast('No saved preset for this mode yet', 'red'); return; }
    const fields = (schema?.sections || []).flatMap((s) => s.fields);
    p.setMapping(autoMap(p.sheet.headers, fields, JSON.parse(raw)));
    toast('Saved preset applied');
  };
  const autoMatch = () => {
    const fields = (schema?.sections || []).flatMap((s) => s.fields);
    p.setMapping(autoMap(p.sheet.headers, fields));
    toast('Columns re-matched automatically');
  };

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="row jb wrap" style={{ gap: 10 }}>
        <div className="bi-pill-tabs">
          {Object.keys(counts).map((k) => (
            <button key={k} type="button" className={f === k ? 'on' : ''} onClick={() => setF(k)}>{k}<span>{counts[k]}</span></button>
          ))}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input className="inp" style={{ width: 170, height: 32 }} placeholder="Preset name" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
          <Btn small icon="check" onClick={savePreset}>Save mapping</Btn>
          <Btn small onClick={applyPreset}>Apply preset</Btn>
          <Btn small icon="sparkle" onClick={autoMatch}>Auto-match</Btn>
        </div>
      </div>

      {missing.length > 0 && (
        <div className="bi-banner warn">
          <Icon name="alert" size={14} />
          <span>
            <b>{missing.length} mandatory field{missing.length > 1 ? 's are' : ' is'} not mapped:</b>{' '}
            {missing.slice(0, 10).map((x) => x.label).join(', ')}{missing.length > 10 ? ` +${missing.length - 10} more` : ''}.
            {' '}Rows will fail mandatory validation unless the condition does not apply. Map a column or add it to your file.
          </span>
        </div>
      )}
      {p.mode === 'update' && (
        <div className="bi-banner info">
          <Icon name="info" size={14} />
          <span>Only mapped columns are compared. Unmapped or skipped HRMS fields keep their current values.</span>
        </div>
      )}

      <div className="bi-scroll">
        <table className="bi-map">
          <thead>
            <tr>
              <th style={{ width: 40 }}>#</th>
              <th>Excel Column</th>
              <th>Sample Values</th>
              <th style={{ width: 300 }}>HRMS Field</th>
              <th style={{ width: 150 }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const fd = m.key && m.key !== '__skip' ? all.find((x) => x.key === m.key) : null;
              const tone = MAP_TONE[m.status] || ['gray', m.status];
              return (
                <tr key={m.col} className={m.status === 'skipped' ? 'skip' : ''}>
                  <td className="mono muted">{m.col + 1}</td>
                  <td><b className="mono" style={{ fontSize: 12 }}>{m.header}</b></td>
                  <td><div className="samp">{samples(m.col).join(' · ') || <span className="muted">— empty —</span>}</div></td>
                  <td>
                    <div className={`bi-sel ${m.status === 'unmatched' ? 'bad' : m.status === 'attention' ? 'att' : ''}`}>
                      <select className="inp" value={m.key} onChange={(e) => setKey(m.col, e.target.value)}>
                        <option value="">— Select HRMS field —</option>
                        <option value="__skip">— Skip this column —</option>
                        {(schema?.sections || []).map((s) => (
                          <optgroup key={s.title} label={s.title}>
                            {s.fields.map((x: ImportField) => (
                              <option
                                key={x.key}
                                value={x.key}
                                disabled={used.has(x.key) && used.get(x.key) !== m.col}
                              >
                                {x.label}{x.req ? ' *' : ''}{used.has(x.key) && used.get(x.key) !== m.col ? ' (mapped)' : ''}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      <Icon name="down" size={13} />
                    </div>
                    <div className="muted xs mt4">{m.how}{fd ? ` · ${fd.section}` : ''}</div>
                  </td>
                  <td>
                    <div className="stack" style={{ gap: 6, alignItems: 'flex-start' }}>
                      <Badge tone={tone[0]}>{tone[1]}</Badge>
                      {m.status === 'attention' && m.key && <Btn small icon="check" onClick={() => confirm(m.col)}>Confirm</Btn>}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={5}><div className="bi-empty">No columns in this filter.</div></td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ───────────────────────── STEP 3 · Validate ───────────────────────── */

function ValidateStep(p: {
  mode: 'new' | 'update';
  sheet: ParsedSheet;
  val: { results: RowResult[]; sum: ValidateSum } | null;
  file: ParsedFile | null;
  onRevalidate: () => void;
  onToggleInclude: (row: number) => void;
  onReport: (rows: { row: number; employeeId?: string; name?: string; field?: string; value?: string; error: string; expected?: string; fix?: string; type?: string; sev?: string }[]) => void;
}) {
  const [filter, setFilter] = useState('issues');
  const [open, setOpen] = useState<Record<number, boolean>>({});

  if (!p.val) {
    return (
      <div className="done-state">
        <span className="big-ic"><span className="bi-spin" /></span>
        <h2>Validating {p.sheet.rows.length} records…</h2>
        <p className="muted">Mandatory rules, formats, duplicates, department / designation relationships and reporting managers</p>
        <div className="bi-prog" style={{ width: 320 }}><i style={{ width: '60%' }} /></div>
      </div>
    );
  }

  const { results, sum } = p.val;
  const readyN = results.filter((r) => r.include && (r.status === 'valid' || r.status === 'warning') && (p.mode === 'new' || r.changes.length)).length;
  const cards = p.mode === 'new'
    ? [['all', 'Total Records', sum.total, ''], ['valid', 'Valid Records', sum.valid, 't-green'], ['error', 'Records with Errors', sum.errors, 't-red'], ['warning', 'With Warnings', sum.warnings, 't-amber'], ['duplicate', 'Duplicate Records', sum.duplicates, 't-purple'], ['ready', 'Ready to Import', readyN, 't-blue']]
    : [['all', 'Total Records', sum.total, ''], ['changed', 'With Changes', results.filter((r) => r.changes.length).length, 't-blue'], ['error', 'Records with Errors', sum.errors, 't-red'], ['warning', 'With Warnings', sum.warnings, 't-amber'], ['unchanged', 'No Changes', sum.unchanged, ''], ['ready', 'Ready to Update', readyN, 't-green']];

  const okRow = (r: RowResult) => r.status === 'valid' || r.status === 'warning';
  const shown = results.filter((r) =>
    filter === 'all' ? true :
    filter === 'issues' ? r.issues.length > 0 :
    filter === 'ready' ? r.include && okRow(r) && (p.mode === 'new' || r.changes.length) :
    filter === 'changed' ? r.changes.length > 0 :
    filter === 'unchanged' ? okRow(r) && !r.changes.length :
    r.status === filter
  );
  const issueRows = results.flatMap((r) => r.issues.map((i) => ({ row: r.row, employeeId: r.employeeId, name: r.name, ...i })));

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="bi-stats">
        {cards.map(([k, l, n, t]) => (
          <button key={k as string} type="button" className={`bi-stat ${t} ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k as string)}>
            <span>{l as string}</span><b>{n as number}</b>
          </button>
        ))}
      </div>

      <div className="row jb wrap" style={{ gap: 10 }}>
        <div className="bi-pill-tabs">
          {[['issues', 'Rows with issues'], ['all', 'All rows']].map(([k, l]) => (
            <button key={k} type="button" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Btn small icon="sparkle" onClick={p.onRevalidate}>Re-validate</Btn>
          <Btn small icon="download" disabled={!issueRows.length} onClick={() => p.onReport(issueRows)}>Download Validation Report</Btn>
        </div>
      </div>

      <div className="bi-scroll" style={{ maxHeight: 560 }}>
        <table className="bi-rows">
          <thead>
            <tr>
              <th style={{ width: 36 }}></th>
              <th>Row</th><th>Employee ID</th><th>Employee</th><th>Status</th>
              <th>{p.mode === 'update' ? 'Changes / Issues' : 'Issues'}</th>
              <th style={{ width: 30 }}></th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 300).map((r) => {
              const can = okRow(r) && (p.mode === 'new' || r.changes.length);
              const isOpen = open[r.row] ?? (r.issues.length > 0 && r.issues.length <= 4);
              const tone = { valid: ['green', 'Valid'], warning: ['amber', 'Warning'], error: ['red', 'Error'], duplicate: ['purple', 'Duplicate'] }[r.status] as [string, string];
              return (
                <FragmentRow
                  key={r.row}
                  r={r}
                  can={can}
                  isOpen={isOpen}
                  tone={tone}
                  mode={p.mode}
                  toggle={() => p.onToggleInclude(r.row)}
                  toggleOpen={() => setOpen({ ...open, [r.row]: !isOpen })}
                />
              );
            })}
            {!shown.length && <tr><td colSpan={7}><div className="bi-empty">Nothing to show for this filter.</div></td></tr>}
            {shown.length > 300 && <tr><td colSpan={7}><div className="bi-empty">Showing first 300 of {shown.length} rows — download the validation report for the full list.</div></td></tr>}
          </tbody>
        </table>
      </div>
      <div className="bi-banner info">
        <Icon name="info" size={14} />
        <span>Invalid records are never imported silently. Records with errors are excluded and listed in the error report; tick / untick valid rows to control a partial import.</span>
      </div>
    </div>
  );
}

function FragmentRow(p: {
  r: RowResult;
  can: boolean;
  isOpen: boolean;
  tone: [string, string];
  mode: 'new' | 'update';
  toggle: () => void;
  toggleOpen: () => void;
}) {
  const errs = p.r.issues.filter((i) => i.sev !== 'Warning').length;
  const wrns = p.r.issues.filter((i) => i.sev === 'Warning').length;
  return (
    <>
      <tr className="grp">
        <td>
          {p.can ? (
            <span className={`cbx ${p.r.include ? 'on' : ''}`} onClick={p.toggle}>
              {p.r.include && <Icon name="check" size={10} stroke={3} />}
            </span>
          ) : (
            <span className="cbx" style={{ opacity: 0.35 }} title="Cannot import — fix errors" />
          )}
        </td>
        <td className="mono">{p.r.row}</td>
        <td className="mono"><b>{p.r.employeeId || (p.mode === 'new' ? 'Auto' : '—')}</b></td>
        <td>{p.r.name}</td>
        <td><Badge tone={p.tone[0]}>{p.tone[1]}</Badge></td>
        <td>
          {errs > 0 && <span className="err">{errs} error(s) </span>}
          {wrns > 0 && <span className="wrn">{wrns} warning(s) </span>}
          {p.mode === 'update' && p.r.changes.length > 0 && <span style={{ color: 'var(--blue)', fontWeight: 600 }}>{p.r.changes.length} field change(s)</span>}
          {!p.r.issues.length && !p.r.changes.length && <span className="muted">—</span>}
        </td>
        <td>
          {(p.r.issues.length > 0 || p.r.changes.length > 0) && (
            <span style={{ cursor: 'pointer', color: 'var(--mu)' }} onClick={p.toggleOpen}>
              <Icon name={p.isOpen ? 'down' : 'right'} size={14} />
            </span>
          )}
        </td>
      </tr>
      {p.isOpen && (p.r.issues.length > 0 || p.r.changes.length > 0) && (
        <tr className="ex">
          <td />
          <td colSpan={6}>
            <div className="bi-iss">
              {p.r.issues.map((i, k) => (
                <div key={`i${k}`}>
                  <span><b>{i.field || '—'}</b><br /><span className="muted xs">{i.type}</span></span>
                  <span><span className="bi-val">{i.value || '(blank)'}</span></span>
                  <span>
                    <span className={i.sev === 'Warning' ? 'wrn' : 'err'}>{i.error}</span>
                    {i.expected && <><br /><span className="muted xs">Expected: {i.expected}</span></>}
                    {i.fix && <><br /><span className="muted xs">Fix: {i.fix}</span></>}
                  </span>
                </div>
              ))}
              {p.r.changes.map((c, k) => (
                <div key={`c${k}`}>
                  <span><b>{c.label}</b><br /><span className="muted xs">{c.section}</span></span>
                  <span className="bi-old">{c.old || '(blank)'}</span>
                  <span><span className="bi-new">{c.nu || '(cleared)'}</span>{c.sensitive && <Badge tone="amber">Sensitive</Badge>}</span>
                </div>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/* ───────────────────────── STEP 4 · Import ───────────────────────── */

function ImportStep(p: {
  mode: 'new' | 'update';
  val: { results: RowResult[]; sum: ValidateSum };
  file: ParsedFile;
  companyId: string;
  companies: CompanyOpt[];
  schema: SchemaData | null;
  records: Record<string, string>[];
  res: ImportRes | null;
  busy: boolean;
  onRun: () => void;
  onReport: (rows: { row: number; employeeId?: string; name?: string; field?: string; value?: string; error: string; expected?: string; fix?: string; type?: string; sev?: string }[]) => void;
  onNew: () => void;
  onDone: () => void;
}) {
  if (p.res) {
    return <ImportResult res={p.res} onReport={p.onReport} onNew={p.onNew} />;
  }

  const okRow = (r: RowResult) => r.status === 'valid' || r.status === 'warning';
  const sel = p.val.results.filter((r) => r.include && okRow(r) && (p.mode === 'new' || r.changes.length));
  const excluded = p.val.results.filter((r) => !sel.includes(r));
  const entityName = p.companies.find((c) => c.id === p.companyId)?.name || '—';
  const recByRow = new Map(p.records.map((r) => [Number(r.__row || 0), r]));
  const today = new Date();

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="bi-res">
        {(p.mode === 'new'
          ? [['Will be created', sel.length, '#15803d'], ['Excluded (errors / duplicates)', excluded.filter((r) => !okRow(r)).length, 'var(--red)'], ['Unticked by HR', excluded.filter((r) => okRow(r)).length, 'var(--mu)'], ['Legal entity', entityName, 'var(--tx)']]
          : [['Employees to update', sel.length, '#15803d'], ['Field changes', sel.reduce((a, r) => a + r.changes.length, 0), 'var(--blue)'], ['Sensitive (approval)', sel.reduce((a, r) => a + r.changes.filter((c) => c.sensitive).length, 0), 'var(--amber)'], ['Excluded', excluded.length, 'var(--red)']]
        ).map(([l, v, c]) => (
          <div key={l as string} className="stat st-gray">
            <span>{l as string}</span>
            <b style={{ color: c as string, fontSize: typeof v === 'string' ? 14 : 20 }}>{v as string | number}</b>
          </div>
        ))}
      </div>

      {p.mode === 'new' ? (
        <div className="bi-banner info">
          <Icon name="info" size={14} />
          <span>
            Records are created through the same service as <b>Add Employee</b>: Employee ID series, company mapping,
            assigned policies and lifecycle are preserved. Employees joining after today are created as <b>Pending Joining</b>.
            Blank Employee ID cells are auto-generated from the Settings series; probation &amp; confirmation dates follow
            Employee Configuration. Invitations go out with the creation email.
          </span>
        </div>
      ) : (
        <div className="bi-banner info">
          <Icon name="info" size={14} />
          <span>Only changed fields are saved. Each change is recorded in the import batch with old and new values. Bank, PAN, Aadhaar, UAN and CTC changes are flagged as sensitive for the approval flow.</span>
        </div>
      )}

      <div className="bi-scroll" style={{ maxHeight: 300 }}>
        <table className="bi-rows">
          <thead>
            <tr><th>Row</th><th>Employee ID</th><th>Name</th><th>{p.mode === 'new' ? 'Department · Designation' : 'Changed fields'}</th><th>{p.mode === 'new' ? 'Status on creation' : ''}</th></tr>
          </thead>
          <tbody>
            {sel.map((r) => {
              const rec = recByRow.get(r.row) || {};
              const pending = rec.doj ? (() => {
                const [d, m, y] = rec.doj.split(/[-/]/).map(Number);
                const dt = y && d && m ? new Date(y, m - 1, d) : null;
                return dt ? dt.getTime() > today.getTime() : false;
              })() : false;
              return (
                <tr key={r.row}>
                  <td className="mono">{r.row}</td>
                  <td className="mono"><b>{r.employeeId || 'Auto'}</b></td>
                  <td>{r.name}</td>
                  <td>
                    {p.mode === 'new'
                      ? `${rec.department || '—'} · ${rec.designation || '—'}`
                      : r.changes.map((c) => c.label).join(', ')}
                  </td>
                  <td>
                    {p.mode === 'new' && <Badge tone={pending ? 'amber' : 'green'}>{pending ? 'Pending Joining' : (rec.employmentStatus || 'Active')}</Badge>}
                  </td>
                </tr>
              );
            })}
            {!sel.length && <tr><td colSpan={5}><div className="bi-empty">No rows selected.</div></td></tr>}
          </tbody>
        </table>
      </div>

      <div className="row jb">
        <span className="muted xs">{excluded.length} record(s) will be listed in the error report.</span>
        <Btn variant="primary" icon={p.mode === 'new' ? 'userPlus' : 'check'} disabled={p.busy || !sel.length} onClick={p.onRun}>
          {p.busy ? 'Importing…' : p.mode === 'new' ? `Import ${sel.length} Employee${sel.length > 1 ? 's' : ''}` : `Update ${sel.length} Employee${sel.length > 1 ? 's' : ''}`}
        </Btn>
      </div>
      {p.busy && (
        <div className="bi-prog" style={{ width: 360 }}><i style={{ width: '100%', opacity: 0.5 }} /></div>
      )}
    </div>
  );
}

function ImportResult(p: { res: ImportRes; onReport: (rows: ImportRes['errors']) => void; onNew: () => void }) {
  const b = p.res;
  const ok = b.mode === 'new' ? b.success : b.updated;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="row" style={{ gap: 14 }}>
        <span className="big-ic" style={ok ? undefined : { background: '#fef2f2', color: 'var(--red)' }}>
          <Icon name={ok ? 'check' : 'x'} size={28} stroke={2.5} />
        </span>
        <div style={{ flex: 1 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {ok ? (b.mode === 'new' ? `${ok} employee${ok > 1 ? 's' : ''} created` : `${ok} employee${ok > 1 ? 's' : ''} updated`) : 'Import failed — nothing was saved'}
          </h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Batch <span className="mono">{b.batchId}</span> · {b.failed} failed · created via the Add Employee service
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Btn icon="download" disabled={!b.errors.length} onClick={() => p.onReport(b.errors)}>Error Report</Btn>
          <Btn variant="primary" icon="plus" onClick={p.onNew}>New Import</Btn>
        </div>
      </div>

      <div className="bi-res">
        {([
          ['Total records', b.total, ''],
          [b.mode === 'new' ? 'Created' : 'Updated', ok, '#15803d'],
          ['Failed', b.failed, 'var(--red)'],
          ['Invitations sent', b.invitations.filter((x) => x.status === 'Sent').length, 'var(--tx)'],
        ] as const).map(([l, v, c]) => (
          <div key={l} className="stat st-gray"><span>{l}</span><b style={{ color: c }}>{v}</b></div>
        ))}
      </div>

      {b.errors.length > 0 && (
        <div className="bi-banner err">
          <Icon name="alert" size={14} />
          <span><b>{b.errors.length} record(s) rejected:</b> {b.errors.slice(0, 5).map((f) => `Row ${f.row} (${f.employeeId || '—'}) — ${f.error}`).join('; ')}{b.errors.length > 5 ? ` +${b.errors.length - 5} more` : ''}</span>
        </div>
      )}

      {b.mode === 'new' && b.invitations.length > 0 && (
        <Card title="Invitations" sub="Welcome emails with login credentials — sent automatically with creation" pad={false}>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Employee</th><th>Employee ID</th><th>Email</th><th>Status</th><th>Failure Reason</th></tr></thead>
            <tbody>
              {b.invitations.map((x) => (
                <tr key={x.id}>
                  <td><b>{x.name}</b></td>
                  <td className="mono">{x.id}</td>
                  <td>{x.email}</td>
                  <td><Badge tone={INV_TONE[x.status] || 'gray'}>{x.status}</Badge></td>
                  <td style={{ color: '#b91c1c', fontSize: 11.5 }}>{x.reason || ''}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </Card>
      )}

      {b.mode === 'update' && b.changes.length > 0 && (
        <Card title="Changes saved" sub="Written with old and new values — source “Bulk Import”" pad={false}>
          <div className="bi-scroll" style={{ maxHeight: 320, border: 0, borderRadius: 0 }}>
            <table className="bi-rows">
              <thead><tr><th>Employee</th><th>Field</th><th>Old value</th><th>New value</th><th>State</th></tr></thead>
              <tbody>
                {b.changes.map((c, i) => (
                  <tr key={i}>
                    <td><b>{c.name}</b><div className="muted xs mono">{c.emp}</div></td>
                    <td>{c.field}</td>
                    <td className="bi-old">{c.old || '—'}</td>
                    <td className="bi-new">{c.nu || '(cleared)'}</td>
                    <td><Badge tone="green">Applied</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

/* ───────────────────────── Import History ───────────────────────── */

function ImportHistoryCard(p: { onDownloadReport: (b: BatchRecord) => void }) {
  const [list, setList] = useState<BatchRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [view, setView] = useState<BatchRecord | null>(null);

  useEffect(() => {
    fetch(apiUrl('/api/import/batch?limit=50'), { headers: getAuthHeaders() })
      .then((r) => r.json())
      .then((d) => {
        const l = d.imports || d.history || d.data || [];
        setList(Array.isArray(l) ? l : []);
        setLoading(false);
      })
      .catch(() => { setList([]); setLoading(false); });
  }, []);

  const filtered = list.filter((b) => !q || `${b.id} ${b.file} ${b.by}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <Card
      title="Import History"
      sub="Every bulk create / update batch with its outcome and reports"
      pad={false}
      style={{ marginTop: 16 }}
      actions={<SearchBox placeholder="Batch, file or user…" value={q} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQ(e.target.value)} w={240} />}
    >
      {loading ? (
        <div style={{ padding: 40, textAlign: 'center' }} className="muted sm">
          <span className="bi-spin" style={{ marginRight: 8 }} />Loading import history…
        </div>
      ) : filtered.length === 0 ? (
        <div style={{ padding: 40, textAlign: 'center' }} className="muted">
          <Icon name="upload" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
          <div>No import history yet.</div>
          <div className="muted xs">Your past bulk imports will be listed here.</div>
        </div>
      ) : (
        <div className="tbl-wrap"><table className="tbl">
          <thead>
            <tr>
              {['Batch ID', 'File', 'Type', 'Uploaded By', 'Date & Time', 'Total', 'Success', 'Failed', 'Updated', 'Invites', 'Status', ''].map((h) => (
                <th key={h} style={{ textAlign: ['Total', 'Success', 'Failed', 'Updated', 'Invites'].includes(h) ? 'right' : 'left' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((b) => (
              <tr key={b.id} className="click" onClick={() => setView(b)}>
                <td className="mono">{b.id}</td>
                <td><b>{b.file}</b></td>
                <td>{b.mode === 'update' ? <Badge tone="blue">Update</Badge> : <Badge tone="green">New</Badge>}</td>
                <td>{b.by || '—'}</td>
                <td className="muted">{fmtDT(b.at)}</td>
                <td style={{ textAlign: 'right' }}>{b.total}</td>
                <td style={{ textAlign: 'right', color: '#15803d', fontWeight: 600 }}>{b.success}</td>
                <td style={{ textAlign: 'right', color: b.failed ? 'var(--red)' : undefined, fontWeight: b.failed ? 600 : 400 }}>{b.failed}</td>
                <td style={{ textAlign: 'right' }}>{b.updated || 0}</td>
                <td style={{ textAlign: 'right' }}>{b.invites || 0}</td>
                <td><Badge tone={STATUS_TONE[b.status] || 'gray'}>{b.status}</Badge></td>
                <td onClick={(e) => e.stopPropagation()}>
                  <div className="bi-hist-act">
                    <Btn small icon="eye" onClick={() => setView(b)}>View</Btn>
                    <Btn small icon="download" onClick={() => p.onDownloadReport(b)}>Report</Btn>
                  </div>
                </td>
              </tr>
            ))}
            {!filtered.length && <tr><td colSpan={12}><div className="bi-empty">No imports match your search.</div></td></tr>}
          </tbody>
        </table></div>
      )}

      <Modal open={!!view} onClose={() => setView(null)} w={720} title={view ? `${view.id} · ${view.file}` : ''} sub={view ? `${view.mode === 'update' ? 'Update existing employees' : 'New employees'} · ${view.by} · ${fmtDT(view.at)}` : ''}>
        {view && <BatchDetail b={view} onDownload={() => p.onDownloadReport(view)} />}
      </Modal>
    </Card>
  );
}

function BatchDetail({ b, onDownload }: { b: BatchRecord; onDownload: () => void }) {
  const [tab, setTab] = useState<'Errors' | 'Changes' | 'Invitations'>('Errors');
  const tabs = [['Errors', b.errors.length], ['Changes', b.changes.length], ['Invitations', b.invitations.length]] as const;
  return (
    <>
      <div className="bi-kv">
        {[['Total', b.total], ['Successful', b.success], ['Updated', b.updated || 0], ['Failed', b.failed],
          ['Skipped', b.skipped || 0], ['Warnings', b.warnings || 0], ['Duplicates', b.duplicates || 0], ['Invitations sent', b.invites || 0]].map(([k, v]) => (
          <div key={k as string}><span>{k as string}</span><b>{v as number}</b></div>
        ))}
      </div>
      <div className="tabs mt16">
        {tabs.map(([k, n]) => (
          <button key={k} type="button" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{k}<span>{n}</span></button>
        ))}
      </div>
      {tab === 'Errors' && (b.errors.length ? (
        <div className="bi-scroll mt16" style={{ maxHeight: 340 }}>
          <table className="bi-rows">
            <thead><tr><th>Row</th><th>Employee</th><th>Field</th><th>Value</th><th>Error</th></tr></thead>
            <tbody>
              {b.errors.map((e, i) => (
                <tr key={i}>
                  <td className="mono">{e.row}</td>
                  <td><b>{e.employeeId || '—'}</b><div className="muted xs">{e.name}</div></td>
                  <td>{e.field || '—'}</td>
                  <td><span className="bi-val">{e.value || '—'}</span></td>
                  <td><span className="err">{e.error}</span>{e.fix && <div className="muted xs">{e.fix}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="bi-empty">No errors in this batch.</div>)}
      {tab === 'Changes' && (b.changes.length ? (
        <div className="bi-scroll mt16" style={{ maxHeight: 340 }}>
          <table className="bi-rows">
            <thead><tr><th>Employee</th><th>Field</th><th>Old</th><th>New</th><th>State</th></tr></thead>
            <tbody>
              {b.changes.map((c, i) => (
                <tr key={i}>
                  <td><b>{c.emp}</b><div className="muted xs">{c.name}</div></td>
                  <td>{c.field}</td>
                  <td className="bi-old">{c.old || '—'}</td>
                  <td className="bi-new">{c.nu || '(cleared)'}</td>
                  <td>{c.state === 'Pending Approval' ? <Badge tone="amber">Pending Approval</Badge> : <Badge tone="green">Applied</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="bi-empty">No field changes recorded for this batch.</div>)}
      {tab === 'Invitations' && (b.invitations.length ? (
        <div className="bi-scroll mt16" style={{ maxHeight: 340 }}>
          <table className="bi-rows">
            <thead><tr><th>Employee</th><th>Email</th><th>Status</th><th>Sent</th></tr></thead>
            <tbody>
              {b.invitations.map((x, i) => (
                <tr key={i}>
                  <td><b>{x.name}</b><div className="muted xs mono">{x.id}</div></td>
                  <td>{x.email}</td>
                  <td><Badge tone={INV_TONE[x.status] || 'gray'}>{x.status}</Badge>{x.reason && <div className="muted xs" style={{ color: '#b91c1c' }}>{x.reason}</div>}</td>
                  <td className="muted xs">{x.sentAt ? fmtDT(x.sentAt) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="bi-empty">No invitations for this batch.</div>)}
      <div className="ffoot" style={{ marginTop: 16 }}>
        <Badge tone={STATUS_TONE[b.status] || 'gray'}>{b.status}</Badge>
        <Btn variant="primary" icon="download" onClick={onDownload}>Download Error Report</Btn>
      </div>
    </>
  );
}

/* ───────────────────────── Field Configuration drawer ───────────────────────── */

function FieldConfigDrawer({ schema, onClose }: { schema: SchemaData | null; onClose: () => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const sections = schema?.sections || [];
  return (
    <div className="bi-ov" onClick={onClose}>
      <div className="bi-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="bi-drawer-h">
          <div>
            <h3>Employee Field Configuration</h3>
            <p>Shared by Add Employee and Bulk Import · Employee Settings › Fields</p>
          </div>
          <Btn small variant="ghost" icon="x" onClick={onClose} />
        </div>
        <div className="bi-drawer-b">
          {schema ? (
            <>
              <div className="bi-banner ok" style={{ marginBottom: 12 }}>
                <Icon name="check" size={14} />
                <span><b>{schema.counts.fields} fields</b> in <b>{schema.counts.sections} sections</b> · {schema.counts.mandatory} mandatory · {schema.counts.conditional} conditional — generated live from Employee Settings. Mandatory / visibility changes are managed on the <b>Employees → Configuration</b> page.</span>
              </div>
              {sections.map((s) => (
                <div key={s.title} className="bi-fc-sec">
                  <div className="bi-fc-sec-h" onClick={() => setOpen({ ...open, [s.title]: !open[s.title] })}>
                    <span>{s.title}<span className="muted" style={{ fontWeight: 400, marginLeft: 6 }}>({s.fields.length})</span></span>
                    <Icon name={open[s.title] ? 'down' : 'right'} size={14} />
                  </div>
                  {open[s.title] && s.fields.map((f) => (
                    <div key={f.key} className="bi-fc-row">
                      <span>
                        {f.label}
                        {f.req && <Badge tone="green">{f.cond ? 'Conditional' : 'Mandatory'}</Badge>}
                        {f.desc && <div className="muted xs">{f.desc}</div>}
                      </span>
                      <span className="muted xs">{f.type}{f.src ? ` · ${f.src}` : ''}</span>
                      <span className="mono muted xs">{f.key}</span>
                    </div>
                  ))}
                </div>
              ))}
            </>
          ) : (
            <div className="bi-empty">Loading field configuration…</div>
          )}
        </div>
        <div className="bi-drawer-f">
          <span className="muted xs">Managed in Employees → Configuration (Settings)</span>
          <Btn onClick={onClose}>Close</Btn>
        </div>
      </div>
    </div>
  );
}
