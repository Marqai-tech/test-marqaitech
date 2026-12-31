'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
// Toaster import removed — the global Toaster in src/app/layout.tsx handles all toasts.
import { useAuthStore } from '@/store/authStore';
// CRITICAL: Install per-tab session token storage shim BEFORE any auth code runs.
// This redirects localStorage['tb_token'] to sessionStorage so that two tabs
// in the same browser don't share/overwrite each other's sessions.
import '@/lib/token-storage';
import Sidebar from '@/components/Sidebar';
import { navSections, PICKER_ROUTES } from '@/lib/navData';
import Header from '@/components/Header';
import NotificationPopup from '@/components/NotificationPopup';
import FloatingAIAssistant, { AI_ASSISTANT_TOGGLE_EVENT } from '@/components/FloatingAIAssistant';
import CallNotificationsBanner from '@/components/collaboration/CallNotificationsBanner';
import DesktopCallAlertsSetup from '@/components/collaboration/DesktopCallAlertsSetup';
import CallTonesUnlock from '@/components/collaboration/CallTonesUnlock';
import PresenceBridge from '@/components/presence/PresenceBridge';
import WelcomeGreeting from '@/components/WelcomeGreeting';
import OnboardingWalkthrough from '@/components/OnboardingWalkthrough';
import SafeRender from '@/components/SafeRender';
import { useSessionTimeout } from '@/hooks/useSessionTimeout';
import { canRoleAccessModule, canSeeAllEmployees, homeHrefForRole, isSelfServicePathAllowed, isSelfServiceRole, LEGACY_ROLE_MAP, navRoleOrLeastPrivilege } from '@/lib/roleAccess';
import { canAccessRecruitmentPageAction, canAccessRecruitmentTab, matchRecruitmentPageAction, matchRecruitmentTab, RECRUITMENT_TABS } from '@/lib/recruitment-tabs';
import toast from 'react-hot-toast';
import { loggedInPhotoUrl } from '@/lib/profile-photo';
// BUG_303 — ESS activation gate (page allow-list + status helpers).
import { isEssActivated, isEssAllowedPath, ESS_STATUS_ENDPOINT } from '@/lib/ess-gate';
import {
  FiUsers, FiBriefcase, FiClock, FiMenu,
  FiCpu, FiGrid, FiBell, FiUser,
  FiCalendar, FiMoreHorizontal, FiShield,
} from 'react-icons/fi';

// PICKER_ROUTES now imported from navData

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isLoading = useAuthStore((state) => state.isLoading);
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);
  const logout = useAuthStore((state) => state.logout);
  /* Zero-login call accepts (Issue 1): /meetings/room/<room>?callToken=<3m JWT>
   * is a special chrome-less join surface — the room page fast-joins the live
   * meeting via POST /api/meetings/fast-join and restores the session itself,
   * so the dashboard guard must neither redirect NOR blank it out. */
  const callTokenJoin = Boolean(pathname && pathname.startsWith('/meetings/room/') && searchParams.get('callToken'));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [, setMobileSidebarOpen] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [showMobileNotif, setShowMobileNotif] = useState(false);
  const [showMobileProfile, setShowMobileProfile] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);

  // Module selection state
  const [explicitModuleKey, setExplicitModuleKey] = useState<string | null>(null);
  const userRole = navRoleOrLeastPrivilege(user?.role);

  // ─── Dynamic "My Approvals" visibility (approval workflow assignment) ───
  // Mirrors Sidebar.tsx: the nav entry is hidden when the logged-in user is
  // not an approver in any active approval workflow. null = still resolving.
  const [approverNavAllowed, setApproverNavAllowed] = useState<boolean | null>(null);

  // ─── BUG_303: ESS activation gate — shell lock state ───
  // True while the logged-in EMPLOYEE's lifecycleStatus is not 'active'
  // (submitted for verification, needs correction, pending approval, …).
  // Until HR approves and activates the employee, only the onboarding status
  // page and notifications stay reachable. null = still resolving (no
  // redirect decision yet — avoids false denies on first paint).
  const [essLocked, setEssLocked] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!token) { if (!cancelled) setApproverNavAllowed(null); return; }
      try {
        const res = await fetch('/api/employees/approval-scopes', {
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        });
        if (!res.ok) { if (!cancelled) setApproverNavAllowed(null); return; }
        const data = await res.json();
        if (!cancelled) setApproverNavAllowed(data?.allowed === true);
      } catch { /* non-fatal — the page + inbox API still gate server-side */ }
    })();
    return () => { cancelled = true; };
  }, [token, userRole]);

  // Task 153 — footer is always [2 left] + raised CENTER AI button + [2 right]
  // so the AI Assistant dock button sits perfectly centered (PhonePe-style).
  const leftNavItems = useMemo(() => {
    // BUG_303 — locked ESS: the footer shortcuts are gated routes (Dashboard /
    // Me / People). Only the onboarding status entry remains.
    if (essLocked === true) {
      return [{ label: 'Onboarding', href: '/onboarding-portal', icon: FiClock }] as { label: string; href: string; icon: typeof FiGrid }[];
    }
    // ─── BGV view-only restriction (2026-12) ───
    // A BGV-pending employee only has Leave & Attendance (view-only); the
    // footer "Dashboard / Me" shortcuts would both be blocked routes.
    if (user?.employee?.bgvAccessRestricted === true) {
      return [{ label: 'Leave', href: '/leave', icon: FiCalendar }] as { label: string; href: string; icon: typeof FiGrid }[];
    }
    // Task 163 — admins get the Admin Dashboard (/home); everyone else lands
    // on the Employee Dashboard (/dashboard).
    const homeHref = homeHrefForRole(userRole);
    const items: { label: string; href: string; icon: typeof FiGrid }[] = [
      { label: homeHref === '/home' ? 'Admin Dashboard' : 'Dashboard', href: homeHref, icon: FiGrid },
    ];
    if (canSeeAllEmployees(userRole) || userRole === 'manager' || LEGACY_ROLE_MAP[userRole] === 'manager') {
      items.push({ label: 'People', href: '/employees', icon: FiUsers });
    } else {
      items.push({ label: 'Me', href: '/employees?view=self', icon: FiUser });
    }
    return items;
  }, [userRole, user, essLocked]);

  const rightNavItems = useMemo(() => {
    const items: { label: string; href: string; icon: typeof FiGrid }[] = [];
    // BUG_303 — locked ESS: only the notifications entry on the right side
    // (the Attend/Recruit shortcuts are gated routes).
    if (essLocked === true) {
      items.push({ label: 'Alerts', href: '/notifications', icon: FiBell });
      items.push({ label: 'More', href: '#more', icon: FiMoreHorizontal });
      return items;
    }
    if (canRoleAccessModule(userRole, 'recruitment')) {
      items.push({ label: 'Recruit', href: '/recruitment', icon: FiBriefcase });
    } else if (canRoleAccessModule(userRole, 'attendance')) {
      items.push({ label: 'Attend', href: '/attendance', icon: FiClock });
    }
    items.push({ label: 'More', href: '#more', icon: FiMoreHorizontal });
    return items.slice(0, 2);
  }, [userRole, essLocked]);

  // Filter sections based on user role
  // Per-item role filtering: must pass BOTH module-level AND per-item role checks.
  // Also handles legacy roles via LEGACY_ROLE_MAP (e.g., 'company_hr_admin' → 'admin').
  const effectiveRoles = useMemo(() => {
    const migrated = LEGACY_ROLE_MAP[userRole] || userRole;
    return Array.from(new Set([userRole, migrated])).filter(Boolean);
  }, [userRole]);

  const filteredSections = useMemo(() => {
    // ─── BGV view-only restriction (2026-12) — mirrors Sidebar.tsx ───
    const bgvRestricted = user?.employee?.bgvAccessRestricted === true;
    const bgvAllowedKeys = new Set(['leave', 'attendance']);
    const bgvDeniedHrefs = ['/leave/apply', '/attendance/regularize', '/attendance/wfh', '/attendance/permission', '/attendance/gatepass', '/attendance/overtime', '/attendance/apply-by-hr'];
    return navSections
      .map((section) => ({
        ...section,
        items: section.items.filter((item) => {
          // 0. BGV restriction: only Leave & Attendance survive, and only
          //    the view routes (no apply/request actions).
          if (bgvRestricted && (!item.moduleKey || !bgvAllowedKeys.has(item.moduleKey))) {
            return false;
          }
          if (bgvRestricted && bgvDeniedHrefs.some((p) => (item.href || '').split('?')[0].startsWith(p))) {
            return false;
          }
          // 1. Module-level check
          if (item.moduleKey && !canRoleAccessModule(userRole, item.moduleKey)) {
            // Interviewer toggle: a flagged employee (User.isInterviewer —
            // set by HR or automatically when scheduled onto a panel) must
            // auto-enter the Recruitment module on /my-interviews, so the
            // layout's module auto-detection needs this one item to survive.
            // Sidebar.tsx applies the same exception when rendering tabs.
            const itemPath = (item.href || '').split('?')[0];
            if (!(itemPath === '/my-interviews' && user?.isInterviewer === true)) {
              return false;
            }
          }
          // 2. Per-item role check (granular)
          if (item.roles) {
            const hasRole = effectiveRoles.some(r => item.roles!.includes(r));
            if (!hasRole) return false;
          }
          // 2b. Dynamic "My Approvals" gate — hidden unless the user is an
          // approver in an active approval workflow (null = still loading).
          if ((item.href || '').split('?')[0] === '/employees/my-approvals' && approverNavAllowed === false) {
            return false;
          }
          // 3. No moduleKey and no roles → admin-only for safety
          if (!item.moduleKey && !item.roles) {
            return effectiveRoles.some(r => ['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(r));
          }
          return true;
        }),
      }))
      .filter((section) => section.items.length > 0);
  }, [userRole, effectiveRoles, user, approverNavAllowed]);

  // Auto-detect current module from pathname
  // NOTE: item.href may contain a query string (e.g. '/recruitment?tab=jobs'),
  // but `pathname` from usePathname() does NOT include the query string.
  // Strip the query from href before comparing so module detection works.
  const autoDetectedModuleKey = useMemo(() => {
    if (!pathname) return null;
    if (PICKER_ROUTES.includes(pathname)) return null;
    for (const section of filteredSections) {
      for (const item of section.items) {
        // Skip dividers and anchor-only hrefs
        if (item.href.startsWith('#')) continue;
        // Strip query string — compare only the path portion
        const hrefPath = item.href.split('?')[0];
        if (!hrefPath) continue;
        if (pathname === hrefPath || pathname.startsWith(hrefPath + '/')) {
          return section.key;
        }
      }
    }
    return null;
  }, [pathname, filteredSections]);

  // Reset explicit selection on navigation
  useEffect(() => {
    setExplicitModuleKey(null);
  }, [pathname]);

  const currentModuleKey = explicitModuleKey ?? autoDetectedModuleKey;

  const handleSidebarModuleSelect = useCallback((key: string | null) => {
    setExplicitModuleKey(key);
  }, []);

  // Check mobile viewport
  useEffect(() => {
    const checkMobile = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      if (mobile) setSidebarCollapsed(true);
    };
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  // Auth check — wait for /api/auth/me (cookie or stored token) before login redirect
  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated && !token) {
      // Issue 1: the callToken deep link joins WITHOUT a session — never
      // bounce it to /login (that would kill the incoming call).
      if (callTokenJoin) {
        return;
      }
      // Deep-link parking: an incoming-call push "Accept" opens a FRESH tab on
      // /meetings/room/<room>?autoJoin=true — the per-tab token is not set, so
      // we bounce to login. Park the intended URL (localStorage survives the
      // tab hop); the login page honors it instead of the role home.
      try {
        const here = window.location.pathname + window.location.search;
        if (here && here !== '/login' && !here.startsWith('/login')) {
          localStorage.setItem('tb3x_auth_redirect', here);
        }
      } catch { /* ignore */ }
      router.push('/login');
    }
  }, [token, isAuthenticated, isLoading, router, pathname, callTokenJoin]);

  useEffect(() => {
    if (!user?.role || !pathname || isLoading) return;
    if (!isSelfServiceRole(user.role)) return;
    const search = searchParams?.toString() ? `?${searchParams.toString()}` : '';
    if (!isSelfServicePathAllowed(pathname, search, user.role)) {
      // BRD §3.1 — IT Admin is an onboarding stakeholder. The Genspark
      // Onboarding module's MODULE_ACCESS list explicitly grants it_admin
      // (IT provisioning + asset allocation queue), so the self-service
      // path guard must not trap them on /my-profile.
      if (pathname.startsWith('/genspark-onboarding') && canRoleAccessModule(user.role, 'genspark-onboarding')) {
        return;
      }
      router.replace('/my-profile');
    }
  }, [user?.role, pathname, searchParams, router, isLoading]);

  // ─── BGV view-only guard (2026-12) ───
  // MOVED below to sit after the `permissionsLoaded` selector — the effect's
  // dependency array is evaluated during render, so referencing the selector
  // const before its declaration crashed the whole dashboard layout with
  // "Cannot access 'ec' before initialization" (BUG-BGV-005a, QA E2E 2026-12-31).

  // ─── Profile completion gate (bulk import onboarding) ───
  // Accounts created by the Employees Bulk Import start with
  // User.profileCompleted = false. Until the employee completes their profile
  // on /complete-profile, EVERY dashboard route is locked: the sidebar,
  // header and module chrome are replaced by a redirect to that screen.
  // After completion the gate releases and module access follows the
  // role-based rules configured under Employees → Settings (DB-backed),
  // like for any other account. Admin-tier roles are never gated.
  const PROFILE_GATE_ALLOWED_PREFIX = '/complete-profile';
  // BUG_340/BUG_352: accounts created from Add Employee carry BOTH gates —
  // profileCompleted=false (this gate) and a pending onboarding wizard. The
  // wizard IS their profile-completion screen, so it must stay reachable.
  const ONBOARDING_PORTAL_PREFIX = '/onboarding-portal';
  const isAdminTierRole = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin'].includes(user?.role || '');
  const profileGateActive = !!user && user.profileCompleted === false && !isAdminTierRole;
  useEffect(() => {
    if (isLoading || !user || !pathname) return;
    if (!profileGateActive) return;
    const onGateScreen = pathname === PROFILE_GATE_ALLOWED_PREFIX || pathname.startsWith(PROFILE_GATE_ALLOWED_PREFIX + '/');
    const onWizard = pathname === ONBOARDING_PORTAL_PREFIX || pathname.startsWith(ONBOARDING_PORTAL_PREFIX + '/');
    if (onGateScreen || onWizard) return;
    router.replace(PROFILE_GATE_ALLOWED_PREFIX);
  }, [profileGateActive, user, pathname, isLoading, router]);

  // ─── BUG_303: resolve the employee's ESS activation state ───
  // Same data source the onboarding-portal gate uses (GET /api/employees/
  // onboarding-portal/submit returns lifecycleStatus for the caller without
  // requiring activation). Self-service roles only — admins, super admins,
  // HR and managers are never gated by the onboarding lifecycle.
  useEffect(() => {
    if (!user?.id || !user?.role) return;
    if (!isSelfServiceRole(user.role)) {
      queueMicrotask(() => setEssLocked(false));
      return;
    }
    let cancelled = false;
    // HRMS_BUG_558 — the lock state is held (see render side) until this
    // request settles, so a stalled status endpoint must not park the shell
    // on "checking…" forever: abort after 12s and fail OPEN like a network
    // error (the module APIs still enforce the gate server-side).
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 12000);
    (async () => {
      try {
        const res = await fetch(ESS_STATUS_ENDPOINT, {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          cache: 'no-store',
          signal: controller.signal,
        });
        if (cancelled) return;
        // 404 = authenticated user with NO Employee record (admin/service
        // account) → not an ESS joiner, never locked. Other API errors fail
        // OPEN for the shell — the module APIs enforce the gate server-side;
        // a status-endpoint hiccup must never lock a valid user out of the
        // chrome (logout/notifications stay reachable).
        if (!res.ok) { setEssLocked(false); return; }
        const data = await res.json().catch(() => null);
        if (!data) { setEssLocked(false); return; }
        // HRMS_BUG_571 — the status endpoint also returns the exit-aware lock
        // decision (essLocked): a separated employee whose last working day is
        // still running keeps the shell; lifecycleStatus alone would lock them
        // the moment the record moved to 'exited'.
        setEssLocked(typeof data.essLocked === 'boolean' ? data.essLocked : !isEssActivated(data?.lifecycleStatus));
      } catch {
        if (!cancelled) setEssLocked(false);
      } finally {
        clearTimeout(abortTimer);
      }
    })();
    return () => { cancelled = true; clearTimeout(abortTimer); controller.abort(); };
  }, [user?.id, user?.role, token]);

  // ─── BUG_303: ESS route guard ───
  // Hiding the sidebar links is not sufficient: entering a module URL
  // directly must be denied too. Until HR approves and activates the
  // employee, only the onboarding status page (/onboarding-portal) and
  // notifications (/notifications) stay reachable — every other dashboard
  // route redirects to the portal (mirrors the BGV view-only guard above).
  // The profile-completion gate takes priority: bulk-import accounts must
  // finish /complete-profile first.
  useEffect(() => {
    if (isLoading || profileGateActive || essLocked !== true || !pathname) return;
    if (isEssAllowedPath(pathname)) return;
    router.replace('/onboarding-portal');
  }, [isLoading, profileGateActive, essLocked, pathname, router]);

  // ─── Req-5: direct-URL guard for Recruitment tabs ───
  // Hiding a sidebar link is not sufficient: entering a restricted tab URL
  // directly must be denied too. The same tab matcher drives the sidebar and
  // this guard, so both always agree. While permissions are still loading we
  // hold the decision (avoids false denies on first paint).
  const rbacPermissions = useAuthStore((s) => s.permissions);
  const permissionsLoaded = useAuthStore((s) => s.permissionsLoaded);

  // ─── BGV view-only guard (2026-12) ───
  // An employee whose background verification is still in process may open
  // ONLY the Leave and Attendance modules; every other route redirects to
  // Leave. Full access unlocks automatically once BGV is approved & passed.
  // BUG-BGV-005 (QA E2E 2026-12-31): the original effect read
  // permissionsLoaded without depending on it — permissions finish loading
  // AFTER the user is set, so the effect ran once while permissionsLoaded
  // was still false, returned early and never re-ran. The restricted
  // employee therefore stayed on /dashboard and could keep navigating.
  // Both problems fixed: effect sits after the selector, permissionsLoaded
  // is in the deps.
  useEffect(() => {
    if (isLoading || !permissionsLoaded || !user?.role || !pathname) return;
    if (user?.employee?.bgvAccessRestricted !== true) return;
    const allowed =
      pathname === '/leave' || pathname.startsWith('/leave/') ||
      pathname === '/attendance' || pathname.startsWith('/attendance/');
    if (!allowed) {
      router.replace('/leave');
    }
  }, [user, pathname, router, isLoading, permissionsLoaded]);

  const [recruitmentTabDenied, setRecruitmentTabDenied] = useState<{ tabKey: string; action?: string } | null>(null);
  useEffect(() => {
    if (isLoading || !user?.role || !pathname) return;
    const search = searchParams?.toString() || '';
    const tabKey = matchRecruitmentTab(pathname, search);
    if (!tabKey) {
      queueMicrotask(() => setRecruitmentTabDenied(null));
      return;
    }
    const legacyAllowed = canRoleAccessModule(userRole, 'recruitment');
    const allowed = canAccessRecruitmentTab(
      tabKey,
      { permissions: rbacPermissions, user, permissionsLoaded },
      legacyAllowed,
    );
    if (!allowed) {
      queueMicrotask(() => setRecruitmentTabDenied({ tabKey }));
      return;
    }
    const actionRequirement = matchRecruitmentPageAction(pathname);
    if (actionRequirement && !canAccessRecruitmentPageAction(actionRequirement, { permissions: rbacPermissions, user, permissionsLoaded }, legacyAllowed)) {
      queueMicrotask(() => setRecruitmentTabDenied({ tabKey, action: actionRequirement.action }));
      return;
    }
    queueMicrotask(() => setRecruitmentTabDenied(null));
  }, [user, userRole, pathname, searchParams, rbacPermissions, permissionsLoaded, isLoading]);

  // Module switches saved in Role Permissions also block direct URL entry for
  // Pre-boarding and Onboarding, not just their sidebar links.
  useEffect(() => {
    if (isLoading || !permissionsLoaded || !user?.role || !pathname) return;
    if (['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(userRole)) return;
    const moduleKey = pathname === '/preboarding' || pathname.startsWith('/preboarding/')
      ? 'preboarding'
      : pathname === '/onboarding' || pathname.startsWith('/onboarding/')
        ? 'onboarding'
        : null;
    if (moduleKey && rbacPermissions[moduleKey]?._moduleEnabled === false) router.replace('/home');
  }, [user, userRole, pathname, rbacPermissions, permissionsLoaded, isLoading, router]);

  // ─── Chunk-loading error auto-recovery ───
  // When Vercel deploys a new build, old browser tabs try to load JavaScript
  // chunks that no longer exist → "Failed to load chunk" error.
  // This handler catches those errors and reloads the page ONCE to fetch
  // the new chunks from the latest build.
  useEffect(() => {
    let hasReloaded = false;
    const handleChunkError = (event: ErrorEvent) => {
      const msg = event.message || '';
      const filename = event.filename || '';
      if (
        (msg.includes('Failed to load chunk') ||
         msg.includes('Loading chunk') ||
         msg.includes('Loading CSS chunk') ||
         msg.includes('Importing a module script failed') ||
         filename.includes('/_next/static/chunks/')) &&
        !hasReloaded
      ) {
        hasReloaded = true;
        console.warn('[Layout] Chunk loading error detected. Reloading page to fetch new chunks...');
        // Force reload from server (not cache)
        window.location.reload();
      }
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = String(event.reason || '');
      if (
        (reason.includes('Failed to load chunk') ||
         reason.includes('Loading chunk') ||
         reason.includes('Importing a module script failed')) &&
        !hasReloaded
      ) {
        hasReloaded = true;
        console.warn('[Layout] Chunk loading promise rejection. Reloading page...');
        window.location.reload();
      }
    };

    window.addEventListener('error', handleChunkError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    return () => {
      window.removeEventListener('error', handleChunkError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);

  useSessionTimeout();

  useEffect(() => {
    const handleWarning = () => {
      toast('Your session will expire in 5 minutes due to inactivity.', { icon: '⏳', duration: 10000 });
    };
    window.addEventListener('session-warning', handleWarning);
    return () => window.removeEventListener('session-warning', handleWarning);
  }, []);

  const handleSidebarToggle = useCallback(() => {
    if (isMobile) setMobileSidebarOpen((prev) => !prev);
    else setSidebarCollapsed((prev) => !prev);
  }, [isMobile]);

  // Only block the shell when we have no user yet. A stored token+user can
  // paint immediately while /api/auth/me refreshes in the background.
  // Issue 1: on the callToken join surface the room page paints its OWN
  // connecting state — never hold it behind the splash.
  if (isLoading && !user && !callTokenJoin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-thb-background">
        <div className="text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-gradient-to-br from-green-500 via-emerald-500 to-teal-600 mb-4 shadow-lg shadow-green-500/25 animate-pulse-subtle ring-2 ring-green-400/20">
            <svg viewBox="0 0 30 30" className="w-7 h-7" fill="none">
              <path d="M15 2L3 8V16C3 24 8.1 31.2 15 33C21.9 31.2 27 24 27 16V8L15 2Z" fill="rgba(255,255,255,0.2)" stroke="white" strokeWidth="0.5"/>
              <path d="M9 23V11H12.5L20 20V11H23V23H19.5L12 14V23H9Z" fill="white"/>
            </svg>
          </div>
          <p className="text-sm text-thb-text-secondary font-medium">Loading 3Boxes HRMS...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated && callTokenJoin) {
    // Chrome-less zero-login join: the room page handles everything (join
    // UI, dark call backdrop, session restore). Once fast-join restores
    // the session, the full dashboard shell takes over seamlessly.
    return <>{children}</>;
  }

  if (!isAuthenticated) return null;

  // ─── Profile completion gate (render side) ───
  // While the gate is active the whole dashboard shell (sidebar, header,
  // footer, AI assistant) is replaced: on /complete-profile the page renders
  // chrome-less, on any other route we show a brief redirecting panel while
  // the effect above sends the employee to the completion screen.
  if (profileGateActive) {
    const onGateScreen =
      pathname === PROFILE_GATE_ALLOWED_PREFIX || pathname.startsWith(PROFILE_GATE_ALLOWED_PREFIX + '/');
    // RENDER-SIDE BUG FIX: the effect above lets the onboarding WIZARD stay
    // open (complete-profile hands Add-Employee joiners over to it), but this
    // render branch only allowed /complete-profile through — the wizard route
    // still rendered THIS card. The two branches then fought (form → wizard →
    // card → click → form …), so the button looked dead and the joiner was
    // stuck on the card forever. The wizard path must render children too.
    const onWizardPath =
      pathname === ONBOARDING_PORTAL_PREFIX || pathname.startsWith(ONBOARDING_PORTAL_PREFIX + '/');
    if (onGateScreen || onWizardPath) {
      return <>{children}</>;
    }
    return (
      <div className="min-h-screen flex items-center justify-center bg-thb-background px-4">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white shadow-lg p-8 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
            <FiUser className="h-7 w-7" />
          </span>
          <h1 className="mt-4 text-xl font-bold text-slate-900">Complete your profile to continue</h1>
          <p className="mt-2 text-sm text-slate-600">
            Your account was created by your HR team. Fill in your personal details to activate your
            access — modules unlock according to your role and the company settings right after.
          </p>
          <button
            type="button"
            onClick={() => router.replace(PROFILE_GATE_ALLOWED_PREFIX)}
            className="mt-6 inline-flex items-center justify-center rounded-lg bg-green-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-green-700"
          >
            Complete my profile
          </button>
        </div>
      </div>
    );
  }

  // ─── BUG_558: ESS gate — no module flash while the lock state resolves ───
  // essLocked === null means the status request is still in flight for a
  // self-service user. Rendering children here would flash the module page
  // (and fire its API calls, which the Edge gate answers 403) before the
  // redirect below. Gated paths wait on a neutral panel instead; the two
  // allowed paths (onboarding portal, notifications) render straight away.
  if (essLocked === null && !isLoading && !profileGateActive && user?.role && isSelfServiceRole(user.role) && pathname && !isEssAllowedPath(pathname)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-thb-background px-4" role="status" aria-live="polite">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white shadow-lg p-8 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
            <FiClock className="h-7 w-7 animate-pulse" />
          </span>
          <h1 className="mt-4 text-xl font-bold text-slate-900">Checking your access…</h1>
          <p className="mt-2 text-sm text-slate-600">Please wait while we confirm your account is ready to use this module.</p>
          <span className="sr-only">Verifying your onboarding status</span>
        </div>
      </div>
    );
  }

  // ─── BUG_303: ESS activation gate (render side) ───
  // While the employee is not yet activated, every gated route is replaced by
  // a redirecting panel instead of flashing the module chrome; the effect
  // above sends them to the onboarding portal. Allowed paths (onboarding
  // portal, notifications) keep the normal shell with the locked sidebar.
  if (essLocked === true && !isEssAllowedPath(pathname)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-thb-background px-4">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white shadow-lg p-8 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
            <FiClock className="h-7 w-7" />
          </span>
          <h1 className="mt-4 text-xl font-bold text-slate-900">Your ESS access isn&apos;t ready yet</h1>
          <p className="mt-2 text-sm text-slate-600">
            Your self-service dashboard unlocks once HR verifies and activates your profile. Redirecting you to the onboarding portal…
          </p>
          <button
            type="button"
            onClick={() => router.replace('/onboarding-portal')}
            className="mt-6 inline-flex items-center justify-center rounded-lg bg-green-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-green-700"
          >
            Go to Onboarding Status
          </button>
        </div>
      </div>
    );
  }

  // ─── Req-5: direct-URL denial for restricted Recruitment tabs ───
  // A restricted tab renders an explicit Access Restricted panel (never a
  // silent blank page). Sidebar-hidden + URL-denied are enforced together.
  if (recruitmentTabDenied) {
    const deniedLabel = RECRUITMENT_TABS.find((t) => t.key === recruitmentTabDenied.tabKey)?.label || 'this Recruitment tab';
    const actionLabel = recruitmentTabDenied.action ? ` The required ${recruitmentTabDenied.action} permission is not enabled for this page.` : '';
    return (
      <div className="min-h-screen flex items-center justify-center bg-thb-background px-4">
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white shadow-lg p-8 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-red-50 text-red-500">
            <FiShield className="h-7 w-7" />
          </span>
          <h1 className="mt-4 text-xl font-bold text-slate-900">Access Restricted</h1>
          <p className="mt-2 text-sm text-slate-600">
            Your role does not have access to <span className="font-semibold text-slate-900">{deniedLabel}</span>.{actionLabel}
            {' '}Ask an administrator to update the Recruitment page permissions if you need access.
          </p>
          <button
            type="button"
            onClick={() => router.push('/dashboard')}
            className="mt-6 inline-flex items-center justify-center rounded-lg bg-green-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-green-700"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  const getInitials = (name: string) => name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
  const photoUrl = loggedInPhotoUrl(user);

  // ========= MOBILE LAYOUT =========
  if (isMobile) {
    return (
      <div className="min-h-screen bg-thb-background flex flex-col">
        <SafeRender><WelcomeGreeting onComplete={() => setShowOnboarding(true)} /></SafeRender>
        <SafeRender>{showOnboarding && <OnboardingWalkthrough />}</SafeRender>
        {/* Toaster removed — the global Toaster in src/app/layout.tsx handles all toasts.
            Having multiple Toasters caused duplicate toast notifications (one in top-center
            from app/layout, one in top-center from here, one in top-right from here). */}
        {/* <Toaster position="top-center" toastOptions={{ duration: 3000, style: { background: '#fff', color: '#0F172A', borderRadius: '12px', border: '1px solid #E2E8F0', boxShadow: '0 4px 12px rgba(0,0,0,0.08)', padding: '10px 14px', fontSize: '13px', maxWidth: '90vw' } }} /> */}
        <NotificationPopup />
        {/* One-time desktop-call-notification opt-in (Windows Action Center
            popup + ringtone even when the HRMS tab is closed). */}
        <CallNotificationsBanner />
        {/* "Enable Desktop Call Alerts" setup modal — opened from the header's
            bell-ring button (Web Push permission + PWA install + background-
            apps guide for Windows). */}
        <DesktopCallAlertsSetup />
        {/* Unlock the AudioContext on the first click anywhere (enterprise
            ringtone plays smoothly with zero autoplay errors). */}
        <CallTonesUnlock />
        {/* Real-time employee online/offline presence — one socket per tab,
            multi-tab sets on the realtime service, green/red avatar dots. */}
        <PresenceBridge />
        <header className="h-14 bg-white border-b border-slate-200 flex items-center px-3 gap-2 sticky top-0 z-30 shrink-0">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <div className="flex-shrink-0 w-8 h-8 rounded-lg bg-gradient-to-br from-green-500 via-emerald-500 to-teal-600 flex items-center justify-center shadow-sm">
              <svg viewBox="0 0 35 11" className="w-4 h-3" fill="none"><rect x="0" y="0" width="9" height="9" rx="2" fill="white" opacity="0.9"/><rect x="13" y="0" width="9" height="9" rx="2" fill="white" opacity="0.9"/><rect x="26" y="0" width="9" height="9" rx="2" fill="white" opacity="0.9"/></svg>
            </div>
            <span className="text-sm font-extrabold text-slate-800 truncate">3Boxes <span className="text-[9px] font-bold text-green-500 tracking-wider">HRMS</span></span>
          </div>
          <button onClick={() => { setShowMobileNotif(false); setShowMobileProfile(false); setShowMobileMenu(!showMobileMenu); }} className="p-2 rounded-lg text-slate-500 hover:text-slate-700 hover:bg-slate-100 transition-colors"><FiMenu className="w-5 h-5" /></button>
          <button onClick={() => { setShowMobileMenu(false); setShowMobileProfile(false); setShowMobileNotif(!showMobileNotif); }} className="p-2 rounded-lg text-slate-500 hover:text-slate-700 hover:bg-slate-100 transition-colors relative"><FiBell className="w-5 h-5" /></button>
          <button onClick={() => { setShowMobileMenu(false); setShowMobileNotif(false); setShowMobileProfile(!showMobileProfile); }} className="w-8 h-8 rounded-full overflow-hidden bg-gradient-to-br from-green-500 to-teal-600 flex items-center justify-center text-white text-[10px] font-bold shadow-sm">
            {photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={photoUrl} alt={user?.name || 'Profile'} className="w-8 h-8 rounded-full object-cover" />
            ) : (
              user?.name ? getInitials(user.name) : '??'
            )}
          </button>
        </header>
        {showMobileMenu && (
          <div className="fixed inset-0 z-50" onClick={() => setShowMobileMenu(false)}>
            <div className="absolute inset-0 bg-black/30" />
            <div className="absolute top-14 left-0 right-0 bg-white border-b border-slate-200 shadow-xl max-h-[70vh] overflow-y-auto animate-slide-in-down" onClick={(e) => e.stopPropagation()}>
              <Sidebar collapsed={false} onToggle={() => setShowMobileMenu(false)} isMobileMenu currentModuleKey={currentModuleKey} onModuleSelect={handleSidebarModuleSelect} essLocked={essLocked === true} />
              <div className="p-3 border-t border-slate-100">
                <button onClick={async () => { await logout(); window.location.href = '/login'; }} className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-red-500 hover:bg-red-50 transition-colors text-sm font-medium">Sign Out</button>
              </div>
            </div>
          </div>
        )}
        {showMobileNotif && (
          <div className="fixed inset-0 z-50" onClick={() => setShowMobileNotif(false)}>
            <div className="absolute inset-0 bg-black/30" />
            <div className="absolute top-14 left-0 right-0 bg-white border-b border-slate-200 shadow-xl max-h-[70vh] overflow-y-auto animate-slide-in-down" onClick={(e) => e.stopPropagation()}>
              <div className="p-4 border-b border-slate-100 flex items-center justify-between"><h3 className="font-semibold text-slate-800">Notifications</h3></div>
              <div className="p-6 text-center"><FiBell className="w-8 h-8 text-slate-300 mx-auto mb-2" /><p className="text-sm text-slate-400">No new notifications</p></div>
            </div>
          </div>
        )}
        {showMobileProfile && (
          <div className="fixed inset-0 z-50" onClick={() => setShowMobileProfile(false)}>
            <div className="absolute inset-0 bg-black/30" />
            <div className="absolute top-14 right-0 w-64 bg-white border border-slate-200 shadow-xl rounded-b-xl animate-slide-in-down" onClick={(e) => e.stopPropagation()}>
              <div className="p-4 border-b border-slate-100 text-center">
                {photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photoUrl} alt={user?.name || 'Profile'} className="w-12 h-12 rounded-full object-cover mx-auto mb-2" />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-gradient-to-br from-green-500 to-teal-600 flex items-center justify-center text-white text-lg font-bold mx-auto mb-2">{user?.name ? getInitials(user.name) : '??'}</div>
                )}
                <p className="text-sm font-semibold text-slate-800">{user?.name}</p>
                <p className="text-[11px] text-slate-400 capitalize">{user?.role?.replace('_', ' ')}</p>
              </div>
              <div className="py-1">
                <button onClick={() => { setShowMobileProfile(false); router.push('/my-profile'); }} className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-slate-600 hover:bg-slate-50 transition-colors"><FiUser className="w-4 h-4" /> My Profile</button>
                <div className="border-t border-slate-100 my-1" />
                <button onClick={async () => { await logout(); window.location.href = '/login'; }} className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-red-500 hover:bg-red-50 transition-colors">Sign Out</button>
              </div>
            </div>
          </div>
        )}
        <main className="flex-1 overflow-y-auto p-3 pb-24">{children}</main>
        <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-slate-200 z-30 safe-area-bottom">
          {/* Task 153 — PhonePe-style dock: the AI Assistant is a raised violet
              circle at the CENTER of the footer icons. Tapping it opens the
              same closable violet AI bot panel as the web app (NOT the chat
              hub page). */}
          <div className="flex items-stretch justify-around h-14">
            {leftNavItems.map((item) => {
              const isActive = pathname === item.href || pathname?.startsWith(item.href + '/');
              const Icon = item.icon;
              return (
                <button key={item.label} onClick={() => router.push(item.href)} className={`flex flex-col items-center justify-center gap-0.5 flex-1 h-full transition-colors ${isActive ? 'text-green-500' : 'text-slate-400 hover:text-slate-600'}`}>
                  <Icon className={`w-5 h-5 ${isActive ? 'stroke-[2.5px]' : ''}`} />
                  <span className={`text-[9px] font-semibold tracking-wide ${isActive ? 'text-green-500' : ''}`}>{item.label}</span>
                </button>
              );
            })}
            <button
              onClick={() => window.dispatchEvent(new CustomEvent(AI_ASSISTANT_TOGGLE_EVENT))}
              className="relative flex flex-col items-center justify-end flex-1 h-full pb-1"
              aria-label="AI Assistant"
              title="AI Assistant"
            >
              <span className="-mt-8 mb-0.5 w-14 h-14 rounded-full bg-gradient-to-br from-violet-500 via-purple-500 to-fuchsia-500 shadow-lg shadow-violet-500/50 ring-4 ring-white flex items-center justify-center text-white">
                <FiCpu className="w-6 h-6" />
              </span>
              <span className="text-[9px] font-bold tracking-wide text-violet-600 leading-none">AI Assistant</span>
            </button>
            {rightNavItems.map((item) => {
              const isActive = item.href === '#more' ? false : pathname === item.href || pathname?.startsWith(item.href + '/');
              const Icon = item.icon;
              return (
                <button key={item.label} onClick={() => { if (item.href === '#more') setShowMobileMenu(true); else router.push(item.href); }} className={`flex flex-col items-center justify-center gap-0.5 flex-1 h-full transition-colors ${isActive ? 'text-green-500' : 'text-slate-400 hover:text-slate-600'}`}>
                  <Icon className={`w-5 h-5 ${isActive ? 'stroke-[2.5px]' : ''}`} />
                  <span className={`text-[9px] font-semibold tracking-wide ${isActive ? 'text-green-500' : ''}`}>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
        {/* Task 153 — the violet AI bot panel, opened from the footer's raised
            center button (hideFab: no duplicate floating bot on mobile). */}
        <FloatingAIAssistant hideFab />
      </div>
    );
  }

  // ========= DESKTOP LAYOUT =========
  return (
    <div className="min-h-screen bg-thb-background">
      <SafeRender><WelcomeGreeting onComplete={() => setShowOnboarding(true)} /></SafeRender>
      <SafeRender>{showOnboarding && <OnboardingWalkthrough />}</SafeRender>
      {/* Toaster removed — the global Toaster in src/app/layout.tsx handles all toasts. */}
      {/* <Toaster position="top-right" toastOptions={{ duration: 4000, style: { background: '#fff', color: '#0F172A', borderRadius: '12px', border: '1px solid #E2E8F0', boxShadow: '0 4px 12px rgba(0,0,0,0.08)', padding: '12px 16px', fontSize: '14px' } }} /> */}
      <NotificationPopup />
      {/* One-time desktop-call-notification opt-in (Windows Action Center
          popup + ringtone even when the HRMS tab is closed). */}
      <CallNotificationsBanner />
      {/* "Enable Desktop Call Alerts" setup modal — opened from the header's
          bell-ring button (Web Push permission + PWA install + background-
          apps guide for Windows). */}
      <DesktopCallAlertsSetup />
      {/* Unlock the AudioContext on the first click anywhere (enterprise
          ringtone plays smoothly with zero autoplay errors). */}
      <CallTonesUnlock />
      {/* Real-time employee online/offline presence — one socket per tab,
          multi-tab sets on the realtime service, green/red avatar dots. */}
      <PresenceBridge />
      {/* Task 152/153 — floating closable AI bot on every dashboard page
          (per-page dismissal: navigating or reloading always brings it back) */}
      <FloatingAIAssistant />

      {/* LEFT SIDEBAR */}
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggle={handleSidebarToggle}
        currentModuleKey={currentModuleKey}
        onModuleSelect={handleSidebarModuleSelect}
        essLocked={essLocked === true}
      />

      {/* MAIN CONTENT */}
      <div className={`transition-all duration-300 ${sidebarCollapsed ? 'ml-[68px]' : 'ml-[260px]'}`}>
        <Header onSidebarToggle={handleSidebarToggle} />
        <main className="p-6 pb-24">{children}</main>
      </div>
    </div>
  );
}
