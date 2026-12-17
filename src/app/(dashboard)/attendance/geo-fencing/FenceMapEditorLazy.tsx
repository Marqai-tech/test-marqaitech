'use client';

/**
 * Client-only loader for FenceMapEditor — Leaflet must never be evaluated on
 * the server (window access at import time). next/dynamic with ssr:false is
 * the required pattern inside an App-Router client page.
 */
import dynamic from 'next/dynamic';

const FenceMapEditor = dynamic(() => import('./FenceMapEditor'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[420px] rounded-2xl border border-thb-border bg-slate-100 grid place-items-center">
      <span className="text-[12px] font-bold text-thb-text-muted">Loading the fence map…</span>
    </div>
  ),
});

export default FenceMapEditor;
