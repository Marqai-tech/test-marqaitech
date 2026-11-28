import { addDays, addMinutes, format, isAfter, isBefore, isSameDay, isSameMonth, startOfToday } from "date-fns";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type InterviewStatus =
  | "Scheduled"
  | "Pending"
  | "Rescheduled"
  | "Completed"
  | "Cancelled";

export type InterviewMode = "Video Call" | "On-site" | "Phone Call";

export type DateFilterValue =
  | "all"
  | "today"
  | "tomorrow"
  | "week"
  | "month"
  | "past";

export interface Interview {
  id: string;
  candidate: { name: string; email: string };
  position: string;
  department: string;
  round: string;
  interviewer: string;
  date: Date;
  durationMinutes: number;
  mode: InterviewMode;
  status: InterviewStatus;
  location: string;
  notes?: string;
}

export const CURRENT_USER = "Priya Sharma";

export const STATUS_ORDER: InterviewStatus[] = [
  "Scheduled",
  "Pending",
  "Rescheduled",
  "Completed",
  "Cancelled",
];

export const DATE_FILTERS: { value: DateFilterValue; label: string }[] = [
  { value: "all", label: "All Dates" },
  { value: "today", label: "Today" },
  { value: "tomorrow", label: "Tomorrow" },
  { value: "week", label: "Next 7 Days" },
  { value: "month", label: "This Month" },
  { value: "past", label: "Past Interviews" },
];

/* ------------------------------------------------------------------ */
/* Date helpers                                                        */
/* ------------------------------------------------------------------ */

function at(dayOffset: number, hour: number, minute: number): Date {
  const d = addDays(startOfToday(), dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d;
}

export function formatInterviewDate(date: Date): string {
  return format(date, "EEE, dd MMM yyyy");
}

export function formatInterviewTime(date: Date, durationMinutes: number): string {
  return `${format(date, "hh:mm a")} – ${format(addMinutes(date, durationMinutes), "hh:mm a")}`;
}

/** Short human label such as "Today", "Tomorrow", "In 3 days", "2 days ago". */
export function relativeDayLabel(date: Date): string {
  const today = startOfToday();
  if (isSameDay(date, today)) return "Today";
  if (isSameDay(date, addDays(today, 1))) return "Tomorrow";
  if (isSameDay(date, addDays(today, -1))) return "Yesterday";
  if (isAfter(date, today)) {
    const diff = Math.round((date.getTime() - today.getTime()) / 86_400_000);
    return `In ${diff} days`;
  }
  const diff = Math.round((today.getTime() - date.getTime()) / 86_400_000);
  return `${diff} days ago`;
}

export function matchesDateFilter(interview: Interview, filter: DateFilterValue): boolean {
  const today = startOfToday();
  const d = interview.date;
  switch (filter) {
    case "all":
      return true;
    case "today":
      return isSameDay(d, today);
    case "tomorrow":
      return isSameDay(d, addDays(today, 1));
    case "week":
      return (
        (isSameDay(d, today) || isAfter(d, today)) &&
        isBefore(d, addDays(today, 7))
      );
    case "month":
      return isSameMonth(d, today);
    case "past":
      return isBefore(d, today) && !isSameDay(d, today);
    default:
      return true;
  }
}

/** Upcoming interviews first (ascending), then past interviews (most recent first). */
export function sortForDisplay(list: Interview[]): Interview[] {
  const today = startOfToday();
  const upcoming = list
    .filter((i) => isSameDay(i.date, today) || isAfter(i.date, today))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const past = list
    .filter((i) => isBefore(i.date, today) && !isSameDay(i.date, today))
    .sort((a, b) => b.date.getTime() - a.date.getTime());
  return [...upcoming, ...past];
}

/* ------------------------------------------------------------------ */
/* Mock data — TechCorp Global HRMS demo                               */
/* ------------------------------------------------------------------ */

export const ALL_INTERVIEWS: Interview[] = [
  {
    id: "INT-1041",
    candidate: { name: "Ananya Reddy", email: "ananya.reddy@mail.com" },
    position: "Senior Frontend Engineer",
    department: "Engineering",
    round: "Technical Round 2",
    interviewer: "Rahul Verma",
    date: at(0, 10, 30),
    durationMinutes: 60,
    mode: "Video Call",
    status: "Scheduled",
    location: "Zoom Meeting – Link shared with candidate",
    notes: "Focus on React performance and system design basics.",
  },
  {
    id: "INT-1042",
    candidate: { name: "Arjun Nair", email: "arjun.nair@mail.com" },
    position: "Data Analyst",
    department: "Analytics",
    round: "HR Round",
    interviewer: CURRENT_USER,
    date: at(0, 12, 0),
    durationMinutes: 30,
    mode: "Video Call",
    status: "Scheduled",
    location: "Google Meet – Link shared with candidate",
    notes: "Discuss compensation expectations and notice period.",
  },
  {
    id: "INT-1043",
    candidate: { name: "Meera Krishnan", email: "meera.k@mail.com" },
    position: "Product Designer",
    department: "Design",
    round: "Portfolio Review",
    interviewer: "Amit Patel",
    date: at(0, 15, 0),
    durationMinutes: 45,
    mode: "On-site",
    status: "Pending",
    location: "TechCorp Global HQ – 4th Floor, Cabin B",
    notes: "Awaiting confirmation from the candidate.",
  },
  {
    id: "INT-1044",
    candidate: { name: "Karthik Subramanian", email: "karthik.s@mail.com" },
    position: "Backend Engineer",
    department: "Engineering",
    round: "System Design",
    interviewer: "Sneha Iyer",
    date: at(1, 9, 30),
    durationMinutes: 60,
    mode: "Video Call",
    status: "Scheduled",
    location: "Zoom Meeting – Link shared with candidate",
  },
  {
    id: "INT-1045",
    candidate: { name: "Divya Sharma", email: "divya.sharma@mail.com" },
    position: "QA Engineer",
    department: "Quality Assurance",
    round: "Technical Round 1",
    interviewer: "Vikram Singh",
    date: at(1, 11, 30),
    durationMinutes: 45,
    mode: "Phone Call",
    status: "Pending",
    location: "Phone call to candidate's registered number",
  },
  {
    id: "INT-1046",
    candidate: { name: "Rohan Gupta", email: "rohan.gupta@mail.com" },
    position: "DevOps Engineer",
    department: "Infrastructure",
    round: "Managerial Round",
    interviewer: CURRENT_USER,
    date: at(1, 14, 0),
    durationMinutes: 30,
    mode: "Video Call",
    status: "Scheduled",
    location: "Google Meet – Link shared with candidate",
  },
  {
    id: "INT-1047",
    candidate: { name: "Sana Begum", email: "sana.begum@mail.com" },
    position: "Marketing Executive",
    department: "Marketing",
    round: "HR Round",
    interviewer: CURRENT_USER,
    date: at(2, 10, 0),
    durationMinutes: 30,
    mode: "On-site",
    status: "Rescheduled",
    location: "TechCorp Global HQ – 2nd Floor, Meeting Room 3",
    notes: "Rescheduled at candidate's request (original slot: Monday).",
  },
  {
    id: "INT-1048",
    candidate: { name: "Aditya Kulkarni", email: "aditya.k@mail.com" },
    position: "Mobile Developer",
    department: "Engineering",
    round: "Coding Challenge Review",
    interviewer: "Rahul Verma",
    date: at(2, 16, 30),
    durationMinutes: 60,
    mode: "Video Call",
    status: "Scheduled",
    location: "Zoom Meeting – Link shared with candidate",
  },
  {
    id: "INT-1049",
    candidate: { name: "Pooja Hegde", email: "pooja.h@mail.com" },
    position: "Finance Analyst",
    department: "Finance",
    round: "Technical Round 1",
    interviewer: "Kavitha Menon",
    date: at(3, 9, 0),
    durationMinutes: 45,
    mode: "Video Call",
    status: "Pending",
    location: "Google Meet – Awaiting candidate confirmation",
  },
  {
    id: "INT-1050",
    candidate: { name: "Farhan Sheikh", email: "farhan.s@mail.com" },
    position: "Customer Success Associate", 
    department: "Customer Success",
    round: "HR Round",
    interviewer: CURRENT_USER,
    date: at(4, 11, 0),
    durationMinutes: 30,
    mode: "Phone Call",
    status: "Scheduled",
    location: "Phone call to candidate's registered number",
  },
  {
    id: "INT-1051",
    candidate: { name: "Lakshmi Narayan", email: "lakshmi.n@mail.com" },
    position: "Senior Backend Engineer",
    department: "Engineering",
    round: "Technical Round 2",
    interviewer: "Sneha Iyer",
    date: at(5, 10, 30),
    durationMinutes: 60,
    mode: "Video Call",
    status: "Scheduled",
    location: "Zoom Meeting – Link shared with candidate",
  },
  {
    id: "INT-1052",
    candidate: { name: "Nikhil Joshi", email: "nikhil.j@mail.com" },
    position: "UX Researcher",
    department: "Design",
    round: "Portfolio Review",
    interviewer: "Amit Patel",
    date: at(6, 13, 0),
    durationMinutes: 45,
    mode: "On-site",
    status: "Scheduled",
    location: "TechCorp Global HQ – 4th Floor, Cabin B",
  },
  {
    id: "INT-1053",
    candidate: { name: "Ritika Agarwal", email: "ritika.a@mail.com" },
    position: "HR Executive",
    department: "Human Resources",
    round: "HR Round",
    interviewer: CURRENT_USER,
    date: at(-1, 11, 0),
    durationMinutes: 30,
    mode: "Video Call",
    status: "Completed",
    location: "Google Meet – Completed",
    notes: "Positive discussion. Awaiting panel summary.",
  },
  {
    id: "INT-1054",
    candidate: { name: "Manoj Tiwari", email: "manoj.t@mail.com" },
    position: "Sales Development Representative",
    department: "Sales",
    round: "Managerial Round",
    interviewer: "Kavitha Menon",
    date: at(-2, 15, 30),
    durationMinutes: 45,
    mode: "Video Call",
    status: "Completed",
    location: "Google Meet – Completed",
  },
  {
    id: "INT-1055",
    candidate: { name: "Deepika Rao", email: "deepika.r@mail.com" },
    position: "Scrum Master",
    department: "Delivery",
    round: "Technical Round 1",
    interviewer: "Vikram Singh",
    date: at(-3, 10, 0),
    durationMinutes: 45,
    mode: "Phone Call",
    status: "Cancelled",
    location: "Cancelled by candidate",
    notes: "Candidate accepted another offer.",
  },
  {
    id: "INT-1056",
    candidate: { name: "Sanjay Kumar", email: "sanjay.k@mail.com" },
    position: "Security Engineer",
    department: "Infrastructure",
    round: "System Design",
    interviewer: "Rahul Verma",
    date: at(-4, 12, 30),
    durationMinutes: 60,
    mode: "Video Call",
    status: "Cancelled",
    location: "Position put on hold",
  },
];

export const MY_INTERVIEWS: Interview[] = ALL_INTERVIEWS.filter(
  (i) => i.interviewer === CURRENT_USER
);
