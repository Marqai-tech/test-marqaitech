"use client";

import { Fragment, useState } from "react";
import {
  CalendarDays,
  ChevronDown,
  Clock,
  ExternalLink,
  MapPin,
  MoreHorizontal,
  Phone,
  Star,
  Video,
  XCircle,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import {
  CONFIRMATION_META,
  DECISION_META,
  STATUS_META,
  avatarClassFor,
  initialsOf,
} from "@/components/hrms/status-config";
import {
  CONFIRMATION_LABELS,
  DECISION_LABELS,
  MODE_LABELS,
  TYPE_LABELS,
  fmtDate,
  fmtTimeRange,
  whenLabel,
  type CandidateGroup,
  type HRDecision,
  type Interview,
  type InterviewMode,
} from "@/lib/interviews";
import { cn } from "@/lib/utils";

const MODE_ICON: Record<InterviewMode, typeof Video> = {
  online: Video,
  onsite: MapPin,
  phone: Phone,
};

/* ── Round progress pill: done ✓ / active ● / cancelled ✕ / todo ○ ── */

function roundState(group: CandidateGroup, round: number): "done" | "active" | "cancelled" | "todo" {
  const at = group.rounds.filter((iv) => iv.round === round);
  if (at.length === 0) return "todo";
  if (at.some((iv) => iv.status === "completed")) return "done";
  if (at.some((iv) => iv.status === "scheduled" || iv.status === "rescheduled")) return "active";
  if (at.every((iv) => iv.status === "cancelled")) return "cancelled";
  return "todo";
}

function RoundsPill({ group }: { group: CandidateGroup }) {
  return (
    <div className="flex items-center gap-1.5" aria-label={`Round progress: ${group.doneCount} of ${group.totalRounds} rounds completed`}>
      {Array.from({ length: group.totalRounds }, (_, i) => i + 1).map((round) => {
        const state = roundState(group, round);
        return (
          <span
            key={round}
            title={`Round ${round} — ${
              state === "done" ? "Completed" : state === "active" ? "In progress" : state === "cancelled" ? "Cancelled" : "Not started"
            }`}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-bold leading-none whitespace-nowrap",
              state === "done" && "border-emerald-200 bg-emerald-50 text-emerald-700",
              state === "active" && "border-amber-300 bg-amber-50 text-amber-700 ring-1 ring-amber-300",
              state === "cancelled" && "border-rose-200 bg-rose-50 text-rose-600",
              state === "todo" && "border-border bg-muted text-muted-foreground"
            )}
          >
            R{round}
            {state === "done" && <span aria-hidden>✓</span>}
            {state === "active" && <span aria-hidden>●</span>}
            {state === "cancelled" && <span aria-hidden>✕</span>}
          </span>
        );
      })}
    </div>
  );
}

/* ── Panel summary cell ── */

function PanelCell({ interview }: { interview: Interview }) {
  const total = interview.panelMembers.length;
  const accepted = interview.panelMembers.filter((p) => p.confirmationStatus === "accepted").length;
  const pending = interview.panelMembers.filter((p) => p.confirmationStatus === "pending").length;
  return (
    <div className="flex flex-col gap-1">
      <span className="whitespace-nowrap text-sm font-medium text-foreground">
        {accepted}/{total} Accepted
      </span>
      {pending > 0 && (
        <Badge
          variant="outline"
          title={`${pending} panel member${pending > 1 ? "s" : ""} pending confirmation`}
          className="w-fit whitespace-nowrap border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300"
        >
          <Clock className="size-3" aria-hidden />
          {pending} Pending
        </Badge>
      )}
    </div>
  );
}

/* ── Dialogs (mock actions) ── */

interface DialogState {
  kind: "reschedule" | "reminder" | "feedback" | "decision" | "cancel";
  interview: Interview;
}

function RescheduleDialog({ interview, onClose }: { interview: Interview; onClose: () => void }) {
  const { toast } = useToast();
  const [date, setDate] = useState(interview.date);
  const [time, setTime] = useState(interview.time);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reschedule Interview</DialogTitle>
          <DialogDescription>
            {interview.candidateName} — Round {interview.round} ({TYPE_LABELS[interview.type]})
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div>
            <Label htmlFor="reschedule-date">New Date</Label>
            <Input id="reschedule-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1.5" />
          </div>
          <div>
            <Label htmlFor="reschedule-time">New Time</Label>
            <Input id="reschedule-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} className="mt-1.5" />
          </div>
          <p className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-800 dark:border-teal-900 dark:bg-teal-950 dark:text-teal-300">
            The candidate and all panel members will be notified by email about the new slot.
          </p>
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onClose();
              toast({ title: "Interview rescheduled", description: `${interview.candidateName} — Round ${interview.round} moved to ${date} at ${time}.` });
            }}
          >
            Confirm Reschedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DecisionDialog({ interview, onClose }: { interview: Interview; onClose: () => void }) {
  const { toast } = useToast();
  const [decision, setDecision] = useState<HRDecision | "">("");

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Record HR Decision</DialogTitle>
          <DialogDescription>
            {interview.candidateName} — {interview.jobTitle}, Round {interview.round}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {(Object.keys(DECISION_LABELS) as HRDecision[]).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setDecision(key)}
              className={cn(
                "flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm font-medium transition",
                decision === key ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border hover:bg-muted/50"
              )}
            >
              <span>{DECISION_LABELS[key]}</span>
              <Badge variant="outline" className={cn("whitespace-nowrap", DECISION_META[key])}>
                {key.replace(/_/g, " ")}
              </Badge>
            </button>
          ))}
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!decision}
            onClick={() => {
              onClose();
              toast({ title: "Decision recorded", description: `${interview.candidateName}: ${DECISION_LABELS[decision as HRDecision]}` });
            }}
          >
            Save Decision
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FeedbackViewDialog({ interview, onClose }: { interview: Interview; onClose: () => void }) {
  const withFeedback = interview.panelMembers.filter((p) => p.hasFeedback);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Panel Feedback</DialogTitle>
          <DialogDescription>
            {interview.candidateName} — Round {interview.round} ({TYPE_LABELS[interview.type]})
          </DialogDescription>
        </DialogHeader>
        {withFeedback.length === 0 ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">
            No feedback submitted yet for this round.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {withFeedback.map((member) => (
              <li key={member.id} className="rounded-lg border border-border p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">{member.name}</p>
                    <p className="text-xs text-muted-foreground">{member.designation}</p>
                  </div>
                  <div className="flex items-center gap-0.5" aria-label={`Rating ${member.feedbackRating ?? "–"} of 5`}>
                    {[1, 2, 3, 4, 5].map((star) => (
                      <Star
                        key={star}
                        className={cn(
                          "size-4",
                          star <= (member.feedbackRating ?? 0) ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40"
                        )}
                        aria-hidden
                      />
                    ))}
                  </div>
                </div>
                {member.feedbackRecommendation && (
                  <Badge variant="outline" className="mt-2 whitespace-nowrap border-teal-200 bg-teal-50 font-semibold text-teal-800 dark:border-teal-900 dark:bg-teal-950 dark:text-teal-300">
                    Recommendation: {member.feedbackRecommendation.replace(/_/g, " ")}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ── Per-round action buttons ── */

function RoundActions({ interview, onAction }: { interview: Interview; onAction: (state: DialogState) => void }) {
  if (interview.status === "scheduled" || interview.status === "rescheduled") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => onAction({ kind: "reschedule", interview })} className="whitespace-nowrap">
          <Clock className="size-3.5" aria-hidden />
          Reschedule Interview
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onAction({ kind: "reminder", interview })} className="whitespace-nowrap">
          Send Reminder
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onAction({ kind: "cancel", interview })}
          className="whitespace-nowrap text-rose-600 hover:bg-rose-50 hover:text-rose-700"
        >
          Cancel Interview
        </Button>
      </div>
    );
  }
  if (interview.status === "completed") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => onAction({ kind: "feedback", interview })} className="whitespace-nowrap">
          <Star className="size-3.5" aria-hidden />
          View Feedback
        </Button>
        {!interview.hrDecision && (
          <Button size="sm" onClick={() => onAction({ kind: "decision", interview })} className="whitespace-nowrap">
            Record Decision
          </Button>
        )}
      </div>
    );
  }
  return null;
}

/* ── Expanded round detail ── */

function RoundDetail({ interview, onAction }: { interview: Interview; onAction: (state: DialogState) => void }) {
  const ModeIcon = MODE_ICON[interview.mode];
  const statusMeta = STATUS_META[interview.status];
  const StatusIcon = statusMeta.icon;
  const missingFeedback = interview.panelMembers.filter((p) => !p.hasFeedback);

  return (
    <div className="rounded-xl border border-border bg-card p-4 md:p-5">
      {/* Round header */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="rounded-lg bg-primary/10 px-2.5 py-1 text-xs font-bold whitespace-nowrap text-primary">
          Round {interview.round}
        </span>
        <span className="text-sm font-semibold whitespace-nowrap text-foreground">
          {TYPE_LABELS[interview.type]} Interview
        </span>
        <Badge variant="outline" className={cn("gap-1.5 whitespace-nowrap font-semibold", statusMeta.badgeClass)}>
          <StatusIcon className="size-3.5" aria-hidden />
          {interview.status.charAt(0).toUpperCase() + interview.status.slice(1)}
        </Badge>
        {interview.hrDecision ? (
          <Badge variant="outline" className={cn("whitespace-nowrap font-semibold", DECISION_META[interview.hrDecision])}>
            HR Decision: {DECISION_LABELS[interview.hrDecision]}
          </Badge>
        ) : interview.status === "completed" ? (
          <Badge variant="outline" className="whitespace-nowrap border-amber-200 bg-amber-50 font-semibold text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">
            HR Decision Pending
          </Badge>
        ) : null}
      </div>

      {/* Schedule grid — fixed label column keeps every value aligned */}
      <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex items-start gap-2.5">
          <CalendarDays className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div>
            <p className="text-xs text-muted-foreground">Date</p>
            <p className="text-sm font-medium whitespace-nowrap">{fmtDate(interview)}</p>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <Clock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div>
            <p className="text-xs text-muted-foreground">Time</p>
            <p className="text-sm font-medium whitespace-nowrap">
              {fmtTimeRange(interview)} · {interview.duration} min
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <ModeIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div>
            <p className="text-xs text-muted-foreground">Mode</p>
            <p className="text-sm font-medium whitespace-nowrap">{MODE_LABELS[interview.mode]}</p>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">Location</p>
            <p className="whitespace-nowrap text-sm font-medium">
              {interview.mode === "online" ? "Video Call — link shared" : interview.location || "To Be Decided"}
            </p>
          </div>
        </div>
      </div>

      {interview.meetingUrl && interview.status === "scheduled" && (
        <a
          href={interview.meetingUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex w-fit items-center gap-1.5 text-sm font-medium whitespace-nowrap text-primary hover:underline"
        >
          <ExternalLink className="size-3.5" aria-hidden />
          Open Meeting Link
        </a>
      )}

      <Separator className="my-4" />

      {/* Panel members */}
      <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Panel Members
      </p>
      <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
        {interview.panelMembers.map((member) => {
          const confirmMeta = CONFIRMATION_META[member.confirmationStatus];
          const ConfirmIcon = confirmMeta.icon;
          return (
            <li
              key={member.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{member.name}</p>
                <p className="truncate text-xs text-muted-foreground">{member.designation}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge variant="outline" className={cn("gap-1 whitespace-nowrap", confirmMeta.badgeClass)}>
                  <ConfirmIcon className="size-3" aria-hidden />
                  {CONFIRMATION_LABELS[member.confirmationStatus]}
                </Badge>
                {interview.status === "completed" &&
                  (member.hasFeedback ? (
                    <Badge
                      variant="outline"
                      className="whitespace-nowrap border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300"
                    >
                      <Star className="size-3" aria-hidden />
                      Feedback Given
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className="whitespace-nowrap border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300"
                    >
                      <Clock className="size-3" aria-hidden />
                      Feedback Due
                    </Badge>
                  ))}
              </div>
            </li>
          );
        })}
      </ul>

      {interview.status === "completed" && missingFeedback.length > 0 && (
        <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
          <Clock className="size-3.5" aria-hidden />
          {missingFeedback.length} panel member{missingFeedback.length > 1 ? "s" : ""} yet to submit feedback
        </p>
      )}

      {/* Per-round actions */}
      <Separator className="my-4" />
      <RoundActions interview={interview} onAction={onAction} />
    </div>
  );
}

/* ── Main table ── */

interface InterviewTableProps {
  groups: CandidateGroup[];
}

export function InterviewTable({ groups }: InterviewTableProps) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const { toast } = useToast();

  if (groups.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card px-6 py-16 text-center">
        <CalendarDays className="size-10 text-muted-foreground/50" aria-hidden />
        <div>
          <p className="text-sm font-semibold text-foreground">No interviews match your filters</p>
          <p className="mt-1 text-sm text-muted-foreground">Try changing or resetting the filters above.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        {/* Desktop table */}
        <div className="hidden xl:block">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  {[
                    "Candidate",
                    "Position",
                    "Rounds",
                    "Next Interview",
                    "Panel",
                    "Status",
                  ].map((header) => (
                    <th
                      key={header}
                      scope="col"
                      className="whitespace-nowrap px-3 py-3 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                    >
                      {header}
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-3 text-right text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => {
                  const next = group.next || group.rounds[group.rounds.length - 1];
                  const isExpanded = expandedKey === group.key;
                  return (
                    <Fragment key={group.key}>
                      <tr className={cn("border-b border-border", isExpanded && "bg-muted/40")}>
                        {/* Candidate */}
                        <td className="px-3 py-3.5 align-middle">
                          <div className="flex items-center gap-3">
                            <span
                              className={cn(
                                "flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                                avatarClassFor(group.candidateName)
                              )}
                              aria-hidden
                            >
                              {initialsOf(group.candidateName)}
                            </span>
                            <div className="min-w-0">
                              <p className="max-w-[170px] truncate text-sm font-semibold whitespace-nowrap text-foreground" title={group.candidateName}>
                                {group.candidateName}
                              </p>
                              <p className="max-w-[170px] truncate text-xs whitespace-nowrap text-muted-foreground" title={group.candidateEmail}>
                                {group.candidateEmail}
                              </p>
                            </div>
                          </div>
                        </td>
                        {/* Position — wraps at word boundaries so every word stays complete */}
                        <td className="px-3 py-3.5 align-middle">
                          <p className="max-w-[150px] text-sm leading-snug 2xl:max-w-[210px]">
                            {group.jobTitle}
                          </p>
                        </td>
                        {/* Rounds */}
                        <td className="px-3 py-3.5 align-middle">
                          <RoundsPill group={group} />
                        </td>
                        {/* Next interview: date, time, type & mode stacked */}
                        <td className="px-3 py-3.5 align-middle">
                          {next ? (
                            <div className="flex flex-col gap-0.5">
                              <span className="text-sm font-medium whitespace-nowrap">{fmtDate(next)}</span>
                              <span className="text-xs whitespace-nowrap text-muted-foreground">
                                {fmtTimeRange(next)}
                                <span className="ml-1.5 rounded-md bg-muted px-1.5 py-0.5 font-medium">
                                  {whenLabel(next)}
                                </span>
                              </span>
                              <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
                                {(() => {
                                  const Icon = MODE_ICON[next.mode];
                                  return <Icon className="size-3" aria-hidden />;
                                })()}
                                {TYPE_LABELS[next.type]} · {MODE_LABELS[next.mode]}
                              </span>
                            </div>
                          ) : (
                            <span className="text-sm text-muted-foreground">—</span>
                          )}
                        </td>
                        {/* Panel */}
                        <td className="px-3 py-3.5 align-middle">{next && <PanelCell interview={next} />}</td>
                        {/* Status */}
                        <td className="px-3 py-3.5 align-middle">
                          {next && (
                            <Badge
                              variant="outline"
                              className={cn("gap-1.5 whitespace-nowrap font-semibold", STATUS_META[next.status].badgeClass)}
                            >
                              {(() => {
                                const Icon = STATUS_META[next.status].icon;
                                return <Icon className="size-3.5" aria-hidden />;
                              })()}
                              {next.status.charAt(0).toUpperCase() + next.status.slice(1)}
                            </Badge>
                          )}
                        </td>
                        {/* Actions */}
                        <td className="px-3 py-3.5 text-right align-middle">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setExpandedKey(isExpanded ? null : group.key)}
                              aria-expanded={isExpanded}
                              aria-label={isExpanded ? `Hide rounds for ${group.candidateName}` : `View all rounds for ${group.candidateName}`}
                              className="whitespace-nowrap"
                            >
                              {isExpanded ? "Hide Rounds" : "View Rounds"}
                              <ChevronDown className={cn("size-4 transition-transform", isExpanded && "rotate-180")} aria-hidden />
                            </Button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="outline" size="icon" className="size-8" aria-label={`More actions for ${group.candidateName}`}>
                                  <MoreHorizontal className="size-4" aria-hidden />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-52">
                                <DropdownMenuLabel>Quick Actions</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                {next && (next.status === "scheduled" || next.status === "rescheduled") && (
                                  <>
                                    <DropdownMenuItem onClick={() => setDialog({ kind: "reschedule", interview: next })} className="whitespace-nowrap">
                                      <Clock className="size-4" aria-hidden />
                                      Reschedule Interview
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => setDialog({ kind: "reminder", interview: next })} className="whitespace-nowrap">
                                      Send Panel Reminder
                                    </DropdownMenuItem>
                                  </>
                                )}
                                {next && next.status === "completed" && (
                                  <>
                                    <DropdownMenuItem onClick={() => setDialog({ kind: "feedback", interview: next })} className="whitespace-nowrap">
                                      <Star className="size-4" aria-hidden />
                                      View Feedback
                                    </DropdownMenuItem>
                                    {!next.hrDecision && (
                                      <DropdownMenuItem onClick={() => setDialog({ kind: "decision", interview: next })} className="whitespace-nowrap">
                                        Record HR Decision
                                      </DropdownMenuItem>
                                    )}
                                  </>
                                )}
                                {group.pendingDecisions > 0 && next?.hrDecision && (
                                  <DropdownMenuItem onClick={() => setDialog({ kind: "decision", interview: group.rounds.find((r) => r.status === "completed" && !r.hrDecision) || next })} className="whitespace-nowrap">
                                    Record HR Decision
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onClick={() => setDialog({ kind: "cancel", interview: next })}
                                  className="whitespace-nowrap text-rose-600 focus:text-rose-700"
                                >
                                  <XCircle className="size-4" aria-hidden />
                                  Cancel Interview
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </td>
                      </tr>
                      {/* Expanded round details — directly under this candidate's row */}
                      {isExpanded && (
                        <tr className="border-b border-border">
                          <td colSpan={7} className="p-0">
                            <div className="border-y-2 border-primary/20 bg-muted/40 px-4 py-4 md:px-6">
                              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <p className="text-sm font-semibold">
                                  All Rounds — {group.candidateName}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {group.doneCount} of {group.totalRounds} rounds completed
                                </p>
                              </div>
                              <div className="flex flex-col gap-3">
                                {group.rounds.map((iv) => (
                                  <RoundDetail key={iv.id} interview={iv} onAction={setDialog} />
                                ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Mobile / tablet cards */}
        <div className="divide-y divide-border xl:hidden">
          {groups.map((group) => {
            const next = group.next || group.rounds[group.rounds.length - 1];
            const isExpanded = expandedKey === group.key;
            return (
              <div key={group.key} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={cn(
                        "flex size-10 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                        avatarClassFor(group.candidateName)
                      )}
                      aria-hidden
                    >
                      {initialsOf(group.candidateName)}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{group.candidateName}</p>
                      <p className="truncate text-xs text-muted-foreground">{group.jobTitle}</p>
                    </div>
                  </div>
                  {next && (
                    <Badge
                      variant="outline"
                      className={cn("shrink-0 whitespace-nowrap font-semibold", STATUS_META[next.status].badgeClass)}
                    >
                      {next.status.charAt(0).toUpperCase() + next.status.slice(1)}
                    </Badge>
                  )}
                </div>

                <div className="mt-3">
                  <RoundsPill group={group} />
                </div>

                {next && (
                  <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                      <dt className="text-xs text-muted-foreground">Next Interview</dt>
                      <dd className="whitespace-nowrap font-medium">{fmtDate(next)}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                      <dt className="text-xs text-muted-foreground">Time</dt>
                      <dd className="whitespace-nowrap font-medium">{fmtTimeRange(next)}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                      <dt className="text-xs text-muted-foreground">Round</dt>
                      <dd className="whitespace-nowrap font-medium">
                        Round {next.round} · {TYPE_LABELS[next.type]}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                      <dt className="text-xs text-muted-foreground">Mode</dt>
                      <dd className="whitespace-nowrap font-medium">{MODE_LABELS[next.mode]}</dd>
                    </div>
                  </dl>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 whitespace-nowrap sm:flex-none"
                    onClick={() => setExpandedKey(isExpanded ? null : group.key)}
                    aria-expanded={isExpanded}
                  >
                    {isExpanded ? "Hide All Rounds" : "View All Rounds"}
                    <ChevronDown className={cn("size-4", isExpanded && "rotate-180")} aria-hidden />
                  </Button>
                  {next && (next.status === "scheduled" || next.status === "rescheduled") && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="whitespace-nowrap"
                      onClick={() => setDialog({ kind: "reschedule", interview: next })}
                    >
                      <Clock className="size-4" aria-hidden />
                      Reschedule
                    </Button>
                  )}
                  {next && next.status === "completed" && (
                    <Button variant="outline" size="sm" className="whitespace-nowrap" onClick={() => setDialog({ kind: "feedback", interview: next })}>
                      <Star className="size-4" aria-hidden />
                      Feedback
                    </Button>
                  )}
                </div>

                {isExpanded && (
                  <div className="mt-3 flex flex-col gap-3">
                    {group.rounds.map((iv) => (
                      <RoundDetail key={iv.id} interview={iv} onAction={setDialog} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Mock action dialogs */}
      {dialog?.kind === "reschedule" && <RescheduleDialog interview={dialog.interview} onClose={() => setDialog(null)} />}
      {dialog?.kind === "decision" && <DecisionDialog interview={dialog.interview} onClose={() => setDialog(null)} />}
      {dialog?.kind === "feedback" && <FeedbackViewDialog interview={dialog.interview} onClose={() => setDialog(null)} />}
      {dialog?.kind === "reminder" && (
        <MockConfirmDialog
          title="Send Panel Reminder"
          description={`Reminder email will be sent to all panel members of ${dialog.interview.candidateName} — Round ${dialog.interview.round}.`}
          confirmLabel="Send Reminder"
          onConfirm={() =>
            toast({ title: "Reminder sent", description: `All panel members have been notified about ${dialog.interview.candidateName}'s interview.` })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "cancel" && (
        <MockConfirmDialog
          title="Cancel Interview"
          description={`This will cancel ${dialog.interview.candidateName}'s Round ${dialog.interview.round} interview and notify everyone by email.`}
          confirmLabel="Cancel Interview"
          destructive
          onConfirm={() =>
            toast({ title: "Interview cancelled", description: `${dialog.interview.candidateName} — Round ${dialog.interview.round} has been cancelled.` })
          }
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

/* ── Simple confirm dialog used by reminder / cancel ── */

function MockConfirmDialog({
  title,
  description,
  confirmLabel,
  destructive,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
