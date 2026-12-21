'use client';

// Genspark content runs inside the shared HRMS dashboard layout.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useAuthStore } from '@/store/authStore';

const OnboardingApp = dynamic(
  () => import('@/components/genspark-onboarding/ob-embedded'),
  {
    ssr: false,
    loading: () => <div className="p-6 text-sm text-slate-500">Loading onboarding…</div>,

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
