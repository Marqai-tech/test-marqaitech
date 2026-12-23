'use client';

/**
 * Company Module layout — visual port of the reference shell:
 * dark module rail on the left (CO_NAV groups exactly as the reference
 * sidebar: Module Dashboard / Org Structure / Entities / Organisation /
 * Workforce / Finance & Geo / Settings) + content column.
 * Reference styling comes from ./co-module.css scoped under `.co-module`.
 */
import React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { CoIcon } from '@/components/company/co-icons';
import './co-module.css';

interface NavItem { label: string; href: string; icon: string; isNew?: boolean }
interface NavGroup { sec: string | null; items: NavItem[] }

const CO_NAV: NavGroup[] = [
  { sec: null, items: [
    { label: 'Module Dashboard', href: '/company', icon: 'grid' },
    { label: 'Org Structure', href: '/company/structure', icon: 'org' },
  ] },
  { sec: 'Entities', items: [
    { label: 'Companies', href: '/company/companies', icon: 'building' },
    { label: 'Plants', href: '/company/plants', icon: 'factory' },
    { label: 'Branches', href: '/company/branches', icon: 'pin' },
  ] },
  { sec: 'Organisation', items: [
    { label: 'Cost Centers', href: '/company/masters/costcenter', icon: 'coins' },
    { label: 'Departments', href: '/company/departments', icon: 'layers' },
    { label: 'Sub Departments', href: '/company/masters/subdept', icon: 'split' },
    { label: 'Designations', href: '/company/designations', icon: 'award' },
    { label: 'Grades', href: '/company/grades', icon: 'tag' },
  ] },
  { sec: 'Workforce', items: [
    { label: 'Employee Types', href: '/company/masters/emptype', icon: 'users' },
    { label: 'Employee Sub Types', href: '/company/masters/empsub', icon: 'user' },
    { label: 'Contractors', href: '/company/masters/contractor', icon: 'hardhat', isNew: true },
    { label: 'Roles', href: '/company/masters/role', icon: 'shield' },
  ] },
  { sec: 'Finance & Geo', items: [
    { label: 'Banks', href: '/company/masters/bank', icon: 'bank' },
    { label: 'Countries', href: '/company/masters/country', icon: 'globe' },
    { label: 'Currencies', href: '/company/masters/currency', icon: 'wallet' },
  ] },
  { sec: 'Settings', items: [
    { label: 'Company Settings', href: '/company/settings', icon: 'settings' },
  ] },
];

const CRUMB_LABELS: Record<string, string> = {
  company: 'Company', companies: 'Companies', branches: 'Branches', departments: 'Departments',
  designations: 'Designations', grades: 'Grades', plants: 'Plants', structure: 'Org Structure',
  masters: 'Masters', settings: 'Company Settings', reports: 'Reports', shifts: 'Shifts',
  holidays: 'Holidays', policies: 'Policies',
};

function ModuleRail({ pathname }: { pathname: string }) {
  return (
    <aside className="co-side">
      <div className="co-brand">
        <div className="co-logo"><i><b /><b /><b /></i></div>
        <div><h1>3Boxes<small>HRMS</small></h1><p>Company Module</p></div>
      </div>
      <nav className="co-side-nav" aria-label="Company module navigation">
        {CO_NAV.map((g, gi) => (
          <div key={gi}>
            {g.sec && <div className="co-nav-sec">{g.sec}</div>}
            {g.items.map((it) => {
              const on = it.href === '/company'
                ? pathname === '/company' || pathname === '/company/'
                : pathname === it.href || pathname.startsWith(it.href + '/');
              return (
                <Link key={it.href} href={it.href} className={`co-nav-item${on ? ' on' : ''}`}>
                  <CoIcon name={it.icon} className="w-[15px] h-[15px]" />
                  {it.label}
                  {it.isNew && <span className="new">NEW</span>}
                </Link>
              );
            })}
          </div>
        ))}
        <div className="co-nav-sec">Module</div>
        <Link href="/company/reports" className={`co-nav-item${pathname.startsWith('/company/reports') ? ' on' : ''}`}>
          <CoIcon name="chart" className="w-[15px] h-[15px]" />Reports
        </Link>
      </nav>
      <div className="co-side-foot">
        <CoIcon name="shield" className="w-4 h-4" style={{ color: '#4ade80' }} />
        <div className="grow"><b>Company Module</b><span>Masters · Entities · Settings</span></div>
      </div>
    </aside>
  );
}

export default function CompanyLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '';
  const router = useRouter();
  const segments = pathname.split('/').filter((s) => s && !s.startsWith('('));

  return (
    <div className="co-module">
      <div className="co-shell">
        <ModuleRail pathname={pathname} />
        <div className="co-content">
          <nav className="co-crumb" aria-label="Breadcrumb">
            {segments.map((segment, index) => {
              const isLast = index === segments.length - 1;
              const href = '/' + segments.slice(0, segments.indexOf(segment) + 1).join('/');
              const label = CRUMB_LABELS[segment] || segment;
              return (
                <React.Fragment key={segment}>
                  {index > 0 && <span>›</span>}
                  {isLast
                    ? <span style={{ fontWeight: 600, color: 'var(--co-ink, #0f172a)' }}>{label}</span>
                    : <a onClick={() => router.push(href)}>{label}</a>}
                </React.Fragment>
              );
            })}
          </nav>
          {children}
        </div>
      </div>
    </div>
  );
}
