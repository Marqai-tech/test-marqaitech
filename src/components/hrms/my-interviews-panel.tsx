"use client";

import { Fragment, useState } from "react";
import {
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Hourglass,
  MapPin,
  Phone,
  RefreshCcw,
  Star,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  CONFIRMATION_META,
  avatarClassFor,
  initialsOf,
} from "@/components/hrms/status-config";
import {
  CONFIRMATION_LABELS,
  CURRENT_USER,
  MODE_LABELS,
  TYPE_LABELS,
  fmtDate,
  fmtTimeRange,
  isUpcoming,
  ivDateTime,
  whenLabel,
  type Interview,
  type InterviewMode,
} from "@/lib/interviews";
import { cn } from "@/lib/utils";

const MODE_ICON: Record<InterviewMode, LucideIcon> = {
  online: Video,
  onsite: MapPin,
  phone: Phone,
};

/* ── "Next up" hero — the one interview that needs attention now ── */

function NextUpHero({ interview }: { interview: Interview }) {
  const start = ivDateTime(interview);
  const minsUntil = Math.round((start.getTime() - Date.now()) / 60000);
  const countdown =
    minsUntil <= 0
      ? "Starting now"
      : minsUntil < 60
        ? `Starts in ${minsUntil} minutes`
        : minsUntil < 24 * 60
          ? `Starts in ${Math.floor(minsUntil / 60)} hours ${minsUntil % 60} minutes`
          : whenLabel(interview);

  return (
    <Card className="overflow-hidden border-primary/30 bg-gradient-to-r from-primary/10 via-card to-card">
      <CardContent className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-4">
          <span
            className={cn(
              "flex size-12 shrink-0 items-center justify-center rounded-full text-sm font-bold",
              avatarClassFor(interview.candidateName)
            )}
            aria-hidden
          >
            {initialsOf(interview.candidateName)}
          </span>
          <div>
            <p className="text-xs font-semibold tracking-wide text-primary uppercase">Next Up — My Interview</p>
            <p className="mt-0.5 text-base font-bold whitespace-nowrap">{interview.candidateName}</p>
            <p className="text-sm whitespace-nowrap text-muted-foreground">
              {interview.jobTitle} · Round {interview.round} ({TYPE_LABELS[interview.type]})
            </p>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span className="whitespace-nowrap">{fmtDate(interview)}</span>
              <span className="whitespace-nowrap">{fmtTimeRange(interview)}</span>
              <Badge variant="outline" className="w-fit whitespace-nowrap border-primary/30 bg-primary/10 text-primary">
                <Clock className="size-3" aria-hidden />
                {countdown}
              </Badge>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {interview.meetingUrl && (
            <Button asChild className="whitespace-nowrap">
              <a href={interview.meetingUrl} target="_blank" rel="noreferrer">
                <Video className="size-4" aria-hidden />
                Join Call
              </a>
            </Button>
          )}
          <Button variant="outline" className="whitespace-nowrap">
            <CalendarDays className="size-4" aria-hidden />
            View Candidate Profile
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ── Star rating — mock feedback ── */

function StarRating({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-1" role="radiogroup" aria-label="Candidate rating">
      {[1, 2, 3, 4, 5].map((star) => (
        <button
          key={star}
          type="button"
          role="radio"
          aria-checked={value === star}
          aria-label={`${star} star${star > 1 ? "s" : ""}`}
          onClick={() => onChange(star)}
          className="rounded p-0.5 transition hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Star
            className={cn("size-6", star <= value ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40")}
            aria-hidden
          />
        </button>
      ))}
    </div>
  );
}

/* ── Feedback badge cell ── */

function FeedbackCell({ interview, given }: { interview: Interview; given: { rating: number } | null }) {
  if (interview.status === "completed") {
    return given ? (
      <Badge
        variant="outline"
        className="whitespace-nowrap border-emerald-200 bg-emerald-50 font-semibold text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300"
      >
        <Star className="size-3" aria-hidden />
        Given ({given.rating}★)
      </Badge>
    ) : (
      <Badge
        variant="outline"
        className="whitespace-nowrap border-amber-200 bg-amber-50 font-semibold text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300"
      >
        <Clock className="size-3" aria-hidden />
        Due
      </Badge>
    );
  }
  if (interview.status === "scheduled" || interview.status === "rescheduled" || interview.status === "in_progress") {
    return (
      <Badge variant="outline" className="whitespace-nowrap border-border bg-muted font-medium text-muted-foreground">
        <Clock className="size-3" aria-hidden />
        Locked — call not ended
      </Badge>
    );
  }
  return <span className="text-sm text-muted-foreground">—</span>;
}

/* ── Main panel ── */

export function MyInterviewsPanel({ interviews }: { interviews: Interview[] }) {
  const { toast } = useToast();
  const [feedbackTarget, setFeedbackTarget] = useState<Interview | null>(null);
  const [rating, setRating] = useState(0);
  const [recommendation, setRecommendation] = useState("");
  const [comments, setComments] = useState("");
  /** Interview ids whose feedback was submitted in this session — keeps the UI in sync after submit. */
  const [given, setGiven] = useState<Record<string, { rating: number }>>({});

  const myMember = (iv: Interview) =>
    iv.panelMembers.find((p) => p.name === CURRENT_USER) || iv.panelMembers[0];

  /** Effective feedback state — pre-existing mock data or submitted this session. */
  const feedbackFor = (iv: Interview): { rating: number } | null => {
    if (given[iv.id]) return given[iv.id];
    const me = myMember(iv);
    return me?.hasFeedback ? { rating: me.feedbackRating ?? 0 } : null;
  };

  const sorted = [...interviews].sort((a, b) => ivDateTime(a).getTime() - ivDateTime(b).getTime());

  const upcoming = interviews
    .filter((iv) => isUpcoming(iv) && myMember(iv)?.confirmationStatus === "accepted")
    .sort((a, b) => ivDateTime(a).getTime() - ivDateTime(b).getTime());
  const nextUp = upcoming[0] ?? null;

  const needsResponse = interviews.filter(
    (iv) => (iv.status === "scheduled" || iv.status === "rescheduled") && myMember(iv)?.confirmationStatus === "pending"
  ).length;
  const feedbackDue = interviews.filter(
    (iv) => iv.status === "completed" && !feedbackFor(iv)
  ).length;

  const openFeedback = (iv: Interview) => {
    setFeedbackTarget(iv);
    setRating(0);
    setRecommendation("");
    setComments("");
  };

  /** USER RULE: the feedback button is always visible but DISABLED + BLURRED
   * until the interview call ends (status flips to 'completed'); it then
   * enables automatically. Declined/replaced members never get it. */
  const canShowFeedbackButton = (iv: Interview) =>
    !["declined", "replaced"].includes(myMember(iv)?.confirmationStatus ?? "") &&
    ["scheduled", "rescheduled", "in_progress", "completed"].includes(iv.status);
  const feedbackUnlocked = (iv: Interview) => iv.status === "completed";

  const submitFeedback = () => {
    if (!rating) {
      toast({ title: "Rating required", description: "Please select a star rating before submitting.", variant: "destructive" });
      return;
    }
    if (!recommendation) {
      toast({ title: "Recommendation required", description: "Please select a recommendation before submitting.", variant: "destructive" });
      return;
    }
    if (feedbackTarget) {
      setGiven((prev) => ({ ...prev, [feedbackTarget.id]: { rating } }));
    }
    setFeedbackTarget(null);
    toast({
      title: "Feedback submitted",
      description: `Your feedback for ${feedbackTarget?.candidateName} has been recorded.`,
    });
  };

  const respond = (iv: Interview, action: "accepted" | "declined" | "requested_reschedule") => {
    toast({
      title:
        action === "accepted"
          ? "Interview accepted"
          : action === "declined"
            ? "Interview declined"
            : "Reschedule requested",
      description:
        action === "accepted"
          ? `You will be reminded before ${iv.candidateName}'s interview.`
          : "The HR team has been notified.",
    });
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Quick summary */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-4">
          <span className="flex size-9 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800">
            <CalendarDays className="size-4 text-slate-600" aria-hidden />
          </span>
          <div>
            <p className="text-xs text-muted-foreground">Total Assignments</p>
            <p className="text-xl font-bold tabular-nums">{interviews.length}</p>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/50">
          <span className="flex size-9 items-center justify-center rounded-lg bg-amber-100 dark:bg-amber-900">
            <Hourglass className="size-4 text-amber-600" aria-hidden />
          </span>
          <div>
            <p className="text-xs text-amber-800 dark:text-amber-300">Needs My Response</p>
            <p className="text-xl font-bold tabular-nums text-amber-900 dark:text-amber-200">{needsResponse}</p>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-purple-200 bg-purple-50 p-4 dark:border-purple-900 dark:bg-purple-950/50">
          <span className="flex size-9 items-center justify-center rounded-lg bg-purple-100 dark:bg-purple-900">
            <Star className="size-4 text-purple-600" aria-hidden />
          </span>
          <div>
            <p className="text-xs text-purple-800 dark:text-purple-300">Feedback Due</p>
            <p className="text-xl font-bold tabular-nums text-purple-900 dark:text-purple-200">{feedbackDue}</p>
          </div>
        </div>
      </div>

      {/* Next up hero */}
      {nextUp ? (
        <NextUpHero interview={nextUp} />
      ) : (
        <Card>
          <CardContent className="flex items-center gap-3 p-5 text-sm text-muted-foreground">
            <CheckCircle2 className="size-5 text-emerald-500" aria-hidden />
            No upcoming interviews assigned to you right now.
          </CardContent>
        </Card>
      )}

      {/* Assignments table */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-3">
          <h3 className="text-sm font-semibold">My Interview Assignments</h3>
          <p className="text-xs text-muted-foreground">{interviews.length} interviews</p>
        </div>

        {/* Desktop table */}
        <div className="hidden xl:block">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  {["Candidate", "Round", "Date & Time", "Mode", "My Response", "Feedback"].map((header) => (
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
                {sorted.map((iv) => {
                  const me = myMember(iv);
                  const confirmMeta = CONFIRMATION_META[me?.confirmationStatus ?? "pending"];
                  const ConfirmIcon = confirmMeta.icon;
                  const ModeIcon = MODE_ICON[iv.mode];
                  const canJoin =
                    iv.status === "scheduled" &&
                    !!iv.meetingUrl &&
                    me?.confirmationStatus === "accepted" &&
                    whenLabel(iv) === "Today";

                  return (
                    <tr key={iv.id} className="border-b border-border last:border-b-0">
                      {/* Candidate */}
                      <td className="px-3 py-3.5 align-middle">
                        <div className="flex items-center gap-3">
                          <span
                            className={cn(
                              "flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                              avatarClassFor(iv.candidateName)
                            )}
                            aria-hidden
                          >
                            {initialsOf(iv.candidateName)}
                          </span>
                          <div className="min-w-0">
                            <p className="max-w-[170px] truncate text-sm font-semibold whitespace-nowrap" title={iv.candidateName}>
                              {iv.candidateName}
                            </p>
                            <p className="max-w-[170px] truncate text-xs whitespace-nowrap text-muted-foreground" title={iv.jobTitle}>
                              {iv.jobTitle}
                            </p>
                          </div>
                        </div>
                      </td>
                      {/* Round */}
                      <td className="px-3 py-3.5 align-middle">
                        <span className="whitespace-nowrap text-sm font-medium">
                          Round {iv.round}
                          <span className="ml-1.5 text-xs text-muted-foreground">{TYPE_LABELS[iv.type]}</span>
                        </span>
                      </td>
                      {/* Date & time */}
                      <td className="px-3 py-3.5 align-middle">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium whitespace-nowrap">{fmtDate(iv)}</span>
                          <span className="text-xs whitespace-nowrap text-muted-foreground">
                            {fmtTimeRange(iv)}
                            <span className="ml-1.5 rounded-md bg-muted px-1.5 py-0.5 font-medium">{whenLabel(iv)}</span>
                          </span>
                        </div>
                      </td>
                      {/* Mode */}
                      <td className="px-3 py-3.5 align-middle">
                        <span className="flex items-center gap-1.5 whitespace-nowrap text-sm font-medium">
                          <ModeIcon className="size-3.5 text-muted-foreground" aria-hidden />
                          {MODE_LABELS[iv.mode]}
                        </span>
                      </td>
                      {/* My response */}
                      <td className="px-3 py-3.5 align-middle">
                        <Badge variant="outline" className={cn("gap-1 whitespace-nowrap font-semibold", confirmMeta.badgeClass)}>
                          <ConfirmIcon className="size-3" aria-hidden />
                          {CONFIRMATION_LABELS[me?.confirmationStatus ?? "pending"]}
                        </Badge>
                      </td>
                      {/* Feedback */}
                      <td className="px-3 py-3.5 align-middle">
                        <FeedbackCell interview={iv} given={feedbackFor(iv)} />
                      </td>
                      {/* Actions */}
                      <td className="px-3 py-3.5 text-right align-middle">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {me?.confirmationStatus === "pending" && (iv.status === "scheduled" || iv.status === "rescheduled") && (
                            <>
                              <Button size="sm" onClick={() => respond(iv, "accepted")} className="whitespace-nowrap">
                                <Check className="size-4" aria-hidden />
                                Accept
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => respond(iv, "declined")} className="whitespace-nowrap">
                                <X className="size-4" aria-hidden />
                                Decline
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => respond(iv, "requested_reschedule")} className="whitespace-nowrap">
                                <RefreshCcw className="size-4" aria-hidden />
                                Reschedule
                              </Button>
                            </>
                          )}
                          {canJoin && (
                            <Button asChild size="sm" className="whitespace-nowrap">
                              <a href={iv.meetingUrl!} target="_blank" rel="noreferrer">
                                <Video className="size-4" aria-hidden />
                                Join Call
                              </a>
                            </Button>
                          )}
                          {canShowFeedbackButton(iv) && !feedbackFor(iv) && (
                            <Button
                              size="sm"
                              disabled={!feedbackUnlocked(iv)}
                              onClick={() => openFeedback(iv)}
                              title={feedbackUnlocked(iv) ? "Submit your interview feedback" : "Locked — feedback unlocks when the interview call ends"}
                              className={cn("whitespace-nowrap", !feedbackUnlocked(iv) && "cursor-not-allowed opacity-45 blur-[0.7px]")}
                            >
                              <Star className="size-4" aria-hidden />
                              Submit Feedback
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Mobile / tablet cards */}
        <div className="divide-y divide-border xl:hidden">
          {sorted.map((iv) => {
            const me = myMember(iv);
            const confirmMeta = CONFIRMATION_META[me?.confirmationStatus ?? "pending"];
            const ConfirmIcon = confirmMeta.icon;
            const ModeIcon = MODE_ICON[iv.mode];
            const canJoin =
              iv.status === "scheduled" &&
              !!iv.meetingUrl &&
              me?.confirmationStatus === "accepted" &&
              whenLabel(iv) === "Today";

            return (
              <div key={iv.id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={cn(
                        "flex size-10 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                        avatarClassFor(iv.candidateName)
                      )}
                      aria-hidden
                    >
                      {initialsOf(iv.candidateName)}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{iv.candidateName}</p>
                      <p className="truncate text-xs text-muted-foreground">{iv.jobTitle}</p>
                    </div>
                  </div>
                  <Badge variant="outline" className={cn("shrink-0 whitespace-nowrap font-semibold", confirmMeta.badgeClass)}>
                    <ConfirmIcon className="size-3" aria-hidden />
                    {CONFIRMATION_LABELS[me?.confirmationStatus ?? "pending"]}
                  </Badge>
                </div>

                <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                    <dt className="text-xs text-muted-foreground">Round</dt>
                    <dd className="whitespace-nowrap font-medium">
                      Round {iv.round} · {TYPE_LABELS[iv.type]}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                    <dt className="text-xs text-muted-foreground">Date</dt>
                    <dd className="whitespace-nowrap font-medium">{fmtDate(iv)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                    <dt className="text-xs text-muted-foreground">Time</dt>
                    <dd className="whitespace-nowrap font-medium">{fmtTimeRange(iv)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                    <dt className="text-xs text-muted-foreground">Mode</dt>
                    <dd className="flex items-center gap-1 whitespace-nowrap font-medium">
                      <ModeIcon className="size-3.5 text-muted-foreground" aria-hidden />
                      {MODE_LABELS[iv.mode]}
                    </dd>
                  </div>
                </dl>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {me?.confirmationStatus === "pending" && (iv.status === "scheduled" || iv.status === "rescheduled") && (
                    <>
                      <Button size="sm" onClick={() => respond(iv, "accepted")} className="whitespace-nowrap">
                        <Check className="size-4" aria-hidden />
                        Accept
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => respond(iv, "declined")} className="whitespace-nowrap">
                        <X className="size-4" aria-hidden />
                        Decline
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => respond(iv, "requested_reschedule")} className="whitespace-nowrap">
                        <RefreshCcw className="size-4" aria-hidden />
                        Reschedule
                      </Button>
                    </>
                  )}
                  {canJoin && (
                    <Button asChild size="sm" className="whitespace-nowrap">
                      <a href={iv.meetingUrl!} target="_blank" rel="noreferrer">
                        <Video className="size-4" aria-hidden />
                        Join Call
                      </a>
                    </Button>
                  )}
                  {canShowFeedbackButton(iv) && !feedbackFor(iv) && (
                    <Button
                      size="sm"
                      disabled={!feedbackUnlocked(iv)}
                      onClick={() => openFeedback(iv)}
                      title={feedbackUnlocked(iv) ? "Submit your interview feedback" : "Locked — feedback unlocks when the interview call ends"}
                      className={cn("whitespace-nowrap", !feedbackUnlocked(iv) && "cursor-not-allowed opacity-45 blur-[0.7px]")}
                    >
                      <Star className="size-4" aria-hidden />
                      Submit Feedback
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Feedback dialog (mock) */}
      <Dialog open={!!feedbackTarget} onOpenChange={(open) => !open && setFeedbackTarget(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Submit Interview Feedback</DialogTitle>
            <DialogDescription className="whitespace-nowrap">
              {feedbackTarget
                ? `${feedbackTarget.candidateName} — ${feedbackTarget.jobTitle}, Round ${feedbackTarget.round}`
                : ""}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-5">
            <div>
              <Label className="mb-1.5 block">Overall Rating</Label>
              <StarRating value={rating} onChange={setRating} />
            </div>
            <div>
              <Label htmlFor="recommendation">Recommendation</Label>
              <Select value={recommendation} onValueChange={setRecommendation}>
                <SelectTrigger id="recommendation" className="mt-1.5 w-full">
                  <SelectValue placeholder="Select a recommendation" />
                </SelectTrigger>
                <SelectContent>
                  {["Strong Hire", "Hire", "Hold", "Next Round", "Reject"].map((opt) => (
                    <SelectItem key={opt} value={opt} className="whitespace-nowrap">
                      {opt}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="comments">Comments</Label>
              <Textarea
                id="comments"
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                placeholder="Share your observations about the candidate..."
                className="mt-1.5 min-h-24 resize-y"
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setFeedbackTarget(null)}>
              Cancel
            </Button>
            <Button onClick={submitFeedback}>Submit Feedback</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
