'use client';

/**
 * Company Module layout — reference shell:
 * the navigation lives in the GLOBAL sidebar (navData 'company' section carries
 * the full reference nav: Module Dashboard / Org Structure / Entities /
 * Organisation / Workforce / Finance & Geo / Settings + Reports) so the module
 * shows ONE sidebar — exactly like the reference shell, which renders a single
 * sidebar with the same vocabulary as the Employee module. The old duplicate
 * module rail (second nav bar) was removed from here.
 * Reference styling: ./co-module.css scoped under `.co-module`.
 */
import React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import './co-module.css';

const CRUMB_LABELS: Record<string, string> = {
  company: 'Company', companies: 'Companies', branches: 'Branches', departments: 'Departments',
  designations: 'Designations', grades: 'Grades', plants: 'Plants', structure: 'Org Structure',
  masters: 'Masters', settings: 'Company Settings', reports: 'Reports', shifts: 'Shifts',
  holidays: 'Holidays', policies: 'Policies',
  costcenter: 'Cost Centers', subdept: 'Sub Departments', emptype: 'Employee Types',
  empsub: 'Employee Sub Types', contractor: 'Contractors', role: 'Roles',
  bank: 'Banks', country: 'Countries', currency: 'Currencies',
};

export default function CompanyLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '';
  const router = useRouter();
  const segments = pathname.split('/').filter((s) => s && !s.startsWith('('));

  return (
    <div className="co-module">
      <div className="co-shell">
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
