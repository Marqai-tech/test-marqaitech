import Link from 'next/link';

export const metadata = { title: 'Candidates | New Onboarding' };

export default function NewOnboardingCandidatesPage() {
  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-[1320px] flex-col items-center justify-center px-4 py-16 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#0E9F6E] to-[#10B981] text-2xl shadow-lg shadow-emerald-600/25">
        <svg viewBox="0 0 24 24" className="h-7 w-7 text-white" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5" /><circle cx="17" cy="9" r="2.5" /><path d="M16 14.5c3 0 5.5 1.8 5.5 4.5" /></svg>
      </div>
      <h1 className="text-[20px] font-bold tracking-tight text-[#12293E]">Candidates</h1>
      <p className="mt-2 max-w-md text-[13px] font-medium leading-relaxed text-slate-500">
        The Candidates screen of the New Onboarding module will be built from the next approved design image.
        The Dashboard and Onboarding List screens are live.
      </p>
      <div className="mt-6 flex gap-2.5">
        <Link href="/new-onboarding" className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-[12.5px] font-semibold text-slate-600 shadow-sm transition hover:border-[#10B981]/40">Go to Dashboard</Link>
        <Link href="/new-onboarding/list" className="rounded-lg bg-gradient-to-r from-[#0E9F6E] to-[#10B981] px-4 py-2 text-[12.5px] font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:brightness-105">Onboarding List</Link>
      </div>
    </div>
  );
}
