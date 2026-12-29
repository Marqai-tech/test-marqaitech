'use client';
/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed dashboard page: employee / API payloads are consumed as any (same pattern as the other employees module pages) */
import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Field, Input, Select, Textarea, Grid,
  Section, Radio, Check, Timeline, Modal, toast, getAuthHeaders, apiUrl, useCompanyOptions,
  useCompanyOptionsWithIds, useEmployeeOptions, useEmployeeMasters,
} from '@/components/emp-ui';
import { filterDesignationsForMove, isMoveEligibleEmployee } from '@/lib/transfer-move-rules';
import '../emp-styles.css';

// BUG_521 — 'Inter-company' removed (single company per tenant now).
const TRANSFER_TYPES = ['Inter-branch', 'Inter-department', 'Change of manager', 'Project to Project', 'Promotion with transfer'];
// HRMS_BUG_296 — Project-to-Project transfer type (same string the API matches, case-insensitive).
const PROJECT_TRANSFER_TYPE = 'Project to Project';
const PROMO_REASONS = ['Annual appraisal', 'Performance', 'Business requirement', 'Skill / competency upgrade', 'Role expansion', 'Manager recommendation'];

// BUG_318 (user note: "we r not entering ctc details … it is showing 0") —
// a missing CTC must read 'Not provided', never ₹0 / '—'.
const fmtCtc = (n: any) => {
  const v = parseFloat(n);
  if (!v || isNaN(v)) return 'Not provided';
  return '₹ ' + v.toLocaleString('en-IN');
};

const todayStr = () => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

/* ─── BUG_522 — helpers for the engine-backed Approval Flow panel ─── */
const stepSub = (s: any) => {
  const base = s.status === 'approved'
    ? (s.comments ? `Approved · ${s.comments}` : 'Approved')
    : s.status === 'rejected'
      ? (s.comments ? `Rejected · ${s.comments}` : 'Rejected')
      : s.status === 'pending'
        ? 'Awaiting decision'
        : s.status === 'skipped' ? 'Skipped' : 'Not started';
  return s.viaProxy && s.status === 'approved' ? `${base} (via proxy)` : base;
};

const flowItems = (req: any, configuredTiers: any[]) => {
  if (req && Array.isArray(req.steps) && req.steps.length) {
    return req.steps.map((s: any) => ({
      t: `Level ${s.levelNo} — ${s.approverLabel || 'Approver'}`,
      s: stepSub(s),
      state: s.status === 'approved' ? 'done' : s.status === 'pending' ? 'cur' : '',
    }));
  }
  if (configuredTiers.length) return configuredTiers.map((t: any) => ({ t: t.label, s: 'Not started' }));
  // BUG_513 — a transfer cannot start without a configured workflow; the API answers 409.
  return [{ t: 'Not configured', s: 'Configure the Transfer approval workflow in Approval Workflow Settings — transfers cannot be submitted until then' }];
};

const statusTone = (t: any) => {
  const label = String(t.statusLabel || t.status || '').toLowerCase();
  if (label.startsWith('approved')) return 'green';
  if (label.startsWith('rejected')) return 'red';
  if (label.startsWith('pending')) return 'amber';
  return 'gray';
};

export default function TransferPage() {
  const [type, setType] = useState('Inter-branch');
  const [selectedEmpOpt, setSelectedEmpOpt] = useState('');
  // BUG-EMP-004 (UX flow) — picking "Promotion with transfer" hands the
  // proposal over to the dedicated Promotion module, preloaded with the
  // selected employee, instead of duplicating the promotion form here.
  const router = useRouter();
  const [rp, setRp] = useState<any>({});
  const [transfers, setTransfers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  const { departments, branches, designations } = useCompanyOptions();
  const { departments: deptObjs, branches: branchObjs, designations: desigObjs } = useCompanyOptionsWithIds();
  // BUG_316 — empOptions is rebuilt locally from ACTIVE employees only
  // (moveCandidates below); managers/employees stay for the manager + name
  // resolution used by the reportee and policy panels.
  const { managers, employees } = useEmployeeOptions();
  // BUG_516/BUG_521 — grade & cost centre come from the Employee Configuration
  // masters API — no hardcoded lists.
  const { names: gradeOptions } = useEmployeeMasters('grade');
  const { names: costCentres } = useEmployeeMasters('cost_center');
  const isPromotion = type === 'Promotion with transfer';
  // HRMS_BUG_296 — Project to Project: from/to project + effective date + approval.
  const isProjectTransfer = type === PROJECT_TRANSFER_TYPE;
  const [projects, setProjects] = useState<any[]>([]);
  const [currentProject, setCurrentProject] = useState<any>(null);
  const [toProject, setToProject] = useState('');
  const toProjectObj = projects.find((p: any) => p.name === toProject) || null;

  // BUG_282 fix: track relocation choice so the allowance field can be
  // enabled only when relocation is required.
  const [relocationRequired, setRelocationRequired] = useState('No');
  // New-assignment dropdowns are wired to state so the submitted payload
  // actually carries what HR picked (previously the values were lost).
  const [newAssign, setNewAssign] = useState<any>({});
  // Transfer details (previously uncontrolled inputs → never submitted).
  const [effDate, setEffDate] = useState('');
  const [xferReason, setXferReason] = useState('Business requirement');
  const [remarks, setRemarks] = useState('');
  // BUG_516 — inline per-field validation errors (client + server messages).
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // ─── Promotion form state (Transfer Type = Promotion with transfer) ───
  const [pGrade, setPGrade] = useState('');
  const [pReason, setPReason] = useState('');
  const [pSalaryRev, setPSalaryRev] = useState('No');
  const [pRevisedCtc, setPRevisedCtc] = useState('');
  const [pAllowance, setPAllowance] = useState('');
  const [pRemarks, setPRemarks] = useState('');
  const [pLetter, setPLetter] = useState(true);
  const [pNotifyMgr, setPNotifyMgr] = useState(true);
  const [pApplyCtc, setPApplyCtc] = useState(true);
  const [pUpdateRecord, setPUpdateRecord] = useState(true);

  // BUG_519 — the four on-approval options must actually reach the API.
  const [oLetter, setOLetter] = useState(true);
  const [oNotifyMgr, setONotifyMgr] = useState(true);
  const [oPolicies, setOPolicies] = useState(true);
  const [oMoveReportees, setOMoveReportees] = useState(true);
  // BUG_518 — reportee options (wired through to the API + engine meta).
  const [movePendingApprovals, setMovePendingApprovals] = useState(true);
  const [notifyReporteesEmail, setNotifyReporteesEmail] = useState(true);

  // BUG_517 — server-resolved current assignment (names from the DB record).
  const [current, setCurrent] = useState<any>(null);
  // BUG_518 — direct reports of the selected employee (server query).
  const [reportees, setReportees] = useState<any[]>([]);
  // BUG_520 — leave/attendance policy masters + auto-map suggestion.
  const [policiesInfo, setPoliciesInfo] = useState<any>(null);
  const [policySel, setPolicySel] = useState<any>({});
  // BUG_520 — balance / cut-off choices (stored in the engine request meta).
  const [balanceOpt, setBalanceOpt] = useState('Carry forward (pro-rated)');
  const [attCutOff, setAttCutOff] = useState('Effective date');
  const [pendingLeaveOpt, setPendingLeaveOpt] = useState('Re-route to new approver');

  // BUG_522 — configured workflow + live engine request for the panel.
  const [flow, setFlow] = useState<any>(null);
  const [flowReq, setFlowReq] = useState<any>(null);
  const [letterModal, setLetterModal] = useState<{ title: string; content: string } | null>(null);
  // BUG_316 — server-filtered movable employees (active + joined + no
  // pending/approved termination or resignation, NOT EXISTS in the API).
  const [eligible, setEligible] = useState<any[]>([]);
  // BUG_318 (user note) — the real current CTC comes from the compensation
  // API (EmployeeCompensation history); employeeSalary is the fallback.
  const [compCtc, setCompCtc] = useState<number | null>(null);

  const loadTransfers = () => {
    setLoading(true);
    fetch(apiUrl('/api/employees/transfer?limit=50&workflow=1'), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        const list = d.transfers || d.data || d.items || [];
        setTransfers(list);
        // BUG_316 — active employees only in the picker (server NOT EXISTS).
        setEligible(Array.isArray(d.eligibleEmployees) ? d.eligibleEmployees : []);
        setLoading(false);
        // BUG_522 — the panel shows the CONFIGURED workflow levels even before
        // an employee is selected, and mirrors the newest request that runs on
        // the engine (live status per level) once a transfer exists.
        if (d.approvalFlow) setFlow(d.approvalFlow);
        const withApproval = list.find((t: any) => t.approval);
        setFlowReq(withApproval?.approval || null);
      })
      .catch(() => setLoading(false));
  };

  // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load sets the loading flag synchronously (same pattern as the other employees pages)
  useEffect(() => { loadTransfers(); }, []);

  const parseOption = (opt: string) => {
    const idx = opt.lastIndexOf(' · ');
    if (idx < 0) return { name: opt, id: '' };
    return { name: opt.slice(0, idx), id: opt.slice(idx + 3) };
  };

  const parsed = selectedEmpOpt ? parseOption(selectedEmpOpt) : null;
  // BUG_316 — the picker offers ACTIVE employees only: the server list when it
  // answered, otherwise the client-side mirror of the same rule.
  // BUG-TRANSFER-PICKER-NULL — the server eligible rows come shaped
  // {id, code, name, designation, department, branch, salary, dateOfJoining}
  // while the /api/employees rows are {firstName, lastName, employeeId, …}.
  // The old mapping read only the second shape, so every server row produced
  // an empty label (" · <id>") that was filtered out — the Select Employee
  // dropdown rendered nothing on tenants whose DB returns the eligible list.
  // Normalize BOTH shapes into one enriched row so every consumer below
  // (options, selection matcher, panels, submit payload) keeps working.
  const moveCandidates = useMemo(() => {
    const src = eligible.length ? eligible : employees.filter((e: any) => isMoveEligibleEmployee(e));
    return src.map((e: any) => {
      const nm = `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim() || String(e.name || '').trim();
      const code = String(e.employeeId || e.code || '').trim();
      const wrap = (v: any, key: string) => {
        if (v && typeof v === 'object') return v;
        if (!v) return v;
        return { [key]: String(v) };
      };
      return {
        ...e,
        firstName: nm,
        lastName: '',
        employeeId: code || (e.id || ''),
        designation: wrap(e.designation, 'title'),
        department: wrap(e.department, 'name'),
        branch: wrap(e.branch, 'name'),
      };
    }).filter((e: any) => !!e.id);
  }, [eligible, employees]);
  const empOptions = useMemo(
    () => moveCandidates.map((e: any) => `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim() + ' · ' + (e.employeeId || e.code || e.id || '')).filter((x: string) => !x.startsWith(' · ')),
    [moveCandidates],
  );
  const selectedEmp = parsed
    ? (moveCandidates.find((e: any) => {
        const eid = String(e.employeeId || e.code || e.id || '');
        const ename = `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim() || String(e.name || '').trim();
        return (parsed.id && eid === parsed.id) || (parsed.name && ename === parsed.name);
      }) || null)
    : null;

  const selName = selectedEmp ? `${(selectedEmp.firstName || '').trim()} ${(selectedEmp.lastName || '').trim()}`.trim() || String(selectedEmp.name || '').trim() : '';

  // Full employee record (grade / salary live in extra DB columns returned by
  // the detail API, not by the list endpoint).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the selection is cleared is intentional
    if (!selectedEmp?.id) { setDetail(null); return; }
    let cancelled = false;
    fetch(apiUrl(`/api/employees/${selectedEmp.id}`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => { if (!cancelled) setDetail(d.employee || d); })
      .catch(() => { if (!cancelled) setDetail(null); });
    // BUG_318 (user note) — load the REAL current CTC from the compensation
    // service (active EmployeeCompensation row), employeeSalary as fallback.
    // A missing CTC stays null → the UI reads 'Not provided', never ₹0.
    fetch(apiUrl(`/api/employees/${selectedEmp.id}/compensation`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(c => {
        if (cancelled) return;
        const eff = c?.effective || c?.active || null;
        const ctcNum = eff && eff.ctc != null && Number(eff.ctc) > 0 ? Number(eff.ctc) : null;
        setCompCtc(ctcNum);
      })
      .catch(() => { if (!cancelled) setCompCtc(null); });
    return () => { cancelled = true; setCompCtc(null); };
  }, [selectedEmp?.id]);

  // BUG_517/BUG_518/BUG_520/BUG_522 — everything about the selected employee
  // is loaded from the transfer API: real current assignment, leave balance,
  // direct reportees, policy mapping and the configured approval workflow.
  useEffect(() => {
    if (!selectedEmp?.id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the selection is cleared is intentional
      setCurrent(null); setReportees([]); setPoliciesInfo(null); setRp({});
      return;
    }
    let cancelled = false;
    fetch(apiUrl(`/api/employees/transfer?employeeId=${encodeURIComponent(selectedEmp.id)}&workflow=1`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        setCurrent(d.current || null);
        setReportees(d.reportees || []);
        setPoliciesInfo(d.policies || null);
        setFlow(d.approvalFlow || null);
        // HRMS_BUG_296 — current project (active allocation) + open projects for the picker.
        setCurrentProject(d.currentProject || null);
        setProjects(Array.isArray(d.projects) ? d.projects : []);
        setToProject('');
        setRp({});
      })
      .catch(() => {
        if (!cancelled) { setCurrent(null); setReportees([]); }
      });
    return () => { cancelled = true; };
  }, [selectedEmp?.id]);

  const mgrNameOf = (m: any) => `${(m?.firstName || '').trim()} ${(m?.lastName || '').trim()}`.trim();
  const managerOptions = useMemo(() => managers.filter((m: string) => m !== selName), [managers, selName]);
  const managerEmployeeByName = (name: string) =>
    employees.find((e: any) => mgrNameOf(e) === name) || null;

  // BUG_517 — the Current column prefers the server-resolved record
  // (department/designation/manager NAMES resolved from the ids).
  const dash = (v: any) => (v && v !== '—' ? v : '');
  const curDesig = dash(current?.designation) || selectedEmp?.designation?.title || selectedEmp?.designation || '';
  const curDept = dash(current?.department) || selectedEmp?.department?.name || '';
  const curBranch = dash(current?.branch) || selectedEmp?.branch?.name || '';
  const curMgr = dash(current?.reportingManager) || (selectedEmp?.reportingManager ? mgrNameOf(selectedEmp.reportingManager) : '');
  const curGrade = detail?.grade || '';
  // BUG_318 (user note) — the compensation row wins; the legacy salary column
  // is only the fallback. null means 'Not provided' (never ₹0).
  const curCtc = compCtc ?? (detail?.salary != null && Number(detail.salary) > 0 ? Number(detail.salary) : null);
  const curCostCentre = current?.costCenter || selectedEmp?.costCenter || '';

  // BUG_317 — LATERAL-only designation options for the New Designation
  // dropdown: same grade level as the current designation (the designation
  // master carries the level; seniority-keyword fallback when it does not).
  const curDesigLevel = useMemo(() => {
    const byId = selectedEmp?.designationId ? desigObjs.find((d: any) => d.id === selectedEmp.designationId) : null;
    if (byId && byId.level != null) return Number(byId.level);
    const byTitle = curDesig ? desigObjs.find((d: any) => d.title === curDesig) : null;
    if (byTitle && byTitle.level != null) return Number(byTitle.level);
    const lv = Number((selectedEmp as any)?.designationLevel);
    return Number.isFinite(lv) && lv > 0 ? lv : null;
  }, [desigObjs, selectedEmp?.designationId, selectedEmp?.designationLevel, curDesig]);
  const lateralDesignations = useMemo(
    // HRMS_BUG_572 — same grade LEVEL only (master level: 1 = Junior … 4+ =
    // Manager); the employee's own department is preferred when several rows
    // share a level. Titles are the option labels; the ids feed the payload.
    () => filterDesignationsForMove(desigObjs, { title: curDesig, level: curDesigLevel }, 'lateral', { departmentName: curDept }),
    [desigObjs, curDesig, curDesigLevel, curDept],
  );

  const idOf = (name: string, list: any[], key: string) =>
    (list.find((x: any) => x[key] === name)?.id) || null;

  const revisedCtcNum = parseFloat(pRevisedCtc);
  const incrementPct = useMemo(() => {
    if (pSalaryRev !== 'Yes' || !curCtc || !revisedCtcNum || isNaN(revisedCtcNum)) return null;
    return (((revisedCtcNum - Number(curCtc)) / Number(curCtc)) * 100).toFixed(1);
  }, [pSalaryRev, curCtc, revisedCtcNum]);

  /* BUG_516 — client validation: at least ONE changed assignment and an
     effective date of today or later, with inline errors beside the fields. */
  const currentValues: Record<string, string> = {
    'Department': curDept,
    'Designation': curDesig,
    'Branch': curBranch,
    'Reporting Manager': curMgr,
    'Cost Center': curCostCentre,
  };
  const changedRows = () =>
    Object.keys(currentValues).filter(l => (newAssign[l] || '').trim() !== '' && (newAssign[l] || '').trim() !== (currentValues[l] || '').trim());

  const validateForm = (): Record<string, string> => {
    const errs: Record<string, string> = {};
    if (!effDate) errs.transferDate = 'Effective date is required.';
    else if (effDate < todayStr()) errs.transferDate = 'Effective date must be today or later.';
    if (isProjectTransfer) {
      // HRMS_BUG_296 — the project move is the change: a target project is
      // required and must differ from the current one.
      if (!(toProject || '').trim()) errs.toProject = 'Select the project the employee moves to.';
      else if (currentProject?.id && toProjectObj && String(toProjectObj.id) === String(currentProject.id)) errs.toProject = 'The employee is already allocated to this project.';
    } else if (isPromotion) {
      if (!(newAssign['Designation'] || '').trim()) errs.designation = 'Select the promoted designation.';
      const anyChange = changedRows().length > 0 || (pSalaryRev === 'Yes' && revisedCtcNum > 0) || (newAssign['Grade / Level'] || '').trim() !== '';
      if (!anyChange) errs.assignments = 'Select at least one change — designation, grade, department, branch, reporting manager, CTC.';
    } else if (changedRows().length === 0) {
      errs.assignments = 'Select at least one new assignment — department, designation, branch, reporting manager or cost centre must change.';
    }
    return errs;
  };

  const submit = async () => {
    if (!selectedEmp) { toast('Select an employee first', 'red'); return; }
    // BUG_513 — mirror the server gate: without an Active transfer workflow the
    // request is refused (409) before anything is inserted.
    if (!isPromotion && workflowMissing) {
      toast('Transfer workflow is not configured - set it up in Approval Workflow Settings first', 'red');
      return;
    }
    const errs = validateForm();
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      toast(Object.values(errs)[0], 'red');
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      const newDeptId = idOf(newAssign['Department'] || curDept, deptObjs, 'name');
      // HRMS_BUG_572 — a lateral pick resolves to the same-department master
      // row (titles may repeat across departments).
      const newDesigId = lateralDesignations.find((d: any) => d.title === (newAssign['Designation'] || curDesig))?.id
        || idOf(newAssign['Designation'] || curDesig, desigObjs, 'title');
      const newBranchId = idOf(newAssign['Branch'] || curBranch, branchObjs, 'name');
      const mgrName = newAssign['Reporting Manager'] || curMgr;
      const mgrEmp = mgrName ? managerEmployeeByName(mgrName) : null;
      // BUG_518 — reportee plan: null newManagerId = moves with the manager.
      const reporteePlan = reportees.map((r: any) => {
        const chosen = String(rp[r.name] || '').trim();
        const isMoveWithMgr = !chosen || chosen === 'Move with transferring manager';
        return {
          reporteeId: r.id,
          reporteeName: r.name,
          newManagerId: isMoveWithMgr ? null : (managerEmployeeByName(chosen)?.id || null),
          newManagerName: isMoveWithMgr ? undefined : chosen,
        };
      });
      // BUG_520 — chosen policies fall back to the auto-mapped suggestion.
      const leavePolicyId = policySel['Leave policy']
        ? (policiesInfo?.leave || []).find((p: any) => p.name === policySel['Leave policy'])?.id || null
        : (policiesInfo?.suggestedLeave?.id || null);
      const attendancePolicyId = policySel['Attendance policy']
        ? (policiesInfo?.attendance || []).find((p: any) => p.name === policySel['Attendance policy'])?.id || null
        : (policiesInfo?.suggestedAttendance?.id || null);

      const payload: any = {
        employeeId: selectedEmp.id,
        transferType: type,
        currentDepartment: selectedEmp.departmentId || null,
        currentDesignation: selectedEmp.designationId || null,
        currentLocation: selectedEmp.branchId || null,
        newDepartment: newDeptId,
        newDesignation: newDesigId,
        newLocation: newBranchId,
        reportingManager: mgrEmp?.id || selectedEmp.reportingManagerId || null,
        transferDate: effDate,
        reason: isPromotion ? pReason : xferReason,
        comments: isPromotion ? pRemarks : remarks,
        costCenter: (newAssign['Cost Center'] || '').trim() || null,
        // HRMS_BUG_296 — Project to Project: current allocation → chosen project.
        fromProjectId: isProjectTransfer ? (currentProject?.id || null) : undefined,
        toProjectId: isProjectTransfer ? (toProjectObj?.id || null) : undefined,
        transferOptions: { generateLetter: oLetter, notifyOldNewManager: oNotifyMgr, applyPolicies: oPolicies, moveReportees: oMoveReportees },
        reporteePlan,
        movePendingApprovals,
        notifyReportees: notifyReporteesEmail,
        policies: { leavePolicyId, attendancePolicyId, balanceOnTransfer: balanceOpt, attendanceCutOff: attCutOff, pendingLeaveHandling: pendingLeaveOpt },
      };

      if (isPromotion) {
        payload.promotionDetails = {
          effectiveDate: effDate,
          reason: pReason,
          // The Grade / Level row of the assignment grid feeds newAssign —
          // read it from there (pGrade alone stayed empty and the promoted
          // grade never reached the API).
          newGrade: newAssign['Grade / Level'] || pGrade || null,
          currentGrade: curGrade || null,
          salaryRevision: pSalaryRev,
          currentCtc: curCtc != null ? Number(curCtc) : null,
          revisedCtc: pSalaryRev === 'Yes' && revisedCtcNum > 0 ? revisedCtcNum : null,
          incrementPercent: incrementPct ? Number(incrementPct) : null,
          relocationRequired: relocationRequired,
          relocationAllowance: relocationRequired === 'Yes' ? (parseFloat(pAllowance) || 0) : 0,
          remarks: pRemarks,
          designationTitle: newAssign['Designation'] || curDesig,
          departmentName: newAssign['Department'] || curDept,
          branchName: newAssign['Branch'] || curBranch,
          reportingManagerName: mgrName || curMgr,
          costCenter: newAssign['Cost Center'] || curCostCentre || null,
          generateLetter: pLetter,
          notifyManager: pNotifyMgr,
          applyCtc: pSalaryRev === 'Yes' && pApplyCtc,
          updateEmployeeRecord: pUpdateRecord,
        };
      }

      const res = await fetch(apiUrl('/api/employees/transfer'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // BUG_516 — server per-field messages render inline too.
        const serverErrors = data.fieldErrors && typeof data.fieldErrors === 'object' ? data.fieldErrors : {};
        setFieldErrors(prev => ({ ...prev, ...serverErrors }));
        toast(data.error || 'Failed to submit', 'red');
        return;
      }
      setFieldErrors({});
      toast(data.message || (isPromotion ? 'Promotion applied — employee record updated' : 'Transfer sent for approval'));
      if (data.approval) setFlowReq(data.approval);
      loadTransfers();
      if (isPromotion) {
        setPGrade(''); setPReason(''); setPSalaryRev('No'); setPRevisedCtc('');
        setPAllowance(''); setPRemarks(''); setNewAssign({});
      } else {
        setNewAssign({}); setRp({}); setEffDate(''); setRemarks(''); setPolicySel({});
      }
    } catch (e: any) {
      toast(e?.message || 'Network error while submitting', 'red');
    } finally {
      setSubmitting(false);
    }
  };

  const openLetter = (transferId: string) => {
    fetch(apiUrl(`/api/employees/transfer?letterOf=${encodeURIComponent(transferId)}`), { headers: getAuthHeaders() })
      .then(r => r.json())
      .then(d => {
        if (d.letter?.content) setLetterModal({ title: d.letter.title || 'Transfer Letter', content: d.letter.content });
        else toast('No transfer letter has been generated for this request yet', 'red');
      })
      .catch(() => toast('Could not load the transfer letter', 'red'));
  };

  const xferRows: any[] = isPromotion
    ? [
        ['Designation', curDesig, designations],
        ['Grade / Level', curGrade, gradeOptions],
        ['Department', curDept, departments],
        ['Branch', curBranch, branches],
        ['Reporting Manager', curMgr, managerOptions],
        ['Cost Center', curCostCentre, costCentres],
      ]
    : [
        // BUG_521 — Legal Entity row removed entirely.
        ['Branch', curBranch, branches],
        ['Department', curDept, departments],
        // BUG_317 / HRMS_BUG_572 — lateral designations only (same grade
        // level as today, read from the Designations master).
        ['Designation', curDesig, lateralDesignations.map((d: any) => d.title)],
        ['Reporting Manager', curMgr, managerOptions],
        ['Cost Center', curCostCentre, costCentres],
      ];

  // BUG_513 — the Submit button is disabled (and the footer explains why) when the
  // API reports that no Active transfer workflow exists; the server enforces it too.
  const workflowMissing = flow?.configured === false;

  const flowSub = flowReq
    ? `Request ${flowReq.requestNo} — ${flowReq.status === 'in_progress'
        ? `pending approval, level ${flowReq.currentLevel}/${flowReq.totalLevels}`
        : flowReq.status === 'approved' ? 'approved — all levels completed' : flowReq.status}`
    : (flow?.configured
        ? 'Configured workflow — levels start when a transfer is submitted'
        : flow
          // BUG_513 — honest gate: no Active transfer workflow → the API refuses (409).
          ? 'No Active transfer workflow — set it up in Approval Workflow Settings before submitting'
          : 'Loading the configured approval workflow…');

  return (
    <div className="content-in">
      <PageHeader icon="transfer" title="Transfer"
        sub="Move employees between branches, departments or managers — policies and reportees move with them"
        actions={<Btn icon="list" onClick={loadTransfers}>Transfer History</Btn>} />
      <div className="cols-2-1">
        <Card>
          <Section title="Employee"><Grid cols={3}>
            <Field label="Select Employee" req span={2}>
              <Select options={empOptions} value={selectedEmpOpt} onChange={(e: any) => setSelectedEmpOpt(e.target.value)} placeholder="Select employee" />
            </Field>
            <Field label="Transfer Type" req hint={isPromotion ? 'Opens the Promotion page with this employee preloaded' : undefined}>
              <Select
                options={TRANSFER_TYPES}
                value={type}
                onChange={(e: any) => {
                  const v = String(e?.target?.value ?? e ?? '');
                  if (v === 'Promotion with transfer') {
                    if (!selectedEmp?.id) {
                      toast('Select the employee first — then choose “Promotion with transfer”', 'red');
                      return;
                    }
                    router.push(`/employees/promotion?employeeId=${encodeURIComponent(String(selectedEmp.id))}&type=${encodeURIComponent('Promotion with transfer')}`);
                    return;
                  }
                  setType(v);
                }}
              />
            </Field>
          </Grid></Section>

          {isPromotion ? (
            <>
              {/* ─── Promotion form (Transfer Type = Promotion with transfer) ─── */}
              <Section title="Current vs Promoted Assignment"
                sub="Pick the new designation, grade and reporting line — the employee record is updated with these details on submit"
                right={<Badge tone={selectedEmpOpt ? 'green' : 'gray'}>{selectedEmpOpt ? 'Ready to promote' : 'Awaiting selection'}</Badge>}>
                <div className="xfer">
                  <div className="xf-h"><span /><b>Current</b><span /><b>New (promoted)</b></div>
                  {xferRows.map(([l, c, opts]: any) => (
                    <div key={l} className="xf-r">
                      <span className="lbl">{l}</span>
                      <div className="xf-cur">{c || '—'}</div>
                      <Icon name="right" size={14} />
                      <Select
                        options={opts}
                        placeholder={l === 'Grade / Level' ? 'Select grade' : 'Select'}
                        value={newAssign[l] || ''}
                        onChange={(e: any) => setNewAssign({ ...newAssign, [l]: e.target.value })}
                      />
                    </div>
                  ))}
                </div>
                {fieldErrors.assignments && <div className="xs" style={{ color: '#b91c1c', marginTop: 8 }}>{fieldErrors.assignments}</div>}
              </Section>

              <Section title="Promotion Details" sub="Effective date, reason and the salary revision that comes with the promotion">
                <Grid cols={3}>
                  <Field label="Effective Date" req>
                    <Input type="date" min={todayStr()} value={effDate} onChange={(e: any) => setEffDate(e.target.value)} />
                    {fieldErrors.transferDate && <span className="xs" style={{ color: '#b91c1c', display: 'block', marginTop: 4 }}>{fieldErrors.transferDate}</span>}
                  </Field>
                  <Field label="Promotion Reason" req>
                    <Select options={PROMO_REASONS} value={pReason} onChange={(e: any) => setPReason(e.target.value)} placeholder="Select reason" />
                  </Field>
                  <Field label="Relocation Required">
                    <Select options={['Yes', 'No']} value={relocationRequired} onChange={(e: any) => setRelocationRequired(e.target.value)} />
                  </Field>
                  <Field label="Salary Revision" hint="Revised CTC is applied to the employee record">
                    <Radio options={['No', 'Yes']} value={pSalaryRev} onChange={(v: string) => setPSalaryRev(v)} />
                  </Field>
                  <Field label="Current CTC (annual)">
                    <div className="locked"><Icon name="lock" size={13} /><span>{fmtCtc(curCtc)}</span></div>
                  </Field>
                  <Field label="Revised CTC (₹ / year)" hint={incrementPct ? `Increment +${incrementPct}%` : pSalaryRev === 'Yes' ? 'Enter the new annual CTC' : 'Enable salary revision to revise CTC'}>
                    <Input placeholder="e.g. 1620000" disabled={pSalaryRev !== 'Yes'} value={pRevisedCtc} onChange={(e: any) => setPRevisedCtc(e.target.value.replace(/[^\d.]/g, ''))} />
                  </Field>
                  <Field label="Relocation Allowance (₹)">
                    <Input placeholder="0" disabled={relocationRequired !== 'Yes'} value={pAllowance} onChange={(e: any) => setPAllowance(e.target.value.replace(/[^\d.]/g, ''))} />
                  </Field>
                  <Field label="Remarks" span={2}><Textarea value={pRemarks} onChange={(e: any) => setPRemarks(e.target.value)} placeholder="Promotion notes shared with the employee and HR" /></Field>
                </Grid>
              </Section>

              <Section title="On Approval" sub="Applied immediately when you submit — the promotion is initiated by HR">
                <div className="row g24 wrap">
                  <Check label="Generate promotion letter" on={pLetter} onChange={setPLetter} />
                  <Check label="Notify old & new manager" on={pNotifyMgr} onChange={setPNotifyMgr} />
                  <Check label="Apply revised CTC from effective date" on={pApplyCtc} onChange={setPApplyCtc} />
                  <Check label="Update grade & designation on employee record" on={pUpdateRecord} onChange={setPUpdateRecord} />
                </div>
              </Section>

              <div className="ffoot">
                <span className="muted xs">Promotion details are saved to the employee record on submit</span>
                <div className="row g8">
                  <Btn onClick={() => { setType('Inter-branch'); setNewAssign({}); setFieldErrors({}); }}>Cancel</Btn>
                  <Btn variant="primary" icon="check" disabled={submitting} onClick={submit}>{submitting ? 'Applying…' : 'Apply Promotion'}</Btn>
                </div>
              </div>
            </>
          ) : (
            <>
              {isProjectTransfer ? (
                /* ─── HRMS_BUG_296 — Project to Project transfer ─── */
                <Section title="Project Transfer"
                  sub="The employee moves from their current project to another one — department, branch, designation and reporting line stay unchanged. The request goes through the Transfer approval workflow; the project allocation changes on the effective date.">
                  <div className="xfer">
                    <div className="xf-h"><span /><b>Current</b><span /><b>New</b></div>
                    <div className="xf-r">
                      <span className="lbl">From Project</span>
                      <div className="xf-cur">{currentProject?.name || '—'}{currentProject?.allocationPct != null ? ` (${currentProject.allocationPct}%)` : ''}</div>
                      <Icon name="right" size={14} />
                      <div className="muted sm" style={{ padding: '6px 0' }}>{currentProject?.name ? 'Active allocation' : 'No active project allocation'}</div>
                    </div>
                    <div className="xf-r">
                      <span className="lbl">To Project</span>
                      <div className="xf-cur">{currentProject?.name || '—'}</div>
                      <Icon name="right" size={14} />
                      <Select
                        options={projects.map((p: any) => p.name)}
                        placeholder={projects.length ? 'Select project' : 'No open projects — add one in Projects'}
                        value={toProject}
                        onChange={(e: any) => setToProject(String(e?.target?.value ?? e ?? ''))}
                      />
                    </div>
                  </div>
                  {fieldErrors.toProject && <div className="xs" style={{ color: '#b91c1c', marginTop: 8 }}>{fieldErrors.toProject}</div>}
                  {projects.length === 0 && (
                    <div className="xs" style={{ color: '#b45309', marginTop: 8 }}>No open projects found. Create the target project in the Projects module first.</div>
                  )}
                </Section>
              ) : (
              <Section title="Current vs New Assignment">
                <div className="xfer">
                  <div className="xf-h"><span /><b>Current</b><span /><b>New</b></div>
                  {xferRows.map(([l, c, opts]: any) => (
                    <div key={l} className="xf-r">
                      <span className="lbl">{l}</span>
                      <div className="xf-cur">{c || '—'}</div>
                      <Icon name="right" size={14} />
                      {/* BUG_516/BUG_521 — cost centre falls back to free text
                          when no cost-centre master is configured (no dummy data). */}
                      {l === 'Cost Center' && costCentres.length === 0 ? (
                        <Input
                          placeholder="Enter cost centre"
                          value={newAssign[l] || ''}
                          onChange={(e: any) => setNewAssign({ ...newAssign, [l]: e.target.value })}
                        />
                      ) : (
                        <Select
                          options={opts}
                          placeholder="Select"
                          value={newAssign[l] || ''}
                          onChange={(e: any) => setNewAssign({ ...newAssign, [l]: e.target.value })}
                        />
                      )}
                    </div>
                  ))}
                </div>
                {fieldErrors.assignments && <div className="xs" style={{ color: '#b91c1c', marginTop: 8 }}>{fieldErrors.assignments}</div>}
                {fieldErrors.reportingManager && <div className="xs" style={{ color: '#b91c1c', marginTop: 4 }}>{fieldErrors.reportingManager}</div>}
                {/* BUG_317 — honest empty state: no same-level designation exists */}
                {!isPromotion && curDesig && lateralDesignations.length === 0 && (
                  <div className="xs" style={{ color: '#b45309', marginTop: 8 }}>
                    No lateral designations at this grade level — add same-level designations in Company Masters, or leave Designation unchanged.
                  </div>
                )}
              </Section>
              )}
              <Section title="Leave & Attendance — auto-mapped"
                sub={effDate && effDate > todayStr()
                  ? `Current mappings come from the employee record; the chosen policy, balance rule, attendance cut-off and pending-leave handling apply from the effective date (${effDate})`
                  : 'Current mappings come from the employee record; the chosen policy, balance rule, attendance cut-off and pending-leave handling apply on approval'}
                right={<Badge tone={selectedEmpOpt ? 'green' : 'gray'}>{selectedEmpOpt ? (effDate && effDate > todayStr() ? 'Applies from effective date' : 'Ready to map') : 'Awaiting selection'}</Badge>}>
                {!selectedEmp ? (
                  <div className="muted sm empty-note" style={{ padding: 24, textAlign: 'center' }}>
                    <Icon name="info" size={16} style={{ opacity: 0.5, marginBottom: 6 }} />
                    <div>Select an employee to fetch the current and after-transfer policy mapping.</div>
                  </div>
                ) : (
                  <>
                    {/* BUG_520 — real current + after-transfer policy names. */}
                    <div className="xfer">
                      <div className="xf-h"><span /><b>Current policy</b><span /><b>After transfer</b></div>
                      <div className="xf-r">
                        <span className="lbl">Leave policy</span>
                        <div className="xf-cur">{current?.leavePolicyName || 'Not recorded'}</div>
                        <Icon name="right" size={14} />
                        <div className="xf-cur">{policiesInfo?.suggestedLeave?.name || 'No leave policy configured'}</div>
                      </div>
                      <div className="xf-r">
                        <span className="lbl">Attendance policy</span>
                        <div className="xf-cur">{current?.attendancePolicyName || 'Not recorded'}</div>
                        <Icon name="right" size={14} />
                        <div className="xf-cur">{policiesInfo?.suggestedAttendance?.name || 'No attendance policy configured'}</div>
                      </div>
                    </div>
                    {(policiesInfo?.leaveNotes || []).length > 0 && (
                      <div className="muted xs" style={{ marginTop: 10 }}>
                        {(policiesInfo.leaveNotes as string[]).map((n, i) => <div key={i}>· {n}</div>)}
                      </div>
                    )}
                    <div className="mt16"><Grid cols={3}>
                      <Field label="Leave policy after transfer" hint="Override only with HR approval">
                        <Select
                          options={(policiesInfo?.leave || []).map((p: any) => p.name)}
                          value={policySel['Leave policy'] || ''}
                          onChange={(e: any) => setPolicySel({ ...policySel, 'Leave policy': e.target.value })}
                          placeholder={policiesInfo?.suggestedLeave?.name || 'Auto-mapped'}
                        />
                      </Field>
                      <Field label="Attendance policy after transfer" hint="Override only with HR approval">
                        <Select
                          options={(policiesInfo?.attendance || []).map((p: any) => p.name)}
                          value={policySel['Attendance policy'] || ''}
                          onChange={(e: any) => setPolicySel({ ...policySel, 'Attendance policy': e.target.value })}
                          placeholder={policiesInfo?.suggestedAttendance?.name || 'Auto-mapped'}
                        />
                      </Field>
                      <Field label="Leave balance on transfer" req hint={balanceOpt === 'Encash & reset' ? 'Remaining days are posted as encashment ledger entries (payout runs through payroll)' : balanceOpt === 'Carry forward as-is' ? 'Balances stay untouched' : 'Available days flagged as carried forward under the new policy'}>
                        <Select options={['Carry forward (pro-rated)', 'Encash & reset', 'Carry forward as-is']} value={balanceOpt} onChange={(e: any) => setBalanceOpt(e.target.value)} />
                      </Field>
                      <Field label="Attendance cut-off" hint={attCutOff === 'End of payroll month' ? 'Attendance counts under the new branch/policy from the 1st of the next month' : 'Attendance counts under the new branch/policy from the effective date'}>
                        <Select options={['Effective date', 'End of payroll month']} value={attCutOff} onChange={(e: any) => setAttCutOff(e.target.value)} />
                      </Field>
                      <Field label="Pending leave requests" hint={pendingLeaveOpt === 'Auto-cancel' ? 'Pending leave requests of the employee are cancelled on approval' : 'Pending leave requests move to the new reporting manager on approval'}>
                        <Select options={['Re-route to new approver', 'Auto-cancel']} value={pendingLeaveOpt} onChange={(e: any) => setPendingLeaveOpt(e.target.value)} />
                      </Field>
                    </Grid></div>
                  </>
                )}
              </Section>
              <Section title="Transfer of Reportees" sub={selectedEmp ? `${selName || 'Employee'} has ${reportees.length} direct report${reportees.length === 1 ? '' : 's'} — choose who they report to after the move` : 'Select an employee to see their reportees'}>
                {!selectedEmp || reportees.length === 0 ? (
                  <div className="muted sm empty-note" style={{ padding: 24, textAlign: 'center' }}>
                    <Icon name="info" size={16} style={{ opacity: 0.5, marginBottom: 6 }} />
                    <div>{selectedEmp ? 'No direct reports for this employee.' : 'Select an employee above to see their reportees.'}</div>
                  </div>
                ) : (
                  <>
                    <div className="rp-row muted xs" style={{ fontWeight: 600 }}>
                      <span>Reportee</span><span /><span>New reporting manager</span>
                    </div>
                    {reportees.map((r: any) => (
                      <div key={r.id} className="rp-row">
                        <div className="row g10">
                          <Avatar name={r.name} size={28} />
                          <div><b className="sm">{r.name}</b><div className="muted xs">Currently → {selName}{r.designation ? ` · ${r.designation}` : ''}</div></div>
                        </div>
                        <Icon name="right" size={14} style={{ color: '#94a39e' }} />
                        <Select options={[...managerOptions, 'Move with transferring manager']} value={rp[r.name] || ''} onChange={(e: any) => setRp({ ...rp, [r.name]: e.target.value })} placeholder="Select" />
                      </div>
                    ))}
                    <div className="row g24 wrap mt16">
                      {/* BUG_518 — both options actually reach the API. */}
                      <Check label="Transfer pending approvals of reportees" on={movePendingApprovals} onChange={setMovePendingApprovals} />
                      <Check label="Notify reportees by email" on={notifyReporteesEmail} onChange={setNotifyReporteesEmail} />
                    </div>
                  </>
                )}
              </Section>
              <Section title="Transfer Details"><Grid cols={3}>
                <Field label="Effective Date" req>
                  <Input type="date" min={todayStr()} value={effDate} onChange={(e: any) => setEffDate(e.target.value)} />
                  {fieldErrors.transferDate && <span className="xs" style={{ color: '#b91c1c', display: 'block', marginTop: 4 }}>{fieldErrors.transferDate}</span>}
                </Field>
                <Field label="Relocation Required">
                  <Select options={['Yes', 'No']} value={relocationRequired} onChange={(e: any) => setRelocationRequired(e.target.value)} />
                </Field>
                <Field label="Relocation Allowance"><Input placeholder="0" disabled={relocationRequired !== 'Yes'} /></Field>
                <Field label="Reason for Transfer" req><Select options={['Business requirement', 'Employee request', 'Performance', 'Restructuring', 'Promotion']} value={xferReason} onChange={(e: any) => setXferReason(e.target.value)} /></Field>
                <Field label="Remarks" span={2}><Textarea value={remarks} onChange={(e: any) => setRemarks(e.target.value)} /></Field>
              </Grid></Section>
              <Section title="On Approval"><div className="row g24 wrap">
                {/* BUG_519 — all four options are wired to the request. */}
                <Check label="Generate transfer letter" on={oLetter} onChange={setOLetter} />
                <Check label="Notify old & new manager" on={oNotifyMgr} onChange={setONotifyMgr} />
                <Check label="Apply new leave & attendance policy" on={oPolicies} onChange={setOPolicies} />
                <Check label="Move reportees" on={oMoveReportees} onChange={setOMoveReportees} />
              </div></Section>
              <div className="ffoot">
                <span className="muted xs" style={workflowMissing ? { color: '#b91c1c' } : undefined}>
                  {workflowMissing
                    ? 'No Active transfer workflow — configure it in Approval Workflow Settings to submit transfers'
                    : 'At least one assignment must change — the request runs through the configured approval workflow'}
                </span>
                <div className="row g8">
                  <Btn onClick={() => { setNewAssign({}); setEffDate(''); setRemarks(''); setFieldErrors({}); setRp({}); setPolicySel({}); }}>Cancel</Btn>
                  <Btn variant="primary" icon="check" disabled={submitting || workflowMissing} onClick={submit}>{submitting ? 'Submitting…' : 'Submit for Approval'}</Btn>
                </div>
              </div>
            </>
          )}
        </Card>
        <div className="stack">
          <Card title="Employee Snapshot">
            {selectedEmp ? (
              <div className="snap">
                <Avatar name={selName || '?'} size={52} />
                <b>{selName || '—'}</b>
                <span className="muted xs">{selectedEmp.employeeId || selectedEmp.id || '—'} · {curDesig || '—'}</span>
                <dl className="mini">
                  <dt>Joined</dt><dd>{selectedEmp?.dateOfJoining ? new Date(selectedEmp.dateOfJoining).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}</dd>
                  {isPromotion && <><dt>Grade</dt><dd>{curGrade || '—'}</dd></>}
                  {isPromotion && <><dt>Current CTC</dt><dd>{fmtCtc(curCtc)}</dd></>}{/* BUG_318 — 'Not provided' when no CTC */}
                  {/* BUG_517 — leave balance from the employee record (same
                      source + rules as /api/leave/balance; 'Not available' when no
                      balance rows exist — never a wrong value). */}
                  <dt>Leave balance</dt>
                  <dd>
                    {current?.leaveBalanceLabel || 'Not available'}
                    {Array.isArray(current?.leaveBalanceBreakdown) && current.leaveBalanceBreakdown.length > 0 && (
                      <span className="muted xs" style={{ display: 'block', marginTop: 2 }}>
                        {current.leaveBalanceBreakdown.map((b: any) => `${b.type} ${b.remaining}`).join(' · ')}
                      </span>
                    )}
                  </dd>
                  <dt>Reportees</dt><dd>{reportees.length}</dd>
                </dl>
              </div>
            ) : (
              <div className="muted sm empty-note" style={{ padding: 32, textAlign: 'center' }}>
                <Icon name="info" size={18} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div>Select an employee to see their snapshot.</div>
              </div>
            )}
          </Card>
          {/* BUG_522 — the panel renders the CONFIGURED workflow before submit
              and the live per-level engine status after submit. */}
          <Card title="Approval Flow" sub={isPromotion ? 'Promotions are applied by HR on submission' : flowSub}>
            <Timeline items={isPromotion ? [
              { t: 'Initiated by HR', s: 'Promotion with transfer', state: 'done' },
              { t: 'Applied to employee record', s: 'Designation, grade & CTC updated', state: 'cur' },
              { t: 'Manager notified', s: pNotifyMgr ? 'Old & new manager' : 'Skipped' },
              { t: 'Promotion letter', s: pLetter ? 'Generated' : 'Skipped' },
            ] : flowItems(flowReq, flow?.configured ? flow.tiers : [])} />
          </Card>
          <Card title="Recent Transfers" pad={false}>
            {loading ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>Loading…</div>
            ) : transfers.length === 0 ? (
              <div className="p4 center muted" style={{ padding: '20px', textAlign: 'center' }}>No transfers yet.</div>
            ) : (
              transfers.slice(0, 4).map((t: any, i: number) => {
                const promo = t.transferType === 'Promotion with transfer' || t.promotionDetails;
                const projectMove = String(t.transferType || '').toLowerCase() === 'project to project';
                const sub = projectMove
                  ? `Project ${t.fromProject || '—'} → ${t.toProject || '—'}`
                  : promo
                    ? `${t.fromDesignation || '—'} → ${t.toDesignation || t.promotionDetails?.designationTitle || '—'}`
                    : (t.fromDepartment || t.fromBranch || t.transferType || 'Transfer');
                return (
                  <div key={i} className="ev">
                    <span className="ic-sq"><Icon name={promo ? 'trend' : 'transfer'} size={14} /></span>
                    <div>
                      <b>{t.employeeName || `${t.employee?.firstName || ''} ${t.employee?.lastName || ''}`}</b>
                      {/* BUG_522 — real engine status per request. */}
                      {/* BUG_310 — readable TRF-xxx request number on every row. */}
                      <span>{t.requestNo ? `${t.requestNo} · ` : ''}{sub}{t.statusLabel ? ` · ${t.statusLabel}` : ''}</span>
                    </div>
                    <div className="row g8" style={{ marginLeft: 'auto', alignItems: 'center' }}>
                      <Badge tone={statusTone(t)}>{t.statusLabel || t.status || '—'}</Badge>
                      {/* BUG_520 — policies approved for a future effective date are applied on it */}
                      {t.policyApplyScheduledFor && <span className="muted xs">policies apply {t.policyApplyScheduledFor}</span>}
                      {!!t.letterId && <Btn small onClick={() => openLetter(t.id)}>View Letter</Btn>}
                    </div>
                  </div>
                );
              })
            )}
          </Card>
        </div>
      </div>
      <Modal open={!!letterModal} onClose={() => setLetterModal(null)} title={letterModal?.title || 'Transfer Letter'} w={760}>
        <div style={{ maxHeight: 520, overflowY: 'auto' }}>
          <iframe
            srcDoc={letterModal?.content || ''}
            title="Transfer letter"
            style={{ width: '100%', height: 480, border: '1px solid #e3e8e6', borderRadius: 8, background: '#fff' }}
          />
        </div>
      </Modal>
    </div>
  );
}
