import {
  CalendarClock,
  CheckCircle2,
  RefreshCcw,
  XCircle,
  Hourglass,
  type LucideIcon,
} from "lucide-react";

import type { ConfirmationStatus, HRDecision, InterviewStatus } from "@/lib/interviews";

interface StatusStyle {
  icon: LucideIcon;
  badgeClass: string;
  dotClass: string;
  cardClass: string;
}

/**
 * Status colours follow the real 3boxes-hrms language
 * (amber = scheduled, emerald = completed, rose = cancelled,
 *  purple = rescheduled) — readable at normal font sizes.
 */
export const STATUS_META: Record<InterviewStatus, StatusStyle> = {
  scheduled: {
    icon: CalendarClock,
    badgeClass:
      "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
    dotClass: "bg-amber-500",
    cardClass:
      "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200",
  },
  completed: {
    icon: CheckCircle2,
    badgeClass:
      "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300",
    dotClass: "bg-emerald-500",
    cardClass:
      "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200",
  },
  cancelled: {
    icon: XCircle,
    badgeClass:
      "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300",
    dotClass: "bg-rose-500",
    cardClass:
      "border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200",
  },
  rescheduled: {
    icon: RefreshCcw,
    badgeClass:
      "border-purple-200 bg-purple-50 text-purple-800 dark:border-purple-900 dark:bg-purple-950 dark:text-purple-300",
    dotClass: "bg-purple-500",
    cardClass:
      "border-purple-200 bg-purple-50 text-purple-900 dark:border-purple-900 dark:bg-purple-950/50 dark:text-purple-200",
  },
};

export const CONFIRMATION_META: Record<ConfirmationStatus, { icon: LucideIcon; badgeClass: string }> = {
  pending: {
    icon: Hourglass,
    badgeClass:
      "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
  },
  accepted: {
    icon: CheckCircle2,
    badgeClass:
      "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300",
  },
  declined: {
    icon: XCircle,
    badgeClass:
      "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300",
  },
  requested_reschedule: {
    icon: RefreshCcw,
    badgeClass:
      "border-purple-200 bg-purple-50 text-purple-800 dark:border-purple-900 dark:bg-purple-950 dark:text-purple-300",
  },
};

export const DECISION_META: Record<HRDecision, string> = {
  next_round: "border-teal-200 bg-teal-50 text-teal-800 dark:border-teal-900 dark:bg-teal-950 dark:text-teal-300",
  schedule_another: "border-teal-200 bg-teal-50 text-teal-800 dark:border-teal-900 dark:bg-teal-950 dark:text-teal-300",
  shortlist: "border-cyan-200 bg-cyan-50 text-cyan-800 dark:border-cyan-900 dark:bg-cyan-950 dark:text-cyan-300",
  hold: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300",
  reject: "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300",
  offer: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300",
};

/** Deterministic avatar colour from a name. */
const AVATAR_PALETTE = [
  "bg-teal-100 text-teal-800 dark:bg-teal-900 dark:text-teal-200",
  "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
  "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
  "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
  "bg-rose-100 text-rose-800 dark:bg-rose-900 dark:text-rose-200",
  "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200",
  "bg-cyan-100 text-cyan-800 dark:bg-cyan-900 dark:text-cyan-200",
];

export function avatarClassFor(name: string): string {
  const s = name || "";
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

export function initialsOf(name?: string | null): string {
  return (
    (name || "?")
      .split(" ")
      .filter(Boolean)
      .map((w) => w[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?"
  );
}
