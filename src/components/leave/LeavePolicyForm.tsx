'use client';

/**
 * Leave Policy Form — shared embed.
 *
 * The exact "Create Policy" form from Leave → Leave Setup → Leave Policy
 * (policy details, leave types, applies-to scope, leave period, leave
 * crediting, policy document), extracted so OTHER modules can create leave
 * policies the same way through the same API (POST /api/policies,
 * category='leave'). First consumer: Pre Boarding & Onboarding → Policy
 * Acknowledgement → Add Policy → Leave ("not only there — here also we can
 * create the same way").
 *
 * The Leave Setup page re-uses this component (imported from here) so both
 * surfaces always stay in sync.
 */

import { useEffect, useMemo, useState } from 'react';
import { FiCheck, FiFileText, FiInfo, FiSearch, FiX } from 'react-icons/fi';
import toast from 'react-hot-toast';

function getAuthHeaders() { const t = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null; return { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }; }

/* ── Shared helper: parse JSON array from runtime column (string or array) ── */
export function parseJsonArray(val: any): string[] {
  try { const a = typeof val === 'string' ? JSON.parse(val) : val; return Array.isArray(a) ? a : []; } catch { return []; }
}
// Normalize ISO datetime / Date object from the API into YYYY-MM-DD for
// <input type="date"> values. Without this, browsers may fail to display
// the date when the API returns a full ISO string like "2026-01-01T00:00:00.000Z".
export function toDateInput(d: any): string {
  if (!d) return '';
  try {
    const dt = typeof d === 'string' ? new Date(d) : d instanceof Date ? d : null;
    if (!dt || isNaN(dt.getTime())) return typeof d === 'string' ? d : '';
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  } catch { return ''; }
}

/* ── Grade helpers — grades are derived from designation levels ── */
/* Matches the logic in src/components/company/useCompanyData.ts */
function gradeCode(level: number): string {
  if (level <= 1) return 'E1';
  if (level === 2) return 'E2';
  if (level === 3) return 'E3';
  if (level >= 4) return 'M1';
  return `L${level}`;
}
function gradeName(level: number): string {
  if (level <= 1) return 'Junior';
  if (level === 2) return 'Mid Level';
  if (level === 3) return 'Senior';
  if (level >= 4) return 'Manager';
  return `Level ${level}`;
}
/* Derive a unique sorted list of grades from designation records. */
export function deriveGrades(designations: any[]): { id: string; name: string }[] {
  const map = new Map<string, { id: string; name: string }>();
  for (const d of designations) {
    const level = Number(d.level || 0);
    if (level === 0) continue;
    const code = gradeCode(level);
    if (!map.has(code)) {
      map.set(code, { id: code, name: `${code} — ${gradeName(level)}` });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.id.localeCompare(b.id));
}

function MultiSelectDropdown({ value = [], onChange, items, labelKey, idKey, placeholder }: {
  value: string[];
  onChange: (v: string[]) => void;
  items: any[];
  labelKey: string;
  idKey: string;
  placeholder: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const filtered = items.filter(item => String(item[labelKey] || '').toLowerCase().includes(search.toLowerCase()));
  const allSelected = filtered.length > 0 && filtered.every(i => value.includes(i[idKey]));
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id]);
  const toggleAll = () => {
    if (allSelected) {
      // Deselect only the currently filtered items (keeps items hidden by search)
      onChange(value.filter(id => !filtered.some(i => i[idKey] === id)));
    } else {
      // Merge filtered ids into the current selection
      onChange([...new Set([...value, ...filtered.map(i => i[idKey])])]);
    }
  };
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full h-10 border border-slate-200 rounded-lg px-3 text-[13px] outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100 bg-white flex items-center justify-between"
      >
        <span className={value.length ? 'text-slate-700 font-semibold' : 'text-slate-400'}>
          {value.length ? `${value.length} selected` : `Select ${placeholder}`}
        </span>
        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && (
        <>
          {/* click-outside catcher — sits BELOW the panel so panel clicks don't close it */}
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute z-20 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg">
            {/* Search bar */}
            <div className="p-2 border-b border-slate-100">
              <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-md px-2 h-8">
                <FiSearch className="w-3.5 h-3.5 text-slate-400" />
                <input
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  placeholder="Search..."
                  className="border-0 bg-transparent outline-none text-[12.5px] w-full"
                  autoFocus
                />
                {search && <FiX className="w-3 h-3 text-slate-400 cursor-pointer" onClick={() => setSearch('')} />}
              </div>
            </div>
            {/* Select All */}
            {filtered.length > 0 && (
              <div className="px-3 py-1.5 border-b border-slate-100 bg-slate-50/50">
                <label className="flex items-center gap-2 cursor-pointer text-[12.5px] font-bold text-slate-700">
                  <input type="checkbox" checked={allSelected} onChange={toggleAll} className="w-3.5 h-3.5" />
                  {allSelected ? 'Clear all' : 'Select all'}
                </label>
              </div>
            )}
            {/* Options list */}
            <div className="max-h-48 overflow-auto">
              {filtered.length === 0 ? (
                <div className="px-3 py-3 text-[12px] text-slate-400 text-center">
                  {items.length === 0 ? `No ${placeholder} available` : 'No matches'}
                </div>
              ) : filtered.map(item => {
                const on = value.includes(item[idKey]);
                return (
                  <label key={item[idKey]} className="flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50 cursor-pointer text-[12.5px] text-slate-700">
                    <input type="checkbox" checked={on} onChange={() => toggle(item[idKey])} className="w-3.5 h-3.5" />
                    {item[labelKey]}
                  </label>
                );
              })}
            </div>
            {/* Footer */}
            <div className="px-3 py-1.5 border-t border-slate-100 text-[11px] text-slate-500 flex justify-between items-center bg-slate-50/50">
              <span>{value.length} of {items.length} selected</span>
              <button type="button" onClick={() => setOpen(false)} className="text-blue-600 font-bold">Done</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function LeavePolicyForm({ editId, policies, types, onCancel, onSaved, sq }: { editId: string | null; policies: any[]; types: any[]; onCancel: () => void; onSaved: () => void; sq: string }) {
  const orig = editId && policies.find(p => p.id === editId);
  const [f, setF] = useState({
    title: orig?.title || '', code: orig?.code || '', description: orig?.description || '',
    status: orig?.status || 'draft', effectiveDate: toDateInput(orig?.effectiveDate) || '',
    expiryDate: toDateInput(orig?.expiryDate) || '', category: 'leave',
    // Section 2: Applies to — dynamic IDs from company APIs
    empStatus: parseJsonArray((orig as any)?.empStatus || ['Confirmed']),
    branchIds: parseJsonArray((orig as any)?.branchIds),
    departmentIds: parseJsonArray((orig as any)?.departmentIds),
    designationIds: parseJsonArray((orig as any)?.designationIds),
    gradeIds: parseJsonArray((orig as any)?.gradeIds),
    // Section: Leave types — one policy can cover multiple leave types
    leaveTypeIds: parseJsonArray((orig as any)?.leaveTypeIds),
    // Section 3: Leave period
    yearStart: (orig as any)?.yearStart || 'January',
    // Section 4: Leave crediting
    creditMode: (orig as any)?.creditMode || 'Pro-rata monthly', creditDay: (orig as any)?.creditDay || 'First day of month', roundOff: (orig as any)?.roundOff || 'Nearest 0.5', schedulerDate: '',
    // Section 6: Approval & workflow
    approval: (orig as any)?.approvalFlow || 'Reporting Manager',
    wfManagerSelf: false, wfAllowHoliday: false, wfShowYearWise: false, wfRequireReason: true,
    wfCheckRules: true, wfAutoMonthly: false, wfShowTeam: false, wfShowEncash: false,
    wfCurrentYearOnly: false, wfYearEndPending: false,
  });
  const [pdfFile, setPdfFile] = useState<{ name: string; dataUrl: string } | null>(null);
  const [pdfError, setPdfError] = useState('');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  // Dynamic dropdown data
  const [branches, setBranches] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [designations, setDesignations] = useState<any[]>([]);
  // Derive grades dynamically from the fetched designations' level field.
  // Grades are not a separate DB entity — they're computed from designation
  // levels (E1=Junior, E2=Mid, E3=Senior, M1=Manager), matching the
  // /company/grades page logic.
  const grades = useMemo(() => deriveGrades(designations), [designations]);
  const set = (k: string, v: any) => setF(s => ({ ...s, [k]: v }));
  const errs: Record<string, string> = {};
  if (!f.title.trim()) errs.title = 'Enter a policy name';
  if (!f.empStatus.length) errs.empStatus = 'Select at least one employee status';
  const show = (k: string) => tried && errs[k];
  const inp = 'w-full h-10 border border-slate-200 rounded-lg px-3 text-[13px] outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100';
  const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const sec = (n: number, title: string, desc: string, id: string, children: React.ReactNode) => <section id={id} className="bg-white border border-slate-100 rounded-2xl shadow-sm mb-4"><div className="px-5 py-3.5 border-b border-slate-100 flex items-center gap-2.5"><div className="w-6 h-6 rounded-md bg-blue-600 text-white flex items-center justify-center text-[11px] font-extrabold">{n}</div><div><h3 className="text-base font-medium">{title}</h3><p className="text-[12px] text-slate-500">{desc}</p></div></div><div className="px-5 pb-4">{children}</div></section>;
  const checks = (k: string, opts: string[], allLabel?: string) => {
    const isAll = allLabel && (f as any)[k].includes('All');
    const toggle = (o: string) => { const cur = (f as any)[k] as string[]; if (o === 'All') return set(k, isAll ? [] : ['All']); const base = cur.filter(v => v !== 'All'); set(k, base.includes(o) ? base.filter(v => v !== o) : [...base, o]); };
    const list = allLabel ? ['All', ...opts] : opts;
    return <div className="flex flex-wrap gap-2">{list.map(o => { const on = o === 'All' ? isAll : (f as any)[k].includes(o); return <span key={o} className={`inline-flex items-center gap-2 h-9 px-3 rounded-lg border text-[12.5px] font-semibold cursor-pointer ${on ? 'border-blue-200 bg-blue-50 text-blue-600' : 'border-slate-200 bg-white text-slate-600'}`} onClick={() => toggle(o)}><span className={`w-4 h-4 rounded border ${on ? 'bg-blue-500 border-blue-500' : 'border-slate-300'} flex items-center justify-center`}>{on && <FiCheck className="w-2.5 h-2.5 text-white" />}</span>{o === 'All' ? allLabel : o}</span>; })}</div>;
  };
  // Multi-select for ID-based dropdowns (branches, departments, designations, leave types).
  const multiSelectIds = (k: string, items: any[], labelKey: string, idKey: string, placeholder: string) => (
    <MultiSelectDropdown
      value={(f as any)[k] || []}
      onChange={(v) => set(k, v)}
      items={items}
      labelKey={labelKey}
      idKey={idKey}
      placeholder={placeholder}
    />
  );
  const wfCheck = (k: string, label: string) => <div className="flex items-center gap-2.5 py-1.5"><span className={`w-4 h-4 rounded border flex items-center justify-center cursor-pointer ${(f as any)[k] ? 'bg-blue-500 border-blue-500' : 'border-slate-300'}`} onClick={() => set(k, !(f as any)[k])}>{(f as any)[k] && <FiCheck className="w-2.5 h-2.5 text-white" />}</span><span className="text-[12.5px] font-semibold text-slate-700">{label}</span></div>;

  // Fetch branches, departments, designations — pass sq directly as query string
  // (same pattern as TypeForm/RuleForm). The APIs resolve company scope server-side.
  useEffect(() => {
    const h = getAuthHeaders();
    const qs = sq ? `?${sq}` : '';
    Promise.all([
      fetch(`/api/branches${qs}`, { headers: h }).catch(() => null),
      fetch(`/api/departments${qs}`, { headers: h }).catch(() => null),
      fetch(`/api/designations${qs}`, { headers: h }).catch(() => null),
    ]).then(async ([b, d, dg]) => {
      if (b?.ok) { const data = await b.json(); setBranches(data.data || data.branches || []); }
      if (d?.ok) { const data = await d.json(); setDepartments(data.data || data.departments || []); }
      if (dg?.ok) { const data = await dg.json(); setDesignations(data.data || data.designations || []); }
    });
  }, [sq]);

  const handlePdfUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPdfError('');
    if (file.type !== 'application/pdf') { setPdfError('Only PDF files are allowed'); return; }
    if (file.size > 3 * 1024 * 1024) { setPdfError('File size must not exceed 3MB'); return; }
    const reader = new FileReader();
    reader.onload = () => { setPdfFile({ name: file.name, dataUrl: reader.result as string }); };
    reader.readAsDataURL(file);
  };

  const save = async () => {
    setTried(true);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      const body: any = {
        title: f.title, code: f.code, description: f.description, status: f.status, category: 'leave',
        effectiveDate: f.effectiveDate || null, expiryDate: f.expiryDate || null,
        // Scope fields — stored as JSON arrays in runtime columns
        empStatus: f.empStatus,
        branchIds: f.branchIds,
        departmentIds: f.departmentIds,
        designationIds: f.designationIds,
        gradeIds: f.gradeIds,
        leaveTypeIds: f.leaveTypeIds,
        creditMode: f.creditMode, creditDay: f.creditDay, roundOff: f.roundOff, yearStart: f.yearStart,
        approvalFlow: f.approval,
      };
      if (pdfFile) { body.fileUrl = pdfFile.dataUrl; body.fileName = pdfFile.name; body.fileMimeType = 'application/pdf'; body.fileSize = pdfFile.dataUrl.length; }
      if (editId) { body.id = editId; }
      const url = '/api/policies' + (sq ? `?${sq}` : '');
      const method = editId ? 'PUT' : 'POST';
      const res = await fetch(url, { method, headers: getAuthHeaders(), body: JSON.stringify(body) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Failed'); }
      toast.success(`Policy "${f.title}" saved`);
      onSaved();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed'); }
    finally { setSaving(false); }
  };

  return (
    <div>
      <div className="grid grid-cols-1 lg:grid-cols-[200px_1fr] gap-5 items-start">
        <nav className="hidden lg:block sticky top-4 bg-white border border-slate-100 rounded-2xl shadow-sm p-2">
          {[{id:'po-basic',l:'Policy details'},{id:'po-types',l:'Leave types'},{id:'po-who',l:'Applies to'},{id:'po-period',l:'Leave period'},{id:'po-credit',l:'Leave crediting'},{id:'po-doc',l:'Policy document'},{id:'po-flow',l:'Approval & workflow'}].map((it,i) => (
            <a key={it.id} className="flex items-center gap-2 px-2.5 py-2 rounded-lg text-[12.5px] font-semibold text-slate-600 cursor-pointer hover:bg-slate-50" onClick={() => document.getElementById(it.id)?.scrollIntoView({behavior:'smooth',block:'start'})}>
              <span className="w-5 h-5 rounded bg-slate-100 flex items-center justify-center text-[10.5px] font-extrabold text-slate-500">{i+1}</span>{it.l}
            </a>
          ))}
        </nav>
        <div>
          {/* Section 1: Policy details */}
          {sec(1,'Policy details','Name the policy so HR can recognise it.','po-basic',
            <div className="grid grid-cols-2 gap-x-6">
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Policy name<span className="text-red-500 ml-0.5">*</span></label><input className={`${inp} ${show('title')?'border-red-300 bg-red-50':''}`} value={f.title} onChange={e=>set('title',e.target.value)} placeholder="e.g. Staff Leave Policy 2026"/>{show('title')&&<div className="text-[11.5px] text-red-500 mt-1 font-semibold">{errs.title}</div>}</div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Policy code</label><input className={inp} value={f.code} onChange={e=>set('code',e.target.value)} placeholder="POL-STF-26"/></div>
              <div className="pt-3.5 col-span-2"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Description (Optional)</label><textarea className={`${inp} h-20 resize-vertical`} value={f.description} onChange={e=>set('description',e.target.value)} placeholder="Who is this policy for?"/></div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Status</label><div className="inline-flex bg-slate-100 rounded-lg p-0.5 gap-0.5">{['Draft','Active','Inactive'].map(o=><button key={o} type="button" className={`h-8 px-4 rounded-md text-[12.5px] font-bold ${f.status===o.toLowerCase()?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`} onClick={()=>set('status',o.toLowerCase())}>{o}</button>)}</div><p className="text-[11.5px] text-slate-500 mt-1">Draft policies are not applied to employees</p></div>
            </div>
          )}

          {/* Section 2: Leave types — one policy can cover multiple leave types */}
          {sec(2,'Leave types','Select which leave types this policy covers. One policy can be used for multiple leave types.','po-types',
            <div className="pt-3.5">
              <label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Applicable leave types</label>
              {types.filter(t => t.status === 'active').length === 0
                ? <p className="text-[12px] text-slate-400">No active leave types found. Create leave types in Step 1 first.</p>
                : multiSelectIds('leaveTypeIds', types.filter(t => t.status === 'active'), 'name', 'id', 'leave types')
              }
              <p className="text-[11.5px] text-slate-500 mt-2">Selected: {f.leaveTypeIds.length} leave type(s)</p>
            </div>
          )}

          {/* Section 3: Applies to — dynamic dropdowns from company APIs */}
          {sec(3,'Applies to','Employees matching ALL of these filters get this policy. Data is fetched from your company setup.','po-who',
            <div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Branches</label>{multiSelectIds('branchIds', branches, 'name', 'id', 'branches')}</div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Departments</label>{multiSelectIds('departmentIds', departments, 'name', 'id', 'departments')}</div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Designations</label>{multiSelectIds('designationIds', designations, 'title', 'id', 'designations')}</div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Grades</label>{multiSelectIds('gradeIds', grades, 'name', 'id', 'grades')}<p className="text-[11.5px] text-slate-500 mt-1">Grades are derived from designation levels (E1–M1). Manage them via <a href="/company/grades" className="text-blue-500 hover:underline">Company → Grades</a>.</p></div>
            </div>
          )}

          {/* Section 4: Leave period */}
          {sec(4,'Leave period','The leave accounting year — balances reset or carry forward at its end.','po-period',
            <div>
              <div className="grid grid-cols-3 gap-x-6">
                <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Leave year starts in</label><select className={inp} value={f.yearStart} onChange={e=>set('yearStart',e.target.value)}>{months.map(m=><option key={m}>{m}</option>)}</select></div>
                <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Effective from</label><input type="date" className={inp} value={f.effectiveDate} onChange={e=>set('effectiveDate',e.target.value)}/></div>
                <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Effective to</label><input type="date" className={inp} value={f.expiryDate} onChange={e=>set('expiryDate',e.target.value)}/></div>
              </div>
              <div className="flex gap-2.5 bg-blue-50 border border-blue-100 rounded-xl p-3 mt-3 text-[12.5px] text-blue-800"><FiInfo className="w-4 h-4 flex-shrink-0 mt-0.5"/><span>Leave year: <b>{f.yearStart} – {months[(months.indexOf(f.yearStart)+11)%12]}</b>. Year-end processing (carry forward, lapse, encashment) runs at the end of this period.</span></div>
            </div>
          )}

          {/* Section 5: Leave crediting */}
          {sec(5,'Leave crediting','When the leave balance is added to employee accounts.','po-credit',
            <div className="grid grid-cols-2 gap-x-6">
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Credit method</label><div className="inline-flex bg-slate-100 rounded-lg p-0.5 gap-0.5">{['Pro-rata monthly','Advance (on joining)'].map(o=><button key={o} type="button" className={`h-8 px-3.5 rounded-md text-[12px] font-bold ${f.creditMode===o?'bg-white text-slate-900 shadow-sm':'text-slate-500'}`} onClick={()=>set('creditMode',o)}>{o}</button>)}</div><p className="text-[11.5px] text-slate-500 mt-1">{f.creditMode==='Pro-rata monthly'?'Yearly entitlement ÷ 12, credited every month':'Full yearly entitlement credited upfront'}</p></div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Credited on</label><select className={inp} value={f.creditDay} onChange={e=>set('creditDay',e.target.value)}>{f.creditMode==='Pro-rata monthly'?<><option>First day of month</option><option>Last day of month</option><option>Specific date of month</option></>:<><option>On policy assignment</option><option>Start of leave year</option><option>Specific date</option></>}</select></div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Round off fractional days</label><select className={inp} value={f.roundOff} onChange={e=>set('roundOff',e.target.value)}><option>Nearest 0.5</option><option>Lower (0.5)</option><option>Higher (0.5)</option><option>Nearest whole day</option><option>No rounding</option></select><p className="text-[11.5px] text-slate-500 mt-1">e.g. 1.25 → 1.5 (nearest 0.5)</p></div>
              <div className="pt-3.5"><label className="block text-[12.5px] font-bold text-slate-800 mb-1.5">Balance scheduler start date</label><input type="date" className={inp} value={f.schedulerDate} onChange={e=>set('schedulerDate',e.target.value)}/><p className="text-[11.5px] text-slate-500 mt-1">First date the system credits leave automatically</p></div>
            </div>
          )}

          {/* Section 6: Policy document (PDF upload, max 3MB) */}
          {sec(6,'Policy document','Upload the policy PDF (max 3MB, PDF only)','po-doc',
            <div className="pt-3.5">
              <label className={`flex items-center gap-3 border-2 border-dashed rounded-xl p-4 cursor-pointer transition-colors ${pdfError?'border-red-300 bg-red-50':pdfFile?'border-emerald-400 bg-emerald-50':'border-slate-200 bg-slate-50 hover:border-blue-400 hover:bg-blue-50'}`}>
                <input type="file" accept="application/pdf" className="hidden" onChange={handlePdfUpload}/>
                <FiFileText className={`w-5 h-5 flex-shrink-0 ${pdfError?'text-red-400':pdfFile?'text-emerald-500':'text-slate-400'}`}/>
                <div className="flex-1 min-w-0">
                  <p className={`text-[13px] font-semibold truncate ${pdfError?'text-red-600':pdfFile?'text-emerald-700':'text-slate-600'}`}>{pdfFile?pdfFile.name:pdfError?pdfError:'Upload policy document (PDF only, max 3MB)'}</p>
                  <p className="text-[11px] text-slate-400 mt-0.5">{pdfFile?`${(pdfFile.dataUrl.length/1024).toFixed(0)} KB`:'Click to browse'}</p>
                </div>
                {pdfFile&&<button type="button" className="text-red-500 hover:text-red-700 p-1" onClick={e=>{e.preventDefault();setPdfFile(null);}}><FiX className="w-4 h-4"/></button>}
              </label>
              {pdfError&&<div className="text-[11.5px] text-red-500 mt-1.5 font-semibold">{pdfError}</div>}
            </div>
          )}
        </div>
      </div>
      <div className="sticky bottom-0 bg-slate-50/90 backdrop-blur border-t border-slate-200 py-3 flex gap-2.5 items-center z-5">
        <span className={'text-[12.5px] '+(Object.keys(errs).length&&tried?'text-red-500 font-semibold':'text-slate-500')}>{Object.keys(errs).length&&tried?Object.keys(errs).length+' required field(s) missing':<>Fields marked <b className="text-red-500">*</b> are required</>}</span>
        <span className="flex-1"/>
        <button className="h-10 px-4 rounded-xl border border-slate-200 bg-white text-[13px] font-bold hover:bg-slate-50" onClick={onCancel}>Cancel</button>
        <button className="h-10 px-5 rounded-xl bg-blue-600 text-white text-[13px] font-bold hover:bg-blue-700 shadow-md disabled:opacity-50" onClick={save} disabled={saving}>{saving?'Saving…':(editId?'Save changes':'Create policy')}</button>
      </div>
    </div>
  );
}
