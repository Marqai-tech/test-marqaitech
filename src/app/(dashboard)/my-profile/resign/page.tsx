'use client';

/**
 * BUG_484 — the old standalone ESS resignation form was orphaned (nothing
 * linked to it and its Submit button was a no-op mock). The real ESS
 * resignation experience now lives on /employees/resignation, so this page
 * simply redirects there on mount.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function MyResignPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/employees/resignation');
  }, [router]);
  return null;
}
