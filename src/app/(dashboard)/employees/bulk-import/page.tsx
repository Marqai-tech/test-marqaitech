'use client';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import * as xlsx from 'xlsx';
import {
  Icon, Badge, Btn, PageHeader, Card, Field, Select, Grid, Check, Radio, Table,
  Stat, Status, Dropzone, toast,
  useCompanyInfo, getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';

const STEPS = ['Upload File', 'Map Fields', 'Validate', 'Import'];
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_ROWS = 5000;
const MAX_BYTES = 10 * 1024 * 1024;

// ─── Types (mirror the /api/import/* route contracts) ────────────────────────

type FieldOwner = 'hr' | 'employee';

interface SchemaField {
  key: string;
  label: string;
  type: string;
  req: boolean;
  owner?: FieldOwner;
  section?: string;
  src?: string | null;
  cond?: { f: string; in?: string[]; filled?: boolean };
  aliases?: string[];
  example?: string;
  desc?: string;
}

interface SchemaSection { title: string; fields: SchemaField[]; }

interface SchemaCounts { fields: number; sections: number; mandatory: number; conditional: number; }

/** BUG_399 — Employee Settings flags the import acts on (Bulk Operations + Employee Code) */
interface SchemaSettings {
  autoCodes: boolean;
  autoInvite: boolean;
  validateFirst: boolean;
  importEnabled: boolean;
  importMaxRows: number;
  updateEnabled: boolean;
  updateMaxRows: number;
  manualIds: boolean;
}

interface ImportSchema {
  version: number;
  sections: SchemaSection[];
  counts: SchemaCounts;
  hrCounts?: SchemaCounts;
  masters?: Record<string, string[]>;
  settings?: SchemaSettings;
}

interface Issue {
  field?: string;
  type?: string;
  sev?: string;
  value?: string;
  error: string;
  expected?: string;
  fix?: string;
}

/** Row-level error entry returned by /api/import/bulk (mirrors JsonIssue). */
interface BulkIssue {
  row?: number;
  employeeId?: string;
  name?: string;
  field?: string;
  value?: string;
  error: string;
  expected?: string;
  fix?: string;
  type?: string;
  sev?: string;
}

interface RowResult {
  row: number;
  employeeId: string;
  /** BUG_396 — code the Employee ID series WILL assign when the cell is blank / "Auto" (non-consuming preview) */
  employeeIdPreview?: string;
  name: string;
  status: string;
  issues: Issue[];
  include?: boolean;
  /** update mode (BUG_507/509) — the changes this row will apply, old → new */
  changes?: { key: string; label: string; section: string; old: string; nu: string; sensitive: boolean }[];
}

interface ValidateSum { total: number; valid: number; errors: number; warnings: number; duplicates: number; unchanged?: number; }

interface ValidateResponse { mode: string; results: RowResult[]; sum: ValidateSum; existingCount?: number; error?: string; }

interface CredentialRow { row: number; employeeId: string; name: string; email: string; role?: string; emailSent: boolean; emailError?: string; }

interface InvitationRow { id?: string; name: string; email: string; status: string; reason?: string; }

/** BUG_396/510 — one entry per processed row with the concrete Employee ID and what happened */
interface ImportedRow { row: number; employeeId: string; name: string; action: 'created' | 'updated' | 'unchanged'; }

interface BulkResponse {
  batchId: string;
  mode: string;
  success: number;
  created: number;
  updated: number;
  /** BUG_507 — update rows that matched but had no change (exported file re-uploaded unchanged) */
  unchanged?: number;
  failed: number;
  total: number;
  credentials: CredentialRow[];
  invitations: InvitationRow[];
  /** Per-row backend errors — one per failed row, matching the validation report */
  errors?: BulkIssue[];
  imported?: ImportedRow[];
  companyName?: string | null;
  /** BUG_399/402 — whether invitations were allowed to go out (Import-step choice, else Employee Settings → Bulk Operations → Auto invite) */
  autoInvite?: boolean;
  inviteSource?: 'request' | 'settings';
  /** Invitations a provider really delivered (never counted on a sandbox / failed send) */
  invitesSent?: number;
  error?: string;
}

interface BatchRow {
  id: string;
  file: string;
  mode: string;
  by: string;
  at: string;
  total: number;
  success: number;
  failed: number;
  created?: number;
  updated?: number;
  invites: number;
  status: string;
  errors: Issue[];
}

interface ParsedFile { name: string; headers: string[]; rawRows: Record<string, string>[]; rowCount: number; }

interface ColMapping { col: number; header: string; key: string; status: 'matched' | 'attention' | 'unmatched' | 'skipped'; how: string; }

interface TblCol<T> { k: string; h: string; w?: number; align?: string; r?: (row: T) => React.ReactNode; }

// ─── Header → field auto-mapping helpers ────────────────────────────────────

const cleanHeader = (h: string) => String(h || '').replace(/\*+/g, ' ').trim();
const normFlat = (s: unknown) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (s: unknown) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);

function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const A = new Set(a);
  const B = new Set(b);
  let inter = 0;
  A.forEach((x) => { if (B.has(x)) inter += 1; });
  return inter / (A.size + B.size - inter);
}

/** Exact label → alias → fuzzy token overlap (≥ 0.6) — mirrors the wizard rules. `how` is the match TYPE shown under each mapping row (BUG_394) — always a string, never "undefined". */
function autoMatchColumn(header: string, fields: SchemaField[], taken: Set<string>): { key: string; status: ColMapping['status']; how: string } {
  const label = cleanHeader(header);
  const hn = normFlat(label);
  if (!hn) return { key: '', status: 'unmatched', how: 'No matching HRMS field found' };
  for (const f of fields) {
    if (!taken.has(f.key) && (normFlat(f.label) === hn || normFlat(f.key) === hn)) {
      return { key: f.key, status: 'matched', how: `Exact match — column name is the HRMS field "${f.label}"` };
    }
  }
  for (const f of fields) {
    if (!taken.has(f.key) && (f.aliases || []).some((a) => normFlat(a) === hn)) {
      return { key: f.key, status: 'matched', how: `Alias match — known alternative name of "${f.label}"` };
    }
  }
  let best: SchemaField | null = null;
  let bestTaken: SchemaField | null = null;
  let score = 0;
  let scoreTaken = 0;
  for (const f of fields) {
    const s = Math.max(jaccard(words(label), words(f.label)), ...(f.aliases || []).map((a) => jaccard(words(label), words(a))));
    if (s > score && !taken.has(f.key)) { score = s; best = f; }
    if (s > scoreTaken) { scoreTaken = s; bestTaken = f; }
  }
  if (best && score >= 0.6) {
    return { key: best.key, status: 'attention', how: `Closest match (${Math.round(score * 100)}%) — please confirm` };
  }
  if (bestTaken && scoreTaken >= 0.6 && bestTaken.label) {
    return { key: '', status: 'unmatched', how: `Also looks like "${bestTaken.label}" — already mapped to another column` };
  }
  return { key: '', status: 'unmatched', how: 'No matching HRMS field found' };
}

function autoMatchAll(headers: string[], fields: SchemaField[]): ColMapping[] {
  const taken = new Set<string>();
  const out: ColMapping[] = [];
  headers.forEach((raw, col) => {
    const header = cleanHeader(raw) || `Column ${col + 1}`;
    const m = autoMatchColumn(header, fields, taken);
    if (m.key) taken.add(m.key);
    out.push({ col, header, key: m.key, status: m.status, how: m.how });
  });
  return out;
}

// ─── Download helpers ────────────────────────────────────────────────────────

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 0);
}

function fmtWhen(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const day = String(d.getDate()).padStart(2, '0');
  const mon = d.toLocaleString('en-GB', { month: 'short' });
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${day} ${mon} ${d.getFullYear()}, ${hh}:${mm}`;
}

function batchStatusBadge(s: string) {
  const v = s || 'Completed';
  if (/error/i.test(v)) return <Badge tone="amber">{v}</Badge>;
  if (/fail/i.test(v)) return <Badge tone="red">{v}</Badge>;
  return <Status s={v} />;
}

function trunc(v: string, n: number): string {
  const s = String(v || '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s || '—';
}

// ─── Grouped select for the Map Fields step (HR-owned fields only) ──────────

function GroupedSelect({ groups, value, onChange }: {
  groups: { title: string; fields: SchemaField[] }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="sel">
      <select className="inp" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Map to HRMS field">
        <option value="">-- Skip column --</option>
        {groups.map((g) => (
          <optgroup key={g.title} label={g.title}>
            {g.fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </optgroup>
        ))}
      </select>
      <Icon name="down" size={14} />
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function BulkImportPage() {
  const router = useRouter();
  const { companyName } = useCompanyInfo();

  const [step, setStep] = useState(0);
  const [importMode, setImportMode] = useState('Add New Employees');
  const mode: 'new' | 'update' = importMode === 'Update Existing Employees' ? 'update' : 'new';

  // BUG_512 — no Legal Entity selector: the server imports every row into the
  // default company (the importing admin's own company, else the tenant's
  // first). The company name is display-only.
  const targetCompany = companyName || 'your company';

  // schema (cached once)
  const [schema, setSchema] = useState<ImportSchema | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  // file
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [parsing, setParsing] = useState(false);
  const fileRef = useRef<ParsedFile | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // mapping
  const [mappings, setMappings] = useState<ColMapping[]>([]);
  // BUG_393 — file columns that match no HR import field are auto-skipped and
  // listed apart (collapsed) so the Map Fields table lists HR fields only
  const [showSkipped, setShowSkipped] = useState(false);

  // validate
  const [validating, setValidating] = useState(false);
  const [validateResult, setValidateResult] = useState<ValidateResponse | null>(null);
  const [validOnly, setValidOnly] = useState(true);

  // import
  const [importing, setImporting] = useState(false);
  const [bulkResult, setBulkResult] = useState<BulkResponse | null>(null);
  // BUG_402 — the HR's explicit Import-step choice (Add Employee's "Send now"
  // default): create the records AND send the invitations, or records only.
  const [sendInvitations, setSendInvitations] = useState(true);

  // history
  const [history, setHistory] = useState<BatchRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);

  // header downloads / refresh
  const [dl, setDl] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const hrFlat = useMemo<SchemaField[]>(
    () => (schema?.sections || []).flatMap((s) => s.fields.filter((f) => f.owner === 'hr').map((f) => ({ ...f, section: s.title }))),
    [schema],
  );

  const hrGroups = useMemo<{ title: string; fields: SchemaField[] }[]>(
    () => (schema?.sections || [])
      .map((s) => ({ title: s.title, fields: s.fields.filter((f) => f.owner === 'hr') }))
      .filter((g) => g.fields.length > 0),
    [schema],
  );

  const records = useMemo<Record<string, string>[]>(() => {
    if (!file) return [];
    const keyByCol = new Map<number, string>();
    const used = new Set<string>();
    for (const m of mappings) {
      if (m.key && !used.has(m.key)) { used.add(m.key); keyByCol.set(m.col, m.key); }
    }
    return file.rawRows.map((r, i) => {
      const rec: Record<string, string> = { __row: String(i + 1) };
      keyByCol.forEach((key, col) => { rec[key] = String(r[file.headers[col]] ?? '').trim(); });
      return rec;
    });
  }, [file, mappings]);

  const mappedCount = mappings.filter((m) => m.key).length;

  const unmappedReq = useMemo(() => {
    const mappedKeys = new Set(mappings.map((m) => m.key).filter(Boolean));
    // BUG_395/507 — Employee ID is optional in Add New (blank / Auto = series)
    // but the REQUIRED match key in Update Existing Employees
    const reqFields = hrFlat.filter((f) => (f.req && !f.cond && !mappedKeys.has(f.key))
      || (f.key === 'employeeId' && mode === 'update' && !mappedKeys.has('employeeId')));
    return reqFields;
  }, [hrFlat, mappings, mode]);

  const errorRowCount = useMemo(
    () => (validateResult ? validateResult.results.filter((r) => (r.issues || []).some((i) => i.sev === 'Error')).length : 0),
    [validateResult],
  );
  // BUG_399 — Employee Settings → Bulk Operations → "Validate all rows before
  // committing" ON: no partial import — every row must pass before anything is saved
  const partialAllowed = schema?.settings?.validateFirst !== true;
  // rows that will really be sent (valid-rows-only → rows without errors)
  const importableCount = validateResult
    ? (partialAllowed && validOnly ? validateResult.results.length - errorRowCount : validateResult.results.length)
    : 0;

  // ── Data loaders ──
  // setState happens inside promise callbacks (never synchronously in the
  // effect body) so mount-time loading cannot trigger cascading renders
  // (react-hooks/set-state-in-effect). Event handlers set the spinner flags.

  const loadHistory = () => fetch(apiUrl('/api/import/batch?limit=20'), { headers: getAuthHeaders() })
    .then((r) => r.json())
    .then((d) => {
      setHistory(Array.isArray(d.imports) ? d.imports : []);
      setHistoryLoading(false);
    })
    .catch(() => {
      setHistory([]);
      setHistoryLoading(false);
    });

  const loadSchema = () => fetch(apiUrl('/api/import/schema'), { headers: getAuthHeaders() })
    .then((r) => r.json())
    .then((d) => {
      if (!Array.isArray(d.sections)) throw new Error(d.error || 'Could not load the field schema');
      const loaded = d as ImportSchema;
      setSchema(loaded);
      // If the file was parsed before the schema arrived, auto-match now.
      const hrFieldsOf = loaded.sections.flatMap((s) => s.fields.filter((f) => f.owner === 'hr').map((f) => ({ ...f, section: s.title })));
      setMappings((prev) => {
        if (prev.length || !fileRef.current) return prev;
        return autoMatchAll(fileRef.current.headers, hrFieldsOf);
      });
      setSchemaLoading(false);
    })
    .catch((e: unknown) => {
      setSchemaLoading(false);
      toast(e instanceof Error ? e.message : 'Could not load the field schema', 'red');
    });

  useEffect(() => {
    loadHistory();
    loadSchema();
  }, []);

  // ── Header actions ──

  const downloadImport = async (path: string, fallback: string, kind: string) => {
    setDl(kind);
    try {
      const res = await fetch(apiUrl(path), { headers: getAuthHeaders() });
      if (!res.ok) { toast('Download failed — please retry', 'red'); return; }
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const m = cd.match(/filename="?([^"]+)"?/);
      saveBlob(blob, m ? m[1] : fallback);
      toast('Download started');
    } catch {
      toast('Download failed — please retry', 'red');
    } finally {
      setDl('');
    }
  };

  const refreshAll = () => {
    setRefreshing(true);
    setHistoryLoading(true);
    setSchemaLoading(true);
    setSchema(null);
    Promise.all([loadHistory(), loadSchema()]).then(() => {
      setRefreshing(false);
      toast('Refreshed');
    });
  };

  // ── File parsing (step 1) ──

  const handleFile = async (f: File) => {
    if (f.size > MAX_BYTES) { toast('File exceeds the 10 MB limit', 'red'); return; }
    setParsing(true);
    try {
      const buf = await f.arrayBuffer();
      const wb = xlsx.read(new Uint8Array(buf), { type: 'array' });
      const sheetName = wb.SheetNames[0];
      const ws = sheetName ? wb.Sheets[sheetName] : null;
      if (!ws) throw new Error('The file has no readable sheet');
      const aoa = xlsx.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' });
      const clean = aoa.filter((row) => (row || []).some((c) => String(c ?? '').trim() !== ''));
      if (clean.length < 2) throw new Error('The file has no data rows below the header');
      const headers = (clean[0] as unknown[]).map((h, i) => cleanHeader(String(h ?? '')) || `Column ${i + 1}`);
      const rawRows = clean.slice(1).map((row) => {
        const o: Record<string, string> = {};
        headers.forEach((h, i) => { o[h] = String((row as unknown[])[i] ?? '').trim(); });
        return o;
      });
      if (rawRows.length > MAX_ROWS) {
        toast(`File has ${rawRows.length} rows — maximum is ${MAX_ROWS.toLocaleString('en-IN')} per import`, 'red');
        return;
      }
      const parsed: ParsedFile = { name: f.name, headers, rawRows, rowCount: rawRows.length };
      fileRef.current = parsed;
      setFile(parsed);
      setMappings(schema ? autoMatchAll(headers, hrFlat) : []);
      setValidateResult(null);
      setBulkResult(null);
      toast(`Loaded ${f.name} — ${rawRows.length} rows, ${headers.length} columns`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not parse the file', 'red');
    } finally {
      setParsing(false);
    }
  };

  const removeFile = () => {
    fileRef.current = null;
    setFile(null);
    setMappings([]);
    setValidateResult(null);
    setBulkResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // ── Mapping (step 2) ──

  const setMapping = (col: number, key: string) => {
    setMappings((prev) => prev.map((m) => (m.col === col
      ? {
        ...m,
        key,
        status: key ? 'matched' : 'skipped',
        how: key ? 'Mapped manually' : 'Column skipped',
      }
      : m)));
    setValidateResult(null);
    setBulkResult(null);
  };

  const sampleFor = (header: string): string => {
    if (!file) return '—';
    const hit = file.rawRows.find((r) => String(r[header] ?? '').trim() !== '');
    return hit ? (String(hit[header] ?? '').trim() || '—') : '—';
  };

  const mappingBadge = (m: ColMapping) => {
    if (m.status === 'matched') return <Badge tone="green">Matched</Badge>;
    if (m.status === 'attention') return <Badge tone="amber">Check</Badge>;
    if (m.status === 'skipped') return <Badge>Skipped</Badge>;
    return <Badge>Unmapped</Badge>;
  };

  // ── Validate (step 3) ──

  const runValidate = async (): Promise<boolean> => {
    if (!records.length || !schema) return false;
    setValidating(true);
    try {
      const res = await fetch(apiUrl('/api/import/validate'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ mode, records, schema: schema.sections, masters: schema.masters || {} }),
      });
      const d = await res.json();
      if (!res.ok) { toast(d.error || 'Validation failed', 'red'); return false; }
      setValidateResult(d as ValidateResponse);
      return true;
    } catch {
      toast('Validation failed — please retry', 'red');
      return false;
    } finally {
      setValidating(false);
    }
  };

  // BUG_398/511 — the validation report lists every row with an issue (row
  // number, Employee ID / preview code, field, value, severity, reason and
  // fix) so failed rows can be corrected offline and re-uploaded. Works even
  // when the Validate step only produced warnings.
  const buildReportSheet = (rows: unknown[][]) => xlsx.utils.aoa_to_sheet([
    ['Row', 'Employee ID', 'Name', 'Field', 'Value', 'Severity', 'Issue', 'Fix / Expected'],
    ...rows,
  ]);

  const downloadValidationReport = () => {
    if (!validateResult) return;
    // BUG_398 — the report always downloads: rows with issues one line each
    // (row number + reason + fix), else a single "all rows passed" line
    const rows = validateResult.results
      .flatMap((r) => (r.issues || []).map((i) => [r.row, r.employeeId || r.employeeIdPreview || '', r.name || '', i.field || '', i.value || '', i.sev || '', i.error || '', i.fix || i.expected || '']));
    const reportRows: unknown[][] = rows.length
      ? rows
      : [['', '', '', '', '', 'Info', `All ${validateResult.results.length} row${validateResult.results.length === 1 ? '' : 's'} passed validation — no issues found`, 'Ready to import']];
    const wb = xlsx.utils.book_new();
    const ws = buildReportSheet(reportRows);
    ws['!cols'] = [{ wch: 8 }, { wch: 16 }, { wch: 24 }, { wch: 24 }, { wch: 20 }, { wch: 10 }, { wch: 48 }, { wch: 48 }];
    xlsx.utils.book_append_sheet(wb, ws, 'Validation Report');
    const out = xlsx.write(wb, { type: 'array', bookType: 'xlsx' });
    saveBlob(new Blob([out], { type: XLSX_MIME }), 'Employee_Import_Validation_Report.xlsx');
    toast(rows.length ? `Validation report downloaded — ${rows.length} issue${rows.length === 1 ? '' : 's'}` : `Validation report downloaded — all ${validateResult.results.length} rows passed`);
  };

  // BUG_398/511 — failed rows of a finished import, downloadable from the
  // result screen (same columns as the validation report)
  const downloadErrorReport = () => {
    if (!bulkResult?.errors?.length) return;
    const rows = bulkResult.errors.map((e) => [e.row || '', e.employeeId || '', e.name || '', e.field || '', e.value || '', 'Error', e.error || '', e.fix || '']);
    const wb = xlsx.utils.book_new();
    const ws = buildReportSheet(rows);
    ws['!cols'] = [{ wch: 8 }, { wch: 16 }, { wch: 24 }, { wch: 24 }, { wch: 20 }, { wch: 10 }, { wch: 48 }, { wch: 48 }];
    xlsx.utils.book_append_sheet(wb, ws, 'Import Errors');
    const out = xlsx.write(wb, { type: 'array', bookType: 'xlsx' });
    saveBlob(new Blob([out], { type: XLSX_MIME }), `Import_Errors_${bulkResult.batchId}.xlsx`);
    toast('Error report downloaded');
  };

  // ── Import (step 4) ──

  const runImport = async () => {
    if (!validateResult || !file) return;
    // BUG_399 — validate-first (Employee Settings) means only a complete,
    // error-free file is imported; otherwise HR's "valid rows only" choice
    const rowsOnly = validOnly || !partialAllowed;
    const selected = rowsOnly
      ? validateResult.results.filter((r) => !(r.issues || []).some((i) => i.sev === 'Error')).map((r) => r.row)
      : null;
    if (rowsOnly && (!selected || selected.length === 0)) { toast('No error-free rows to import', 'red'); return; }
    setImporting(true);
    try {
      const res = await fetch(apiUrl('/api/import/bulk'), {
        method: 'POST',
        headers: getAuthHeaders(),
        // BUG_512 — no companyId: the server resolves the default company.
        // BUG_402 — the Import-step invitation choice travels with the rows.
        body: JSON.stringify({ mode, fileName: file.name, records, selected, sendInvitations }),
      });
      const d = await res.json();
      if (!res.ok) { toast(d.error || 'Import failed', 'red'); return; }
      setBulkResult(d as BulkResponse);
      loadHistory();
    } catch {
      toast('Import failed — please retry', 'red');
    } finally {
      setImporting(false);
    }
  };

  // ── Navigation ──

  const canProceed = (s: number): boolean => {
    if (s === 0) return !!file;
    if (s === 1) return mappedCount > 0 && records.length > 0;
    // BUG_399 — with validate-first ON, rows with errors block the Import step
    if (s === 2) return !!validateResult && importableCount > 0 && (partialAllowed || errorRowCount === 0);
    return true;
  };

  const handleContinue = async () => {
    if (!canProceed(step)) return;
    if (step === 1) {
      const ok = await runValidate();
      if (ok) setStep(2);
      return;
    }
    if (step === 2) { setStep(3); return; }
    if (step === 3) { await runImport(); return; }
    setStep(step + 1);
  };

  const handleStepClick = (i: number) => {
    if (i <= step) { setStep(i); return; }
    if (i === step + 1) handleContinue();
  };

  const busy = validating || importing || parsing;
  const continueLabel = ['Continue', 'Validate', 'Import', 'Import Now'][step];
  const showContinue = step < 3 || !bulkResult;

  // ── Render helpers ──

  const issueRows = useMemo(
    () => (validateResult
      ? validateResult.results.flatMap((r) => (r.issues || []).map((i) => ({ row: r.row, name: r.name, employeeId: r.employeeId, employeeIdPreview: r.employeeIdPreview, ...i })))
      : []),
    [validateResult],
  );

  // BUG_396 — rows whose Employee ID cell is blank: the server previews the code
  // the series will assign (without consuming the running number).
  const previewRows = useMemo(
    () => (validateResult
      ? validateResult.results
        .filter((r) => !r.employeeId && !!r.employeeIdPreview)
        .map((r) => ({ row: r.row, name: r.name, preview: r.employeeIdPreview as string }))
      : []),
    [validateResult],
  );

  const previewCols: TblCol<{ row: number; name: string; preview: string }>[] = [
    { k: 'row', h: 'Row', w: 64, r: (x) => `#${x.row}` },
    { k: 'name', h: 'Employee', w: 200, r: (x) => x.name || `Row ${x.row}` },
    { k: 'preview', h: 'Employee ID to be assigned', r: (x) => <span className="mono">{x.preview}</span> },
  ];

  const issueCols: TblCol<{ row: number; name: string; employeeId: string; employeeIdPreview?: string; field?: string; type?: string; sev?: string; value?: string; error: string; expected?: string; fix?: string }>[] = [
    { k: 'row', h: 'Row', w: 64, r: (x) => `#${x.row}` },
    { k: 'emp', h: 'Employee', w: 190, r: (x) => (
      <div>
        <div>{x.name || x.employeeId || `Row ${x.row}`}</div>
        {x.employeeIdPreview && <span className="mono muted xs">{x.employeeIdPreview} (preview)</span>}
      </div>
    ) },
    { k: 'field', h: 'Field', w: 160, r: (x) => x.field || '—' },
    { k: 'sev', h: 'Severity', w: 80, r: (x) => (x.sev ? <Badge tone={x.sev === 'Error' ? 'red' : 'amber'}>{x.sev}</Badge> : null) },
    { k: 'error', h: 'Issue', r: (x) => (
      <div>
        <div>{x.error}</div>
        {x.type ? <span className="muted xs">{x.type}{x.value ? ` · ${trunc(x.value, 40)}` : ''}</span> : null}
      </div>
    ) },
    { k: 'fix', h: 'Expected / Fix', w: 260, r: (x) => x.fix || x.expected || '—' },
  ];

  // BUG_507/509 — update mode: the old → new changes the Validate step found
  const changeRows = useMemo(
    () => (validateResult && mode === 'update'
      ? validateResult.results.flatMap((r) => (r.changes || []).map((c) => ({ row: r.row, employeeId: r.employeeId, name: r.name, ...c })))
      : []),
    [validateResult, mode],
  );
  const changedRowCount = useMemo(
    () => (validateResult && mode === 'update' ? validateResult.results.filter((r) => (r.changes || []).length > 0).length : 0),
    [validateResult, mode],
  );
  const changeCols: TblCol<{ row: number; employeeId: string; name: string; label: string; section: string; old: string; nu: string; sensitive: boolean }>[] = [
    { k: 'row', h: 'Row', w: 64, r: (x) => `#${x.row}` },
    { k: 'emp', h: 'Employee', w: 200, r: (x) => `${x.name || `Row ${x.row}`}${x.employeeId ? ` · ${x.employeeId}` : ''}` },
    { k: 'field', h: 'Field', w: 200, r: (x) => `${x.label}${x.section ? ` · ${x.section}` : ''}` },
    { k: 'old', h: 'Old', r: (x) => (x.sensitive ? '••••' : (x.old || '(blank)')) },
    { k: 'nu', h: 'New', r: (x) => (x.sensitive ? '••••' : x.nu) },
  ];

  // BUG_396/510 — processed rows with the concrete Employee ID on the result screen
  const importedCols: TblCol<ImportedRow>[] = [
    { k: 'row', h: 'Row', w: 64, r: (x) => `#${x.row}` },
    { k: 'employeeId', h: 'Employee ID', w: 150, r: (x) => <span className="mono">{x.employeeId || '—'}</span> },
    { k: 'name', h: 'Employee', w: 220, r: (x) => x.name || '—' },
    { k: 'action', h: 'Result', w: 120, r: (x) => (x.action === 'created' ? <Badge tone="green">Created</Badge> : x.action === 'updated' ? <Badge tone="green">Updated</Badge> : <Badge>Unchanged</Badge>) },
  ];

  const credCols: TblCol<CredentialRow>[] = [
    { k: 'name', h: 'Name', r: (c) => c.name || '—' },
    { k: 'email', h: 'Login email', r: (c) => c.email || '—' },
    { k: 'empid', h: 'Employee ID', r: (c) => <span className="mono">{c.employeeId || '—'}</span> },
    { k: 'invite', h: 'Invitation', r: (c) => (c.emailSent
      ? <Badge tone="green">Sent</Badge>
      : bulkResult?.autoInvite === false
        ? <Badge>Not sent — invitations off for this import</Badge>
        : <Badge tone="red">Failed{c.emailError ? ` — ${trunc(c.emailError, 40)}` : ''}</Badge>) },
  ];

  // BUG_511 — per-row backend errors shown on the failed result screen
  const resultIssueCols: TblCol<BulkIssue>[] = [
    { k: 'row', h: 'Row', w: 64, r: (x) => (x.row ? `#${x.row}` : '—') },
    { k: 'emp', h: 'Employee', w: 180, r: (x) => x.name || x.employeeId || '—' },
    { k: 'field', h: 'Field', w: 150, r: (x) => x.field || '—' },
    { k: 'error', h: 'Error', r: (x) => (
      <div>
        <div>{x.error}</div>
        {x.fix ? <span className="muted xs">{trunc(x.fix, 60)}</span> : null}
      </div>
    ) },
  ];

  const historyCols: TblCol<BatchRow>[] = [
    { k: 'file', h: 'File', r: (b) => <b>{b.file || '—'}</b> },
    // BUG_511 — Type follows the upload mode (New / Update)
    { k: 'type', h: 'Type', w: 90, r: (b) => (b.mode === 'update' ? 'Update' : 'New') },
    { k: 'by', h: 'Uploaded By', w: 130, r: (b) => b.by || '—' },
    { k: 'date', h: 'Date', w: 150, r: (b) => fmtWhen(b.at) },
    { k: 'result', h: 'Result', w: 110, r: (b) => (b.mode === 'update'
      ? `${b.updated ?? b.success ?? 0} / ${b.total ?? 0}`
      : `${b.created ?? b.success ?? 0} / ${b.total ?? 0}`) },
    // BUG_402 — Invites column counts real deliveries only
    { k: 'invites', h: 'Invites', w: 80, r: (b) => String(b.invites ?? 0) },
    // BUG_511 — Errors = failed rows (one entry per failed row)
    { k: 'errors', h: 'Errors', w: 80, r: (b) => String(Array.isArray(b.errors) ? b.errors.length : (b.failed ?? 0)) },
    { k: 'status', h: 'Status', w: 170, r: (b) => batchStatusBadge(b.status) },
  ];

  // ── Panels ──

  const renderStep1 = () => (
    <>
      <Grid cols={3}>
        <Field label="Import Mode" req>
          <Select
            options={['Add New Employees', 'Update Existing Employees']}
            value={importMode}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { setImportMode(e.target.value); setValidateResult(null); setBulkResult(null); }}
          />
        </Field>
        {/* BUG_512 — the Legal Entity selector is removed: every row is imported
            into the default company resolved on the server. */}
        {/* BUG_395/396/399 — blank OR "Auto" in the file auto-generates the next ID
            from the Employee Settings series (while Bulk Operations → "Auto-generate
            employee codes" is ON); in Update mode the column is the match key */}
        <Field label="Employee ID" hint={mode === 'update'
          ? 'The Employee ID column matches the records to update — use the IDs from the downloaded file'
          : schema?.settings?.autoCodes === false
            ? 'REQUIRED in every row — "Auto-generate employee codes for blank rows" is OFF in Employee Settings → Bulk Operations'
            : schema?.settings?.manualIds === false
              ? 'Leave Employee ID blank in the file — the next ID from the Employee Settings series is assigned. Manual IDs are disabled in Employee Settings → Employee Code'
              : 'Leave Employee ID blank (or type Auto) in the file to auto-generate the next ID from the Employee ID series in Employee Settings'}>
          <div className="locked"><Icon name="lock" size={13} /><span>{mode === 'update' ? 'Match by Employee ID' : schema?.settings?.autoCodes === false ? 'Manual IDs only (settings)' : 'Auto-generate from series'}</span></div>
        </Field>
      </Grid>
      {/* BUG_399 — Employee Settings → Bulk Operations card for the selected mode */}
      {schema?.settings && mode === 'new' && !schema.settings.importEnabled && (
        <div style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', borderRadius: 8, padding: '10px 14px', marginTop: 12, fontSize: 12 }}>
          Bulk import is disabled in Employee Settings → Bulk Operations (Import card). Enable it to run an import.
        </div>
      )}
      {schema?.settings && mode === 'update' && !schema.settings.updateEnabled && (
        <div style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', borderRadius: 8, padding: '10px 14px', marginTop: 12, fontSize: 12 }}>
          Bulk update is disabled in Employee Settings → Bulk Operations (Update card). Enable it to update employees from a file.
        </div>
      )}
      {schema?.settings && ((mode === 'new' && schema.settings.importMaxRows > 0 && file && file.rowCount > schema.settings.importMaxRows)
        || (mode === 'update' && schema.settings.updateMaxRows > 0 && file && file.rowCount > schema.settings.updateMaxRows)) && (
        <div style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', borderRadius: 8, padding: '10px 14px', marginTop: 12, fontSize: 12 }}>
          Employee Settings → Bulk Operations limits this {mode === 'new' ? 'import' : 'update'} to {mode === 'new' ? schema.settings.importMaxRows : schema.settings.updateMaxRows} rows per file — the file has {file.rowCount}.
        </div>
      )}
      <div className="mt16">
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.csv,.xls"
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); }}
        />
        <div
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click(); }}
          aria-label="Upload import file"
        >
          <Dropzone label="Drop your .xlsx or .csv here, or click to browse" sub="HR-owned fields only · max 5,000 rows · 10 MB" />
        </div>
      </div>
      {parsing ? (
        <div className="empty-note muted sm" style={{ padding: 20, textAlign: 'center', marginTop: 12 }}>
          <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Parsing file…
        </div>
      ) : file ? (
        <div className="row jb" style={{ border: '1px solid var(--bd)', borderRadius: 10, padding: '12px 14px', marginTop: 12 }}>
          <div className="row g10">
            <Icon name="file" size={18} />
            <div>
              <div className="strong sm">{file.name}</div>
              <div className="muted xs">{file.rowCount.toLocaleString('en-IN')} rows · {file.headers.length} columns</div>
            </div>
          </div>
          <Btn small icon="x" onClick={removeFile}>Remove file</Btn>
        </div>
      ) : (
        <div className="muted sm empty-note" style={{ padding: 20, textAlign: 'center', marginTop: 12 }}>
          <Icon name="info" size={16} style={{ opacity: 0.4, marginBottom: 6 }} />
          <div>Upload a file to begin — the columns will be mapped to HR fields in the next step.</div>
        </div>
      )}
    </>
  );

  // BUG_393 — only HR import fields are listed: file columns that match no HR
  // field (employee-owned / removed columns such as UPI ID, Nominees, Statutory,
  // Health, Driving Licence, Domicile…) are auto-skipped and counted apart, so a
  // legacy 118-column file still maps in one screen. HR can expand the skipped
  // list to map a column the matcher missed.
  // Auto-unmatched columns ('unmatched') go to the skipped list; a column HR
  // deliberately set to "-- Skip column --" stays visible with its Skipped badge.
  const activeMappings = mappings.filter((m) => m.key || m.status === 'attention' || m.status === 'skipped');
  const skippedMappings = mappings.filter((m) => !m.key && m.status === 'unmatched');
  const listedMappings = showSkipped ? mappings : activeMappings;

  const renderStep2 = () => (
    <>
      <div className="row jb mb12">
        <span className="muted sm">Match columns in your file to HR fields. Only HR-owned fields are offered — employee-owned details (DOB, address, bank, ID proofs…) are filled by the employee in onboarding.</span>
      </div>
      {schemaLoading ? (
        <div className="empty-note muted sm" style={{ padding: 30, textAlign: 'center' }}>
          <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading HR field schema…
        </div>
      ) : mappings.length === 0 ? (
        <div className="empty-note muted sm" style={{ padding: 30, textAlign: 'center' }}>No columns to map — go back and upload a file.</div>
      ) : (
        <div style={{ maxHeight: 420, overflowY: 'auto', borderRadius: 10 }}>
          <table className="diff">
            <thead><tr><th>File Column</th><th style={{ width: 180 }}>Sample</th><th style={{ width: 280 }}>HRMS Field</th><th style={{ width: 110 }} /></tr></thead>
            <tbody>
              {listedMappings.map((m) => (
                <Fragment key={m.col}>
                  <tr>
                    <td className="mono">{m.header}</td>
                    <td className="muted xs">{trunc(sampleFor(m.header), 34)}</td>
                    <td><GroupedSelect groups={hrGroups} value={m.key} onChange={(v) => setMapping(m.col, v)} /></td>
                    <td>{mappingBadge(m)}</td>
                  </tr>
                  <tr>
                    {/* BUG_394 — helper text is the match TYPE (always a string, never "undefined") */}
                    <td colSpan={4} className="muted xs" style={{ borderTop: 0, paddingTop: 0 }}>
                      {m.how || 'No matching HRMS field found'}
                    </td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt16">
        <span className="sm"><b>{mappedCount}</b> HR column{mappedCount === 1 ? '' : 's'} mapped{skippedMappings.length > 0 && (
          <>
            {' · '}<b>{skippedMappings.length}</b> file column{skippedMappings.length === 1 ? '' : 's'} not imported (no matching HR field)
            {' '}<Btn small variant="ghost" icon={showSkipped ? 'down' : 'right'} onClick={() => setShowSkipped((v) => !v)}>{showSkipped ? 'Hide skipped columns' : 'Review skipped columns'}</Btn>
          </>
        )}</span>
      </div>
      {unmappedReq.length > 0 && (
        <div style={{ border: '1px solid #fde68a', background: '#fffbeb', color: '#b45309', borderRadius: 8, padding: '10px 14px', marginTop: 12, fontSize: 12 }}>
          <b>{unmappedReq.length} required HR field{unmappedReq.length > 1 ? 's' : ''} not mapped:</b>{' '}
          {unmappedReq.map((f) => (f.key === 'employeeId' && mode === 'update' ? 'Employee ID (match key for updates)' : f.label)).join(', ')}
        </div>
      )}
    </>
  );

  const renderStep3 = () => {
    const sum = validateResult?.sum;
    return (
      <>
        <div className="stats4">
          <Stat label="Total Rows" value={sum ? sum.total : 0} />
          <Stat label="Valid" value={sum ? sum.valid : 0} tone="green" />
          <Stat label="Warnings" value={sum ? sum.warnings : 0} tone="amber" />
          <Stat label="Errors" value={sum ? sum.errors + sum.duplicates : 0} tone="red" />
        </div>
        {/* BUG_507/509 — update mode: how many rows carry a change and what it is */}
        {mode === 'update' && validateResult && (
          <div className="muted xs mt16" style={{ marginTop: 10 }}>
            <b>{changedRowCount}</b> row{changedRowCount === 1 ? '' : 's'} with changes · <b>{sum?.unchanged ?? 0}</b> unchanged (re-uploaded as exported) · <b>{sum?.errors ? sum.errors + sum.duplicates : 0}</b> with errors. Only the changed columns are applied; unchanged rows are reported, never a failure.
          </div>
        )}
        {mode === 'update' && changeRows.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <div className="strong sm" style={{ marginBottom: 6 }}>Changes to apply (old → new)</div>
            <div style={{ maxHeight: 256, overflowY: 'auto', borderRadius: 10 }}>
              <Table cols={changeCols} rows={changeRows} />
            </div>
          </div>
        )}
        {validating ? (
          <div className="empty-note muted sm" style={{ padding: 30, textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Validating rows against the HRMS…
          </div>
        ) : !validateResult ? (
          <div className="muted sm empty-note" style={{ padding: 30, textAlign: 'center' }}>
            <Icon name="info" size={18} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No validation results yet — go back and run validation.</div>
          </div>
        ) : issueRows.length === 0 ? (
          <div className="empty-note" style={{ padding: 30, textAlign: 'center', background: '#f0fdf4', borderRadius: 8 }}>
            <Icon name="check" size={18} style={{ color: '#15803d', marginBottom: 8 }} />
            <div className="strong sm">All rows passed validation — no issues found.</div>
          </div>
        ) : (
          <div style={{ maxHeight: 256, overflowY: 'auto', borderRadius: 10 }}>
            <Table cols={issueCols} rows={issueRows} />
          </div>
        )}
        {/* BUG_396/395 — blank or "Auto" Employee ID cells: the code the series will assign */}
        {mode === 'new' && previewRows.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <div className="row jb" style={{ marginBottom: 6 }}>
              <span className="strong sm">Employee IDs to be assigned ({previewRows.length})</span>
              <span className="muted xs">Preview from the Employee Settings series — the running number is consumed only on import</span>
            </div>
            <div style={{ maxHeight: 224, overflowY: 'auto', borderRadius: 10 }}>
              <Table cols={previewCols} rows={previewRows} />
            </div>
          </div>
        )}
        <div className="row g8 mt16" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <Btn icon="download" onClick={downloadValidationReport} disabled={!validateResult}>Download Validation Report</Btn>
          {/* BUG_398/399 — partial import ("valid rows only") follows Employee
              Settings → Bulk Operations → "Validate all rows before committing" */}
          {partialAllowed
            ? <Check label="Import valid rows only" on={validOnly} onChange={(v: boolean) => setValidOnly(v)} />
            : (
              <div style={{ border: '1px solid #fde68a', background: '#fffbeb', color: '#b45309', borderRadius: 8, padding: '8px 12px', fontSize: 12 }}>
                <b>Validate-first is ON</b> in Employee Settings → Bulk Operations: every row must pass before anything is saved (no partial import).{errorRowCount > 0 ? ` Fix the ${errorRowCount} row${errorRowCount === 1 ? '' : 's'} with errors to continue.` : ''}
              </div>
            )}
        </div>
        {validateResult && (
          <div className="muted xs mt16">
            {partialAllowed && validOnly
              ? `${importableCount} of ${validateResult.results.length} rows will be imported (rows with errors are skipped — partial import). Fix the skipped rows with the Download Validation Report button and re-upload them.`
              : `All ${validateResult.results.length} rows will be attempted — rows with errors are reported in Import History${partialAllowed ? '' : ' (validate-first is ON in Employee Settings)'}.`}
          </div>
        )}
      </>
    );
  };

  const renderStep4 = () => {
    if (importing) {
      return (
        <div className="empty-note muted sm" style={{ padding: 40, textAlign: 'center' }}>
          <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Importing {importableCount} row{importableCount === 1 ? '' : 's'}…
        </div>
      );
    }
    if (!bulkResult) {
      return (
        <div className="empty-note" style={{ padding: 24, borderRadius: 8 }}>
          <div className="row g10">
            <Icon name="info" size={18} />
            <div>
              <div className="strong sm">
                {importableCount} row{importableCount === 1 ? '' : 's'} will be imported into {targetCompany}
              </div>
              <div className="muted xs mt16" style={{ marginTop: 4 }}>
                {mode === 'new'
                  ? 'Employee IDs: blank or "Auto" cells are filled from the Employee Settings series (previewed in Validate). Invitations: a login account (personal email, Employee Role column) is created for every new row and the invitation email — onboarding link + temporary password per Employee Settings → Invite — follows the choice below. With "records only", no email is sent and the generated credentials are listed for hand-over.'
                  : 'Employees are matched by Employee ID; only the columns you changed are applied and audit-logged with the batch ID. Unchanged rows are reported as unchanged.'}
                {' '}{(validOnly || !partialAllowed) ? (partialAllowed ? 'Rows with errors are skipped (partial import).' : 'Employee Settings → Bulk Operations has "Validate all rows before committing" ON: every row passed and will be imported.') : 'Rows with errors will be reported in Import History.'}
              </div>
              {mode === 'new' && previewRows.length > 0 && (
                <div className="muted xs" style={{ marginTop: 6 }}>
                  {previewRows.length} row{previewRows.length === 1 ? '' : 's'} with a blank / Auto Employee ID — first IDs: {previewRows.slice(0, 3).map((p) => p.preview).join(', ')}{previewRows.length > 3 ? '…' : ''}
                </div>
              )}
              {/* BUG_402 — the HR's explicit invitation choice (Add Employee's
                  "Create & Send Invite" parity). Applies to new records only. */}
              {mode === 'new' && (
                <div style={{ marginTop: 14 }}>
                  <div className="lbl" style={{ marginBottom: 6 }}>After import</div>
                  <Radio
                    options={['Create employee records and send invitations', 'Create employee records only']}
                    value={sendInvitations ? 'Create employee records and send invitations' : 'Create employee records only'}
                    onChange={(v: string) => setSendInvitations(v === 'Create employee records and send invitations')}
                  />
                  <div className="muted xs" style={{ marginTop: 6 }}>
                    {sendInvitations
                      ? 'Invitation emails go to each new employee\'s personal email (Employee Settings → Invite: expiry days, sections, username format, temp-password validity). The delivered count appears in Import History → Invites.'
                      : 'No email is sent. Login credentials for the created accounts are listed on the result screen for manual hand-over; New Joiners → Send Invites can send them later.'}
                  </div>
                </div>
              )}
              <div className="mt16" style={{ marginTop: 14 }}>
                <Btn variant="primary" icon="upload" onClick={runImport} disabled={!canProceed(2) || busy}>Import Now</Btn>
              </div>
            </div>
          </div>
        </div>
      );
    }
    const invitesSent = bulkResult.invitesSent ?? bulkResult.invitations.filter((i) => i.status === 'Sent').length;
    // BUG_511 — honest result screen: a run in which NOTHING was imported is
    // a FAILED run, never a green 'Import complete'. Failed is exactly
    // total − success; the error count comes from the backend's per-row
    // errors array (one entry per failed row) so it matches the validation
    // report entries.
    const resultFailed = bulkResult.total > 0 && bulkResult.success === 0;
    const failedCount = bulkResult.total - bulkResult.success;
    const resultErrorCount = Array.isArray(bulkResult.errors) && bulkResult.errors.length ? bulkResult.errors.length : failedCount;
    const importedRows = Array.isArray(bulkResult.imported) ? bulkResult.imported : [];
    return (
      <>
        {resultFailed ? (
          <div className="done-state">
            <span className="big-ic" style={{ background: '#fef2f2', color: '#dc2626' }}><Icon name="x" size={28} stroke={2.5} /></span>
            <h2>Import failed</h2>
            <p className="muted">No records were imported. Fix the errors below and re-import.</p>
          </div>
        ) : (
          <div className="done-state">
            <span className="big-ic"><Icon name="check" size={28} stroke={2.5} /></span>
            <h2>Import complete</h2>
            <p className="muted">
              {bulkResult.mode === 'update' ? 'Update' : 'New'} batch {bulkResult.batchId} recorded in Import History — {bulkResult.companyName || targetCompany}.
            </p>
          </div>
        )}
        <div className="stats4" style={{ marginTop: 8 }}>
          <Stat label="Total Rows" value={bulkResult.total} />
          <Stat label="Created" value={bulkResult.created} tone="green" />
          {/* BUG_507 — update rows with nothing to change are "Unchanged", not failed */}
          <Stat label="Updated" value={bulkResult.updated} tone="green" sub={(bulkResult.unchanged ?? 0) > 0 ? `${bulkResult.unchanged ?? 0} unchanged` : undefined} />
          <Stat label="Failed" value={failedCount} tone="red" />
        </div>
        {resultFailed ? (
          <>
            <div style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', borderRadius: 8, padding: '10px 14px', fontSize: 12 }}>
              <b>All {failedCount} row{failedCount === 1 ? '' : 's'} failed</b> — the errors stored on batch {bulkResult.batchId} are listed below.
            </div>
            {Array.isArray(bulkResult.errors) && bulkResult.errors.length > 0 && (
              <div style={{ maxHeight: 256, overflowY: 'auto', borderRadius: 10, marginTop: 12 }}>
                <Table cols={resultIssueCols} rows={bulkResult.errors} />
              </div>
            )}
          </>
        ) : bulkResult.failed > 0 && (
          <div style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', borderRadius: 8, padding: '10px 14px', fontSize: 12 }}>
            <b>{resultErrorCount} row{resultErrorCount > 1 ? 's' : ''} failed</b> — fix them in the validation report and re-import; details are stored on batch {bulkResult.batchId}.
          </div>
        )}
        {/* BUG_398/511 — failed rows downloadable as an error report (row + reason) */}
        {Array.isArray(bulkResult.errors) && bulkResult.errors.length > 0 && (
          <div className="row g8 mt16" style={{ marginTop: 12 }}>
            <Btn icon="download" onClick={downloadErrorReport}>Download Error Report ({bulkResult.errors.length})</Btn>
          </div>
        )}
        {!resultFailed && (
          <>
            {/* BUG_396/510 — the concrete Employee ID of every processed row */}
            {importedRows.length > 0 && (
              <div className="mt16" style={{ marginTop: 16 }}>
                <div className="strong sm" style={{ marginBottom: 8 }}>Imported employees ({importedRows.length})</div>
                <div style={{ maxHeight: 256, overflowY: 'auto', borderRadius: 10 }}>
                  <Table cols={importedCols} rows={importedRows} />
                </div>
              </div>
            )}
            <div className="mt16">
              <div className="strong sm" style={{ marginBottom: 8 }}>Employee IDs assigned &amp; invitations</div>
              {bulkResult.credentials?.length ? (
                <div style={{ maxHeight: 256, overflowY: 'auto', borderRadius: 10 }}>
                  <Table cols={credCols} rows={bulkResult.credentials} />
                </div>
              ) : (
                <div className="muted xs empty-note" style={{ padding: 16 }}>
                  {mode === 'update'
                    ? 'Update mode — existing accounts are unchanged, so no invitations in this batch.'
                    : bulkResult.autoInvite === false
                      ? 'No invitations were requested for this import.'
                      : 'No login accounts were created in this batch (existing accounts are reused unchanged; invitations are sent link-only per the Login Credentials setting).'}
                </div>
              )}
              {/* BUG_399/402 + BUG_511 — honest invitation summary: counts only
                  real deliveries, is shown only when something was actually
                  imported, and never claims accounts that were not created. */}
              {(bulkResult.created + bulkResult.updated) > 0 && (
                <div className="muted xs mt16" style={{ marginTop: 8 }}>
                  {bulkResult.autoInvite === false
                    ? `Invitation emails were not sent — ${bulkResult.inviteSource === 'request' ? '"Create employee records only" was selected for this import' : 'Auto invite is OFF in Employee Settings → Bulk Operations'}.${bulkResult.credentials?.length ? ' Share the credentials listed above manually or use New Joiners → Send Invites.' : ''}`
                    : `Invitations delivered: ${invitesSent} of ${bulkResult.created || 0} created account(s)${bulkResult.invitations?.some((i) => i.status === 'Failed') ? ' — failed sends are listed in Import History with the provider error' : ''}.`}
                </div>
              )}
            </div>
          </>
        )}
        <div className="row g8 mt16" style={{ justifyContent: 'center' }}>
          {resultFailed ? (
            <Btn variant="primary" icon="left" onClick={() => setStep(2)}>Back to Validate</Btn>
          ) : (
            <Btn variant="primary" icon="users" onClick={() => router.push('/employees')}>View Employees</Btn>
          )}
        </div>
      </>
    );
  };

  return (
    <div className="content-in">
      <PageHeader
        icon="upload"
        title="Bulk Import"
        sub="Create or update employees in bulk from Excel / CSV — HR-owned fields only"
        actions={
          <div className="row g8" style={{ flexWrap: 'wrap' }}>
            <Btn icon="download" disabled={!!dl} onClick={() => downloadImport('/api/import/template?module=employees', 'Employee_Import_Template.xlsx', 'template')}>
              Download Template
            </Btn>
            <Btn icon="download" disabled={!!dl} onClick={() => downloadImport('/api/import/template?module=employees&sample=1', 'Employee_Import_Sample.xlsx', 'sample')}>
              Download Sample
            </Btn>
            <Btn icon="download" disabled={!!dl} onClick={() => downloadImport('/api/import/existing?module=employees', 'Existing_Employees.xlsx', 'existing')}>
              Update Existing Employees
            </Btn>
            <Btn icon="refresh" disabled={refreshing} onClick={refreshAll} aria-label="Refresh">Refresh</Btn>
          </div>
        }
      />
      <div className="steps">
        {STEPS.map((s, i) => (
          <div
            key={s}
            className={`stp ${i === step ? 'on' : ''} ${i < step ? 'done' : ''}`}
            onClick={() => handleStepClick(i)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') handleStepClick(i); }}
          >
            <span>{i < step ? <Icon name="check" size={12} stroke={3} /> : i + 1}</span>
            {s}
          </div>
        ))}
      </div>
      <Card>
        {step === 0 && renderStep1()}
        {step === 1 && renderStep2()}
        {step === 2 && renderStep3()}
        {step === 3 && renderStep4()}
        <div className="ffoot">
          <Btn icon="left" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>Back</Btn>
          {showContinue && (
            <Btn variant="primary" disabled={!canProceed(step) || busy} onClick={handleContinue}>
              {continueLabel}<Icon name="right" size={14} />
            </Btn>
          )}
        </div>
      </Card>
      <Card title="Import History" sub="Every bulk import is recorded with its batch result and invitation count" pad={false} style={{ marginTop: 16 }}>
        {historyLoading ? (
          <div className="p4 center muted" style={{ padding: 40, textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />Loading import history…
          </div>
        ) : history.length === 0 ? (
          <div className="p4 center muted" style={{ padding: 40, textAlign: 'center' }}>
            <Icon name="upload" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No import history yet.</div>
            <div className="muted xs">Your past bulk imports will be listed here.</div>
          </div>
        ) : (
          <div style={{ maxHeight: 384, overflowY: 'auto' }}>
            <Table cols={historyCols} rows={history} />
          </div>
        )}
      </Card>
    </div>
  );
}
