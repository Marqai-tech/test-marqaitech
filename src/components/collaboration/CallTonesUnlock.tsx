'use client';

/**
 * CallTonesUnlock — arms the shared AudioContext / <audio> unlock on the
 * user's FIRST click anywhere in the HRMS (Feature: enterprise ringtone).
 *
 * Browsers block audio until the page has had a user gesture. Incoming call
 * popups routinely appear with zero interaction in that tab, so the unlock
 * must be armed up-front — the first pointerdown / keydown / touchstart /
 * click anywhere in the dashboard creates + resumes the AudioContext, and
 * every subsequent incoming ring plays smoothly at volume 0.7 with no
 * autoplay errors.
 *
 * Renders nothing — pure infrastructure. Mounted once per dashboard layout.
 */

import { useEffect } from 'react';
import { initCallTonesGlobalUnlock } from '@/lib/call-tones';

export default function CallTonesUnlock() {
  useEffect(() => {
    initCallTonesGlobalUnlock();
  }, []);
  return null;
}
