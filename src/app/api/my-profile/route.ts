/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle and request payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { hydrateEmployeeFromSections } from '@/lib/employee-section-hydrate';

/**
 * GET /api/my-profile — everything the ESS My Profile page needs, in one call.
 *
 * BUG_368/369/370 — HR-entered details (employment, tenure, probation,
 * contract, company mapping) are returned from the live Employee record so
 * the page shows real data instead of static placeholders.
 * BUG_371 — bank details HR entered, masked on the client (no UPI ID ever).
 * BUG_372 — reporting manager + approver chain (update_profile workflow tiers).
 * BUG_373 — policies & assignments (leave / attendance / salary structure).
 * BUG_374 — section list aligned with onboarding.
 * BUG_375 — dependents come from the onboarding "family" section (no nominee
 *           badges — Nominees was removed from onboarding, BUG_362).
 * BUG_376 — none of the removed fields (Domicile, Driving Licence, UPI,
 *           Height/Weight, Nominees, Statutory) are exposed here.
 * BUG_377 — profile strength computed from the sections that remain, with the
 *           incomplete list returned alongside.
 * BUG_378 — employee-submitted onboarding sections (personal, address, bank,
 *           emergency, family, overseas, experience) are included.
 */
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const db = await getDb(request);
    await ensureSchemaSynced();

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

    // BUG_368/384 — several HR-entered fields (grade, sub-dept, posting, bank
    // holder & type, etc.) live in RAW Employee columns outside the Prisma
    // model. findFirst never returns them, so My Profile showed '—' even when
    // HR had set them. Read the raw columns and merge them into the payload.
    try {
      const RAW_PROFILE_COLS = [
        'grade', 'subDept', 'skill', 'plant', 'posting',
        'bankAccountHolderName', 'bankAccountType',
        'sourceOfHire', 'totalExperience', 'noticePeriodDays',
      ];
      const rawRows = await (db as any).$queryRawUnsafe(
        `SELECT ${RAW_PROFILE_COLS.map((c) => `"${c}"`).join(', ')} FROM "Employee" WHERE id = $1 LIMIT 1`,
        emp.id,
      );
      if (Array.isArray(rawRows) && rawRows[0]) {
        for (const c of RAW_PROFILE_COLS) {
          const v = (rawRows[0] as Record<string, unknown>)[c];
          if (v !== undefined && (emp as Record<string, unknown>)[c] === undefined) {
            (emp as Record<string, unknown>)[c] = v;
          }
        }
      }
    } catch { /* raw columns may not exist on a tenant yet — harmless */ }
    // BUG_453 — Employee Sub Type (Add Employee) and the parked profile photo
    // are runtime columns too; each is read on its own so a missing column on
    // an older tenant never hides the others.
    const rawQueryDb = db as unknown as { $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown> };
    for (const column of ['employeeSubType', 'avatarPending', 'avatarPendingAt'] as const) {
      try {
        const rows = await rawQueryDb.$queryRawUnsafe(`SELECT "${column}" FROM "Employee" WHERE id = $1 LIMIT 1`, emp.id);
        const v = Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined)?.[column] : undefined;
        // BUG_411 — the column name itself is the Employee key (a stray identifier
        // here threw a ReferenceError that was swallowed by the catch below, so
        // employeeSubType / avatarPending never reached the ESS page).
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

    const directReports = await db.employee.findMany({
      where: { reportingManagerId: emp.id, status: 'active' },
      select: { id: true, firstName: true, lastName: true, employeeId: true },
      take: 20,
    });

    // ── Approver chain as configured by HR (update_profile workflow) ──
    let approvers: { approverType: string; approverName: string }[] = [];
    try {
      const tenantId = (auth as any).tenantId || '';
      if (tenantId) {
        const cfgRow = await (db as any).employeeWorkflowConfig?.findFirst({
          where: { tenantId, workflowType: 'update_profile', isActive: true },
          orderBy: { updatedAt: 'desc' },
        });
        if (cfgRow?.config) {
          const cfg = JSON.parse(cfgRow.config);
          if (Array.isArray(cfg.tiers)) {
            approvers = cfg.tiers.map((t: any) => ({
              approverType: t.approverType,
              approverName: t.approverName || t.approverType.replace(/_/g, ' '),
            }));
          }
        }
      }
    } catch { /* config is optional */ }

    // ── Policies & assignments — BUG_373 ──
    const policies: { leave?: { id: string; name: string } | null; attendance?: { id: string; name: string } | null; salaryStructure?: { id: string; name: string } | null } = {
      leave: null, attendance: null, salaryStructure: null,
    };
    try {
      if (emp.leavePolicyId) {
        const p = await (db as any).leavePolicyRule?.findUnique({ where: { id: emp.leavePolicyId }, select: { id: true, name: true } });
        if (p) policies.leave = p;
      }
    } catch { /* optional */ }
    try {
      if (emp.attendancePolicyId) {
        const p = await (db as any).attendancePolicyConfig?.findUnique({ where: { id: emp.attendancePolicyId }, select: { id: true, name: true } });
        if (p) policies.attendance = p;
      }
    } catch { /* optional */ }
    try {
      if (emp.salaryStructureId) {
        const p = await (db as any).salaryStructure?.findUnique({ where: { id: emp.salaryStructureId }, select: { id: true, name: true } });
        if (p) policies.salaryStructure = p;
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
    // fills ONLY empty Employee columns (bloodGroup from the Personal section,
    // salutation, current address, …) exactly like GET /api/employees/[id].
    try {
      const hydrated = hydrateEmployeeFromSections(emp as unknown as Record<string, Record<string, unknown>>, sectionRows);
      Object.assign(emp, hydrated);
    } catch { /* hydration optional */ }

    // ── Documents (real rows, no fake cards) ──
    let documents: { id: string; name: string; category: string; type: string; status: string; uploadedAt: string }[] = [];
    try {
      const rows = await db.document.findMany({
        where: { employeeId: emp.id, status: 'active' },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      documents = rows.map((d: any) => ({
        id: d.id, name: d.name, category: d.category || 'other', type: d.type || 'other',
        status: d.status || 'active', uploadedAt: d.uploadedAt || d.createdAt,
      }));
    } catch { /* documents optional */ }

    // ── Probation outcome (BUG_492) — the employee sees their own finalized
    // probation review (status completed/approved only) with the decision,
    // dates, per-criterion ratings and evaluation notes. Pending or rejected
    // workflow states are never exposed here. ──
    let probation: Record<string, unknown> | null = null;
    try {
      const { parseProbationData, sanitizeProbationRatings, averageProbationRating } = await import('@/lib/probation-workflow');
      const review = await (db as any).performanceReview.findFirst({
        where: { employeeId: emp.id, reviewCycle: 'Probation', status: { in: ['completed', 'approved'] } },
        orderBy: { createdAt: 'desc' },
      });
      if (review) {
        const pd = parseProbationData(review.comments);
        const ratings = sanitizeProbationRatings(pd.ratings);
        const startIso = pd.probationStartDate
          || (emp.dateOfJoining ? new Date(emp.dateOfJoining).toISOString() : null);
        let endIso: string | null = null;
        if (startIso && (Number(pd.probationPeriod) || 0) > 0) {
          try {
            const end = new Date(startIso);
            end.setMonth(end.getMonth() + Number(pd.probationPeriod) + Number(pd.extensionPeriod || 0));
            endIso = end.toISOString();
          } catch { /* invalid dates */ }
        }
        const decision = String(pd.decision || '').toLowerCase();
        probation = {
          status: review.status,
          outcome: decision || 'confirm',
          effectiveDate: pd.effectiveDate || (review.reviewDate ? new Date(review.reviewDate).toISOString() : null),
          probationStart: startIso,
          probationEnd: pd.revisedEndDate || endIso,
          probationPeriod: Number(pd.probationPeriod) || 0,
          ratings,
          averageScore: averageProbationRating(ratings) || Number(review.overallRating) || 0,
          strengths: review.strengths || pd.strengths || null,
          improvements: review.improvements || pd.improvements || null,
          confirmedOn: decision === 'confirm'
            ? (pd.effectiveDate || (review.reviewDate ? new Date(review.reviewDate).toISOString() : null))
            : null,
        };
      }
    } catch { /* probation payload optional */ }

    // ── Profile strength (BUG_377) — computed from the sections that remain ──
    const sec = (k: string) => sections.find((s) => s.sectionKey === k)?.data || null;
    const experience = sec('experience') as any;
    const filled = (v: any) => v !== undefined && v !== null && String(v).trim() !== '';
    const filledRow = (r: any) => r && Object.values(r).some((v) => String(v ?? '').trim() !== '');

    const strengthSections: { key: string; label: string; complete: boolean; missing: string[] }[] = [
      {
        key: 'personal', label: 'Personal',
        missing: ([
          ['Date of birth', emp.dateOfBirth], ['Gender', emp.gender], ['PAN', emp.panNumber],
          ['Marital status', emp.maritalStatus || (sec('personal') as any)?.maritalStatus],
        ] as [string, any][]).filter(([, v]) => !filled(v)).map(([l]) => l),
      },
      { key: 'job', label: 'Job & Employment', missing: [] }, // HR-owned — always complete
      {
        key: 'contact', label: 'Contact & Address',
        missing: ([
          ['Mobile number', emp.phone], ['Address', emp.address || emp.city],
        ] as [string, any][]).filter(([, v]) => !filled(v)).map(([l]) => l),
      },
      {
        key: 'emergency', label: 'Emergency',
        missing: !filled(emp.emergencyContactName) && !filled(emp.emergencyContactPhone)
          && !(Array.isArray((sec('emergency') as any)?.contacts) && (sec('emergency') as any).contacts.some(filledRow))
          ? ['At least one contact'] : [],
      },
      {
        key: 'family', label: 'Family & Dependents',
        missing: [], // dependents are optional — blank is a valid state
      },
      {
        key: 'bank', label: 'Bank',
        missing: ([
          ['Bank name', emp.bankName], ['Account number', emp.bankAccountNo], ['IFSC', emp.bankIfscCode],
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
      { key: 'documents', label: 'Documents', missing: documents.length ? [] : ['Upload at least one document'] },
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
      documents,
      probation,
      profileStrength,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[my-profile GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
