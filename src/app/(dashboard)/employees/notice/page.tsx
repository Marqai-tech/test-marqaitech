'use client';

/**
 * The older /employees/notice page duplicated the Notice Period Tracker
 * (same API, not linked in the nav). BUG_485 upgrades the tracker on
 * /employees/notice-period, so this variant redirects there to avoid
 * two divergent copies of the same screen.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function NoticePage() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/employees/notice-period');
  }, [router]);
  return null;
}
