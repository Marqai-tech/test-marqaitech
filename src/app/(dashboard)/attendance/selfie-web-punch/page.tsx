'use client';

/**
 * SELFIE & WEB PUNCH → moved into Punch Configuration.
 *
 * Every punch setting that lived on this screen (web punch master switch,
 * selfie requirement levels, failed-verification fallback, IP whitelist,
 * per-employee punch permission matrix) is now configured on the single
 * tenant-admin screen at /attendance/punch-configuration — the four
 * punch-type cards (Selfie Punch / Web Punch / Biometric / QR Code Punch)
 * plus the employee punch-type list.
 *
 * This route only redirects so old links and bookmarks land there.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function SelfieWebPunchRedirect() {
  const router = useRouter();
  useEffect(() => { router.replace('/attendance/punch-configuration'); }, [router]);
  return null;
}
