import { NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { resolveAuthenticatedUser } from '@/lib/auth-resolve';
import type { PrismaClient } from '@/generated/prisma/client';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const MODULE_DEFINITIONS = [
  { key: 'dashboard', name: 'Dashboard', category: 'Core HR', icon: 'LayoutDashboard', sortOrder: 1 },
  { key: 'employees', name: 'Employees', category: 'Core HR', icon: 'Users', sortOrder: 2 },
  { key: 'company', name: 'Company', category: 'Core HR', icon: 'Building2', sortOrder: 3 },
  { key: 'recruitment', name: 'Recruitment', category: 'Talent', icon: 'UserPlus', sortOrder: 4 },
  { key: 'requisitions', name: 'Requisitions', category: 'Talent', icon: 'ClipboardList', sortOrder: 5 },
  { key: 'offers', name: 'Offers', category: 'Talent', icon: 'FileText', sortOrder: 6 },
  { key: 'job_portal', name: 'Job Portal', category: 'Talent', icon: 'Globe', sortOrder: 7 },
  { key: 'ai_interview', name: 'AI Interview', category: 'Talent', icon: 'Bot', sortOrder: 8 },
  { key: 'onboarding', name: 'Onboarding', category: 'Lifecycle', icon: 'UserCheck', sortOrder: 9 },
  { key: 'preboarding', name: 'Preboarding', category: 'Lifecycle', icon: 'ClipboardCheck', sortOrder: 10 },
  { key: 'attendance', name: 'Attendance', category: 'Time', icon: 'Clock', sortOrder: 11 },
  { key: 'qr-scanner', name: 'QR Scanner', category: 'Time', icon: 'Aperture', sortOrder: 26 }, // gate entry/exit console — assign to security roles
  { key: 'leave', name: 'Leave', category: 'Time', icon: 'CalendarOff', sortOrder: 12 },
  { key: 'timesheets', name: 'Timesheets', category: 'Time', icon: 'Timer', sortOrder: 13 },
  { key: 'payroll', name: 'Payroll', category: 'Compensation', icon: 'Banknote', sortOrder: 14 },
  { key: 'salary_structures', name: 'Salary Structures', category: 'Compensation', icon: 'Coins', sortOrder: 15 },
  { key: 'performance', name: 'Performance', category: 'Performance', icon: 'TrendingUp', sortOrder: 16 },
  { key: 'training', name: 'Training', category: 'Performance', icon: 'GraduationCap', sortOrder: 17 },
  { key: 'engagement', name: 'Engagement', category: 'Performance', icon: 'Heart', sortOrder: 18 },
  { key: 'succession', name: 'Succession', category: 'Performance', icon: 'ArrowUpRight', sortOrder: 19 },
  { key: 'projects', name: 'Projects', category: 'Operations', icon: 'FolderKanban', sortOrder: 20 },
  { key: 'travel', name: 'Travel', category: 'Operations', icon: 'Plane', sortOrder: 21 },
  { key: 'expenses', name: 'Expenses', category: 'Operations', icon: 'Receipt', sortOrder: 22 },
  { key: 'assets', name: 'Assets', category: 'Operations', icon: 'Monitor', sortOrder: 23 },
  { key: 'documents', name: 'Documents', category: 'Operations', icon: 'FileStack', sortOrder: 24 },
  { key: 'clients', name: 'Clients', category: 'External', icon: 'Handshake', sortOrder: 25 },
  { key: 'vendors', name: 'Vendors', category: 'External', icon: 'Truck', sortOrder: 26 },
  { key: 'helpdesk', name: 'Helpdesk', category: 'Support', icon: 'Headphones', sortOrder: 27 },
  { key: 'grievances', name: 'Grievances', category: 'Support', icon: 'AlertTriangle', sortOrder: 28 },
  { key: 'ai_assistant', name: 'AI Assistant', category: 'Support', icon: 'Sparkles', sortOrder: 29 },
  { key: 'docs', name: 'Documentation', category: 'Knowledge', icon: 'BookOpen', sortOrder: 30 },
  { key: 'workflows', name: 'Workflows', category: 'Governance', icon: 'GitBranch', sortOrder: 31 },
  { key: 'reports', name: 'Reports', category: 'Governance', icon: 'BarChart3', sortOrder: 32 },
  { key: 'settings', name: 'Settings', category: 'Governance', icon: 'Settings', sortOrder: 33 },
  { key: 'notifications', name: 'Notifications', category: 'Governance', icon: 'Bell', sortOrder: 34 },
  { key: 'super_admin', name: 'Super Admin', category: 'Admin', icon: 'Shield', sortOrder: 35 },
  { key: 'tenant_admin', name: 'Tenant Admin', category: 'Admin', icon: 'ShieldCheck', sortOrder: 36 },
  { key: 'ai_admin', name: 'AI Admin', category: 'Admin', icon: 'Brain', sortOrder: 37 },
  { key: 'tenant_configuration', name: 'Tenant Configuration', category: 'Admin', icon: 'Settings', sortOrder: 38 },
  { key: 'subscriptions', name: 'Subscriptions', category: 'Admin', icon: 'CreditCard', sortOrder: 39 },
  { key: 'packages', name: 'Packages', category: 'Admin', icon: 'Package', sortOrder: 40 },
  { key: 'domain_management', name: 'Domain Management', category: 'Admin', icon: 'Globe', sortOrder: 41 },
  { key: 'purchase_transactions', name: 'Purchase Transactions', category: 'Admin', icon: 'DollarSign', sortOrder: 42 },
  { key: 'tenant_usage', name: 'Tenant Usage Metrics', category: 'Admin', icon: 'BarChart2', sortOrder: 43 },
  { key: 'tenant_tickets', name: 'Tenant Support Tickets', category: 'Admin', icon: 'HelpCircle', sortOrder: 44 },
  { key: 'storage_quotas', name: 'Storage Quotas', category: 'Admin', icon: 'HardDrive', sortOrder: 45 },
  { key: 'sso_providers', name: 'SSO Providers', category: 'Admin', icon: 'Lock', sortOrder: 46 },
  { key: 'trial_requests', name: 'Trial Requests', category: 'Admin', icon: 'Briefcase', sortOrder: 47 },
  { key: 'rbac', name: 'RBAC Management', category: 'Admin', icon: 'Shield', sortOrder: 48 },
  { key: 'storage_analytics', name: 'Storage Analytics', category: 'Admin', icon: 'Database', sortOrder: 49 },
  { key: 'comm_governance', name: 'Communication Governance', category: 'Admin', icon: 'MessageCircle', sortOrder: 50 },
  { key: 'invoices', name: 'Invoices', category: 'Finance', icon: 'FileText', sortOrder: 51 },
  { key: 'accounts', name: 'Accounts', category: 'Finance', icon: 'Wallet', sortOrder: 52 },
  { key: 'crm', name: 'CRM', category: 'External', icon: 'Users', sortOrder: 53 },
  { key: 'separation', name: 'Separation', category: 'Lifecycle', icon: 'UserMinus', sortOrder: 54 },
  { key: 'insurance', name: 'Insurance', category: 'Benefits', icon: 'HeartShield', sortOrder: 55 },
  { key: 'loans', name: 'Loans', category: 'Compensation', icon: 'Banknote', sortOrder: 56 },
  { key: 'claims', name: 'Claims', category: 'Compensation', icon: 'FileCheck', sortOrder: 57 },
];

const DEFAULT_ACTIONS = ['view', 'create', 'edit', 'delete', 'export', 'approve'];
const LIMITED_ACTION_MODULES = ['dashboard', 'notifications', 'docs'];
const ADMIN_ONLY_MODULES = ['super_admin', 'ai_admin'];

// 10 predefined roles
const SYSTEM_ROLES = [
  { key: 'super_admin', name: 'Super Administrator', description: 'Full system access across all tenants — manages platform configuration, RBAC, audit logs, and all tenant operations', level: 0, isSystem: true, tenantId: null as string | null },
  { key: 'tenant_admin', name: 'Tenant Administrator', description: 'Full access within their tenant — manages company RBAC, organization settings, and all HR operations', level: 1, isSystem: true, tenantId: null as string | null },
  { key: 'hr_admin', name: 'HR Manager / HR Admin', description: 'Manages all HR operations including recruitment, onboarding, employee lifecycle, leave, attendance, performance, training, and HR policies', level: 2, isSystem: true },
  { key: 'finance_admin', name: 'Finance Manager / Finance Admin', description: 'Manages payroll, salary structures, expenses, invoices, accounts, loans, claims, and financial reporting', level: 2, isSystem: true },
  { key: 'manager', name: 'Manager', description: 'Manages team operations — view employees, approve leaves/expenses/travel, manage performance reviews, and assign tasks', level: 3, isSystem: true },
  { key: 'travel_admin', name: 'Travel Admin', description: 'Manages travel requests, approvals, policies, and travel expense settlements', level: 3, isSystem: true },
  { key: 'crm_admin', name: 'CRM Admin', description: 'Manages clients, vendors, CRM operations, and external relationship management', level: 3, isSystem: true },
  // BRD §3.1 — IT Admin: IT provisioning / asset allocation stakeholder with
  // its own console (/it-admin) and onboarding provisioning queue.
  { key: 'it_admin', name: 'IT Admin', description: 'Manages IT provisioning, devices, network, security, software licenses, IT tickets, and new-hire asset allocation', level: 3, isSystem: true },
  // Finance: self-service finance role (distinct from Finance Manager) —
  // views payroll/salary data, submits expenses, and runs the onboarding
  // payroll setup queue per BRD §9.3.
  { key: 'finance', name: 'Finance', description: 'Finance self-service — view payroll and salary structures, submit and track expenses, and complete new-hire payroll setup during onboarding', level: 4, isSystem: true },
  { key: 'employee', name: 'Employee', description: 'Self-service access — view own profile, apply leave/expenses/travel, submit timesheets, access helpdesk and documents', level: 4, isSystem: true },
];

// Role-specific module assignments and actions
const HR_ADMIN_FULL_MODULES = ['dashboard', 'employees', 'company', 'recruitment', 'requisitions', 'offers', 'job_portal', 'ai_interview', 'onboarding', 'preboarding', 'attendance', 'leave', 'performance', 'training', 'engagement', 'succession', 'separation', 'documents', 'helpdesk', 'grievances', 'settings', 'reports', 'notifications', 'workflows', 'insurance'];
const HR_ADMIN_LIMITED_MODULES: Record<string, string[]> = {
  timesheets: ['view', 'create', 'edit', 'export'],
  payroll: ['view', 'create', 'edit', 'export'],
  salary_structures: ['view', 'create', 'edit', 'export'],
  assets: ['view', 'create', 'edit', 'export'],
  ai_assistant: ['view', 'create', 'edit', 'export'],
  docs: ['view', 'create', 'edit', 'export'],
};

const FINANCE_ADMIN_FULL_MODULES = ['dashboard', 'payroll', 'salary_structures', 'expenses', 'invoices', 'accounts', 'loans', 'claims', 'timesheets', 'reports', 'settings'];
const FINANCE_ADMIN_LIMITED_MODULES: Record<string, string[]> = {
  employees: ['view', 'create', 'edit', 'export'],
  company: ['view', 'create', 'edit', 'export'],
  attendance: ['view', 'create', 'edit', 'export'],
  leave: ['view', 'create', 'edit', 'export'],
  documents: ['view', 'create', 'edit', 'export'],
  notifications: ['view', 'create', 'edit', 'export'],
  travel: ['view', 'create', 'edit', 'export'],
};

const MANAGER_FULL_MODULES: string[] = []; // No full-action modules for manager
const MANAGER_LIMITED_MODULES: Record<string, string[]> = {
  dashboard: ['view', 'create', 'edit', 'approve'],
  employees: ['view', 'create', 'edit', 'approve'],
  attendance: ['view', 'create', 'edit', 'approve'],
  leave: ['view', 'create', 'edit', 'approve'],
  timesheets: ['view', 'create', 'edit', 'approve'],
  performance: ['view', 'create', 'edit', 'approve'],
  training: ['view', 'create', 'edit', 'approve'],
  engagement: ['view', 'create', 'edit', 'approve'],
  succession: ['view', 'create', 'edit', 'approve'],
  expenses: ['view', 'create', 'edit', 'approve'],
  travel: ['view', 'create', 'edit', 'approve'],
  projects: ['view', 'create', 'edit', 'approve'],
  reports: ['view', 'create', 'edit', 'approve'],
};
const MANAGER_VIEW_ONLY_MODULES = ['payroll', 'salary_structures', 'company', 'recruitment', 'onboarding', 'documents', 'notifications', 'helpdesk'];

const TRAVEL_ADMIN_FULL_MODULES = ['dashboard', 'travel', 'expenses', 'reports', 'settings', 'docs', 'notifications'];
const TRAVEL_ADMIN_LIMITED_MODULES: Record<string, string[]> = {
  employees: ['view', 'create', 'edit'],
  company: ['view', 'create', 'edit'],
  documents: ['view', 'create', 'edit'],
};

const CRM_ADMIN_FULL_MODULES = ['dashboard', 'clients', 'vendors', 'reports', 'settings', 'docs', 'notifications'];
const CRM_ADMIN_LIMITED_MODULES: Record<string, string[]> = {
  employees: ['view', 'create', 'edit'],
  expenses: ['view', 'create', 'edit'],
  invoices: ['view', 'create', 'edit'],
  accounts: ['view', 'create', 'edit'],
  documents: ['view', 'create', 'edit'],
};

// IT Admin: full control of the IT suite (mirrors roleAccess MODULE_ACCESS
// it_admin_module) plus view/operate access on the modules it provisions for.
const IT_ADMIN_FULL_MODULES = ['it_admin_module', 'assets', 'helpdesk'];
const IT_ADMIN_LIMITED_MODULES: Record<string, string[]> = {
  dashboard: ['view'],
  employees: ['view', 'edit', 'export'],
  onboarding: ['view', 'create', 'edit'],
  company: ['view'],
  documents: ['view', 'create', 'edit'],
  notifications: ['view'],
  reports: ['view'],
};

// Finance: self-service (mirrors roleAccess SELF_SERVICE_ROLE_KEYS) plus
// read access to the finance domain and the BRD §9.3 payroll setup queue.
const FINANCE_FULL_MODULES = ['expenses'];
const FINANCE_LIMITED_MODULES: Record<string, string[]> = {
  dashboard: ['view'],
  payroll: ['view'],
  salary_structures: ['view'],
  invoices: ['view', 'create', 'edit'],
  accounts: ['view'],
  loans: ['view'],
  claims: ['view'],
  onboarding: ['view', 'edit'],
  leave: ['view', 'create'],
  attendance: ['view', 'create'],
  timesheets: ['view', 'create'],
  travel: ['view', 'create'],
  documents: ['view'],
  notifications: ['view'],
};

const EMPLOYEE_VIEW_ONLY_MODULES = ['dashboard', 'company', 'insurance', 'helpdesk', 'grievances', 'documents', 'notifications', 'docs'];
const EMPLOYEE_SELF_SERVICE_MODULES: Record<string, string[]> = {
  leave: ['view', 'create'],
  attendance: ['view', 'create'],
  timesheets: ['view', 'create'],
  expenses: ['view', 'create'],
  travel: ['view', 'create'],
  training: ['view', 'create'],
  assets: ['view', 'create'],
  performance: ['view', 'create'],
};

async function seedRBACData(userId?: string, dbClient?: PrismaClient) {
  // 2026-12 FIX — the seed MUST run against the database the caller's tenant
  // actually uses. The old implementation referenced the bare global `db`
  // (src/lib/db.ts — the PLATFORM database) regardless of who called it, so
  // tenants routed to a dedicated database (e.g. the QA tenant's copied DB via
  // the TenantDatabase registry) never received the seeded roles: the writes
  // silently landed in the platform DB while the tenant's RBAC screens kept
  // reading their own DB. Handlers now resolve the request-scoped client via
  // getDb(request) and pass it in; getPlatformDb() remains the safe default.
  const db = dbClient ?? getPlatformDb();
  let modulesCreated = 0, permissionsCreated = 0, rolesCreated = 0, rolePermissionsCreated = 0, userRoleAssignmentsCreated = 0;

  // Step 1: Create/update modules and permissions
  for (const modDef of MODULE_DEFINITIONS) {
    const existingModule = await db.module.findUnique({ where: { key: modDef.key } });
    if (!existingModule) {
      const createdModule = await db.module.create({ data: { key: modDef.key, name: modDef.name, category: modDef.category, icon: modDef.icon, sortOrder: modDef.sortOrder } });
      const actions = LIMITED_ACTION_MODULES.includes(modDef.key) ? ['view'] : DEFAULT_ACTIONS;
      for (const action of actions) {
        await db.permission.create({ data: { moduleId: createdModule.id, action, description: `${action} ${modDef.name.toLowerCase()}` } });
        permissionsCreated++;
      }
      modulesCreated++;
    }
  }

  // Step 2: Create standard roles — remove any non-standard roles
  // First, delete all existing roles that are NOT in the standard 10
  const standardKeys = SYSTEM_ROLES.map(r => r.key);
  const nonStandardRoles = await db.role.findMany({
    where: { key: { notIn: standardKeys } }
  });
  for (const role of nonStandardRoles) {
    // Delete role permissions and user assignments first (cascade should handle this)
    await db.rolePermission.deleteMany({ where: { roleId: role.id } });
    await db.userRoleAssignment.deleteMany({ where: { roleId: role.id } });
    await db.role.delete({ where: { id: role.id } });
  }

  const createdRoles: Record<string, string> = {};
  for (const roleDef of SYSTEM_ROLES) {
    // 2026-12 IDEMPOTENCY FIX — every system role is a TENANT-AGNOSTIC
    // registry row (tenantId null): the roles list ORs `tenantId: null` for
    // visibility, so null-tenant rows are what every tenant's RBAC screens
    // read. The old code LOOKED UP tenant-level roles by
    // `tenantId: tenants[0].id` but CREATED them with `tenantId: undefined`
    // (the defs carry no tenantId → Prisma stores NULL) — the lookup could
    // never match its own writes, so every seed run duplicated the entire
    // role set. Lookup now matches what we create; one row per key, ever.
    const existingRole = await db.role.findFirst({
      where: { key: roleDef.key, tenantId: null, companyId: null },
      // Deterministic keeper: the OLDEST row per key. Legacy databases carry
      // duplicate sets from the pre-idempotency bug; cleanup keeps the oldest
      // row per key, so the seed must resolve to the same row.
      orderBy: { createdAt: 'asc' },
    });
    if (!existingRole) {
      const role = await db.role.create({ data: { name: roleDef.name, key: roleDef.key, description: roleDef.description, isSystem: roleDef.isSystem, level: roleDef.level, tenantId: null, status: 'active', createdBy: userId || null } });
      createdRoles[roleDef.key] = role.id;
      rolesCreated++;
    } else {
      // Update existing role with current name/description
      await db.role.update({
        where: { id: existingRole.id },
        data: { name: roleDef.name, description: roleDef.description, level: roleDef.level, isSystem: roleDef.isSystem }
      });
      createdRoles[roleDef.key] = existingRole.id;
    }
  }

  // 2026-12 DUPLICATE CLEANUP — the pre-idempotency bug left multiple copies of
  // every system role in existing databases (5+ rows per key, each visible in
  // every role dropdown). The lookup above resolves to the keeper (oldest row
  // per key) but never removed the extra copies. Re-point references to the
  // keeper, then delete the extras so repeated seeds CONVERGE to one row per key.
  let duplicateRolesRemoved = 0;
  for (const roleDef of SYSTEM_ROLES) {
    const keeperId = createdRoles[roleDef.key];
    if (!keeperId) continue;
    const dupes = await db.role.findMany({
      where: { key: roleDef.key, tenantId: null, companyId: null, id: { not: keeperId } },
      orderBy: { createdAt: 'asc' },
    });
    for (const dupe of dupes) {
      // Re-point assignments so no user loses their role. Where a user already
      // holds the keeper assignment (unique constraint), drop the dupe's copy.
      try {
        await db.userRoleAssignment.updateMany({ where: { roleId: dupe.id }, data: { roleId: keeperId } });
      } catch {
        try {
          const dupeAssignments = await db.userRoleAssignment.findMany({ where: { roleId: dupe.id }, select: { id: true, userId: true } });
          for (const ua of dupeAssignments) {
            try {
              await db.userRoleAssignment.update({ where: { id: ua.id }, data: { roleId: keeperId } });
            } catch {
              await db.userRoleAssignment.delete({ where: { id: ua.id } });
            }
          }
        } catch { /* best-effort */ }
      }
      try {
        // Keeper permissions are re-created below by assignPermissions; drop
        // the dupe's set before deleting the row.
        await db.rolePermission.deleteMany({ where: { roleId: dupe.id } });
        await db.role.delete({ where: { id: dupe.id } });
        duplicateRolesRemoved++;
      } catch { /* still referenced elsewhere — leave it, the roles GET dedup hides it in UI */ }
    }
  }

  // Step 3: Assign permissions to roles
  const allModules = await db.module.findMany({ include: { permissions: true } });
  const moduleMap = new Map(allModules.map((m) => [m.key, m]));

  const assignPermissions = async (roleId: string, moduleKeys: string[], allowedActions?: string[]) => {
    // Clear existing permissions first for clean slate
    await db.rolePermission.deleteMany({ where: { roleId } });
    
    for (const moduleKey of moduleKeys) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (allowedActions && !allowedActions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  };

  // super_admin: ALL modules, ALL actions (including Admin category)
  if (createdRoles.super_admin) await assignPermissions(createdRoles.super_admin, MODULE_DEFINITIONS.map((m) => m.key));
  
  // tenant_admin: All except super_admin/ai_admin modules
  if (createdRoles.tenant_admin) await assignPermissions(createdRoles.tenant_admin, MODULE_DEFINITIONS.filter((m) => !ADMIN_ONLY_MODULES.includes(m.key)).map((m) => m.key));
  
  // hr_admin: Full actions on HR modules, limited on others
  if (createdRoles.hr_admin) {
    await assignPermissions(createdRoles.hr_admin, HR_ADMIN_FULL_MODULES, ['view', 'create', 'edit', 'delete', 'export', 'approve']);
    for (const [moduleKey, actions] of Object.entries(HR_ADMIN_LIMITED_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.hr_admin, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // finance_admin: Full actions on finance modules, limited on others
  if (createdRoles.finance_admin) {
    await assignPermissions(createdRoles.finance_admin, FINANCE_ADMIN_FULL_MODULES, ['view', 'create', 'edit', 'delete', 'export', 'approve']);
    for (const [moduleKey, actions] of Object.entries(FINANCE_ADMIN_LIMITED_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.finance_admin, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // manager: View+create+edit+approve on team modules, view only on others
  if (createdRoles.manager) {
    await assignPermissions(createdRoles.manager, MANAGER_FULL_MODULES, ['view', 'create', 'edit', 'delete', 'export', 'approve']);
    for (const [moduleKey, actions] of Object.entries(MANAGER_LIMITED_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.manager, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
    for (const moduleKey of MANAGER_VIEW_ONLY_MODULES) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (perm.action !== 'view') continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.manager, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // travel_admin: Full access on travel modules, limited on others
  if (createdRoles.travel_admin) {
    await assignPermissions(createdRoles.travel_admin, TRAVEL_ADMIN_FULL_MODULES, ['view', 'create', 'edit', 'delete', 'export', 'approve']);
    for (const [moduleKey, actions] of Object.entries(TRAVEL_ADMIN_LIMITED_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.travel_admin, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // crm_admin: Full access on CRM modules, limited on others
  if (createdRoles.crm_admin) {
    await assignPermissions(createdRoles.crm_admin, CRM_ADMIN_FULL_MODULES, ['view', 'create', 'edit', 'delete', 'export', 'approve']);
    for (const [moduleKey, actions] of Object.entries(CRM_ADMIN_LIMITED_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.crm_admin, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // it_admin: Full access on IT modules, limited view/operate elsewhere
  if (createdRoles.it_admin) {
    await assignPermissions(createdRoles.it_admin, IT_ADMIN_FULL_MODULES, ['view', 'create', 'edit', 'delete', 'export', 'approve']);
    for (const [moduleKey, actions] of Object.entries(IT_ADMIN_LIMITED_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.it_admin, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // finance: self-service expense submission + finance-domain read access
  if (createdRoles.finance) {
    await assignPermissions(createdRoles.finance, FINANCE_FULL_MODULES, ['view', 'create', 'edit', 'delete', 'export']);
    for (const [moduleKey, actions] of Object.entries(FINANCE_LIMITED_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.finance, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // employee: View only + self-service create
  if (createdRoles.employee) {
    for (const moduleKey of EMPLOYEE_VIEW_ONLY_MODULES) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (perm.action !== 'view') continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.employee, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
    for (const [moduleKey, actions] of Object.entries(EMPLOYEE_SELF_SERVICE_MODULES)) {
      const mod = moduleMap.get(moduleKey);
      if (!mod) continue;
      for (const perm of mod.permissions) {
        if (!actions.includes(perm.action)) continue;
        try {
          await db.rolePermission.create({ data: { roleId: createdRoles.employee, permissionId: perm.id, granted: true } });
          rolePermissionsCreated++;
        } catch { /* skip duplicates */ }
      }
    }
  }

  // Step 4: Migrate users to the new 8-role system
  const roleKeyMap: Record<string, string> = {
    super_admin: 'super_admin',
    tenant_admin: 'tenant_admin',
    hr_admin: 'hr_admin',
    company_hr_admin: 'hr_admin',
    hrhead: 'hr_admin',
    recruitmenthead: 'hr_admin',
    finance_admin: 'finance_admin',
    // 2026-12: 'finance' and 'it_admin' are first-class system roles now —
    // keep their identity instead of collapsing them into finance_admin/hr_admin.
    finance: 'finance',
    it_admin: 'it_admin',
    manager: 'manager',
    travel_admin: 'travel_admin',
    crm_admin: 'crm_admin',
    employee: 'employee',
    recruiter: 'hr_admin',
    candidate: 'employee',
    job_seeker: 'employee',
    admin: 'hr_admin',
  };

  const users = await db.user.findMany();
  for (const user of users) {
    const newRoleKey = roleKeyMap[user.role];
    if (!newRoleKey || !createdRoles[newRoleKey]) continue;
    
    // Update User.role field to new role
    await db.user.update({
      where: { id: user.id },
      data: { role: newRoleKey }
    });

    // Remove existing role assignments
    await db.userRoleAssignment.deleteMany({ where: { userId: user.id } });

    // Create new role assignment
    const companies = await db.company.findMany({ take: 1 });
    try {
      await db.userRoleAssignment.create({
        data: {
          userId: user.id,
          roleId: createdRoles[newRoleKey],
          companyId: companies.length > 0 && newRoleKey !== 'super_admin' && (newRoleKey !== 'tenant_admin' && newRoleKey !== 'ceo') ? companies[0].id : null,
          assignedBy: userId || null
        }
      });
      userRoleAssignmentsCreated++;
    } catch { /* skip */ }
  }

  return { modulesCreated, permissionsCreated, rolesCreated, rolePermissionsCreated, userRoleAssignmentsCreated, nonStandardRolesRemoved: nonStandardRoles.length, duplicateRolesRemoved };
}

export async function GET(request: Request) {
  try {
    // 2026-12 FIX — resolve the request's tenant database (test-platform hosts
    // route to TEST_TENANT_SLUG's dedicated DB; the real platform site stays
    // on the platform DB) so the bootstrap seed lands where callers read.
    const db = await getDb(request);
    const result = await seedRBACData(undefined, db);
    return NextResponse.json({ success: true, message: 'RBAC data seeded successfully with 10 predefined roles', data: result }, { headers: corsHeaders() });
  } catch (error) {
    console.error('RBAC seed error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const isTableMissing = errorMessage.includes('does not exist') || errorMessage.includes('relation') || errorMessage.includes('table') || errorMessage.includes('Invalid');
    return NextResponse.json(
      { 
        error: 'Failed to seed RBAC data', 
        details: errorMessage,
        tableMissing: isTableMissing,
        hint: isTableMissing 
          ? 'RBAC tables are missing from the database. Please redeploy the application (push to main branch) so that "prisma db push" runs during the build and creates the required tables. Also ensure POSTGRES_PRISMA_URL environment variable is set in Vercel.'
          : undefined
      }, 
      { status: 500, headers: corsHeaders() }
    );
  }
}

export async function POST(request: Request) {
  try {
    const { user } = await resolveAuthenticatedUser(request);
    if (!user || (user.role !== 'super_admin' && (user.role !== 'tenant_admin' && user.role !== 'ceo'))) return NextResponse.json({ error: 'Only administrators can seed RBAC data' }, { status: 403, headers: corsHeaders() });

    // 2026-12 FIX — the resolved request client is now actually passed into
    // the seeder (previously resolved and then ignored — the seed always ran
    // against the platform DB and the tenant never received the roles).
    const db = await getDb(request);
    const result = await seedRBACData(user.id, db);
    return NextResponse.json({ success: true, message: 'RBAC data seeded successfully with 10 predefined roles', data: result }, { headers: corsHeaders() });
  } catch (error) {
    console.error('RBAC seed error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const isTableMissing = errorMessage.includes('does not exist') || errorMessage.includes('relation') || errorMessage.includes('table') || errorMessage.includes('Invalid');
    return NextResponse.json(
      { 
        error: 'Failed to seed RBAC data', 
        details: errorMessage,
        tableMissing: isTableMissing,
        hint: isTableMissing 
          ? 'RBAC tables are missing from the database. Please redeploy the application (push to main branch) so that "prisma db push" runs during the build and creates the required tables.'
          : undefined
      }, 
      { status: 500, headers: corsHeaders() }
    );
  }
}
