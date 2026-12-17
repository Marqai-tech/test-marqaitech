'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import {
  FiUpload,
  FiDownload,
  FiFileText,
  FiCheckCircle,
  FiXCircle,
  FiAlertCircle,
  FiUsers,
  FiUserCheck,
  FiGlobe,
  FiX,
  FiEye,
  FiRefreshCw,
  FiHome,
  FiBriefcase,
  FiDatabase,
  FiKey,
} from 'react-icons/fi';
import toast from 'react-hot-toast';

/* ──────────────────────────────────────────────
   Types
   ────────────────────────────────────────────── */
interface BulkImportTabProps {
  module?: string;
}

interface ImportError {
  row: number;
  message: string;
}

interface ImportCredentialRow {
  row: number;
  employeeId: string;
  name: string;
  email: string;
  role: string;
  password: string;
  emailSent: boolean;
  emailError?: string;
}

interface ImportResult {
  success: number;
  failed: number;
  created?: number;
  updated?: number;
  errors: ImportError[];
  credentials?: ImportCredentialRow[];
  total: number;
  module: string;
  companyName?: string | null;
}

interface ImportCompany {
  id: string;
  name: string;
  code: string | null;
  status: string;
  employeeCount: number;
  isPrimary: boolean;
}

interface ReviewRow {
  row: number;
  status: 'new' | 'update' | 'error';
  fields: Record<string, string>;
  company: { id: string; name: string; matchedFrom: 'row' | 'selected' } | null;
  companyRaw: string | null;
  dbMatch: { department: string | null; designation: string | null; existingName: string | null };
  messages: string[];
}

interface PreviewResult {
  module: string;
  total: number;
  companyId: string;
  companyName: string;
  summary: { new: number; update: number; error: number };
  rows: ReviewRow[];
}

/* ──────────────────────────────────────────────
   Module Definitions
   ────────────────────────────────────────────── */
const modules = [
  { key: 'employees', label: 'Employees', icon: <FiUsers />, description: 'Import employee records with personal, employment, and bank details' },
  { key: 'departments', label: 'Departments', icon: <FiBriefcase />, description: 'Import department codes and names' },
  { key: 'designations', label: 'Designations', icon: <FiUserCheck />, description: 'Import job titles, grades, and salary bands' },
  { key: 'branches', label: 'Branches', icon: <FiGlobe />, description: 'Import office locations and addresses' },
  // Task 64: removed 'leave-types' and 'salary-structures' — they belong to
  // the Leave module and Payroll module respectively, not the Employee module.
  // The Bulk Import page now lives at /employees/bulk-import (Employee module)
  // so only employee-related entities are listed here.
];

// Columns shown in the review table, per module (keys map into ReviewRow.fields)
const REVIEW_COLUMNS: Record<string, string[]> = {
  employees: ['Employee ID', 'Name', 'Email', 'Department', 'Designation'],
  departments: ['Name', 'Code'],
  designations: ['Title', 'Department', 'Grade'],
  branches: ['Name', 'Code', 'City'],
};

/* ──────────────────────────────────────────────
   Auth Helper
   ────────────────────────────────────────────── */
function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/* ──────────────────────────────────────────────
   BulkImportTab Component
   ────────────────────────────────────────────── */
export default function BulkImportTab({ module: initialModule = 'employees' }: BulkImportTabProps) {
  const [selectedModule, setSelectedModule] = useState(initialModule);
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /* ── Company scope (default = the logged-in admin's own company; ALL their
        companies when the employee record is mapped to several) ── */
  const [companies, setCompanies] = useState<ImportCompany[]>([]);
  const [companiesLoading, setCompaniesLoading] = useState(true);
  const [companySource, setCompanySource] = useState<'employee' | 'tenant'>('tenant');
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');

  /* ── Review step (DB-backed preview before writing anything) ── */
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [showAllRows, setShowAllRows] = useState(false);

  const currentModule = modules.find(m => m.key === selectedModule) || modules[0];
  const selectedCompany = companies.find(c => c.id === selectedCompanyId) || null;

  /* ── Load companies for the logged-in admin ── */
  const loadCompanies = useCallback(async () => {
    setCompaniesLoading(true);
    try {
      const response = await fetch('/api/import/companies', { headers: getAuthHeaders() });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to load companies');
      const list: ImportCompany[] = data.companies || [];
      setCompanies(list);
      setCompanySource(data.source || 'tenant');
      setSelectedCompanyId(data.defaultCompanyId || list[0]?.id || '');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to load companies';
      toast.error(message);
    } finally {
      setCompaniesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCompanies();
  }, [loadCompanies]);

  /* ── File Validation ── */
  const validateAndSetFile = (f: File) => {
    const validExtensions = ['.xlsx', '.xls'];
    const ext = f.name.substring(f.name.lastIndexOf('.')).toLowerCase();
    if (!validExtensions.includes(ext)) {
      toast.error('Invalid file type. Please upload .xlsx or .xls files only.');
      return;
    }
    setFile(f);
    setImportResult(null);
    setPreview(null);
  };

  /* ── Drag & Drop Handlers ── */
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile) {
      validateAndSetFile(droppedFile);
    }
  }, []);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (selected) {
      validateAndSetFile(selected);
    }
  };

  const removeFile = () => {
    setFile(null);
    setImportResult(null);
    setPreview(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  /* ── Download Template ── */
  const handleDownloadTemplate = async () => {
    setDownloading(true);
    try {
      const headers = getAuthHeaders();
      const response = await fetch(`/api/import/template?module=${selectedModule}`, { headers });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to download template');
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${selectedModule}-import-template.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      toast.success('Template downloaded successfully');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to download template';
      toast.error(message);
    } finally {
      setDownloading(false);
    }
  };

  /* ── REVIEW: validate every row against the DB before importing ── */
  const handleReview = async () => {
    if (!file) {
      toast.error('Please select a file first');
      return;
    }
    if (!selectedCompanyId) {
      toast.error('Please select a company first');
      return;
    }
    setReviewing(true);
    setPreview(null);
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('module', selectedModule);
      formData.append('companyId', selectedCompanyId);

      const response = await fetch('/api/import/preview', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: formData,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to review import file');

      setPreview(data);
      setShowAllRows(false);
      if (data.summary?.error > 0) {
        toast(`Review complete: ${data.summary.error} row(s) will be skipped — check the details below`, { icon: '⚠️' });
      } else {
        toast.success(`Review complete: ${data.summary.new} new, ${data.summary.update} update(s)`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to review import file';
      toast.error(message);
    } finally {
      setReviewing(false);
    }
  };

  /* ── CONFIRM: upload & import into the selected company ── */
  const handleUpload = async () => {
    if (!file) {
      toast.error('Please select a file first');
      return;
    }
    if (!selectedCompanyId) {
      toast.error('Please select a company first');
      return;
    }
    setUploading(true);
    setImportResult(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('module', selectedModule);
      formData.append('companyId', selectedCompanyId);

      const headers = getAuthHeaders();
      const response = await fetch('/api/import/bulk', {
        method: 'POST',
        headers,
        body: formData,
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Import failed');
      }

      setImportResult(data);
      setPreview(null);

      if (data.failed === 0) {
        toast.success(`Successfully imported ${data.success} ${currentModule.label.toLowerCase()} records into ${data.companyName || 'the company'}`);
      } else if (data.success > 0) {
        toast(`Partially imported: ${data.success} succeeded, ${data.failed} failed`, { icon: '⚠️' });
      } else {
        toast.error(`Import failed: all ${data.failed} records had errors`);
      }

      // Refresh company employee counts after import
      loadCompanies();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Import failed';
      toast.error(message);
    } finally {
      setUploading(false);
    }
  };

  /* ── Render ── */
  const reviewColumns = REVIEW_COLUMNS[selectedModule] || Object.keys(preview?.rows[0]?.fields || {});

  return (
    <div className="space-y-4">
      {/* Module Selector */}
      <div className="thb-card">
        <div className="p-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-green-50 flex items-center justify-center text-green-500">
              <FiFileText className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-thb-text-primary">Select Module</h3>
              <p className="text-xs text-thb-text-muted">Choose which module data to import</p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {modules.map(mod => (
              <button
                key={mod.key}
                onClick={() => {
                  setSelectedModule(mod.key);
                  setFile(null);
                  setImportResult(null);
                  setPreview(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className={`flex flex-col items-center gap-1.5 p-3 rounded-lg border transition-all text-center ${
                  selectedModule === mod.key
                    ? 'border-green-500 bg-green-50/50 text-green-600 shadow-sm'
                    : 'border-thb-border/50 hover:border-thb-border hover:bg-slate-50 text-thb-text-muted'
                }`}
              >
                <span className={`text-lg ${selectedModule === mod.key ? 'text-green-500' : 'text-slate-400'}`}>
                  {mod.icon}
                </span>
                <span className="text-xs font-medium leading-tight">{mod.label}</span>
              </button>
            ))}
          </div>

          {currentModule && (
            <div className="mt-3 p-3 rounded-lg bg-slate-50 border border-thb-border/30">
              <p className="text-xs text-thb-text-muted">{currentModule.description}</p>
            </div>
          )}
        </div>
      </div>

      {/* Company Selector — defaults to the logged-in admin's own company;
          when the admin belongs to multiple companies all of them are listed */}
      <div className="thb-card">
        <div className="p-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center text-blue-500">
              <FiHome className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-thb-text-primary">Import Into Company</h3>
              <p className="text-xs text-thb-text-muted">
                {companiesLoading
                  ? 'Resolving your companies…'
                  : companySource === 'employee'
                    ? companies.length > 1
                      ? 'You belong to multiple companies — pick one below'
                      : 'Defaulted to your own company'
                    : 'All companies in your organisation'}
              </p>
            </div>
            {selectedCompany?.isPrimary && (
              <span className="ml-auto thb-badge text-emerald-600 bg-emerald-50 border-emerald-200/60 shrink-0">Your company</span>
            )}
          </div>

          {companiesLoading ? (
            <div className="h-9 rounded-lg bg-slate-100 animate-pulse" />
          ) : companies.length === 0 ? (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200/60 text-xs text-amber-600">
              No companies found for your account. Create a company first — the Company Master is empty.
            </div>
          ) : (
            <div className="space-y-2">
              <select
                value={selectedCompanyId}
                onChange={(e) => {
                  setSelectedCompanyId(e.target.value);
                  setPreview(null);
                }}
                className="w-full sm:max-w-md px-3 py-2 rounded-lg border border-thb-border/60 bg-white text-sm text-thb-text-primary focus:outline-none focus:ring-2 focus:ring-green-500/30 focus:border-green-400"
              >
                {companies.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}{c.code ? ` (${c.code})` : ''} — {c.employeeCount} employee{c.employeeCount === 1 ? '' : 's'}{c.isPrimary ? ' ★' : ''}
                  </option>
                ))}
              </select>
              {selectedCompany && (
                <p className="text-xs text-thb-text-muted flex items-center gap-1.5">
                  <FiDatabase className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  Rows without a company column are imported into <span className="font-medium text-thb-text-primary">{selectedCompany.name}</span>; a “companyName” column is matched against the Company Master.
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* File Upload Area */}
      <div className="thb-card">
        <div className="p-6">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-500">
              <FiUpload className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-thb-text-primary">Upload File</h3>
              <p className="text-xs text-thb-text-muted">Drag & drop or click to select an Excel file</p>
            </div>
          </div>

          {/* Drop Zone */}
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`relative border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all ${
              isDragging
                ? 'border-green-500 bg-green-50/30'
                : file
                  ? 'border-emerald-400 bg-emerald-50/30'
                  : 'border-thb-border/50 hover:border-green-300 hover:bg-slate-50/50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={handleFileSelect}
              className="hidden"
            />

            {file ? (
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-xl bg-emerald-100 flex items-center justify-center text-emerald-500">
                  <FiFileText className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-sm font-medium text-thb-text-primary">{file.name}</p>
                  <p className="text-xs text-thb-text-muted">{(file.size / 1024).toFixed(1)} KB</p>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFile();
                  }}
                  className="mt-1 p-1.5 rounded-lg hover:bg-red-50 text-red-400 hover:text-red-500 transition-colors"
                >
                  <FiX className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center text-slate-400">
                  <FiUpload className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-sm font-medium text-thb-text-primary">
                    {isDragging ? 'Drop your file here' : 'Drop your Excel file here, or click to browse'}
                  </p>
                  <p className="text-xs text-thb-text-muted mt-1">Supports .xlsx and .xls files</p>
                </div>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mt-4">
            <button
              onClick={handleDownloadTemplate}
              disabled={downloading}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-thb-border/50 text-sm font-medium text-thb-text-primary hover:bg-slate-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {downloading ? (
                <div className="animate-spin w-4 h-4 border-2 border-slate-400 border-t-transparent rounded-full" />
              ) : (
                <FiDownload className="w-4 h-4" />
              )}
              {downloading ? 'Downloading...' : 'Download Template'}
            </button>

            <button
              onClick={handleReview}
              disabled={reviewing || !file || !selectedCompanyId}
              className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg border border-emerald-500 text-emerald-600 text-sm font-medium hover:bg-emerald-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {reviewing ? (
                <div className="animate-spin w-4 h-4 border-2 border-emerald-500 border-t-transparent rounded-full" />
              ) : (
                <FiEye className="w-4 h-4" />
              )}
              {reviewing ? 'Reviewing…' : 'Review Import'}
            </button>

            <button
              onClick={handleUpload}
              disabled={uploading || !file || !selectedCompanyId}
              className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg bg-green-500 text-white text-sm font-medium hover:bg-green-600 shadow-sm shadow-green-500/25 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {uploading ? (
                <div className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full" />
              ) : (
                <FiUpload className="w-4 h-4" />
              )}
              {uploading ? 'Importing...' : 'Import Now'}
            </button>
          </div>
        </div>
      </div>

      {/* ── Review (DB-backed preview, read-only) ── */}
      {preview && (
        <div className="thb-card">
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center text-blue-500">
                <FiDatabase className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-thb-text-primary">Review Before Import</h3>
                <p className="text-xs text-thb-text-muted">
                  {preview.total} row(s) checked against the database for {selectedCompany?.name || preview.companyName}
                </p>
              </div>
              <button
                onClick={handleReview}
                disabled={reviewing}
                className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-thb-border/50 text-xs font-medium text-thb-text-secondary hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                <FiRefreshCw className={`w-3.5 h-3.5 ${reviewing ? 'animate-spin' : ''}`} />
                Refresh review
              </button>
            </div>

            {/* Summary chips */}
            <div className="grid grid-cols-3 gap-3 mb-4">
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200/50 text-center">
                <p className="text-lg font-bold text-emerald-600">{preview.summary.new}</p>
                <p className="text-xs text-emerald-600/70">New records</p>
              </div>
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200/50 text-center">
                <p className="text-lg font-bold text-amber-600">{preview.summary.update}</p>
                <p className="text-xs text-amber-600/70">Updates existing</p>
              </div>
              <div className="p-3 rounded-lg bg-red-50 border border-red-200/50 text-center">
                <p className="text-lg font-bold text-red-600">{preview.summary.error}</p>
                <p className="text-xs text-red-600/70">Will be skipped</p>
              </div>
            </div>

            {/* Review table */}
            <div className="overflow-x-auto border border-thb-border/40 rounded-lg scrollbar-thin">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 text-thb-text-muted">
                    <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Row</th>
                    {reviewColumns.map(col => (
                      <th key={col} className="px-3 py-2 text-left font-semibold whitespace-nowrap">{col}</th>
                    ))}
                    <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Company (matched)</th>
                    <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">In DB</th>
                    <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">Status</th>
                    <th className="px-3 py-2 text-left font-semibold">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-thb-border/30">
                  {(showAllRows ? preview.rows : preview.rows.slice(0, 25)).map(r => (
                    <tr key={r.row} className="align-top">
                      <td className="px-3 py-2 text-thb-text-muted whitespace-nowrap">{r.row}</td>
                      {reviewColumns.map(col => (
                        <td key={col} className="px-3 py-2 text-thb-text-primary whitespace-nowrap">{r.fields[col] || '—'}</td>
                      ))}
                      <td className="px-3 py-2 whitespace-nowrap">
                        {r.company ? (
                          <span className={`inline-flex items-center gap-1 ${r.company.matchedFrom === 'row' ? 'text-blue-600' : 'text-thb-text-secondary'}`}>
                            {r.company.name}
                            {r.company.matchedFrom === 'row' && (
                              <span className="thb-badge text-blue-600 bg-blue-50 border-blue-200/50">master</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-red-500">{r.companyRaw || '—'}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-thb-text-secondary">
                        {r.dbMatch.existingName ? (
                          <span className="text-amber-600" title="Existing record found">{r.dbMatch.existingName}</span>
                        ) : r.status === 'new' ? (
                          <span className="text-thb-text-muted">not found</span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {r.status === 'new' && (
                          <span className="thb-badge text-emerald-600 bg-emerald-50 border-emerald-200/50">New</span>
                        )}
                        {r.status === 'update' && (
                          <span className="thb-badge text-amber-600 bg-amber-50 border-amber-200/50">Update</span>
                        )}
                        {r.status === 'error' && (
                          <span className="thb-badge text-red-600 bg-red-50 border-red-200/50">Error</span>
                        )}
                      </td>
                      <td className="px-3 py-2 max-w-xs">
                        <div className="space-y-0.5">
                          {r.messages.map((m, idx) => (
                            <p key={idx} className={r.status === 'error' ? 'text-red-500' : 'text-thb-text-muted'}>{m}</p>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {preview.rows.length > 25 && (
              <button
                onClick={() => setShowAllRows(v => !v)}
                className="mt-3 text-xs font-medium text-emerald-600 hover:text-emerald-700"
              >
                {showAllRows ? 'Show fewer rows' : `Show all ${preview.rows.length} rows`}
              </button>
            )}

            {/* Confirm bar */}
            <div className="flex flex-col sm:flex-row items-center gap-3 mt-4 p-3 rounded-lg bg-slate-50 border border-thb-border/30">
              <p className="text-xs text-thb-text-muted flex-1">
                {preview.summary.error > 0
                  ? `${preview.summary.error} row(s) will be skipped at import time; the remaining ${preview.total - preview.summary.error} will be processed into ${selectedCompany?.name}.`
                  : `All ${preview.total} row(s) look valid and will be imported into ${selectedCompany?.name}.`}
              </p>
              <button
                onClick={handleUpload}
                disabled={uploading || preview.total === preview.summary.error}
                className="flex items-center justify-center gap-2 px-5 py-2 rounded-lg bg-green-500 text-white text-sm font-medium hover:bg-green-600 shadow-sm shadow-green-500/25 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
              >
                {uploading ? (
                  <div className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full" />
                ) : (
                  <FiCheckCircle className="w-4 h-4" />
                )}
                {uploading ? 'Importing...' : 'Confirm & Import'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Results */}
      {importResult && (
        <div className="thb-card">
          <div className="p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                importResult.failed === 0
                  ? 'bg-emerald-50 text-emerald-500'
                  : importResult.success > 0
                    ? 'bg-amber-50 text-amber-500'
                    : 'bg-red-50 text-red-500'
              }`}>
                {importResult.failed === 0 ? (
                  <FiCheckCircle className="w-5 h-5" />
                ) : importResult.success > 0 ? (
                  <FiAlertCircle className="w-5 h-5" />
                ) : (
                  <FiXCircle className="w-5 h-5" />
                )}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-thb-text-primary">Import Results</h3>
                <p className="text-xs text-thb-text-muted">
                  {importResult.total} total records processed for {modules.find(m => m.key === importResult.module)?.label || importResult.module}
                  {importResult.companyName ? ` — imported into ${importResult.companyName}` : ''}
                </p>
              </div>
            </div>

            {/* Stats Cards */}
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-3 mb-4">
              <div className="p-3 rounded-lg bg-slate-50 border border-thb-border/30 text-center">
                <p className="text-lg font-bold text-thb-text-primary">{importResult.total}</p>
                <p className="text-xs text-thb-text-muted">Total</p>
              </div>
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200/50 text-center">
                <p className="text-lg font-bold text-emerald-600">{importResult.success}</p>
                <p className="text-xs text-emerald-600/70">Succeeded</p>
              </div>
              <div className="p-3 rounded-lg bg-red-50 border border-red-200/50 text-center">
                <p className="text-lg font-bold text-red-600">{importResult.failed}</p>
                <p className="text-xs text-red-600/70">Failed</p>
              </div>
              {typeof importResult.updated === 'number' && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200/50 text-center">
                  <p className="text-lg font-bold text-amber-600">{importResult.updated}</p>
                  <p className="text-xs text-amber-600/70">Updated existing</p>
                </div>
              )}
            </div>

            {/* Login credentials created by this import */}
            {importResult.credentials && importResult.credentials.length > 0 && (
              <div>
                <div className="flex items-center gap-2 mb-2 flex-wrap">
                  <FiKey className="w-4 h-4 text-indigo-500" />
                  <h4 className="text-xs font-semibold text-thb-text-primary">New Login Accounts</h4>
                  <span className="thb-badge text-indigo-600 bg-indigo-50 border-indigo-200/50">
                    {importResult.credentials.length} account{importResult.credentials.length !== 1 ? 's' : ''}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    First login opens the Complete-Profile screen; access per role follows Employees → Settings.
                  </span>
                </div>
                <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
                  {importResult.credentials.map((c, idx) => (
                    <div key={idx} className="p-2.5 rounded-lg bg-indigo-50/50 border border-indigo-100/60 text-xs">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-medium text-slate-700">
                          {c.name || c.email} <span className="text-slate-400">· Row {c.row} · role: {c.role}</span>
                        </span>
                        <span className={`thb-badge ${c.emailSent ? 'text-emerald-600 bg-emerald-50 border-emerald-200/50' : 'text-amber-600 bg-amber-50 border-amber-200/50'}`}>
                          {c.emailSent ? 'Welcome email sent' : 'Email NOT delivered'}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center gap-3 flex-wrap text-slate-600">
                        <span>Email: <b className="text-slate-800">{c.email}</b></span>
                        <span>Temp password: <b className="text-slate-800 font-mono">{c.password}</b></span>
                        <button
                          type="button"
                          className="text-indigo-600 underline underline-offset-2 hover:text-indigo-700"
                          onClick={() => {
                            try {
                              navigator.clipboard.writeText(`Email: ${c.email}\nPassword: ${c.password}`);
                              alert('Credentials copied to clipboard');
                            } catch { /* clipboard unavailable */ }
                          }}
                        >
                          copy
                        </button>
                      </div>
                      {!c.emailSent && c.emailError && (
                        <div className="mt-1 text-[11px] text-amber-600">{c.emailError}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Error List */}
            {importResult.errors && importResult.errors.length > 0 && (
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <FiXCircle className="w-4 h-4 text-red-500" />
                  <h4 className="text-xs font-semibold text-thb-text-primary">Error Details</h4>
                  <span className="thb-badge text-red-600 bg-red-50 border-red-200/50">{importResult.errors.length} error{importResult.errors.length !== 1 ? 's' : ''}</span>
                </div>
                <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
                  {importResult.errors.map((err, idx) => (
                    <div key={idx} className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50/50 border border-red-100/50 text-xs">
                      <FiAlertCircle className="w-3.5 h-3.5 text-red-400 mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <span className="font-medium text-red-600">Row {err.row}:</span>{' '}
                        <span className="text-red-500">{err.message}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Success message when all passed */}
            {importResult.failed === 0 && importResult.success > 0 && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-emerald-50 border border-emerald-200/50">
                <FiCheckCircle className="w-4 h-4 text-emerald-500 shrink-0" />
                <p className="text-xs text-emerald-600 font-medium">
                  All {importResult.success} records imported successfully{importResult.companyName ? ` into ${importResult.companyName}` : ''}!
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
