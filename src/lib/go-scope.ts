/**
 * GENSPARK ONBOARDING — scope model helpers.
 *
 * The approved workflow gives trainings, policies, sessions and templates a
 * 3-level assignment scope:
 *   · 'general'     → applies to ALL employees (every department/designation)
 *   · 'department'  → one department from the EMPLOYEE MODULE master
 *   · 'designation' → one department + one designation combination
 *
 * When a department (+ designation) is selected — in Start Onboarding or the
 * Training & Induction role tab — the matching set is resolved as:
 *   general items + department items (same dept) + designation items
 *   (same dept + designation).
 */
import type { PrismaClient } from '@/generated/prisma/client';

export const GO_SCOPES = ['general', 'department', 'designation'] as const;
export type GoScopeKind = (typeof GO_SCOPES)[number];

export interface GoDeptRef { id: string; name: string }
export interface GoDesigRef { id: string; title: string; departmentId: string }

/** The 5 manager-led sessions HR schedules once a manager is assigned. */
export const GO_MANAGER_SESSION_TYPES = [
  { type: 'welcome_call', title: 'Welcome call' },
  { type: 'team_intro', title: 'Team intro' },
  { type: 'plan_306090', title: '30-60-90 plan' },
  { type: 'first_project', title: 'First project' },
  { type: 'weekly_1v1', title: 'Weekly 1:1 set' },
] as const;

export interface GoFileBlob {
  name: string;
  mime: string;
  size: number;
  dataUrl: string;
}

/** Max upload sizes (data-URL form) — materials 10MB, videos 25MB. */
export const GO_MAX_MATERIAL = 14 * 1024 * 1024;
export const GO_MAX_VIDEO = 34 * 1024 * 1024;

/** Load the employee-module masters: departments + designations. */
export async function loadMasters(db: PrismaClient): Promise<{
  departments: GoDeptRef[];
  designations: GoDesigRef[];
}> {
  const [departments, designations] = await Promise.all([
    db.department.findMany({
      where: { status: 'active' },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    db.designation.findMany({
      where: { status: 'active' },
      orderBy: { title: 'asc' },
      select: { id: true, title: true, departmentId: true },
    }),
  ]);
  return { departments, designations };
}

/** Validate a scope + department/designation pair against the masters. */
export async function validateScopeSelection(
  db: PrismaClient,
  scope: string,
  departmentId?: string | null,
  designationId?: string | null,
): Promise<{ error?: string; department?: GoDeptRef; designation?: GoDesigRef }> {
  if (!GO_SCOPES.includes(scope as GoScopeKind)) return { error: 'Invalid scope' };
  if (scope === 'general') return {};
  if (!departmentId) return { error: 'Department is required for this scope' };
  const department = await db.department.findUnique({ where: { id: departmentId }, select: { id: true, name: true } });
  if (!department) return { error: 'Department not found', department: undefined };
  if (scope === 'department') return { department };
  if (!designationId) return { error: 'Designation is required for this scope' };
  const designation = await db.designation.findUnique({
    where: { id: designationId },
    select: { id: true, title: true, departmentId: true },
  });
  if (!designation) return { error: 'Designation not found' };
  if (designation.departmentId !== departmentId) {
    return { error: 'Designation does not belong to the selected department' };
  }
  return { department, designation };
}

/**
 * Resolve the trainings that apply to a department (+ designation):
 * general + department + department+designation items, Active only.
 */
export async function resolveScopedTrainings(
  db: PrismaClient,
  departmentId: string | null,
  designationId: string | null,
) {
  const items = await db.gOTrainingItem.findMany({
    where: {
      status: 'Active',
      OR: [
        { scope: 'general' },
        ...(departmentId
          ? [
              { scope: 'department', departmentId },
              ...(designationId ? [{ scope: 'designation' as const, departmentId, designationId }] : []),
            ]
          : []),
      ],
    },
    orderBy: [{ name: 'asc' }],
  });
  return items.map(item => ({
    id: item.id,
    name: item.name,
    duration: item.duration,
    scope: item.scope,
    scopeLabel: scopeLabel(item.scope, item.departmentName, item.designationName),
    material: (item.materialFile as GoFileBlob | null)?.name ?? item.material,
    materialFile: item.materialFile as GoFileBlob | null,
    videoUrl: item.videoUrl,
    videoFile: item.videoFile as GoFileBlob | null,
  }));
}

/** Resolve the policies that apply to a department (+ designation). */
export async function resolveScopedPolicies(
  db: PrismaClient,
  departmentId: string | null,
  designationId: string | null,
) {
  const items = await db.gOPolicyItem.findMany({
    where: {
      status: 'Active',
      OR: [
        { scope: 'general' },
        ...(departmentId
          ? [
              { scope: 'department', departmentId },
              ...(designationId ? [{ scope: 'designation' as const, departmentId, designationId }] : []),
            ]
          : []),
      ],
    },
    orderBy: [{ name: 'asc' }],
  });
  return items.map(p => ({
    id: p.id,
    name: p.name,
    version: p.version,
    scope: p.scope,
    scopeLabel: scopeLabel(p.scope, p.departmentName, p.designationName),
    sourceModule: p.sourceModule,
  }));
}

/** Human label for a scope value. */
export function scopeLabel(
  scope: string,
  departmentName?: string | null,
  designationName?: string | null,
): string {
  if (scope === 'general') return 'General — all employees';
  if (scope === 'department') return departmentName ? `Department — ${departmentName}` : 'Department';
  if (scope === 'designation') {
    if (departmentName && designationName) return `${departmentName} · ${designationName}`;
    return designationName || 'Department + designation';
  }
  return scope;
}

/** Parse & size-check an uploaded file blob (data URL JSON) from a body. */
export function parseFileBlob(value: unknown, max: number, what: string): GoFileBlob | null | { error: string } {
  if (value == null) return null;
  if (typeof value !== 'object') return { error: `Invalid ${what} payload` };
  const b = value as Partial<GoFileBlob>;
  if (!b.name || !b.dataUrl || typeof b.dataUrl !== 'string') return { error: `${what}: name and dataUrl are required` };
  if (!/^data:[^;]+;base64,/.test(b.dataUrl)) return { error: `${what}: dataUrl must be a base64 data URL` };
  if (b.dataUrl.length > max) return { error: `${what} too large — max ${Math.floor(max / (1024 * 1024)) - 4}MB` };
  return { name: b.name, mime: b.mime || 'application/octet-stream', size: b.size || b.dataUrl.length, dataUrl: b.dataUrl };
}
