'use client';

/**
 * PUNCH CONFIGURATION — the landing screen (tenant-admin).
 *
 * Redesigned per the user's spec (modeled on the Approval Workflows
 * card grid): instead of one long clumsy page stacking the four punch-type
 * cards, selfie approvals, the employee list and the Fence Matrix, this is
 * now a clean THREE-card hub. Each card carries its uploaded illustration
 * and the magic-ui InteractiveHoverButton; clicking opens that card's
 * configuration sub-screen:
 *
 *   1. Custom Punch Type            → ./punch-types      (the 4 punch-type
 *                                     cards + selfie face-training approvals)
 *   2. Employee Punch Configuration → ./employee-access  (who can punch
 *                                     with Web / Mobile / Biometric / QR)
 *   3. Employee Geo Fence           → ./geo-fences       (the Fence Matrix —
 *                                     which fences validate which employees)
 *
 * LIVES at /attendance/punch-configuration (tenant-admin only).
 */

import { useRouter } from 'next/navigation';
import {
  FiChevronRight, FiGrid, FiUserCheck, FiMapPin, FiClock, FiInfo,
} from 'react-icons/fi';
import { InteractiveHoverButton } from '@/components/InteractiveHoverButton';

type CardDef = {
  key: string;
  step: string;
  title: string;
  desc: string;
  href: string;
  image: string;
  icon: React.ReactNode;
  accent: string;
  tags: string[];
  cta: string;
};

const CARDS: CardDef[] = [
  {
    key: 'types',
    step: '01',
    title: 'Custom Punch Type',
    desc: 'Choose which punch channels the company uses — Selfie Punch, Web Punch, Biometric devices and QR Code — and tune each one: selfie level, IP whitelist, sync cadence, QR rotation.',
    href: '/attendance/punch-configuration/punch-types',
    image: '/images/punch-config/punch-types.png',
    icon: <FiGrid className="w-5 h-5" />,
    accent: 'linear-gradient(135deg,#7c3aed,#a855f7)',
    tags: ['Selfie', 'Web', 'Biometric', 'QR'],
    cta: 'Configure punch types',
  },
  {
    key: 'employees',
    step: '02',
    title: 'Employee Punch Configuration',
    desc: 'Give every employee the punch types they may use — Web, Mobile app, Biometric device or QR — and how strictly their selfie is required. Changes apply on their very next punch.',
    href: '/attendance/punch-configuration/employee-access',
    image: '/images/punch-config/employee-punch.png',
    icon: <FiUserCheck className="w-5 h-5" />,
    accent: 'linear-gradient(135deg,#2563eb,#38bdf8)',
    tags: ['Web', 'Mobile', 'Biometric', 'QR', 'Selfie'],
    cta: 'Configure employees',
  },
  {
    key: 'geofence',
    step: '03',
    title: 'Employee Geo Fence Configuration',
    desc: 'Assign which office geofence(s) validate each employee\'s punch — one by one, or a whole department / designation / grade in one shot with the group applicator.',
    href: '/attendance/punch-configuration/geo-fences',
    image: '/images/punch-config/geo-fence.png',
    icon: <FiMapPin className="w-5 h-5" />,
    accent: 'linear-gradient(135deg,#0d9488,#0891b2)',
    tags: ['Circle / area fences', 'Departments', 'Grades'],
    cta: 'Configure geo fences',
  },
  {
    key: 'qr-policies',
    step: '04',
    title: 'QR Pass Policies',
    desc: 'Pre-configure the QR workflows: which punch validates an approved hourly permission, mandatory selfie on permission QRs (anti pass-sharing) and visitor selfie proof. QR expiry is set per-issue beside each request — no system default.',
    href: '/attendance/punch-configuration/qr-policies',
    image: '/images/punch-config/punch-types.png',
    icon: <FiGrid className="w-5 h-5" />,
    accent: 'linear-gradient(135deg,#8b5cf6,#d946ef)',
    tags: ['Hourly permission', 'Visitor QR', 'Selfie proof', 'Validity'],
    cta: 'Configure QR policies',
  },
];

export default function PunchConfigurationPage() {
  const router = useRouter();

  return (
    <div className="space-y-5">
      {/* ═══ heading + short description ═══ */}
      <div className="flex items-center gap-3">
        <div className="p-2.5 rounded-xl bg-indigo-50">
          <FiClock className="w-5 h-5 text-indigo-600" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-thb-text-primary">Punch Configurations</h1>
          <p className="text-sm text-thb-text-secondary max-w-3xl">
            Set up how your people clock in — pick the punch types the company uses, decide which
            employees may use them, and scope whose punches validate against which office geo fence.
          </p>
        </div>
      </div>

      {/* ═══ the three configuration cards ═══ */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {CARDS.map((c, i) => (
          <button
            key={c.key}
            type="button"
            onClick={() => router.push(c.href)}
            title={c.title}
            aria-label={`Open ${c.title}`}
            className={
              'group relative text-left bg-white rounded-2xl p-5 shadow-sm overflow-hidden ' +
              'border-2 border-slate-200 transition-all duration-300 ease-out ' +
              'animate-[slideInUp_0.5s_ease-out_both] ' +
              'hover:-translate-y-1.5 hover:shadow-xl hover:border-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400'
            }
            style={{ animationDelay: `${i * 90}ms` }}
          >
            {/* brand accent edge + hover glow */}
            <span aria-hidden className="absolute left-0 top-0 bottom-0 w-[5px] transition-all duration-300 group-hover:w-[7px]" style={{ background: c.accent }} />
            <span aria-hidden className="absolute -top-16 -right-16 w-40 h-40 rounded-full opacity-0 group-hover:opacity-10 transition-opacity duration-500" style={{ background: c.accent }} />

            {/* header row: step chip + icon */}
            <div className="flex items-center gap-3">
              <span className="w-11 h-11 rounded-[12px] grid place-items-center text-white shadow-md shrink-0" style={{ background: c.accent }}>
                {c.icon}
              </span>
              <div className="min-w-0">
                <span className="block text-[10px] font-extrabold uppercase tracking-widest text-slate-400">Step {c.step}</span>
                <h3 className="text-[15px] font-bold text-thb-text-primary m-0 leading-tight">{c.title}</h3>
              </div>
              <FiChevronRight className="w-5 h-5 text-slate-300 ml-auto shrink-0 transition-all duration-300 group-hover:translate-x-1 group-hover:text-indigo-500" />
            </div>

            {/* short description */}
            <p className="text-[12px] text-thb-text-muted mt-2.5 mb-0 leading-relaxed">{c.desc}</p>

            {/* uploaded illustration */}
            <span className="block mt-3 overflow-hidden rounded-xl border border-slate-100 bg-slate-50/60">
              <img
                src={c.image}
                alt={`${c.title} illustration`}
                loading={i === 0 ? 'eager' : 'lazy'}
                className="w-full h-auto max-h-44 object-contain block transition-all duration-500 ease-out group-hover:scale-[1.03]"
              />
            </span>

            {/* capability pills */}
            <span className="flex flex-wrap gap-1.5 mt-3">
              {c.tags.map(t => (
                <span key={t} className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500 group-hover:bg-indigo-50 group-hover:text-indigo-600 transition-colors">
                  {t}
                </span>
              ))}
            </span>

            {/* the magic-ui interactive hover button */}
            <span className="block mt-4" onClick={e => e.stopPropagation()}>
              <InteractiveHoverButton type="button" onClick={() => router.push(c.href)} className="w-full">
                {c.cta}
              </InteractiveHoverButton>
            </span>
          </button>
        ))}
      </div>

      {/* helper strip */}
      <div className="thb-card px-5 py-3.5 flex items-center gap-3 flex-wrap">
        <FiInfo className="w-4 h-4 text-indigo-500 shrink-0" />
        <span className="text-[11.5px] text-thb-text-secondary flex-1 min-w-[220px]">
          Punch settings apply tenant-wide the moment you save them; per-employee access and fence
          assignments take effect on the employee&rsquo;s very next punch.
        </span>
        <span className="text-[10.5px] font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100">
          4 configuration screens
        </span>
      </div>
    </div>
  );
}
