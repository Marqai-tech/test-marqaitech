"use client";

import { CalendarClock, CalendarDays, CheckCircle2, Star, UserPlus, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

export type KpiKey = "all" | "scheduled" | "awaiting_panel" | "feedbacks_due" | "decisions_pending";

export interface KpiItem {
  key: KpiKey;
  label: string;
  value: number;
  icon: LucideIcon;
  iconClass: string;
  ringClass: string;
}

interface KpiCardsProps {
  items: KpiItem[];
  active: KpiKey;
  onSelect: (key: KpiKey) => void;
}

/**
 * KPI cards double as one-click filters (same behaviour as the live
 * Scheduled Interviews page) — with readable type and no truncation.
 */
export function KpiCards({ items, active, onSelect }: KpiCardsProps) {
  return (
    <div
      role="group"
      aria-label="Interview status quick filters"
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = active === item.key;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelect(item.key)}
            aria-pressed={isActive}
            className={cn(
              "flex min-h-[92px] flex-col justify-between rounded-xl border bg-card p-4 text-left transition-all",
              "hover:border-primary/40 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isActive
                ? "border-primary bg-primary/5 ring-1 ring-primary"
                : "border-border"
            )}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span
                className={cn(
                  "text-xs font-semibold leading-snug",
                  isActive ? "text-primary" : "text-muted-foreground"
                )}
              >
                {item.label}
              </span>
              <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", item.ringClass)}>
                <Icon className={cn("size-4", item.iconClass)} aria-hidden />
              </span>
            </span>
            <span className={cn("text-2xl font-bold tabular-nums", isActive ? "text-primary" : "text-foreground")}>
              {item.value}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/* Shared KPI definitions for the Scheduled Interviews screen. */
export const SCHEDULED_KPIS = {
  all: { label: "Total Interviews", icon: CalendarDays, iconClass: "text-slate-600", ringClass: "bg-slate-100 dark:bg-slate-800" },
  scheduled: { label: "Scheduled", icon: CalendarClock, iconClass: "text-amber-600", ringClass: "bg-amber-50 dark:bg-amber-950" },
  awaiting_panel: { label: "Awaiting Panel", icon: UserPlus, iconClass: "text-teal-600", ringClass: "bg-teal-50 dark:bg-teal-950" },
  feedbacks_due: { label: "Feedback Due", icon: Star, iconClass: "text-purple-600", ringClass: "bg-purple-50 dark:bg-purple-950" },
  decisions_pending: { label: "Decision Pending", icon: CheckCircle2, iconClass: "text-emerald-600", ringClass: "bg-emerald-50 dark:bg-emerald-950" },
} as const;
