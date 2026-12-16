/**
 * NEW ONBOARDING — ASSETS & IT SEED
 * Populates the module's third tab ("Equipment Assignment Board"):
 *   • inventory assets (existing Asset table — the single source assets
 *     are fetched from for allocation)
 *   • IT Account Provisioning requests across every workflow state
 *     (pending → approved → completed → active, plus rejected/revoked)
 *   • Asset Allocation records with IT verification + employee
 *     acknowledgement states, wired to the real employees
 *
 * All employee references are REAL records (onboarding employees that
 * flowed in from preboarding + the company's other active employees).
 *
 * Usage:  DATABASE_URL=<neon-url> npx tsx prisma/seed-new-onboarding-assets-it.ts
 * Idempotent: clears only this module's provisioning/allocation tables
 * and resets the assets it itself seeded.
 */
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaNeon } from '@prisma/adapter-neon';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString = process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('No database connection string found. Set POSTGRES_PRISMA_URL, POSTGRES_URL, or DATABASE_URL');
}
const adapter = /localhost|127\.0\.0\.1|\[::1\]/i.test(connectionString)
  ? new PrismaPg({ connectionString })
  : new PrismaNeon({ connectionString });
const prisma = new PrismaClient({ adapter });

const D = (s: string) => new Date(s);
const COMPANY = 'Tech Globe';
const IT_OWNERS = ['IT Admin', 'Syed Shazeb'];

// ─── inventory assets (existing Assets & IT inventory table) ───
const ASSETS: Array<{
  tag: string; name: string; category: string; brand: string; model: string;
  serial: string; condition: string;
}> = [
  { tag: 'AST-00113', name: 'MacBook Air M3 (13")', category: 'laptop', brand: 'Apple', model: 'MacBook Air M3', serial: 'AP11345678', condition: 'new' },
  { tag: 'AST-00114', name: 'HP LaserJet Printer', category: 'other', brand: 'HP', model: 'LaserJet M404', serial: 'HP11456789', condition: 'good' },
  { tag: 'AST-00115', name: 'Samsung Galaxy Tab S9', category: 'tablet', brand: 'Samsung', model: 'Galaxy Tab S9', serial: 'SM11567890', condition: 'new' },
  { tag: 'AST-00116', name: 'Dell Laptop (15.6")', category: 'laptop', brand: 'Dell', model: 'Inspiron 15', serial: 'DL11678901', condition: 'good' },
  { tag: 'AST-00117', name: 'Dell Docking Station', category: 'accessory', brand: 'Dell', model: 'WD19', serial: 'DD44332211', condition: 'new' },
  { tag: 'AST-00118', name: 'Lenovo Laptop (14")', category: 'laptop', brand: 'Lenovo', model: 'ThinkPad T14', serial: 'LN11223344', condition: 'good' },
  { tag: 'AST-00119', name: 'iPhone 15', category: 'mobile', brand: 'Apple', model: 'iPhone 15', serial: 'IP6778899', condition: 'excellent' },
  { tag: 'AST-00120', name: 'Dell Headset', category: 'accessory', brand: 'Dell', model: 'Dell Pro', serial: 'DL99887766', condition: 'good' },
  { tag: 'AST-00121', name: 'Logitech Keyboard', category: 'accessory', brand: 'Logitech', model: 'K380', serial: 'LG55667788', condition: 'excellent' },
  { tag: 'AST-00122', name: 'HP Monitor (24")', category: 'monitor', brand: 'HP', model: 'Series 7', serial: 'HP98765432', condition: 'good' },
  { tag: 'AST-00123', name: 'Dell Laptop (15.6")', category: 'laptop', brand: 'Dell', model: 'Inspiron 15', serial: 'DL12345678', condition: 'good' },
];

// ─── IT provisioning requests (design image 2 states) ───
type ProvSeed = {
  requestId: string; employeeCode: string; employeeName: string; department: string; designation: string;
  officialEmail: string; loginUsername: string; applications: string; roleProfile: string;
  vpn: boolean; device: string; status: string; requestDate: Date;
  accountCreated?: boolean; activated?: boolean;
};
const PROVISIONING: ProvSeed[] = [
  // the 4 live onboarding employees (flowed in from preboarding)
  {
    requestId: 'ITP-2026-005', employeeCode: 'Marq001', employeeName: 'Meera Iyer',
    department: 'Customer Support', designation: 'Business Analyst',
    officialEmail: 'meera.iyer@marqaitech.com', loginUsername: 'meera.iyer',
    applications: 'Google Workspace, BambooHR', roleProfile: 'Employee (Basic)',
    vpn: false, device: 'Laptop', status: 'active', requestDate: D('2026-12-01'),
    accountCreated: true, activated: true,
  },
  {
    requestId: 'ITP-2026-007', employeeCode: 'Marq002', employeeName: 'Rohan Sharma',
    department: 'Software Development', designation: 'Technical Interviewer',
    officialEmail: 'rohan.sharma@techglobe.com', loginUsername: 'rohan.sharma',
    applications: 'Slack, GitHub, Jira', roleProfile: 'Developer',
    vpn: true, device: 'Laptop', status: 'pending', requestDate: D('2026-12-09'),
  },
  {
    requestId: 'ITP-2026-006', employeeCode: 'Marq003', employeeName: 'Nikhil Rao',
    department: 'Software Development', designation: 'Technical Interviewer',
    officialEmail: 'nikhil.rao@techglobe.com', loginUsername: 'nikhil.rao',
    applications: 'Google Workspace', roleProfile: 'Employee (Basic)',
    vpn: false, device: 'Desktop', status: 'rejected', requestDate: D('2026-12-08'),
  },
  {
    requestId: 'ITP-2026-008', employeeCode: 'Marq004', employeeName: 'Priya Sharma',
    department: 'Software Development', designation: 'Senior Software Developer',
    officialEmail: 'priya.sharma@testcandidate.com', loginUsername: 'priya.sharma',
    applications: 'Jira, Confluence, GitHub', roleProfile: 'Developer',
    vpn: true, device: 'Laptop', status: 'approved', requestDate: D('2026-12-10'),
  },
  // other real employees of the company (historic provisioning)
  {
    requestId: 'ITP-2026-001', employeeCode: 'EMP-MXMXU70J', employeeName: 'Ananya Reddy',
    department: 'Software Development', designation: 'Junior Software Developer',
    officialEmail: 'ananya.reddy@testcandidate.com', loginUsername: 'ananya.reddy',
    applications: 'Jira, GitHub, Slack', roleProfile: 'Developer',
    vpn: true, device: 'Laptop', status: 'active', requestDate: D('2026-11-20'),
    accountCreated: true, activated: true,
  },
  {
    requestId: 'ITP-2026-002', employeeCode: 'EMP-MXN0I7OA', employeeName: 'Kavya Nair',
    department: 'Operations', designation: 'Business Analyst',
    officialEmail: 'kavya.nair@testcandidate.com', loginUsername: 'kavya.nair',
    applications: 'Google Workspace, Zoom', roleProfile: 'Operations',
    vpn: false, device: 'Laptop', status: 'completed', requestDate: D('2026-12-07'),
    accountCreated: true,
  },
  {
    requestId: 'ITP-2026-003', employeeCode: 'RQA004', employeeName: 'Shaik Siraj',
    department: 'Software Development', designation: 'Junior Software Developer',
    officialEmail: 'shaiksiraj@marqaitech.com', loginUsername: 'shaik.siraj',
    applications: 'GitHub, Jira', roleProfile: 'Developer',
    vpn: true, device: 'Laptop', status: 'active', requestDate: D('2026-11-25'),
    accountCreated: true, activated: true,
  },
  {
    requestId: 'ITP-2026-004', employeeCode: 'RQA006', employeeName: 'Mohith Marqaitech',
    department: 'Software Development', designation: 'Technical Interviewer',
    officialEmail: 'mohith@marqaitech.com', loginUsername: 'mohith',
    applications: 'Google Workspace, Slack', roleProfile: 'Employee (Basic)',
    vpn: false, device: 'Desktop', status: 'revoked', requestDate: D('2026-11-18'),
  },
];

// ─── asset allocations (design image 1 + 3 states) ───
type AllocSeed = {
  tag: string; employeeCode: string; employeeName: string; onboardingId?: string;
  assignedDate: Date; condition: string; issuedBy: string; accessories?: string;
  verified: boolean; acknowledged: boolean; status: string; remarks?: string;
  expectedReturn?: Date;
};
const ALLOCATIONS: AllocSeed[] = [
  {
    tag: 'AST-00123', employeeCode: 'Marq002', employeeName: 'Rohan Sharma', onboardingId: 'ONB-2026-002',
    assignedDate: D('2026-12-10'), condition: 'good', issuedBy: 'IT Admin',
    verified: true, acknowledged: true, status: 'active', remarks: 'Primary laptop for development work',
  },
  {
    tag: 'AST-00122', employeeCode: 'Marq004', employeeName: 'Priya Sharma', onboardingId: 'ONB-2027-001',
    assignedDate: D('2026-12-08'), condition: 'good', issuedBy: 'Syed Shazeb', accessories: 'HDMI Cable',
    verified: true, acknowledged: true, status: 'active',
  },
  {
    tag: 'AST-00121', employeeCode: 'EMP-MXMXU70J', employeeName: 'Ananya Reddy',
    assignedDate: D('2026-12-05'), condition: 'excellent', issuedBy: 'IT Admin',
    verified: false, acknowledged: false, status: 'pending',
  },
  {
    tag: 'AST-00120', employeeCode: 'EMP-MXN0A87V', employeeName: 'Rahul Verma',
    assignedDate: D('2026-12-01'), condition: 'good', issuedBy: 'Syed Shazeb', accessories: 'USB Cable',
    verified: true, acknowledged: true, status: 'active',
  },
  {
    tag: 'AST-00119', employeeCode: 'EMP-MXN0I7OA', employeeName: 'Kavya Nair',
    assignedDate: D('2026-11-28'), condition: 'excellent', issuedBy: 'IT Admin', accessories: 'Cover, Cable',
    verified: true, acknowledged: true, status: 'active', expectedReturn: D('2027-06-28'),
  },
  {
    tag: 'AST-00118', employeeCode: 'Marq001', employeeName: 'Meera Iyer', onboardingId: 'ONB-2026-001',
    assignedDate: D('2026-11-25'), condition: 'good', issuedBy: 'IT Admin', accessories: 'Charger',
    verified: true, acknowledged: true, status: 'active',
  },
  {
    tag: 'AST-00117', employeeCode: 'Marq003', employeeName: 'Nikhil Rao', onboardingId: 'ONB-2026-003',
    assignedDate: D('2026-12-12'), condition: 'new', issuedBy: 'Syed Shazeb', accessories: 'Power Adapter',
    verified: false, acknowledged: false, status: 'pending',
  },
  {
    tag: 'AST-00116', employeeCode: 'RQA004', employeeName: 'Shaik Siraj',
    assignedDate: D('2026-11-15'), condition: 'good', issuedBy: 'IT Admin', accessories: 'Charger, Mouse',
    verified: true, acknowledged: true, status: 'active',
  },
  {
    tag: 'AST-00115', employeeCode: 'TE-HU-0742', employeeName: 'Ammuu S',
    assignedDate: D('2026-11-10'), condition: 'good', issuedBy: 'Syed Shazeb',
    verified: true, acknowledged: false, status: 'pending', remarks: 'Tablet for HR floor demos',
  },
  {
    tag: 'AST-00114', employeeCode: 'RQA007', employeeName: 'Mallesh Marqaitech',
    assignedDate: D('2026-10-18'), condition: 'good', issuedBy: 'IT Admin',
    verified: true, acknowledged: true, status: 'returned', remarks: 'Shared printer — returned to IT floor',
  },
  {
    tag: 'AST-00113', employeeCode: 'RQA006', employeeName: 'Mohith Marqaitech',
    assignedDate: D('2026-10-05'), condition: 'good', issuedBy: 'IT Admin',
    verified: true, acknowledged: true, status: 'revoked', remarks: 'Allocation cancelled — joining withdrawn',
  },
];

async function main() {
  console.log('[seed-new-onboarding-assets-it] clearing module data…');
  await prisma.newOnboardingAssetEvent.deleteMany();
  await prisma.newOnboardingAssetAllocation.deleteMany();
  await prisma.newOnboardingProvisioningEvent.deleteMany();
  await prisma.newOnboardingProvisioning.deleteMany();
  // reset the assets this seed owns (AST-001xx) so statuses recompute cleanly
  await prisma.asset.updateMany({ where: { assetTag: { startsWith: 'AST-001' } }, data: { status: 'available' } });

  // ─── 1. inventory assets (upsert by assetTag) ───
  for (const a of ASSETS) {
    await prisma.asset.upsert({
      where: { assetTag: a.tag },
      create: {
        assetTag: a.tag, name: a.name, category: a.category, brand: a.brand, model: a.model,
        serialNumber: a.serial, condition: a.condition, status: 'available',
        purchaseDate: D('2026-09-15'),
      },
      update: {
        name: a.name, category: a.category, brand: a.brand, model: a.model,
        serialNumber: a.serial, condition: a.condition,
      },
    });
  }
  const assetByTag = new Map(
    (await prisma.asset.findMany({ where: { assetTag: { in: ASSETS.map(a => a.tag) } }, select: { id: true, assetTag: true } }))
      .map(a => [a.assetTag, a.id]),
  );

  // ─── 2. provisioning requests + audit events ───
  for (const p of PROVISIONING) {
    const base: Record<string, unknown> = {
      requestId: p.requestId, employeeCode: p.employeeCode, employeeName: p.employeeName,
      company: COMPANY, department: p.department, designation: p.designation,
      officialEmail: p.officialEmail, loginUsername: p.loginUsername,
      applicationAccess: p.applications, roleProfile: p.roleProfile,
      vpnAccess: p.vpn, deviceRequirement: p.device,
      itOwner: IT_OWNERS[p.requestId.charCodeAt(6) % IT_OWNERS.length],
      status: p.status, requestDate: p.requestDate,
    };
    if (p.accountCreated) {
      base.accountCreated = true;
      base.accountCreatedByName = 'IT Admin';
      base.accountCreatedAt = new Date(p.requestDate.getTime() + 86400000);
    }
    if (p.activated) {
      base.activated = true;
      base.activatedByName = 'IT Admin';
      base.activatedAt = new Date(p.requestDate.getTime() + 2 * 86400000);
    }
    if (p.status === 'approved') {
      base.approvedByName = 'Madhuri Marqaitech';
      base.approvedAt = new Date(p.requestDate.getTime() + 43200000);
    }
    if (p.status === 'rejected') {
      base.rejectedByName = 'Madhuri Marqaitech';
      base.rejectedAt = new Date(p.requestDate.getTime() + 43200000);
    }
    if (p.status === 'revoked') {
      base.revokedByName = 'System';
      base.revokedAt = new Date(p.requestDate.getTime() + 5 * 86400000);
    }
    if (p.status === 'active') {
      base.activationSentAt = new Date(p.requestDate.getTime() + 3 * 86400000);
    }
    const prov = await prisma.newOnboardingProvisioning.create({ data: base as never, select: { id: true } });

    // audit trail matching each workflow state
    const events: Array<{ action: string; detail: string; actor: string; at: Date }> = [
      { action: 'created', detail: `IT provisioning request auto-generated from onboarding for ${p.employeeName}`, actor: 'System', at: p.requestDate },
      { action: 'notified', detail: `IT Admin notification sent to ${IT_OWNERS[0]}`, actor: 'System', at: new Date(p.requestDate.getTime() + 60000) },
    ];
    if (p.status === 'approved') events.push({ action: 'approved', detail: 'Approved by Madhuri Marqaitech', actor: 'Madhuri Marqaitech', at: new Date(p.requestDate.getTime() + 43200000) });
    if (p.status === 'rejected') events.push({ action: 'rejected', detail: 'Rejected by Madhuri Marqaitech — role profile did not match the requisition', actor: 'Madhuri Marqaitech', at: new Date(p.requestDate.getTime() + 43200000) });
    if (p.accountCreated) events.push({ action: 'account_created', detail: `Official email ${p.officialEmail} and application accounts created by IT Admin`, actor: 'IT Admin', at: new Date(p.requestDate.getTime() + 86400000) });
    if (p.activated) {
      events.push({ action: 'activation_resent', detail: `Secure activation instructions sent to ${p.officialEmail}`, actor: 'IT Admin', at: new Date(p.requestDate.getTime() + 3 * 86400000) });
      events.push({ action: 'activated', detail: 'Access activated by IT Admin — activation date recorded', actor: 'IT Admin', at: new Date(p.requestDate.getTime() + 2 * 86400000) });
    }
    if (p.status === 'revoked') events.push({ action: 'revoked', detail: 'Access revoked automatically — joining cancelled', actor: 'System', at: new Date(p.requestDate.getTime() + 5 * 86400000) });
    await prisma.newOnboardingProvisioningEvent.createMany({
      data: events.map(e => ({
        provisioningId: prov.id, action: e.action, detail: e.detail, actor: e.actor, createdAt: e.at,
      })),
    });
  }

  // ─── 3. asset allocations + audit events + inventory status flip ───
  for (const a of ALLOCATIONS) {
    const asset = ASSETS.find(x => x.tag === a.tag)!;
    const verifiedAt = a.verified ? new Date(a.assignedDate.getTime() + 2 * 86400000) : null;
    const acknowledgedAt = a.acknowledged ? new Date(a.assignedDate.getTime() + 86400000) : null;
    const alloc = await prisma.newOnboardingAssetAllocation.create({
      data: {
        assetId: assetByTag.get(a.tag) || null,
        assetTag: a.tag, assetName: asset.name, category: asset.category,
        serialNumber: asset.serial, brand: asset.brand, model: asset.model,
        accessories: a.accessories || null,
        onboardingId: a.onboardingId || null,
        employeeCode: a.employeeCode, employeeName: a.employeeName,
        assignedDate: a.assignedDate,
        assetCondition: a.condition,
        issuedBy: a.issuedBy,
        expectedReturn: a.expectedReturn || null,
        remarks: a.remarks || null,
        notifyEmail: true,
        itVerified: a.verified,
        itVerifiedByName: a.verified ? a.issuedBy : null,
        itVerifiedAt: verifiedAt,
        acknowledgedAt,
        acknowledgedByName: a.acknowledged ? a.employeeName : null,
        acknowledgementNote: a.acknowledged ? 'Signed digitally on receipt' : null,
        status: a.status,
        returnedAt: a.status === 'returned' ? D('2026-12-02') : null,
        revokedAt: a.status === 'revoked' ? D('2026-11-08') : null,
      },
      select: { id: true },
    });

    const events: Array<{ action: string; detail: string; actor: string; at: Date }> = [
      { action: 'allocated', detail: `${a.tag} — ${asset.name} allocated to ${a.employeeName} (${a.employeeCode}) by ${a.issuedBy}`, actor: a.issuedBy, at: a.assignedDate },
      { action: 'notified', detail: `In-app + email notification sent to ${a.employeeName}`, actor: a.issuedBy, at: new Date(a.assignedDate.getTime() + 120000) },
    ];
    if (a.acknowledged && acknowledgedAt) {
      events.push({ action: 'acknowledged', detail: 'Employee acknowledgement recorded — signed digitally on receipt', actor: a.employeeName, at: acknowledgedAt });
    }
    if (a.verified && verifiedAt) {
      events.push({ action: 'verified', detail: `IT verification completed by ${a.issuedBy}${a.acknowledged ? ' — allocation is now Active' : ' — awaiting employee acknowledgement'}`, actor: a.issuedBy, at: verifiedAt });
    }
    if (a.status === 'returned') {
      events.push({ action: 'returned', detail: `Asset returned by ${a.employeeName} — sent for inspection before re-availability`, actor: a.employeeName, at: D('2026-12-02') });
      events.push({ action: 'inspection', detail: 'Inspection in progress — asset held in maintenance', actor: 'IT Admin', at: D('2026-12-03') });
    }
    if (a.status === 'revoked') {
      events.push({ action: 'revoked', detail: 'Allocation revoked automatically — joining cancelled. Asset returned to Available', actor: 'System', at: D('2026-11-08') });
    }
    await prisma.newOnboardingAssetEvent.createMany({
      data: events.map(e => ({ allocationId: alloc.id, action: e.action, detail: e.detail, actor: e.actor, createdAt: e.at })),
    });

    // inventory availability: assigned for live allocations, inspection for
    // returns, available for revoked
    const assetId = assetByTag.get(a.tag);
    if (assetId) {
      const nextStatus = a.status === 'active' || a.status === 'pending' ? 'assigned' : a.status === 'returned' ? 'maintenance' : 'available';
      await prisma.asset.update({ where: { id: assetId }, data: { status: nextStatus } });
    }
  }

  const [provCount, allocCount, assetCount] = await Promise.all([
    prisma.newOnboardingProvisioning.count(),
    prisma.newOnboardingAssetAllocation.count(),
    prisma.asset.count(),
  ]);
  console.log(`[seed-new-onboarding-assets-it] done: ${provCount} provisioning requests, ${allocCount} allocations, ${assetCount} inventory assets.`);
}

main()
  .catch(e => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
