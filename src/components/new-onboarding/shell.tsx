'use client';

/**
 * NEW ONBOARDING module — standalone product shell.
 * Replicates the approved screen designs exactly: dark-navy sidebar with
 * the 3Boxes HRMS brand block, nav items, expandable Onboarding submenu
 * (Dashboard / Candidates / Onboarding List / Tasks / Reports), viewer
 * card and the white top header with global search, demo badge, language
 * selector, notification bell and profile chip.
 */
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  FiHome, FiUsers, FiUserCheck, FiCalendar, FiShield, FiFileText, FiSettings,
  FiChevronDown, FiChevronUp, FiMenu, FiSearch, FiBell, FiGlobe, FiX,
  FiGrid, FiUser, FiCheckSquare, FiBriefcase,
} from 'react-icons/fi';
import { Building2 } from 'lucide-react';

export function NewOnboardingShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [onboardingExpanded, setOnboardingExpanded] = useState(pathname.includes('/new-onboarding/list') || pathname.includes('/new-onboarding/candidates') || pathname.includes('/new-onboarding/tasks') || pathname.includes('/new-onboarding/reports'));
  const [notifications, setNotifications] = useState(3);

  const isList = pathname === '/new-onboarding/list';
  const isDashboard = pathname === '/new-onboarding';
  const isCandidates = pathname === '/new-onboarding/candidates';
  const isTasks = pathname === '/new-onboarding/tasks';
  const isReports = pathname === '/new-onboarding/reports';

  const subNav = [
    { label: 'Dashboard', href: '/new-onboarding', active: isDashboard },
    { label: 'Candidates', href: '/new-onboarding/candidates', active: isCandidates },
    { label: 'Onboarding List', href: '/new-onboarding/list', active: isList },
    { label: 'Tasks', href: '/new-onboarding/tasks', active: isTasks },
    { label: 'Reports', href: '/new-onboarding/reports', active: isReports },
  ];

  const otherNav = [
    { label: 'Home', icon: FiHome },
    { label: 'Recruitment', icon: FiUserCheck },
    { label: 'Employees', icon: FiUsers },
    { label: 'Payroll', icon: FiCalendar },
    { label: 'Compliance', icon: FiShield },
    { label: 'Reports', icon: FiFileText },
    { label: 'Settings', icon: FiSettings },
  ];

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = search.trim();
    router.push(q ? `/new-onboarding/list?q=${encodeURIComponent(q)}` : '/new-onboarding/list');
    setMobileNavOpen(false);
  };

  const sidebar = (
    <aside className="flex h-full w-[208px] shrink-0 flex-col bg-[#0B1E2D] text-white">
      {/* brand */}
      <div className="px-4 pt-5 pb-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#0E9F6E] to-[#10B981] shadow-lg shadow-emerald-900/40">
            <span className="flex items-center gap-[3px]">
              <span className="h-[5px] w-[5px] rounded-full bg-white" />
              <span className="h-[5px] w-[5px] rounded-full bg-white" />
              <span className="h-[5px] w-[5px] rounded-full bg-white" />
            </span>
          </div>
          <div className="leading-tight">
            <div className="text-[15px] font-bold tracking-tight">
              3Boxes <span className="text-[#10B981]">HRMS</span>
            </div>
            <div className="text-[9.5px] text-slate-400">People · Process · Technology</div>
          </div>
        </div>
      </div>

      {/* nav */}
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-4 pt-1">
        {otherNav.slice(0, 3).map(item => (
          <button
            key={item.label}
            type="button"
            onClick={() => { if (item.label === 'Home') router.push('/new-onboarding'); else setMobileNavOpen(false); }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition ${item.label === 'Home' && isDashboard ? 'bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-white shadow-md' : 'text-slate-200 hover:bg-white/5'}`}
          >
            <item.icon className="h-4 w-4" />
            {item.label}
          </button>
        ))}

        {/* Onboarding — expandable */}
        <button
          type="button"
          onClick={() => setOnboardingExpanded(v => !v)}
          className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition ${!isDashboard && pathname.startsWith('/new-onboarding') ? 'bg-gradient-to-r from-[#0E9F6E] to-[#10B981] text-white shadow-md' : 'text-slate-200 hover:bg-white/5'}`}
        >
          <FiUsers className="h-4 w-4" />
          <span className="flex-1 text-left">Onboarding</span>
          {onboardingExpanded ? <FiChevronUp className="h-3.5 w-3.5" /> : <FiChevronDown className="h-3.5 w-3.5" />}
        </button>
        {onboardingExpanded && (
          <div className="ml-3 space-y-0.5 border-l border-white/10 pl-3">
            {subNav.map(item => (
              <Link
                key={item.label}
                href={item.href}
                onClick={() => setMobileNavOpen(false)}
                className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12px] font-medium transition ${item.active ? 'bg-gradient-to-r from-[#0E9F6E]/90 to-[#10B981]/90 text-white shadow-sm' : 'text-slate-300 hover:bg-white/5'}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${item.active ? 'bg-[#34D399]' : 'bg-slate-500'}`} />
                {item.label}
              </Link>
            ))}
          </div>
        )}

        {otherNav.slice(3).map(item => (
          <button
            key={item.label}
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium text-slate-200 transition hover:bg-white/5"
          >
            <item.icon className="h-4 w-4" />
            {item.label}
          </button>
        ))}
      </nav>

      {/* waves */}
      <div className="pointer-events-none relative h-14 overflow-hidden">
        <svg className="absolute bottom-0 left-0 w-full" viewBox="0 0 208 56" preserveAspectRatio="none">
          <path d="M0 34 C 30 14, 60 50, 104 34 S 178 14, 208 34 V56 H0 Z" fill="#0E9F6E" opacity="0.22" />
          <path d="M0 44 C 34 26, 72 56, 118 40 S 184 26, 208 44 V56 H0 Z" fill="#10B981" opacity="0.28" />
        </svg>
      </div>

      {/* viewer card */}
      <div className="border-t border-white/10 bg-black/20 px-3.5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button type="button" className="flex w-full items-center gap-2.5 text-left">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#0E9F6E] to-[#14B8A6] text-[12px] font-bold text-white">MB</div>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[12.5px] font-semibold text-white">Meera Bansal</div>
            <div className="text-[10.5px] text-slate-400">HR Manager</div>
          </div>
          <FiChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        </button>
        <div className="mt-2.5 flex items-center gap-1 text-[9px] text-slate-500">
          <svg className="h-2.5 w-2.5" viewBox="0 0 12 12" fill="currentColor"><path d="M6 0 L12 6 L6 12 L0 6 Z" /></svg>
          Powered by 3Boxes HRMS
        </div>
      </div>
    </aside>
  );

  return (
    <div className="flex min-h-screen bg-[#F5F7FA]">
      {/* desktop sidebar */}
      <div className="sticky top-0 hidden h-screen lg:block">{sidebar}</div>

      {/* mobile drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-[#0B1E2D]/60 backdrop-blur-[1px]" onClick={() => setMobileNavOpen(false)} />
          <div className="absolute left-0 top-0 h-full">{sidebar}</div>
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute right-4 top-4 rounded-lg bg-white p-2 shadow-lg"
            onClick={() => setMobileNavOpen(false)}
          >
            <FiX className="h-5 w-5 text-slate-700" />
          </button>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* header */}
        <header className="sticky top-0 z-40 flex h-[62px] items-center gap-3 border-b border-slate-200 bg-white px-4 shadow-sm lg:px-5">
          <button
            type="button"
            aria-label="Open navigation"
            className="rounded-lg p-1.5 text-[#0B1E2D] hover:bg-slate-100 lg:hidden"
            onClick={() => setMobileNavOpen(true)}
          >
            <FiMenu className="h-5 w-5" />
          </button>

          <div className="hidden items-center gap-2 xl:flex">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#0E9F6E] to-[#10B981]">
              <span className="flex items-center gap-[2.5px]">
                <span className="h-[4px] w-[4px] rounded-full bg-white" />
                <span className="h-[4px] w-[4px] rounded-full bg-white" />
                <span className="h-[4px] w-[4px] rounded-full bg-white" />
              </span>
            </div>
            <span className="text-[14px] font-bold tracking-tight text-[#0B1E2D]">
              3BOXES <span className="text-[#0E9F6E]">HRMS</span>
            </span>
          </div>

          <form onSubmit={submitSearch} className="relative min-w-0 flex-1 md:max-w-[440px] xl:max-w-[480px]">
            <FiSearch className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search employees, departments, or modules..."
              className="h-9.5 w-full rounded-full border border-slate-200 bg-slate-50/60 pl-10 pr-4 text-[12.5px] text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[#10B981] focus:bg-white focus:ring-2 focus:ring-[#10B981]/15"
              aria-label="Global search"
            />
          </form>

          <div className="ml-auto flex items-center gap-2.5 md:gap-4">
            <div className="hidden items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 md:flex">
              <Building2 className="h-4 w-4 text-[#0E9F6E]" />
              <div className="leading-tight">
                <div className="text-[10px] font-bold uppercase tracking-wide text-[#0E9F6E]">3 Boxes HRMS Demo</div>
                <div className="text-[11px] font-semibold text-slate-700">TechNova Solutions</div>
              </div>
            </div>

            <button type="button" className="hidden items-center gap-1.5 text-[12px] font-medium text-slate-600 hover:text-slate-900 sm:flex">
              <FiGlobe className="h-4 w-4" />
              US English
              <FiChevronDown className="h-3 w-3" />
            </button>

            <button
              type="button"
              aria-label="Notifications"
              onClick={() => setNotifications(n => (n > 0 ? 0 : 3))}
              className="relative rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
            >
              <FiBell className="h-[18px] w-[18px]" />
              {notifications > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#EF4444] px-1 text-[9px] font-bold text-white">
                  {notifications}
                </span>
              )}
            </button>

            <button type="button" className="flex items-center gap-2 rounded-lg p-1 hover:bg-slate-100">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[#0E9F6E] to-[#14B8A6] text-[11px] font-bold text-white">MB</div>
              <div className="hidden leading-tight sm:block">
                <div className="text-[12.5px] font-semibold text-slate-800">Meera Bansal</div>
                <div className="text-[10.5px] text-slate-500">HR Manager</div>
              </div>
              <FiChevronDown className="hidden h-3.5 w-3.5 text-slate-400 sm:block" />
            </button>
          </div>
        </header>

        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}

/** Shared page frame used by every screen inside the module. */
export function ModulePageFrame({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1440px] px-4 py-5 md:px-6 md:py-6 ${className}`}>{children}</div>;
}

/** Small green icon tile used beside page titles. */
export function TitleIcon({ icon }: { icon: 'people' | 'grid' | 'user' | 'check' | 'file' }) {
  const map = { people: FiUsers, grid: FiGrid, user: FiUser, check: FiCheckSquare, file: FiFileText };
  const IconC = map[icon];
  return (
    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#0E9F6E] to-[#10B981] text-white shadow-md shadow-emerald-600/25">
      <IconC className="h-5 w-5" />
    </div>
  );
}

export { FiBriefcase };
