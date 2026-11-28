"use client";

import { useMemo, useState } from "react";
import {
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  Star,
  UserPlus,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FilterBar } from "@/components/hrms/filter-bar";
import { InterviewTable } from "@/components/hrms/interview-table";
import { KpiCards, type KpiItem, type KpiKey } from "@/components/hrms/kpi-cards";
import { MyInterviewsPanel } from "@/components/hrms/my-interviews-panel";
import { CandidatePortalPanel } from "@/components/hrms/candidate-portal-panel";
import {
  ALL_INTERVIEWS,
  MY_INTERVIEWS,
  TYPE_LABELS,
  buildGroups,
  matchesWhen,
  type Interview,
  type InterviewType,
  type WhenFilter,
} from "@/lib/interviews";

/* ------------------------------------------------------------------ */
/* Header — workspace switcher mirrors the 3boxes tenant switcher      */
/* ------------------------------------------------------------------ */

const WORKSPACES = [
  { name: "HRMS Demo", detail: "Demo tenant" },
  { name: "TechCorp Global", detail: "Group company" },
];

function TopNav() {
  const [workspace, setWorkspace] = useState(WORKSPACES[0]);
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-16 w-full max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Building2 className="size-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold whitespace-nowrap">TechCorp Global HRMS</p>
            <p className="truncate text-xs text-muted-foreground">Recruitment — Interview Management</p>
          </div>
          <Badge
            variant="outline"
            className="hidden whitespace-nowrap border-amber-300 bg-amber-50 font-semibold text-amber-800 sm:inline-flex dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300"
          >
            Design Mock — For Review
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="whitespace-nowrap" aria-label="Switch workspace">
                <Building2 className="size-4" aria-hidden />
                <span className="hidden max-w-40 truncate sm:inline">{workspace.name}</span>
                <ChevronDown className="size-3.5" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {WORKSPACES.map((ws) => (
                <DropdownMenuItem
                  key={ws.name}
                  onClick={() => setWorkspace(ws)}
                  className="flex items-center justify-between whitespace-nowrap"
                >
                  <span>{ws.name}</span>
                  <span className="text-xs text-muted-foreground">{ws.detail}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <span className="flex size-9 items-center justify-center rounded-full bg-teal-100 text-xs font-bold text-teal-800 dark:bg-teal-900 dark:text-teal-200">
            PS
          </span>
        </div>
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* Scheduled Interviews panel                                          */
/* ------------------------------------------------------------------ */

function hasPendingPanel(iv: Interview): boolean {
  return iv.status === "scheduled" && iv.panelMembers.some((p) => p.confirmationStatus === "pending");
}
function hasMissingFeedback(iv: Interview): boolean {
  return iv.status === "completed" && iv.panelMembers.some((p) => !p.hasFeedback);
}
function isDecisionPending(iv: Interview): boolean {
  return iv.status === "completed" && !iv.hrDecision;
}

function ScheduledInterviewsPanel({ interviews }: { interviews: Interview[] }) {
  const [kpi, setKpi] = useState<KpiKey>("all");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<InterviewType | "all">("all");
  const [whenFilter, setWhenFilter] = useState<WhenFilter>("all");

  const kpiItems: KpiItem[] = [
    { key: "all", label: "Total Interviews", value: interviews.length, icon: CalendarDays, iconClass: "text-slate-600 dark:text-slate-300", ringClass: "bg-slate-100 dark:bg-slate-800" },
    { key: "scheduled", label: "Scheduled", value: interviews.filter((i) => i.status === "scheduled").length, icon: CalendarDays, iconClass: "text-amber-600", ringClass: "bg-amber-50 dark:bg-amber-950" },
    { key: "awaiting_panel", label: "Awaiting Panel", value: interviews.filter(hasPendingPanel).length, icon: UserPlus, iconClass: "text-teal-600", ringClass: "bg-teal-50 dark:bg-teal-950" },
    { key: "feedbacks_due", label: "Feedback Due", value: interviews.filter(hasMissingFeedback).length, icon: Star, iconClass: "text-purple-600", ringClass: "bg-purple-50 dark:bg-purple-950" },
    { key: "decisions_pending", label: "Decision Pending", value: interviews.filter(isDecisionPending).length, icon: CheckCircle2, iconClass: "text-emerald-600", ringClass: "bg-emerald-50 dark:bg-emerald-950" },
  ];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return interviews.filter((iv) => {
      if (kpi === "scheduled" && iv.status !== "scheduled") return false;
      if (kpi === "awaiting_panel" && !hasPendingPanel(iv)) return false;
      if (kpi === "feedbacks_due" && !hasMissingFeedback(iv)) return false;
      if (kpi === "decisions_pending" && !isDecisionPending(iv)) return false;
      if (typeFilter !== "all" && iv.type !== typeFilter) return false;
      if (!matchesWhen(iv, whenFilter)) return false;
      if (q) {
        const hay = `${iv.candidateName} ${iv.candidateEmail} ${iv.jobTitle} ${TYPE_LABELS[iv.type]}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [interviews, kpi, search, typeFilter, whenFilter]);

  const groups = useMemo(() => buildGroups(filtered), [filtered]);

  const isFiltered =
    kpi !== "all" || search.trim() !== "" || typeFilter !== "all" || whenFilter !== "all";

  const reset = () => {
    setKpi("all");
    setSearch("");
    setTypeFilter("all");
    setWhenFilter("all");
  };

  return (
    <div className="flex flex-col gap-5">
      <KpiCards items={kpiItems} active={kpi} onSelect={setKpi} />
      <FilterBar
        search={search}
        onSearchChange={setSearch}
        typeFilter={typeFilter}
        onTypeChange={setTypeFilter}
        whenFilter={whenFilter}
        onWhenChange={setWhenFilter}
        resultCount={groups.length}
        totalCount={buildGroups(interviews).length}
        onReset={reset}
        isFiltered={isFiltered}
      />
      <InterviewTable groups={groups} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-muted/40">
      <TopNav />

      {/* Mock notice */}
      <div className="border-b border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/60">
        <p className="mx-auto w-full max-w-7xl px-4 py-2 text-center text-xs font-medium text-amber-900 sm:px-6 sm:text-left dark:text-amber-200 lg:px-8">
          Design mock for your review — all data is sample data. Approve or share feedback to proceed with the real implementation.
        </p>
      </div>

      <main className="flex-1">
        <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {/* Page heading */}
          <div className="mb-6 flex flex-col gap-1">
            <h1 className="text-2xl font-bold tracking-tight whitespace-nowrap">Interview Management</h1>
            <p className="text-sm text-muted-foreground">
              Schedule, track and act on every candidate interview — in one clean view.
            </p>
          </div>

          <Tabs defaultValue="scheduled">
            <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 bg-card p-1.5 sm:w-fit">
              <TabsTrigger
                value="scheduled"
                className="whitespace-nowrap px-4 py-2 text-sm font-semibold data-[state=active]:shadow-sm"
              >
                Scheduled Interviews
              </TabsTrigger>
              <TabsTrigger
                value="mine"
                className="whitespace-nowrap px-4 py-2 text-sm font-semibold data-[state=active]:shadow-sm"
              >
                My Interviews
              </TabsTrigger>
              <TabsTrigger
                value="portal"
                className="whitespace-nowrap px-4 py-2 text-sm font-semibold data-[state=active]:shadow-sm"
              >
                Candidate Portal
              </TabsTrigger>
            </TabsList>

            <TabsContent value="scheduled" className="mt-5 focus-visible:outline-none">
              <ScheduledInterviewsPanel interviews={ALL_INTERVIEWS} />
            </TabsContent>

            <TabsContent value="mine" className="mt-5 focus-visible:outline-none">
              <MyInterviewsPanel interviews={MY_INTERVIEWS} />
            </TabsContent>

            <TabsContent value="portal" className="mt-5 focus-visible:outline-none">
              <CandidatePortalPanel />
            </TabsContent>
          </Tabs>
        </div>
      </main>

      {/* Sticky footer */}
      <footer className="mt-auto border-t border-border bg-background pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto flex w-full max-w-7xl flex-col items-center justify-between gap-2 px-4 py-3 text-xs text-muted-foreground sm:flex-row sm:px-6 lg:px-8">
          <p className="whitespace-nowrap">TechCorp Global — HRMS · Interview Scheduling Mock</p>
          <p className="whitespace-nowrap">Version 1.0 · Awaiting Approval</p>
        </div>
      </footer>
    </div>
  );
}
