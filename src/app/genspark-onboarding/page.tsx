'use client';

/**
 * Genspark Onboarding Module — standalone full-screen app.
 *
 * Ported 1:1 from the approved Genspark prototype
 * ("On-boarding module workflow and UI design request"):
 * dark navy sidebar, green primary actions, dark-header cards, status pills,
 * Admin View + Employee (New Joiner) View with a shared data store and a
 * complete workflow engine (Start → Documents & BGV → Assets & IT → Payroll →
 * Policies → Training → Manager & Buddy → Reviews → HR completion).
 *
 * The prototype ships its own shell (sidebar + topbar + role switch), so this
 * route intentionally renders OUTSIDE the standard dashboard chrome.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useAuthStore } from '@/store/authStore';

const OnboardingApp = dynamic(
  () => import('@/components/genspark-onboarding/ob-app'),
  {
    ssr: false,
    loading: () => (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#0e2033' }}>
        <div style={{ textAlign: 'center', color: '#fff' }}>
          <div style={{
            width: 46, height: 46, margin: '0 auto 14px', borderRadius: 12,
            background: '#15995f', display: 'grid', placeItems: 'center',
            fontWeight: 800, fontSize: 20,
          }}>3B</div>
          <div style={{ fontWeight: 700, fontSize: 16 }}>3Boxes HRMS · Onboarding</div>
          <div style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>Loading module…</div>
        </div>
      </div>
    ),
  }
);

export default function GensparkOnboardingPage() {
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isLoading = useAuthStore((state) => state.isLoading);
  const token = useAuthStore((state) => state.token);

  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated && !token) {
      router.push('/login');
    }
  }, [token, isAuthenticated, isLoading, router]);

  if (isLoading || (!isAuthenticated && !token)) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#0e2033' }}>
        <div style={{ color: '#fff', fontSize: 14 }}>Verifying session…</div>
      </div>
    );
  }

  return <OnboardingApp />;
}
