import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import {
  PROFILE_SECTIONS,
  SECTION_KEY_TO_NAME,
  transitionLifecycle,
  writeAuditLog,
} from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { portalSectionsFromInvite } from '@/lib/employee-module-defaults';
import {
  validateSectionData,
  buildEmployeeWriteBack,
  buildEmployeeExtraWriteBack,
  collectSectionFieldChanges,
  normalizeMobile,
  type DependentWriteRow,
  type ExperienceWriteRow,
  type QualificationWriteRow,
  type SectionValidationContext,
} from '@/lib/onboarding-validation';
import { EXTRA_PROFILE_KEYS, ensureEmployeeProfileColumns } from '@/lib/employee-profile-columns';
import {
  BANK_ACCOUNT_TAKEN_MESSAGE,
  isExperiencedJoiner,
  loadDocumentCheckContext,
  loadDocumentRequirements,
} from '../_lib/mandatory-docs';

/**
 * BUG_467/468 — where every wizard section is stored (confirmed, no schema change
 * needed; all models already exist in prisma/schema.prisma):
 *
 *   Section                    Dedicated storage (all keyed by Employee.id)
 *   ────────────────────────  ─────────────────────────────────────────────
 *   Personal, Address, Bank,   EmployeeProfileSection — one row per
 *   Emergency, Family,         employeeId + sectionKey: data JSON, status
 *   Overseas, Experience       not_started → verified, draftSavedAt /
 *   (incl. Education),         submittedAt / verifiedAt, createdAt / updatedAt,
 *   Documents (snapshot)      previousData version history — plus the
 *                              write-back to the Employee columns below.
 *   Personal                   Employee.dateOfBirth / gender / phone / aadhaarNumber / panNumber …
 *   Address                    Employee.address / city / state / zipCode / personalEmail + current-* columns
 *   Bank                       Employee.bankAccountNo / bankIfscCode / bankName …
 *   Emergency                  Employee.emergencyContact* (first contact; full list in the section JSON)
 *   Family                     Dependent rows (delete-existing-then-recreate, BUG_475)
 *   Overseas                   Employee.passportNumber / passportExpiry
 *   Experience / Education     Experience + Qualification rows (synced below, BUG_467) + summary columns
 *   Documents                  Document rows (employeeId, category, type, fileUrl, status,
 *                              uploadedById, uploadedAt, createdAt / updatedAt) with
 *                              EmployeeDocumentVersion rows per re-upload (fileName, fileUrl,
 *                              mimeType, fileSize, fileHash, uploadedById/Name, createdAt,
 *                              status active → superseded) — written by
 *                              /api/employees/[id]/documents (§8).
 *
 * Nothing the joiner enters lives only in wizard state: every Save (draft or
 * submit) upserts the EmployeeProfileSection row before anything else.
 */

// Unified duplicate wording shared with Add Employee (BUG_456)
const MOBILE_TAKEN_MESSAGE = 'Mobile number already exists';


// §5.2 — GET all profile sections for the authenticated employee (onboarding portal)
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);

    // Find the employee record for this user.
    // "Set by HR" rail: the wizard's right column shows the HR-owned fields
    // (employee code, joining date, department, designation, manager,
    // location, employment type) exactly like the design mock.
    const employee = await db.employee.findFirst({
      where: { userId: auth.userId },
      select: {
        id: true,
        employeeId: true,
        firstName: true,
        lastName: true,
        email: true,
        personalEmail: true,
        // BUG_506 — the Personal-step Mobile Number prefills from this column
        phone: true,
        lifecycleStatus: true,
        employeeStatus: true,
        status: true,
        dateOfJoining: true,
        employeeType: true,
        department: { select: { id: true, name: true } },
        designation: { select: { id: true, title: true } },
        branch: { select: { id: true, name: true } },
        reportingManager: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    // Ensure schema is synced (self-heal)
    await ensureSchemaSynced();

    // Get all existing section rows for this employee
    const existingSections = await db.employeeProfileSection.findMany({
      where: { employeeId: employee.id },
    });
    const sectionMap = new Map(existingSections.map((s) => [s.sectionKey, s]));

    // Build the full 13-section list, creating missing rows on the fly (in-memory only)
    const sections = PROFILE_SECTIONS.map((sec) => {
      const row = sectionMap.get(sec.key);
      return {
        sectionKey: sec.key,
        sectionName: sec.name,
        status: row?.status || 'not_started',
        data: row?.data ? JSON.parse(row.data) : null,
        remarks: row?.remarks || null,
        draftSavedAt: row?.draftSavedAt || null,
        submittedAt: row?.submittedAt || null,
        verifiedAt: row?.verifiedAt || null,
        verifiedByName: row?.verifiedByName || null,
        resubmittedAt: row?.resubmittedAt || null,
        submissionVersion: row?.submissionVersion || 0,
      };
    });

    const verifiedCount = sections.filter((s) => s.status === 'verified').length;

    // BUG_459 — the Documents step demands more from experienced joiners
    // (relieving letter + payslips). The wizard needs the same answer the
    // server computes, so expose it here (Experience rows or a filled
    // employer in the Experience section).
    let isExperienced = false;
    try {
      const expRaw = sectionMap.get('experience')?.data;
      let expData: Record<string, unknown> = {};
      try { expData = expRaw ? JSON.parse(expRaw) : {}; } catch { expData = {}; }
      isExperienced = await isExperiencedJoiner(db, employee.id, expData);
    } catch {
      isExperienced = false;
    }

    // BUG_340/BUG_353: the joiner fills ONLY the sections HR selected in
    // Settings > Invite > "What the joiner fills". The wizard hides the rest
    // and the final submit only requires these.
    let enabledSections: string[] = portalSectionsFromInvite(null);
    try {
      const tenantId = auth.tenantId || '';
      const inviteRow = tenantId
        ? await db.employeeModuleSetting.findUnique({
            where: { tenantId_section: { tenantId, section: 'invite' } },
          }).catch(() => null)
        : null;
      const invite = inviteRow ? JSON.parse(inviteRow.value) : null;
      enabledSections = portalSectionsFromInvite(invite);
    } catch {
      // Setting unreadable → the standard joiner sections (no HR-owned or
      // removed keys — BUG_365/474, same fallback as portalSectionsFromInvite).
      enabledSections = portalSectionsFromInvite(null);
    }

    // BUG_367/463 — the completion % counts the joiner's ENABLED sections that
    // are truly done (submitted once AND not returned for correction or
    // re-drafted since) — the same rule the wizard's banner uses, so the
    // number starts at 0 and never shows 100 before the final submit.
    // Overseas is optional and excluded (BUG_367).
    const notDone = new Set(['not_started', 'in_progress', 'needs_correction']);
    const doneKeys = new Set(sections.filter((s) => s.submittedAt && !notDone.has(s.status)).map((s) => s.sectionKey));
    const countedKeys = enabledSections.filter((k) => k !== 'overseas');
    const completionPercentage = countedKeys.length
      ? Math.round((countedKeys.filter((k) => doneKeys.has(k)).length / countedKeys.length) * 100)
      : 0;

    return NextResponse.json({
      employee: {
        id: employee.id,
        employeeId: employee.employeeId,
        firstName: employee.firstName,
        lastName: employee.lastName,
        email: employee.email,
        personalEmail: employee.personalEmail,
        // BUG_506 — prefill source for the Personal-step Mobile Number
        phone: employee.phone || null,
        lifecycleStatus: employee.lifecycleStatus || 'pending_joining',
        // ── "Set by HR" rail (design right column) ──
        dateOfJoining: employee.dateOfJoining || null,
        department: employee.department?.name || null,
        designation: employee.designation?.title || null,
        managerName: employee.reportingManager
          ? `${employee.reportingManager.firstName || ''} ${employee.reportingManager.lastName || ''}`.trim()
          : null,
        location: employee.branch?.name || null,
        employmentType: employee.employeeType || null,
      },
      sections,
      enabledSections,
      isExperienced,
      summary: {
        total: sections.length,
        notStarted: sections.filter((s) => s.status === 'not_started').length,
        inProgress: sections.filter((s) => s.status === 'in_progress').length,
        submitted: sections.filter((s) => s.status === 'submitted').length,
        underReview: sections.filter((s) => s.status === 'under_review').length,
        verified: verifiedCount,
        needsCorrection: sections.filter((s) => s.status === 'needs_correction').length,
        resubmitted: sections.filter((s) => s.status === 'resubmitted').length,
        completionPercentage,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/sections GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §5.2 — Save a single section as draft (employee side)
export async function POST(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { sectionKey, data, action } = body as { sectionKey: string; data: Record<string, unknown>; action: 'draft' | 'submit' };

    if (!sectionKey || !SECTION_KEY_TO_NAME[sectionKey]) {
      return NextResponse.json({ error: 'Invalid sectionKey' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const employee = await db.employee.findFirst({
      where: { userId: auth.userId },
      select: { id: true, employeeId: true, firstName: true, lastName: true, lifecycleStatus: true, dateOfJoining: true },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    // BUG_479 — once the lifecycle is `active` the onboarding portal is closed
    // for edits: the employee works from My Profile (update requests) and HR
    // from the employee record. Reads stay open so the wizard can show the
    // read-only copy of what was submitted.
    if (employee.lifecycleStatus === 'active') {
      return NextResponse.json({
        error: 'Your profile is already active — the onboarding portal is read-only. Request any change from My Profile.',
        code: 'PORTAL_READ_ONLY',
      }, { status: 403 });
    }

    const sectionName = SECTION_KEY_TO_NAME[sectionKey];
    const dataJson = JSON.stringify(data || {});
    const now = new Date();

    // §5.2 — upsert the section row
    if (action === 'draft') {
      const status = 'in_progress';
      // Don't overwrite a verified/submitted section's status if it's already
      // been submitted — only allow drafting when the section is not_started,
      // in_progress, needs_correction, or resubmitted.
      const existing = await db.employeeProfileSection.findUnique({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
      });
      const allowedDraftStatuses = ['not_started', 'in_progress', 'needs_correction', 'resubmitted'];
      const newStatus = existing && !allowedDraftStatuses.includes(existing.status) ? existing.status : status;

      await db.employeeProfileSection.upsert({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
        create: {
          employeeId: employee.id,
          sectionKey,
          sectionName,
          status: newStatus,
          data: dataJson,
          draftSavedAt: now,
        },
        update: {
          status: newStatus,
          data: dataJson,
          draftSavedAt: now,
        },
      });

      // Move employee to profile_in_progress if currently pending_joining or invitation_sent
      if (employee.lifecycleStatus === 'pending_joining' || employee.lifecycleStatus === 'invitation_sent' || !employee.lifecycleStatus) {
        try {
          await transitionLifecycle(db, employee.id, 'profile_in_progress', {
            actorUserId: auth.userId,
            actorName: `${employee.firstName} ${employee.lastName}`,
            reason: 'Employee started filling profile sections',
          });
        } catch {
          // Non-fatal
        }
      }

      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_PROFILE_DRAFT_SAVED',
        module: 'employees',
        details: `Draft saved for section "${sectionName}"`,
        targetEmployeeId: employee.id,
        section: sectionKey,
      });

      return NextResponse.json({ ok: true, status, message: 'Draft saved' });
    }

    if (action === 'submit') {
      // BUG_366 — server-side mirror of the wizard's mandatory-field
      // validation. A section can never be marked submitted with empty
      // mandatory fields, so Review & Submit statuses (BUG_367) stay honest.
      //
      // BUG_441 — the HR-owned Date of Joining travels in the context so the
      // DOB < DOJ check is identical on both sides.
      const ctx: SectionValidationContext = {
        dateOfJoining: employee.dateOfJoining ? new Date(employee.dateOfJoining).toISOString() : null,
      };
      // BUG_459 — the Documents step is checked against the LIVE Document rows
      // (the section JSON alone proves nothing). Experienced joiners must also
      // add the relieving letter and payslips.
      // BUG_458 — the Bank step needs the same rows on 'submit': "Yes" to
      // "Salary account created?" makes the cancelled cheque mandatory right on
      // that step (validateSectionData reports it as fields.bankProof).
      let missingDocumentLabels: string[] = [];
      if (sectionKey === 'documents' || sectionKey === 'bank') {
        // Document Requirements — the tenant's HR-configured slot list decides
        // which documents exist and which are mandatory (null → built-in list).
        const configured = await loadDocumentRequirements(db, auth.tenantId);
        const docCtx = await loadDocumentCheckContext(db, employee.id, undefined, configured);
        ctx.documents = docCtx.documents;
        ctx.experienced = docCtx.experienced;
        ctx.salaryAccountNotCreated = docCtx.salaryAccountNotCreated;
        ctx.configured = configured;
        if (sectionKey === 'documents' && docCtx.missing.length > 0) {
          missingDocumentLabels = docCtx.missing.map((s) => s.label);
        }
      }
      const fieldErrors = validateSectionData(sectionKey, (data || {}) as Record<string, unknown>, ctx);
      if (missingDocumentLabels.length > 0) {
        return NextResponse.json({
          error: `Please upload the mandatory documents: ${missingDocumentLabels.join(', ')}`,
          fields: fieldErrors,
          missingDocuments: missingDocumentLabels,
        }, { status: 400 });
      }
      if (Object.keys(fieldErrors).length > 0) {
        return NextResponse.json({
          error: 'Please fill all the highlighted mandatory fields before continuing.',
          fields: fieldErrors,
        }, { status: 400 });
      }

      // BUG_457 — bank account uniqueness: the salary account must not belong
      // to another employee in this tenant. Checked on Employee.bankAccountNo
      // AND on the bank section JSON of the other employees (so a number that
      // was typed into the wizard but failed the write-back is caught too).
      if (sectionKey === 'bank') {
        const accountNo = String((data as Record<string, unknown>).accountNumber ?? '').replace(/\s/g, '');
        if (accountNo) {
          const taken = await db.employee.findFirst({
            where: { bankAccountNo: accountNo, NOT: { id: employee.id } },
            select: { id: true },
          }).catch(() => null);
          let clash = !!taken;
          if (!clash) {
            try {
              const otherBankSections = await db.employeeProfileSection.findMany({
                where: { sectionKey: 'bank', NOT: { employeeId: employee.id } },
                select: { data: true },
              });
              for (const row of otherBankSections) {
                try {
                  const d = row.data ? JSON.parse(row.data) : null;
                  if (d && String(d.accountNumber ?? '').replace(/\s/g, '') === accountNo) { clash = true; break; }
                } catch { /* unreadable JSON — ignore */ }
              }
            } catch { /* section table unavailable — Employee-column check above still ran */ }
          }
          if (clash) {
            return NextResponse.json({
              error: BANK_ACCOUNT_TAKEN_MESSAGE,
              fields: { accountNumber: BANK_ACCOUNT_TAKEN_MESSAGE, confirmAccountNumber: BANK_ACCOUNT_TAKEN_MESSAGE },
            }, { status: 409 });
          }
        }
      }

      // BUG_456/506 (portal side) — the Personal-step Mobile Number must be
      // unique: another employee (same tenant DB) already using the same
      // 10-digit number is a duplicate, whatever prefix form it was stored in.
      if (sectionKey === 'personal') {
        const mobile = normalizeMobile((data as Record<string, unknown>).mobile);
        if (mobile) {
          const taken = await db.employee.findFirst({
            where: {
              NOT: { id: employee.id },
              OR: [
                { phone: mobile },
                { phone: `+91${mobile}` },
                { phone: `91${mobile}` },
                { phone: `0${mobile}` },
                { phone: `+91 ${mobile}` },
              ],
            },
            select: { id: true, employeeId: true, firstName: true, lastName: true },
          }).catch(() => null);
          if (taken) {
            const who = `${taken.firstName || ''} ${taken.lastName || ''}`.trim() || taken.employeeId || 'another employee';
            return NextResponse.json({
              error: MOBILE_TAKEN_MESSAGE,
              code: 'MOBILE_EXISTS',
              fields: { mobile: `${MOBILE_TAKEN_MESSAGE} (used by ${who})` },
            }, { status: 409 });
          }
        }
      }

      // §5.4 — Submit the section for HR verification
      const status = 'submitted';
      // Fetch current to preserve previousData (§7.5 — retain previous submission)
      const existing = await db.employeeProfileSection.findUnique({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
      });

      const previousData = existing?.data
        ? JSON.stringify([...(JSON.parse(existing.previousData || '[]') as unknown[]), { version: existing.submissionVersion, data: JSON.parse(existing.data), submittedAt: existing.submittedAt }])
        : JSON.stringify([]);

      const newVersion = (existing?.submissionVersion || 0) + 1;

      // BUG_481 (sections part) — the previous SUBMITTED version's JSON, so
      // the audit rows below only record fields that actually changed between
      // two submissions (drafts never reach this point — the upsert below
      // overwrites `existing.data`, so this must be captured first).
      const previousVersionData: Record<string, unknown> | null = (() => {
        if (!existing?.data) return null;
        try {
          const parsed: unknown = JSON.parse(existing.data);
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : null;
        } catch { return null; }
      })();

      // LIVE BUG (joiner stuck at final submit): only the DRAFT branch moved
      // the lifecycle forward. A joiner who fills every section and clicks
      // "Save & Continue" (action: 'submit') straight through NEVER passes
      // through profile_in_progress — the final /submit then fails with
      // "Invalid lifecycle transition: invitation_sent →
      // submitted_for_verification" and the joiner is stuck forever. Move
      // the lifecycle forward on submit too, exactly like the draft branch.
      if (employee.lifecycleStatus === 'pending_joining' || employee.lifecycleStatus === 'invitation_sent' || !employee.lifecycleStatus) {
        try {
          await transitionLifecycle(db, employee.id, 'profile_in_progress', {
            actorUserId: auth.userId,
            actorName: `${employee.firstName} ${employee.lastName}`,
            reason: 'Employee submitted an onboarding section',
          });
        } catch {
          // Non-fatal — the section itself was validated and will be saved.
        }
      }

      await db.employeeProfileSection.upsert({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
        create: {
          employeeId: employee.id,
          sectionKey,
          sectionName,
          status,
          data: dataJson,
          previousData,
          submittedAt: now,
          submissionVersion: newVersion,
        },
        update: {
          status,
          data: dataJson,
          previousData,
          submittedAt: now,
          submissionVersion: newVersion,
          // Clear any prior correction remarks when resubmitting
          remarks: null,
        },
      });

      // BUG_378 — write the employee-entered values through to the Employee
      // record so they appear in My Profile immediately. HR-owned columns
      // are never touched here; the write-back only fills employee fields.
      //
      // BUG_475 — the 'family' section additionally returns a `dependents`
      // op (rows for the Dependent table). It must be stripped before
      // db.employee.update (Prisma rejects unknown arguments, P2009) and is
      // synced below as delete-existing-then-recreate — the exact pattern the
      // other row collections (Experience, skills) use. Only non-empty
      // submissions carry the op, so rows HR added by hand survive a blank
      // "no dependents" submission.
      try {
        const patch = buildEmployeeWriteBack(sectionKey, (data || {}) as Record<string, unknown>);
        const {
          dependents: dependentsOp,
          experiences: experiencesOp,
          qualifications: qualificationsOp,
          ...employeePatch
        } = patch as Record<string, unknown> & {
          dependents?: unknown;
          experiences?: unknown;
          qualifications?: unknown;
        };
        if (employeePatch && Object.keys(employeePatch).length) {
          await db.employee.update({ where: { id: employee.id }, data: employeePatch });
        }
        if (sectionKey === 'family' && Array.isArray(dependentsOp) && dependentsOp.length > 0) {
          const rows = dependentsOp as DependentWriteRow[];
          await db.dependent.deleteMany({ where: { employeeId: employee.id } });
          await db.dependent.createMany({
            data: rows.map((d) => ({
              employeeId: employee.id,
              name: d.name,
              relation: d.relation,
              dateOfBirth: d.dateOfBirth,
              gender: d.gender,
            })),
          });
        }
        // BUG_467 — Experience / Education rows go to their dedicated tables
        // (Experience, Qualification) exactly like the family dependents above:
        // delete-existing-then-recreate, only when the submission carries rows.
        if (sectionKey === 'experience') {
          if (Array.isArray(experiencesOp) && experiencesOp.length > 0) {
            const rows = experiencesOp as ExperienceWriteRow[];
            // One transaction: a failed create must never leave the employee
            // with their previous-employer rows deleted and nothing restored.
            await db.$transaction([
              db.experience.deleteMany({ where: { employeeId: employee.id } }),
              db.experience.createMany({
                data: rows.map((x) => ({
                  employeeId: employee.id,
                  company: x.company,
                  designation: x.designation,
                  startDate: x.startDate,
                  endDate: x.endDate,
                  isCurrent: x.isCurrent,
                  description: x.description,
                })),
              }),
            ]);
          }
          if (Array.isArray(qualificationsOp) && qualificationsOp.length > 0) {
            const rows = qualificationsOp as QualificationWriteRow[];
            await db.$transaction([
              db.qualification.deleteMany({ where: { employeeId: employee.id } }),
              db.qualification.createMany({
                data: rows.map((q) => ({
                  employeeId: employee.id,
                  degree: q.degree,
                  institution: q.institution,
                  year: q.year,
                  percentage: q.percentage,
                })),
              }),
            ]);
          }
        }
      } catch (e) {
        // Non-fatal: the section JSON is the source of truth for the wizard.
        console.warn('[onboarding-portal/sections POST] write-back skipped:', e instanceof Error ? e.message : e);
      }

      // RAW-column write-back (2026-12-21) — current address, experience &
      // education summaries and statutory ids live in runtime extra columns
      // that Prisma cannot update (P2009). Without this the HR-side employee
      // detail page showed '—' for everything the joiner filled in those
      // sections even after approval.
      try {
        const extraPatch = buildEmployeeExtraWriteBack(sectionKey, (data || {}) as Record<string, unknown>);
        const pairs = Object.entries(extraPatch).filter(([k]) => (EXTRA_PROFILE_KEYS as readonly string[]).includes(k));
        if (pairs.length) {
          await ensureEmployeeProfileColumns(db);
          const sets = pairs.map(([col], i) => `"${col}" = $${i + 1}`).join(', ');
          const params: unknown[] = pairs.map(([, val]) => val);
          params.push(employee.id);
          await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets} WHERE "id" = $${params.length}`, ...params);
        }
      } catch (e) {
        // Non-fatal: the section JSON remains the source of truth.
        console.warn('[onboarding-portal/sections POST] raw write-back skipped:', e instanceof Error ? e.message : e);
      }

      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_PROFILE_SECTION_SUBMITTED',
        module: 'employees',
        details: `Section "${sectionName}" submitted for verification (v${newVersion})`,
        targetEmployeeId: employee.id,
        section: sectionKey,
      });

      // BUG_481 (sections part) — field-level audit trail on every submission:
      // one EMPLOYEE_PROFILE_FIELD_UPDATED row per field whose value changed
      // vs the previous submitted version of this section. The section-level
      // row above is kept as-is. Capped at 40 rows per submission so a
      // runaway payload cannot flood the AuditLog (overflow is summarised in
      // the section-level details).
      try {
        const changedFields = collectSectionFieldChanges(previousVersionData, (data || {}) as Record<string, unknown>, 40);
        for (const ch of changedFields) {
          await writeAuditLog(db, {
            userId: auth.userId,
            action: 'EMPLOYEE_PROFILE_FIELD_UPDATED',
            module: 'employees',
            details: `${sectionName}: "${ch.label}" changed on submission (v${newVersion})`,
            targetEmployeeId: employee.id,
            section: sectionKey,
            fieldName: ch.field,
            oldValue: ch.oldValue,
            newValue: ch.newValue,
          });
        }
        if (changedFields.length >= 40) {
          await writeAuditLog(db, {
            userId: auth.userId,
            action: 'EMPLOYEE_PROFILE_FIELD_UPDATED',
            module: 'employees',
            details: `${sectionName}: 40+ fields changed on submission (v${newVersion}) — field rows capped`,
            targetEmployeeId: employee.id,
            section: sectionKey,
          });
        }
      } catch (e) {
        // Non-fatal: the submission itself is already recorded above.
        console.warn('[onboarding-portal/sections POST] field audit skipped:', e instanceof Error ? e.message : e);
      }

      return NextResponse.json({ ok: true, status, message: 'Section submitted for verification' });
    }

    return NextResponse.json({ error: 'Invalid action. Use "draft" or "submit".' }, { status: 400 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/sections POST] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
