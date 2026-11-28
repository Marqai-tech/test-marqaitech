import { addDays, format, isAfter, isBefore, isSameDay, startOfToday } from "date-fns";

/* ------------------------------------------------------------------ */
/* Types — mirrors the real 3boxes-hrms data model                     */
/* (src/app/(dashboard)/interviews/page.tsx)                           */
/* ------------------------------------------------------------------ */

export type InterviewStatus = "scheduled" | "completed" | "cancelled" | "rescheduled";

export type InterviewType =
  | "technical"
  | "hr"
  | "managerial"
  | "cultural"
  | "final"
  | "panel"
  | "portfolio";

export type InterviewMode = "online" | "onsite" | "phone";

export type ConfirmationStatus = "pending" | "accepted" | "declined" | "requested_reschedule";

export type HRDecision =
  | "next_round"
  | "schedule_another"
  | "shortlist"
  | "hold"
  | "reject"
  | "offer";

export interface PanelMember {
  id: string;
  name: string;
  designation: string;
  confirmationStatus: ConfirmationStatus;
  hasFeedback: boolean;
  feedbackRating?: number | null;
  feedbackRecommendation?: string | null;
}

export interface Interview {
  id: string;
  jobApplicationId: string;
  candidateName: string;
  candidateEmail: string;
  jobTitle: string;
  type: InterviewType;
  round: number;
  planTotal: number;
  date: string; // ISO yyyy-MM-dd
  time: string; // "HH:mm"
  duration: number; // minutes
  mode: InterviewMode;
  location: string | null;
  meetingUrl: string | null;
  status: InterviewStatus;
  panelMembers: PanelMember[];
  hrDecision?: HRDecision | null;
}

export const CURRENT_USER = "Priya Sharma";

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

export const TYPE_LABELS: Record<InterviewType, string> = {
  technical: "Technical",
  hr: "HR",
  managerial: "Managerial",
  cultural: "Cultural Fit",
  final: "Final",
  panel: "Panel",
  portfolio: "Portfolio Review",
};

export const MODE_LABELS: Record<InterviewMode, string> = {
  online: "Video Call",
  onsite: "On-site",
  phone: "Phone Call",
};

export const STATUS_LABELS: Record<InterviewStatus, string> = {
  scheduled: "Scheduled",
  completed: "Completed",
  cancelled: "Cancelled",
  rescheduled: "Rescheduled",
};

export const CONFIRMATION_LABELS: Record<ConfirmationStatus, string> = {
  pending: "Pending",
  accepted: "Accepted",
  declined: "Declined",
  requested_reschedule: "Reschedule Requested",
};

export const DECISION_LABELS: Record<HRDecision, string> = {
  next_round: "Next Round",
  schedule_another: "Schedule Another",
  shortlist: "Shortlist",
  hold: "Hold",
  reject: "Reject",
  offer: "Offer",
};

/* ------------------------------------------------------------------ */
/* Date helpers                                                        */
/* ------------------------------------------------------------------ */

function slot(dayOffset: number, hour: number, minute: number): { date: string; time: string } {
  const d = addDays(startOfToday(), dayOffset);
  return { date: format(d, "yyyy-MM-dd"), time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
}

/** Date + "HH:mm" merged into one Date object. */
export function ivDateTime(iv: Pick<Interview, "date" | "time">): Date {
  const d = new Date(`${iv.date}T${iv.time || "00:00"}:00`);
  return isNaN(d.getTime()) ? new Date(iv.date) : d;
}

export function fmtDate(iv: Pick<Interview, "date">): string {
  const d = new Date(iv.date);
  if (isNaN(d.getTime())) return "To Be Decided";
  return format(d, "EEE, dd MMM yyyy");
}

export function fmtTimeRange(iv: Pick<Interview, "time" | "duration">): string {
  if (!iv.time) return "Time To Be Decided";
  const [h, m] = iv.time.split(":").map(Number);
  const start = new Date();
  start.setHours(h, m || 0, 0, 0);
  const end = new Date(start.getTime() + iv.duration * 60000);
  return `${format(start, "hh:mm a")} – ${format(end, "hh:mm a")}`;
}

/** Human "when" label: Today / Tomorrow / In 3 days / 2 days ago. */
export function whenLabel(iv: Pick<Interview, "date">): string {
  const d = new Date(iv.date);
  if (isNaN(d.getTime())) return "";
  const today = startOfToday();
  if (isSameDay(d, today)) return "Today";
  if (isSameDay(d, addDays(today, 1))) return "Tomorrow";
  if (isSameDay(d, addDays(today, -1))) return "Yesterday";
  if (isAfter(d, today)) {
    const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000);
    return `In ${diff} days`;
  }
  const diff = Math.round((today.getTime() - d.getTime()) / 86_400_000);
  return `${diff} days ago`;
}

export function isUpcoming(iv: Interview): boolean {
  const d = ivDateTime(iv);
  const now = new Date();
  return iv.status === "scheduled" && d.getTime() > now.getTime() - iv.duration * 60000;
}

/* ------------------------------------------------------------------ */
/* Derived helpers (same semantics as the real page)                   */
/* ------------------------------------------------------------------ */

export interface CandidateGroup {
  key: string;
  candidateName: string;
  candidateEmail: string;
  jobTitle: string;
  rounds: Interview[]; // sorted round asc
  totalRounds: number;
  doneCount: number;
  next: Interview | null; // earliest upcoming scheduled
  pendingDecisions: number;
  hasPendingPanel: boolean;
  hasMissingFeedback: boolean;
}

export function buildGroups(list: Interview[]): CandidateGroup[] {
  const map = new Map<string, CandidateGroup>();
  for (const iv of list) {
    const key = iv.jobApplicationId || iv.id;
    let g = map.get(key);
    if (!g) {
      g = {
        key,
        candidateName: iv.candidateName || "Unknown Candidate",
        candidateEmail: iv.candidateEmail || "",
        jobTitle: iv.jobTitle || "—",
        rounds: [],
        totalRounds: 1,
        doneCount: 0,
        next: null,
        pendingDecisions: 0,
        hasPendingPanel: false,
        hasMissingFeedback: false,
      };
      map.set(key, g);
    }
    g.rounds.push(iv);
  }
  for (const g of map.values()) {
    g.rounds.sort((a, b) => a.round - b.round || ivDateTime(a).getTime() - ivDateTime(b).getTime());
    g.totalRounds = Math.max(
      ...g.rounds.map((iv) => Math.max(iv.planTotal || 0, iv.round || 0)),
      1
    );
    g.doneCount = g.rounds.filter((iv) => iv.status === "completed").length;
    g.pendingDecisions = g.rounds.filter((iv) => iv.status === "completed" && !iv.hrDecision).length;
    g.hasPendingPanel = g.rounds.some(
      (iv) => iv.status === "scheduled" && iv.panelMembers.some((p) => p.confirmationStatus === "pending")
    );
    g.hasMissingFeedback = g.rounds.some(
      (iv) => iv.status === "completed" && iv.panelMembers.some((p) => !p.hasFeedback)
    );
    const upcoming = g.rounds
      .filter((iv) => iv.status === "scheduled")
      .sort((a, b) => ivDateTime(a).getTime() - ivDateTime(b).getTime());
    g.next = upcoming[0] || null;
  }
  return Array.from(map.values());
}

export type WhenFilter = "all" | "today" | "tomorrow" | "week" | "past";

export const WHEN_FILTERS: { value: WhenFilter; label: string }[] = [
  { value: "all", label: "All Dates" },
  { value: "today", label: "Today" },
  { value: "tomorrow", label: "Tomorrow" },
  { value: "week", label: "Next 7 Days" },
  { value: "past", label: "Past Interviews" },
];

export function matchesWhen(iv: Interview, when: WhenFilter): boolean {
  const d = new Date(iv.date);
  if (isNaN(d.getTime())) return when === "all";
  const today = startOfToday();
  switch (when) {
    case "today":
      return isSameDay(d, today);
    case "tomorrow":
      return isSameDay(d, addDays(today, 1));
    case "week":
      return (isSameDay(d, today) || isAfter(d, today)) && isBefore(d, addDays(today, 7));
    case "past":
      return isBefore(d, today) && !isSameDay(d, today);
    default:
      return true;
  }
}

/* ------------------------------------------------------------------ */
/* Mock data — TechCorp Global HRMS (3boxes demo tenant)               */
/* ------------------------------------------------------------------ */

const pm = (
  id: string,
  name: string,
  designation: string,
  confirmationStatus: ConfirmationStatus,
  hasFeedback = false,
  feedbackRating: number | null = null,
  feedbackRecommendation: string | null = null
): PanelMember => ({ id, name, designation, confirmationStatus, hasFeedback, feedbackRating, feedbackRecommendation });

export const ALL_INTERVIEWS: Interview[] = [
  /* ── Ananya Reddy — Senior Frontend Engineer — 3-round plan ── */
  {
    id: "INT-1001", jobApplicationId: "APP-201", candidateName: "Ananya Reddy",
    candidateEmail: "ananya.reddy@mail.com", jobTitle: "Senior Frontend Engineer",
    type: "technical", round: 1, planTotal: 3, ...slot(-4, 11, 0), duration: 60, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/ananya-r1",
    status: "completed",
    panelMembers: [
      pm("U1", "Rahul Verma", "Engineering Lead", "accepted", true, 4, "hire"),
      pm("U2", "Sneha Iyer", "Senior Engineer", "accepted", true, 4, "strong_hire"),
    ],
    hrDecision: "next_round",
  },
  {
    id: "INT-1002", jobApplicationId: "APP-201", candidateName: "Ananya Reddy",
    candidateEmail: "ananya.reddy@mail.com", jobTitle: "Senior Frontend Engineer",
    type: "technical", round: 2, planTotal: 3, ...slot(0, 10, 30), duration: 60, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/ananya-r2",
    status: "scheduled",
    panelMembers: [
      pm("U3", "Vikram Singh", "Principal Engineer", "accepted"),
      pm("U4", "Amit Patel", "Design Lead", "pending"),
    ],
    hrDecision: null,
  },
  /* ── Arjun Nair — Data Analyst ── */
  {
    id: "INT-1003", jobApplicationId: "APP-202", candidateName: "Arjun Nair",
    candidateEmail: "arjun.nair@mail.com", jobTitle: "Data Analyst",
    type: "technical", round: 1, planTotal: 3, ...slot(-2, 14, 0), duration: 45, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/arjun-r1",
    status: "completed",
    panelMembers: [pm("U5", "Kavitha Menon", "Analytics Head", "accepted", true, 3, "next_round")],
    hrDecision: null, // decision pending
  },
  {
    id: "INT-1004", jobApplicationId: "APP-202", candidateName: "Arjun Nair",
    candidateEmail: "arjun.nair@mail.com", jobTitle: "Data Analyst",
    type: "hr", round: 2, planTotal: 3, ...slot(1, 12, 0), duration: 30, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/arjun-hr",
    status: "scheduled",
    panelMembers: [pm("U9", CURRENT_USER, "HR Manager", "accepted")],
    hrDecision: null,
  },
  /* ── Meera Krishnan — Product Designer — awaiting panel confirmation ── */
  {
    id: "INT-1005", jobApplicationId: "APP-203", candidateName: "Meera Krishnan",
    candidateEmail: "meera.krishnan@mail.com", jobTitle: "Product Designer",
    type: "portfolio", round: 1, planTotal: 2, ...slot(0, 15, 0), duration: 45, mode: "onsite",
    location: "TechCorp Global HQ — 4th Floor, Design Studio", meetingUrl: null,
    status: "scheduled",
    panelMembers: [
      pm("U4", "Amit Patel", "Design Lead", "pending"),
      pm("U6", "Rahul Verma", "Engineering Lead", "accepted"),
    ],
    hrDecision: null,
  },
  /* ── Karthik Subramanian — Backend Engineer — feedback due on R1 ── */
  {
    id: "INT-1006", jobApplicationId: "APP-204", candidateName: "Karthik Subramanian",
    candidateEmail: "karthik.s@mail.com", jobTitle: "Backend Engineer",
    type: "technical", round: 1, planTotal: 3, ...slot(-1, 10, 0), duration: 60, mode: "phone",
    location: null, meetingUrl: null,
    status: "completed",
    panelMembers: [
      pm("U3", "Vikram Singh", "Principal Engineer", "accepted", false),
      pm("U5", "Kavitha Menon", "Analytics Head", "accepted", true, 4, "hire"),
    ],
    hrDecision: "next_round",
  },
  {
    id: "INT-1007", jobApplicationId: "APP-204", candidateName: "Karthik Subramanian",
    candidateEmail: "karthik.s@mail.com", jobTitle: "Backend Engineer",
    type: "technical", round: 2, planTotal: 3, ...slot(2, 9, 30), duration: 60, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/karthik-r2",
    status: "scheduled",
    panelMembers: [pm("U2", "Sneha Iyer", "Senior Engineer", "accepted")],
    hrDecision: null,
  },
  /* ── Sana Begum — Marketing Executive — rescheduled ── */
  {
    id: "INT-1008", jobApplicationId: "APP-205", candidateName: "Sana Begum",
    candidateEmail: "sana.begum@mail.com", jobTitle: "Marketing Executive",
    type: "hr", round: 1, planTotal: 2, ...slot(3, 11, 0), duration: 30, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/sana-hr",
    status: "rescheduled",
    panelMembers: [pm("U9", CURRENT_USER, "HR Manager", "pending")],
    hrDecision: null,
  },
  /* ── Ritika Agarwal — HR Executive — decision pending, MY feedback due ── */
  {
    id: "INT-1009", jobApplicationId: "APP-206", candidateName: "Ritika Agarwal",
    candidateEmail: "ritika.a@mail.com", jobTitle: "HR Executive",
    type: "hr", round: 1, planTotal: 2, ...slot(-1, 16, 30), duration: 30, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/ritika-hr",
    status: "completed",
    panelMembers: [pm("U9", CURRENT_USER, "HR Manager", "accepted", false)],
    hrDecision: null, // decision pending
  },
  /* ── Deepesh Gupta — Business Analyst — my feedback already given ── */
  {
    id: "INT-1013", jobApplicationId: "APP-209", candidateName: "Deepesh Gupta",
    candidateEmail: "deepesh.g@mail.com", jobTitle: "Business Analyst",
    type: "hr", round: 1, planTotal: 2, ...slot(-5, 15, 0), duration: 30, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/deepesh-hr",
    status: "completed",
    panelMembers: [pm("U9", CURRENT_USER, "HR Manager", "accepted", true, 5, "strong_hire")],
    hrDecision: "offer",
  },
  /* ── Manoj Tiwari — Sales Development Representative ── */
  {
    id: "INT-1010", jobApplicationId: "APP-207", candidateName: "Manoj Tiwari",
    candidateEmail: "manoj.t@mail.com", jobTitle: "Sales Development Representative",
    type: "managerial", round: 1, planTotal: 2, ...slot(-3, 15, 30), duration: 45, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/manoj-r1",
    status: "completed",
    panelMembers: [pm("U7", "Farhan Sheikh", "Sales Director", "accepted", true, 5, "strong_hire")],
    hrDecision: "schedule_another",
  },
  {
    id: "INT-1011", jobApplicationId: "APP-207", candidateName: "Manoj Tiwari",
    candidateEmail: "manoj.t@mail.com", jobTitle: "Sales Development Representative",
    type: "final", round: 2, planTotal: 2, ...slot(4, 13, 0), duration: 45, mode: "online",
    location: null, meetingUrl: "https://meet.example.com/manoj-final",
    status: "scheduled",
    panelMembers: [pm("U8", "Deepika Rao", "VP Sales", "accepted")],
    hrDecision: null,
  },
  /* ── Deepika Rao (candidate) — Scrum Master — cancelled ── */
  {
    id: "INT-1012", jobApplicationId: "APP-208", candidateName: "Lakshmi Narayan",
    candidateEmail: "lakshmi.n@mail.com", jobTitle: "Scrum Master",
    type: "managerial", round: 1, planTotal: 2, ...slot(-2, 11, 0), duration: 45, mode: "online",
    location: null, meetingUrl: null,
    status: "cancelled",
    panelMembers: [pm("U6", "Rahul Verma", "Engineering Lead", "accepted")],
    hrDecision: null,
  },
];

/** My Interviews — panel assignments for the logged-in user (Priya Sharma). */
export const MY_INTERVIEWS: Interview[] = ALL_INTERVIEWS.filter((iv) =>
  iv.panelMembers.some((p) => p.name === CURRENT_USER)
);
