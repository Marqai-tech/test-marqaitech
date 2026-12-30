/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and request payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { assertEssActivated } from '@/lib/ess-gate';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { hydrateEmployeeFromSections } from '@/lib/employee-section-hydrate';
import { loadWorkflowConfig, resolveTierApprovers, WORKFLOW_SEEDS, APPROVER_TYPE_LABELS, type WorkflowTier } from '@/lib/approverResolve';
import {
  requiredDocumentSlots,
  experiencedFromSectionData,
  bankSalaryAccountNotCreated,
  type DocumentSlot,
} from '@/lib/onboarding-validation';
import { loadDocumentRequirements } from '@/lib/document-requirements';

/**
 * GET /api/my-profile — everything the ESS My Profile page needs, in one call.
 *
 * BUG_368/369/370 — HR-entered details (employment, tenure, probation,
 * contract, company mapping) are returned from the live Employee record so
 * the page shows real data instead of static placeholders.
 * BUG_371 — bank details HR entered, masked on the client (no UPI ID ever).
 * BUG_372 — reporting manager + approver chain (update_profile workflow tiers,
 *           each tier resolved to the person who acts on it).
 * BUG_373 — policies & assignments (leave rules/documents, attendance rule,
 *           travel policy, salary structure).
 * BUG_374 — section list aligned with onboarding.
 * BUG_375 — dependents come from the onboarding "family" section (no nominee
 *           badges — Nominees was removed from onboarding, BUG_362).
 * BUG_376 — none of the removed fields (Domicile, Driving Licence, UPI,
 *           Height/Weight, Nominees, Statutory, Blood Group) are exposed here.
 * BUG_377 — profile strength computed from the sections that remain, with the
 *           incomplete list returned alongside.
 * BUG_378 — employee-submitted onboarding sections (personal, address, bank,
 *           emergency, family, overseas, experience) are included.
 * BUG_476 — documents carry their version rows + a required-slot summary so
 *           "Documents X/Y" is exact (required list only, no Driving Licence).
 * BUG_477 — assigned assets (real AssetAssignment rows) for the ESS dashboard
 *           and the My Profile Assets tab (empty array = honest empty state).
 */

/** BUG_376/439 — fields removed from the profile (Health / Statutory / Nominees / UPI / Driving Licence). Never sent to the ESS page. */
const REMOVED_PROFILE_FIELDS = [
  'bloodGroup', 'upiId', 'drivingLicense', 'taxRegime',
  'uan', 'esiNumber', 'esiDispensary', 'pfNumber', 'pfUAN', 'pfNominee', 'pfNomineeName', 'pfNomineeRelation', 'pfNomineePercentage',
  'esiNomineeName', 'esiNomineeRelation', 'professionalTaxNumber', 'lwfNumber',
  'height', 'weight', 'domicileOfGujarat', 'domicile',
  'hasChronicIllness', 'chronicIllnessDetails', 'hasAllergies', 'allergyDetails', 'hasDisability', 'disabilityDetails',
  'isOnMedication', 'medicationDetails', 'hasHadSurgery', 'surgeryDetails', 'emergencyMedicalCondition',
  'primaryPhysicianName', 'primaryPhysicianPhone', 'healthInsuranceProvider', 'healthInsurancePolicyNo',
];

export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const db = await getDb(request);
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot read or change their profile through the self-service API.
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], auth.userId, auth.role);
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status });
    await ensureSchemaSynced();
    const rawDb = db as unknown as { $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown> };

    const emp = await db.employee.findFirst({
      where: { userId: auth.userId },
      include: {
        department: { select: { id: true, name: true } },
        designation: { select: { id: true, title: true } },
        branch: { select: { id: true, name: true } },
        reportingManager: {
          select: { id: true, firstName: true, lastName: true, employeeId: true, email: true, designation: { select: { title: true } } },
        },
        companyMappings: {
          include: {
            company: { select: { id: true, name: true } },
            department: { select: { id: true, name: true } },
            designation: { select: { id: true, title: true } },
            branch: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!emp) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    // BUG_384/453 — Company / Legal Entity is what HR picked in Add Employee
    // (Employee.companyId); the company mapping is only a fallback on the page.
    let company: { id: string; name: string } | null = null;
    if (emp.companyId) {
      try {
        company = await db.company.findUnique({ where: { id: emp.companyId }, select: { id: true, name: true } });
      } catch { company = null; }
    }
    (emp as Record<string, unknown>).company = company;

    // BUG_368/384 — several HR-entered fields (grade, sub-dept, skill, posting,
    // bank holder & type, current address, …) live in RAW Employee columns
    // outside the Prisma model. findFirst never returns them, so My Profile
    // showed '—' even when HR had set them. Only columns that really exist on
    // THIS tenant are selected — one information_schema lookup, one SELECT —
    // so a missing legacy column never hides the others (BUG_378).
    const RAW_PROFILE_COLS = [
      'grade', 'subDept', 'skill', 'plant', 'posting', 'costCenter',
      'bankAccountHolderName', 'bankAccountType',
      'sourceOfHire', 'totalExperience', 'noticePeriodDays',
      'currentAddress', 'currentCity', 'currentState', 'currentZipCode', 'currentCountry',
      'emergencyContactRelation',
      'previousCompany', 'previousDesignation', 'previousEmploymentPeriod',
      'highestQualification', 'specialization', 'institute', 'yearOfPassing', 'score',
    ];
    try {
      const known = await rawDb.$queryRawUnsafe(
        `SELECT column_name::text AS column_name FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'Employee' AND column_name = ANY($1::text[])`,
        RAW_PROFILE_COLS,
      ) as Array<{ column_name: string }>;
      const existing = new Set((Array.isArray(known) ? known : []).map((r) => r.column_name));
      const cols = RAW_PROFILE_COLS.filter((c) => existing.has(c));
      if (cols.length) {
        const rawRows = await rawDb.$queryRawUnsafe(
          `SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM "Employee" WHERE id = $1 LIMIT 1`,
          emp.id,
        );
        if (Array.isArray(rawRows) && rawRows[0]) {
          for (const c of cols) {
            const v = (rawRows[0] as Record<string, unknown>)[c];
            if (v !== undefined && v !== null && (emp as Record<string, unknown>)[c] === undefined) {
              (emp as Record<string, unknown>)[c] = v instanceof Date ? v.toISOString() : v;
            }
          }
        }
      }
    } catch { /* raw columns may not exist on a tenant yet — harmless */ }
    // BUG_453 — Employee Sub Type (Add Employee) and the parked profile photo
    // are runtime columns too; each is read on its own so a missing column on
    // an older tenant never hides the others.
    for (const column of ['employeeSubType', 'avatarPending', 'avatarPendingAt'] as const) {
      try {
        const rows = await rawDb.$queryRawUnsafe(`SELECT "${column}" FROM "Employee" WHERE id = $1 LIMIT 1`, emp.id);
        const v = Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined)?.[column] : undefined;
        if (v !== undefined && v !== null && (emp as Record<string, unknown>)[column] === undefined) {
          (emp as Record<string, unknown>)[column] = v instanceof Date ? v.toISOString() : String(v);
        }
      } catch { /* column optional */ }
    }

    // ── Manager chain (solid + dotted/project/functional) — BUG_372 ──
    let dottedManagers: { id: string; name: string; managerType: string; notes: string | null }[] = [];
    try {
      const rows = await (db as any).dottedLineManager?.findMany({
        where: { employeeId: emp.id, OR: [{ endDate: null }, { endDate: { gt: new Date() } }] },
        include: { manager: { select: { id: true, firstName: true, lastName: true } } },
        take: 12,
      });
      if (Array.isArray(rows)) {
        dottedManagers = rows.map((r: any) => ({
          id: r.managerId,
          name: `${r.manager?.firstName || ''} ${r.manager?.lastName || ''}`.trim(),
          managerType: r.managerType || 'dotted',
          notes: r.notes || null,
        }));
      }
    } catch { /* table may not exist yet */ }

    const directReportRows = await db.employee.findMany({
      where: { reportingManagerId: emp.id, status: 'active' },
      select: { id: true, firstName: true, lastName: true, employeeId: true, designation: { select: { title: true } } },
      take: 20,
    });
    const directReports = directReportRows.map((r) => ({
      id: r.id,
      name: `${r.firstName || ''} ${r.lastName || ''}`.trim(),
      employeeId: r.employeeId,
      designation: r.designation?.title || null,
    }));

    // ── Approver chain as configured by HR (update_profile workflow) — BUG_372 ──
    // Every tier is resolved to the person who acts on it where that is
    // deterministic (reporting manager, a named user / employee); role tiers
    // (HR Admin, Tenant Admin…) keep their role label.
    const approvers: { approverType: string; approverName: string; approverLabel: string; resolvedName: string | null }[] = [];
    try {
      const cfg = await loadWorkflowConfig(db as unknown as Record<string, any>, request, 'update_profile');
      const tiers: WorkflowTier[] = cfg?.tiers?.length ? cfg.tiers : (WORKFLOW_SEEDS.update_profile as WorkflowTier[]);
      const userNames = new Map<string, string | null>();
      for (const t of tiers) {
        const approverType = String(t.approverType || '');
        let resolvedName: string | null = null;
        try {
          if (approverType === 'specific_user' || approverType === 'specific_employee') {
            const r = await resolveTierApprovers(db as unknown as Record<string, any>, t, emp.id);
            const uid = r.userIds[0];
            if (uid) {
              if (!userNames.has(uid)) {
                const u = await db.user.findUnique({ where: { id: uid }, select: { name: true, email: true } }).catch(() => null);
                userNames.set(uid, u?.name || u?.email || null);
              }
              resolvedName = userNames.get(uid) || t.approverName || null;
            }
          }
        } catch { resolvedName = null; }
        if (approverType === 'reporting_manager') {
          resolvedName = emp.reportingManager
            ? `${emp.reportingManager.firstName || ''} ${emp.reportingManager.lastName || ''}`.trim()
            : null;
        }
        approvers.push({
          approverType,
          approverName: t.approverName || resolvedName || APPROVER_TYPE_LABELS[t.approverType] || approverType,
          approverLabel: APPROVER_TYPE_LABELS[t.approverType] || approverType.replace(/_/g, ' '),
          resolvedName,
        });
      }
    } catch { /* config is optional */ }

    // ── Policies & assignments — BUG_373 ──
    // Add Employee stores LeavePolicyRule / AttendancePolicyRule ids on
    // Employee.leavePolicyId / attendancePolicyId, while the Policies module and
    // Bulk Policy Mapping may store Policy document ids (leavePolicyIds is the
    // multi-select JSON column). Each id is resolved against both models.
    type PolicyRef = { id: string; name: string; kind: string };
    const policies: { leave: PolicyRef[]; attendance: PolicyRef | null; travel: PolicyRef | null; salaryStructure: PolicyRef | null } = {
      leave: [], attendance: null, travel: null, salaryStructure: null,
    };
    const resolvePolicyRef = async (id: string, category: 'leave' | 'attendance' | 'travel'): Promise<PolicyRef | null> => {
      try {
        if (category === 'leave') {
          const rule = await (db as any).leavePolicyRule?.findUnique({ where: { id }, select: { id: true, name: true } });
          if (rule?.id) return { id: rule.id, name: rule.name, kind: 'Leave policy rule' };
        } else {
          const rule = await (db as any).attendancePolicyRule?.findUnique({ where: { id }, select: { id: true, name: true } });
          if (rule?.id) return { id: rule.id, name: rule.name, kind: 'Attendance policy rule' };
          const cfgRow = await (db as any).attendancePolicyConfig?.findUnique({ where: { id }, select: { id: true, name: true } });
          if (cfgRow?.id) return { id: cfgRow.id, name: cfgRow.name, kind: 'Attendance policy' };
        }
        const doc = await (db as any).policy?.findUnique({ where: { id }, select: { id: true, title: true } });
        if (doc?.id) return { id: doc.id, name: doc.title, kind: 'Policy document' };
      } catch { /* model optional */ }
      return null;
    };
    try {
      const leaveIds = new Set<string>();
      if (emp.leavePolicyId) leaveIds.add(String(emp.leavePolicyId));
      try {
        const rows = await rawDb.$queryRawUnsafe(`SELECT "leavePolicyIds" FROM "Employee" WHERE id = $1 LIMIT 1`, emp.id) as Array<{ leavePolicyIds: string | null }>;
        const raw = Array.isArray(rows) ? rows[0]?.leavePolicyIds : null;
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (Array.isArray(parsed)) for (const id of parsed) if (id) leaveIds.add(String(id));
      } catch { /* runtime column optional */ }
      for (const id of leaveIds) {
        const ref = await resolvePolicyRef(id, 'leave');
        if (ref && !policies.leave.some((p) => p.id === ref.id)) policies.leave.push(ref);
      }
      if (emp.attendancePolicyId) policies.attendance = await resolvePolicyRef(String(emp.attendancePolicyId), 'attendance');
      if (emp.travelPolicyId) policies.travel = await resolvePolicyRef(String(emp.travelPolicyId), 'travel');
      if (emp.salaryStructureId) {
        const p = await (db as any).salaryStructure?.findUnique({ where: { id: emp.salaryStructureId }, select: { id: true, name: true } });
        if (p) policies.salaryStructure = { id: p.id, name: p.name, kind: 'Salary structure' };
      }
    } catch { /* optional */ }

    // ── Onboarding section rows (employee-submitted data) — BUG_378 ──
    let sections: { sectionKey: string; sectionName: string; status: string; data: any; submittedAt: string | null; verifiedAt: string | null; remarks: string | null }[] = [];
    const sectionRows: Array<{ sectionKey: string; data: string | null; submissionVersion: number | null }> = [];
    try {
      const fullRows = await db.employeeProfileSection.findMany({ where: { employeeId: emp.id } });
      sectionRows.push(...fullRows);
      sections = fullRows.map((r: any) => ({
        sectionKey: r.sectionKey,
        sectionName: r.sectionName,
        status: r.status,
        data: r.data ? JSON.parse(r.data) : null,
        submittedAt: r.submittedAt,
        verifiedAt: r.verifiedAt,
        remarks: r.remarks,
      }));
    } catch { /* sections optional */ }

    // BUG_378 (residual) — approved Experience / Education requests write
    // Experience / Qualification ROWS (applyProfileSectionChange), which the
    // My Profile tabs never read, so they never showed up. Merge the live rows
    // into the 'experience' section payload in the wizard's shape — live rows
    // win whenever they exist.
    try {
      const [experienceRows, qualificationRows] = await Promise.all([
        db.experience.findMany({ where: { employeeId: emp.id }, orderBy: { startDate: 'desc' } }).catch(() => []),
        db.qualification.findMany({ where: { employeeId: emp.id }, orderBy: { year: 'desc' } }).catch(() => []),
      ]);
      const expSection = sections.find((sec) => sec.sectionKey === 'experience');
      const current: { employers?: unknown[]; education?: unknown[]; isFresher?: unknown } = (expSection?.data as Record<string, unknown> | null) || {};
      if (experienceRows.length) {
        current.employers = experienceRows.map((x) => ({
          company: x.company,
          designation: x.designation,
          joinDate: x.startDate ? x.startDate.toISOString() : null,
          resignDate: x.endDate ? x.endDate.toISOString() : null,
          isCurrent: x.isCurrent,
          reason: x.description || '',
          industry: '',
        }));
        current.isFresher = false;
      }
      if (qualificationRows.length) {
        current.education = qualificationRows.map((q) => ({
          degree: q.degree,
          institute: q.institution,
          institution: q.institution,
          passYear: q.year != null ? String(q.year) : '',
          percentage: q.percentage != null ? String(q.percentage) : '',
          subject: q.certificate || '',
        }));
      }
      if (expSection) expSection.data = current;
      else if (experienceRows.length || qualificationRows.length) {
        sections.push({ sectionKey: 'experience', sectionName: 'Experience', status: 'verified', data: current, submittedAt: null, verifiedAt: null, remarks: null });
      }
    } catch { /* rows optional */ }

    // BUG_378 — consistent HR-value-wins hydration: onboarding section JSON
    // fills ONLY empty Employee columns (salutation, mobile, current address, …)
    // exactly like GET /api/employees/[id].
    try {
      const hydrated = hydrateEmployeeFromSections(emp as unknown as Record<string, Record<string, unknown>>, sectionRows);
      Object.assign(emp, hydrated);
    } catch { /* hydration optional */ }
    // BUG_376 — the removed fields never leave the server, even when a legacy row still holds a value.
    for (const k of REMOVED_PROFILE_FIELDS) delete (emp as Record<string, unknown>)[k];

    // ── Dependants — Dependent table rows (HR / write-back) first, family section JSON as fallback (BUG_375/475) ──
    let dependents: { name: string; relation: string; gender: string | null; dob: string | null; occupation: string | null; illness: string | null; source: string }[] = [];
    try {
      const depRows = await db.dependent.findMany({ where: { employeeId: emp.id }, orderBy: { createdAt: 'asc' } });
      dependents = depRows.map((d) => ({
        name: d.name, relation: d.relation, gender: d.gender || null,
        dob: d.dateOfBirth ? d.dateOfBirth.toISOString() : null, occupation: null, illness: null, source: 'record',
      }));
    } catch { /* dependents optional */ }
    const familySec = sections.find((s) => s.sectionKey === 'family')?.data as Record<string, unknown> | null | undefined;
    const sectionDeps: Record<string, any>[] = Array.isArray(familySec?.dependents)
      ? (familySec.dependents as Record<string, any>[]).filter((d) => d && String(d?.name ?? '').trim() !== '')
      : [];
    if (sectionDeps.length) {
      const known = new Set(dependents.map((d) => `${d.name}|${d.relation}`.toLowerCase()));
      for (const d of sectionDeps) {
        if (known.has(`${String(d.name).trim()}|${String(d.relation ?? '').trim()}`.toLowerCase())) continue;
        dependents.push({
          name: String(d.name).trim(),
          relation: String(d.relation ?? d.relationship ?? '').trim(),
          gender: d.gender ? String(d.gender) : null,
          dob: d.dob || d.dateOfBirth ? String(d.dob || d.dateOfBirth) : null,
          occupation: d.occupation ? String(d.occupation) : null,
          illness: d.illness ? String(d.illness) : null,
          source: 'onboarding',
        });
      }
    }

    // ── Documents (real rows + versions, BUG_476) ──
    type DocVersionRow = { id: string; versionNumber: number; fileName: string; uploadedAt: string | null; uploadedByName: string | null; status: string };
    let documents: { id: string; name: string; category: string; type: string; status: string; uploadedAt: string; hasFile: boolean; currentVersion: number | null; versions: DocVersionRow[] }[] = [];
    try {
      const rows = await db.document.findMany({
        where: { employeeId: emp.id, status: { not: 'archived' } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { versions: { orderBy: { versionNumber: 'desc' }, select: { id: true, versionNumber: true, fileName: true, uploadedByName: true, status: true, createdAt: true } } },
      });
      documents = rows.map((d: any) => ({
        id: d.id, name: d.name, category: d.category || 'other', type: d.type || 'other',
        status: d.status || 'active', uploadedAt: d.uploadedAt || d.createdAt,
        hasFile: !!d.fileUrl,
        currentVersion: d.versions?.[0]?.versionNumber ?? null,
        versions: (d.versions || []).map((v: any) => ({
          id: v.id, versionNumber: v.versionNumber, fileName: v.fileName,
          uploadedAt: v.createdAt || d.uploadedAt || d.createdAt, uploadedByName: v.uploadedByName || null, status: v.status,
        })),
      }));
    } catch { /* documents optional */ }
    // BUG_476 — exact "required vs uploaded" count from the shared slot spec
    // (the required list has no Driving Licence); rows HR requested but that
    // are not uploaded yet (status 'requested') never count as uploaded.
    const secData = (k: string) => sections.find((s) => s.sectionKey === k)?.data || null;
    const experienced = experiencedFromSectionData(secData('experience') as Record<string, any> | null);
    const salaryNotCreated = bankSalaryAccountNotCreated(secData('bank') as Record<string, any> | null);
    // Document Requirements — the HR-configured slot list decides the required
    // documents (null → built-in list); exposed for the page's Documents tab.
    const documentRequirements = await loadDocumentRequirements(db, auth.tenantId);
    const requiredSlots: DocumentSlot[] = requiredDocumentSlots({ experienced, salaryAccountNotCreated: salaryNotCreated, configured: documentRequirements });
    const counted = documents.filter((d) => d.status !== 'requested');
    const docTypes = new Set(counted.map((d) => d.type.toLowerCase()));
    const slotUploaded = (slot: DocumentSlot): boolean => {
      const t = slot.type.toLowerCase();
      if (t === 'aadhaar_front' || t === 'aadhaar_back') return docTypes.has(t) || docTypes.has('aadhaar');
      return docTypes.has(t) || docTypes.has(slot.key);
    };
    const documentsSummary = {
      required: requiredSlots.length,
      uploaded: requiredSlots.filter(slotUploaded).length,
      missing: requiredSlots.filter((s) => !slotUploaded(s)).map((s) => s.label),
    };

    // ── Assigned assets (BUG_477 — real AssetAssignment rows; empty array = honest empty state) ──
    let assets: Record<string, unknown>[] = [];
    try {
      const rows = await db.assetAssignment.findMany({
        where: { employeeId: emp.id, status: { not: 'returned' } },
        include: { asset: { select: { id: true, name: true, assetTag: true, category: true, brand: true, model: true, serialNumber: true } } },
        orderBy: { assignedDate: 'desc' },
        take: 20,
      });
      assets = rows.map((a) => ({
        id: a.id,
        name: a.asset?.name || 'Asset',
        assetId: a.asset?.assetTag || null,
        category: a.asset?.category || null,
        brand: a.asset?.brand || null,
        model: a.asset?.model || null,
        serialNumber: a.asset?.serialNumber || null,
        issuedAt: a.assignedDate ? a.assignedDate.toISOString() : null,
        status: a.status || 'assigned',
        condition: a.condition || null,
        accessories: a.accessories || null,
        issuedByName: a.issuedByName || null,
        notes: a.notes || null,
        acknowledgedAt: a.acknowledgedAt ? a.acknowledgedAt.toISOString() : null,
        acknowledgedByName: a.acknowledgedByName || null,
      }));
    } catch { /* assets optional */ }

    // ── Probation (BUG_370 / BUG_492) ──
    // The latest probation review in ANY status: while it is still pending the
    // employee sees only the probation window HR set (start, period, end /
    // confirmation date). Evaluation content (decision, ratings, notes) is
    // exposed only once the review is finalized (completed / approved).
    let probation: Record<string, unknown> | null = null;
    try {
      const { parseProbationData, sanitizeProbationRatings, averageProbationRating } = await import('@/lib/probation-workflow');
      const review = await (db as any).performanceReview.findFirst({
        where: { employeeId: emp.id, reviewCycle: 'Probation' },
        orderBy: { createdAt: 'desc' },
      });
      if (review) {
        const pd = parseProbationData(review.comments);
        const startIso = pd.probationStartDate
          || (emp.dateOfJoining ? new Date(emp.dateOfJoining).toISOString() : null);
        let endIso: string | null = pd.probationEndDate || null;
        if (startIso && !endIso && (Number(pd.probationPeriod) || 0) > 0) {
          try {
            const end = new Date(startIso);
            end.setMonth(end.getMonth() + Number(pd.probationPeriod) + Number(pd.extensionPeriod || 0));
            endIso = end.toISOString();
          } catch { /* invalid dates */ }
        }
        const decision = String(pd.decision || '').toLowerCase();
        const finalized = ['completed', 'approved'].includes(String(review.status || '').toLowerCase());
        if (finalized) {
          probation = {
            status: review.status,
            outcome: decision || 'confirm',
            effectiveDate: pd.effectiveDate || (review.reviewDate ? new Date(review.reviewDate).toISOString() : null),
            probationStart: startIso,
            probationEnd: pd.revisedEndDate || endIso,
            probationPeriod: Number(pd.probationPeriod) || 0,
            ratings: sanitizeProbationRatings(pd.ratings),
            averageScore: averageProbationRating(sanitizeProbationRatings(pd.ratings)) || Number(review.overallRating) || 0,
            strengths: review.strengths || pd.strengths || null,
            improvements: review.improvements || pd.improvements || null,
            confirmedOn: decision === 'confirm'
              ? (pd.effectiveDate || (review.reviewDate ? new Date(review.reviewDate).toISOString() : null))
              : null,
          };
        } else {
          probation = {
            status: review.status || 'pending',
            outcome: null,
            probationStart: startIso,
            probationEnd: pd.revisedEndDate || endIso,
            probationPeriod: Number(pd.probationPeriod) || 0,
            extensionPeriod: Number(pd.extensionPeriod) || 0,
            plannedConfirmationDate: pd.effectiveDate || pd.revisedEndDate || endIso,
          };
        }
      }
    } catch { /* probation payload optional */ }

    // ── Profile strength (BUG_377) — computed from the sections that remain ──
    const experience = secData('experience') as any;
    const filled = (v: any) => v !== undefined && v !== null && String(v).trim() !== '';
    const filledRow = (r: any) => r && Object.values(r).some((v) => String(v ?? '').trim() !== '');
    const bankSec = (secData('bank') as any) || {};
    const addressSec = (secData('address') as any) || {};
    const personalSec = (secData('personal') as any) || {};

    const strengthSections: { key: string; label: string; complete: boolean; missing: string[] }[] = [
      {
        key: 'personal', label: 'Personal',
        missing: ([
          ['Date of birth', emp.dateOfBirth], ['Gender', emp.gender], ['PAN', emp.panNumber || personalSec.pan],
          ['Marital status', emp.maritalStatus || personalSec.maritalStatus],
        ] as [string, any][]).filter(([, v]) => !filled(v)).map(([l]) => l),
      },
      { key: 'job', label: 'Job & Employment', missing: [] }, // HR-owned — always complete
      {
        key: 'contact', label: 'Contact & Address',
        missing: ([
          ['Mobile number', emp.phone], ['Address', emp.address || (emp as Record<string, unknown>).currentAddress || addressSec.permAddress1],
        ] as [string, any][]).filter(([, v]) => !filled(v)).map(([l]) => l),
      },
      {
        key: 'emergency', label: 'Emergency',
        missing: !filled(emp.emergencyContactName) && !filled(emp.emergencyContactPhone)
          && !(Array.isArray((secData('emergency') as any)?.contacts) && (secData('emergency') as any).contacts.some(filledRow))
          ? ['At least one contact'] : [],
      },
      {
        key: 'family', label: 'Family & Dependents',
        missing: [], // dependents are optional — blank is a valid state
      },
      {
        key: 'bank', label: 'Bank',
        missing: ([
          ['Bank name', emp.bankName || bankSec.bankName], ['Account number', emp.bankAccountNo || bankSec.accountNumber], ['IFSC', emp.bankIfscCode || bankSec.ifsc],
        ] as [string, any][]).filter(([, v]) => !filled(v)).map(([l]) => l),
      },
      {
        key: 'education', label: 'Education',
        missing: !(Array.isArray(experience?.education) && experience.education.some(filledRow))
          ? ['At least one qualification'] : [],
      },
      {
        key: 'experience', label: 'Experience',
        missing: !(experience?.isFresher === true || experience?.isFresher === 'Yes')
          && !(Array.isArray(experience?.employers) && experience.employers.some(filledRow))
          ? ['Employment history (or mark as fresher)'] : [],
      },
      { key: 'overseas', label: 'Overseas (optional)', missing: [] },
      {
        key: 'documents', label: 'Documents',
        missing: documentsSummary.required > 0
          ? documentsSummary.uploaded >= documentsSummary.required
            ? []
            : [`${documentsSummary.required - documentsSummary.uploaded} required document${documentsSummary.required - documentsSummary.uploaded !== 1 ? 's' : ''} to upload`]
          : (documents.length ? [] : ['Upload at least one document']),
      },
    ].map((s) => ({ ...s, complete: s.missing.length === 0 }));

    const completeCount = strengthSections.filter((s) => s.complete).length;
    const profileStrength = {
      pct: Math.round((completeCount / strengthSections.length) * 100),
      complete: completeCount,
      total: strengthSections.length,
      sections: strengthSections,
    };

    return NextResponse.json({
      employee: emp,
      company,
      dottedManagers,
      directReports,
      approvers,
      policies,
      sections,
      dependents,
      documents,
      documentsSummary,
      documentRequirements,
      assets,
      probation,
      profileStrength,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[my-profile GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

/**
 * PATCH /api/my-profile — employee self-service actions.
 *
 * BUG-009 (QA E2E 2026-12-30) — the "Asset issued … Please acknowledge receipt"
 * notification had no employee-facing acknowledgement affordance: the profile
 * Assets tab rendered a read-only card while the HR Assets & IT dashboard
 * tracked an acknowledgement rate that could never move. This handler lets an
 * employee acknowledge receipt of THEIR OWN asset assignment (row must belong
 * to the employee record linked to the caller's user account).
 */
export async function PATCH(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const db = await getDb(request);
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], auth.userId, auth.role);
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status });
    await ensureSchemaSynced();

    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '');
    const id = String(body.id || '');
    if (action !== 'acknowledge-asset') {
      return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
    }
    if (!id) {
      return NextResponse.json({ error: 'id is required' }, { status: 400 });
    }

    const emp = await db.employee.findFirst({ where: { userId: auth.userId }, select: { id: true, firstName: true, lastName: true } });
    if (!emp) {
      return NextResponse.json({ error: 'No employee record is linked to this account' }, { status: 403 });
    }

    const assignment = await db.assetAssignment.findUnique({ where: { id }, include: { asset: { select: { name: true, assetTag: true } } } });
    if (!assignment) {
      return NextResponse.json({ error: 'Asset assignment not found' }, { status: 404 });
    }
    if (assignment.employeeId !== emp.id) {
      return NextResponse.json({ error: 'Forbidden — this asset is not assigned to you' }, { status: 403 });
    }
    if (assignment.acknowledgedAt) {
      return NextResponse.json({ item: { id: assignment.id, acknowledgedAt: assignment.acknowledgedAt.toISOString(), acknowledgedByName: assignment.acknowledgedByName }, message: 'Already acknowledged', already: true });
    }

    const name = [emp.firstName, emp.lastName].filter(Boolean).join(' ') || 'Employee';
    const updated = await db.assetAssignment.update({
      where: { id },
      data: { acknowledgedAt: new Date(), acknowledgedByName: name },
    });

    return NextResponse.json({
      item: { id: updated.id, acknowledgedAt: updated.acknowledgedAt?.toISOString() || null, acknowledgedByName: updated.acknowledgedByName || null },
      message: `Receipt of ${assignment.asset?.name || 'asset'} (${assignment.asset?.assetTag || ''}) acknowledged`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[my-profile PATCH] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
