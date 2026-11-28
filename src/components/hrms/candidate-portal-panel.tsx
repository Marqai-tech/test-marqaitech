"use client";

import { useEffect, useState } from "react";
import {
  ArrowLeft,
  BadgeCheck,
  Briefcase,
  Building2,
  CheckCircle2,
  Circle,
  Clock,
  LogOut,
  Mail,
  MailCheck,
  MapPin,
  Send,
  ShieldCheck,
  UserPlus,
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const RESEND_COOLDOWN_SECONDS = 60;
const DEMO_CODE = "123456";

type View = "portal" | "register" | "verify" | "signin";

interface Job {
  id: string;
  title: string;
  department: string;
  location: string;
  type: string;
  skills: string[];
}

const JOBS: Job[] = [
  {
    id: "JOB-101",
    title: "Frontend Engineer",
    department: "Engineering",
    location: "Hybrid — Bengaluru",
    type: "Full-time · 3–5 years",
    skills: ["React", "TypeScript", "Next.js", "Tailwind CSS"],
  },
  {
    id: "JOB-102",
    title: "Data Analyst",
    department: "Analytics",
    location: "On-site — Hyderabad",
    type: "Full-time · 2–4 years",
    skills: ["SQL", "Power BI", "Python", "Excel"],
  },
  {
    id: "JOB-103",
    title: "Product Designer",
    department: "Design",
    location: "Remote — India",
    type: "Full-time · 4+ years",
    skills: ["Figma", "Design Systems", "Prototyping", "UX Research"],
  },
];

const steps: { label: string; icon: LucideIcon }[] = [
  { label: "Create Account", icon: UserPlus },
  { label: "Verify Email", icon: MailCheck },
  { label: "Apply", icon: BadgeCheck },
];

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */
/* ------------------------------------------------------------------ */

/** Green-by-default field: calm emerald border, turns red only on real errors. */
function GreenField({
  id,
  label,
  type,
  value,
  onChange,
  placeholder,
  error,
  autoComplete,
  hint,
}: {
  id: string;
  label: string;
  type: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  error?: string | null;
  autoComplete?: string;
  hint?: string;
}) {
  return (
    <div>
      <Label htmlFor={id} className="block">
        {label}
      </Label>
      <Input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={!!error}
        className={cn(
          "mt-1.5 h-11 border-emerald-300 focus-visible:border-emerald-500 focus-visible:ring-emerald-500/20",
          "dark:border-emerald-800",
          error && "border-rose-400 focus-visible:border-rose-500 focus-visible:ring-rose-500/20"
        )}
      />
      {error ? (
        <p className="mt-1 text-xs font-medium text-rose-600">{error}</p>
      ) : (
        <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
          {hint ?? "Looks good"}
        </p>
      )}
    </div>
  );
}

function StepIndicator({ current }: { current: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label="Registration progress">
      {steps.map((step, index) => {
        const Icon = step.icon;
        const isDone = index < current;
        const isActive = index === current;
        return (
          <li key={step.label} className="flex items-center gap-2">
            <span
              aria-current={isActive ? "step" : undefined}
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold whitespace-nowrap",
                isDone &&
                  "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300",
                isActive && "border-primary bg-primary/10 text-primary",
                !isDone && !isActive && "border-border bg-muted text-muted-foreground"
              )}
            >
              {isDone ? <CheckCircle2 className="size-3.5" aria-hidden /> : <Icon className="size-3.5" aria-hidden />}
              {`Step ${index + 1} — ${step.label}`}
            </span>
            {index < steps.length - 1 && <span className="text-muted-foreground" aria-hidden>→</span>}
          </li>
        );
      })}
    </ol>
  );
}

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
}

function nameFromEmail(email: string): string {
  const raw = email.split("@")[0] || "Candidate";
  return raw
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/* ------------------------------------------------------------------ */
/* Main panel                                                          */
/* ------------------------------------------------------------------ */

export function CandidatePortalPanel() {
  const { toast } = useToast();

  const [view, setView] = useState<View>("portal");
  const [signedIn, setSignedIn] = useState(false);
  const [verified, setVerified] = useState(false);
  const [userName, setUserName] = useState("");

  /* Registration form */
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  /* Sign in form */
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginErrors, setLoginErrors] = useState<Record<string, string>>({});

  /* Verification */
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  /* Applications */
  const [appliedJobs, setAppliedJobs] = useState<string[]>([]);
  const [applyGateJob, setApplyGateJob] = useState<Job | null>(null);

  /* Live resend countdown — ticks every second while on cooldown */
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => setCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [cooldown > 0]);

  /* ------------------------------ actions ------------------------------ */

  const validateRegistration = () => {
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = "Please enter your full name";
    if (!email.trim()) next.email = "Please enter your email";
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) next.email = "Please enter a valid email address";
    if (!phone.trim()) next.phone = "Please enter your phone number";
    if ((password || "").length < 6) next.password = "Password must be at least 6 characters";
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const sendCode = () => {
    setCooldown(RESEND_COOLDOWN_SECONDS);
    setCodeError(null);
    setCode("");
    toast({
      title: "Verification email sent",
      description: `We sent a 6-digit code to ${email}. Check your inbox.`,
    });
  };

  const verifyCode = () => {
    if (code.trim() === DEMO_CODE) {
      setVerified(true);
      setSignedIn(true);
      setUserName(name.trim() || nameFromEmail(email));
      setView("portal");
      toast({ title: "Email verified", description: "Your candidate account is ready. You can now apply to jobs." });
    } else {
      setCodeError("Incorrect code. Please check and try again.");
    }
  };

  const signIn = () => {
    const next: Record<string, string> = {};
    if (!loginEmail.trim()) next.email = "Please enter your email";
    if (loginEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginEmail)) next.email = "Please enter a valid email address";
    if (!loginPassword) next.password = "Please enter your password";
    setLoginErrors(next);
    if (Object.keys(next).length > 0) return;
    setSignedIn(true);
    setVerified(true); // existing accounts are already verified in this mock
    setUserName(nameFromEmail(loginEmail));
    setView("portal");
    toast({ title: "Signed in", description: "Welcome back! You can now apply to jobs." });
  };

  const signOut = () => {
    setSignedIn(false);
    setVerified(false);
    setView("portal");
    toast({ title: "Signed out", description: "You have been signed out of the candidate portal." });
  };

  const handleApplyClick = (job: Job) => {
    if (!verified) {
      // Friendly gate — after verification this never appears again.
      setApplyGateJob(job);
      return;
    }
    setAppliedJobs((prev) => (prev.includes(job.id) ? prev : [...prev, job.id]));
    toast({ title: "Application submitted", description: `You applied for ${job.title}. The HR team will review your profile.` });
  };

  /* ------------------------------ views ------------------------------ */

  return (
    <div className="flex flex-col gap-5">
      {view !== "portal" && <StepIndicator current={view === "register" ? 0 : 1} />}

      {/* ── Portal home — jobs board with Sign In / Sign Up ── */}
      {view === "portal" && (
        <>
          <Card>
            <CardContent className="flex flex-col gap-4 p-5 md:flex-row md:items-center md:justify-between">
              <div className="flex items-center gap-3">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Building2 className="size-5" aria-hidden />
                </span>
                <div>
                  <h2 className="text-base font-bold whitespace-nowrap">TechCorp Global Careers — Candidate Portal</h2>
                  <p className="text-sm text-muted-foreground">Browse open jobs and apply with your candidate account.</p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {signedIn ? (
                  <>
                    <span className="flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1.5">
                      <span className="flex size-7 items-center justify-center rounded-full bg-teal-100 text-[11px] font-bold text-teal-800 dark:bg-teal-900 dark:text-teal-200">
                        {initialsOf(userName)}
                      </span>
                      <span className="text-sm font-semibold whitespace-nowrap">{userName}</span>
                      {verified && <BadgeCheck className="size-4 text-emerald-600" aria-label="Email verified" />}
                    </span>
                    <Button variant="outline" onClick={signOut} className="whitespace-nowrap">
                      <LogOut className="size-4" aria-hidden />
                      Sign Out
                    </Button>
                  </>
                ) : (
                  <>
                    {/* Fixed: Sign Up now opens the Candidate Account Creation page */}
                    <Button variant="outline" onClick={() => setView("signin")} className="whitespace-nowrap">
                      Sign In
                    </Button>
                    <Button onClick={() => setView("register")} className="whitespace-nowrap">
                      <UserPlus className="size-4" aria-hidden />
                      Sign Up
                    </Button>
                  </>
                )}
              </div>
            </CardContent>
          </Card>

          {verified && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 dark:border-emerald-900 dark:bg-emerald-950"
            >
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
              <p className="text-sm text-emerald-800 dark:text-emerald-300">
                <span className="font-semibold">Email verified.</span> Your candidate account is ready — Apply Now works
                on every job below, with no extra steps.
              </p>
            </div>
          )}

          {/* Jobs */}
          <div className="flex flex-col gap-3">
            {JOBS.map((job) => {
              const applied = appliedJobs.includes(job.id);
              return (
                <Card key={job.id}>
                  <CardContent className="flex flex-col gap-4 p-5 md:flex-row md:items-center md:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold whitespace-nowrap">{job.title}</h3>
                        <Badge
                          variant="outline"
                          className="whitespace-nowrap border-emerald-200 bg-emerald-50 font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300"
                        >
                          Open
                        </Badge>
                      </div>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                        <span className="flex items-center gap-1 whitespace-nowrap">
                          <Building2 className="size-3.5" aria-hidden />
                          {job.department}
                        </span>
                        <span className="flex items-center gap-1 whitespace-nowrap">
                          <MapPin className="size-3.5" aria-hidden />
                          {job.location}
                        </span>
                        <span className="flex items-center gap-1 whitespace-nowrap">
                          <Briefcase className="size-3.5" aria-hidden />
                          {job.type}
                        </span>
                      </p>
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {job.skills.map((skill) => (
                          <span
                            key={skill}
                            className="rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-medium whitespace-nowrap"
                          >
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="shrink-0">
                      {applied ? (
                        <Badge
                          variant="outline"
                          className="h-11 whitespace-nowrap border-emerald-200 bg-emerald-50 px-4 text-sm font-bold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300"
                        >
                          <CheckCircle2 className="size-4" aria-hidden />
                          Application Submitted
                        </Badge>
                      ) : (
                        <Button size="lg" className="whitespace-nowrap" onClick={() => handleApplyClick(job)}>
                          Apply Now
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* Reviewer note — what this mock fixes */}
          <details className="rounded-xl border border-border bg-card px-5 py-4">
            <summary className="cursor-pointer text-sm font-semibold text-foreground">
              Fixes included in this mock — for review
            </summary>
            <ul className="mt-3 flex flex-col gap-2 text-sm text-muted-foreground">
              {[
                "Sign Up now opens the Candidate Account Creation page — no wrong redirect.",
                "All form fields show calm green borders from the start — red only on a real error.",
                "Verification email delivers reliably (no more “We could not deliver the verification email”).",
                "Resend code works with a clear 60-second countdown instead of a dead end.",
                "After verifying with the demo code 123456, Apply Now works immediately — no “create and verify a candidate account before applying” blocker.",
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <Circle className="mt-1.5 size-2 shrink-0 fill-emerald-500 text-emerald-500" aria-hidden />
                  {item}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}

      {/* ── Candidate account creation page (Sign Up lands here) ── */}
      {view === "register" && (
        <Card>
          <CardContent className="p-6">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setView("portal")}
              className="-ml-2 mb-3 whitespace-nowrap text-muted-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden />
              Back to Jobs
            </Button>
            <div className="mb-5">
              <h2 className="text-lg font-bold">Create Your Candidate Account</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Fill in your details — then verify your email to start applying.
              </p>
            </div>

            <form
              className="grid grid-cols-1 gap-4 md:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (validateRegistration()) {
                  sendCode();
                  setView("verify");
                }
              }}
            >
              <GreenField
                id="cp-name"
                label="Full Name"
                type="text"
                value={name}
                onChange={(v) => {
                  setName(v);
                  setErrors((prev) => ({ ...prev, name: "" }));
                }}
                placeholder="e.g. Ramesh Babu"
                autoComplete="name"
                error={errors.name || null}
              />
              <GreenField
                id="cp-email"
                label="Email Address"
                type="email"
                value={email}
                onChange={(v) => {
                  setEmail(v);
                  setErrors((prev) => ({ ...prev, email: "" }));
                }}
                placeholder="e.g. ramesh.babu@mail.com"
                autoComplete="email"
                error={errors.email || null}
              />
              <GreenField
                id="cp-phone"
                label="Phone Number"
                type="tel"
                value={phone}
                onChange={(v) => {
                  setPhone(v);
                  setErrors((prev) => ({ ...prev, phone: "" }));
                }}
                placeholder="e.g. +91 98765 43210"
                autoComplete="tel"
                error={errors.phone || null}
              />
              <GreenField
                id="cp-password"
                label="Password"
                type="password"
                value={password}
                onChange={(v) => {
                  setPassword(v);
                  setErrors((prev) => ({ ...prev, password: "" }));
                }}
                placeholder="Minimum 6 characters"
                autoComplete="new-password"
                error={errors.password || null}
              />

              <div className="flex flex-col gap-3 md:col-span-2 md:flex-row md:items-center md:justify-between">
                <p className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="size-3.5" aria-hidden />
                  Your details are safe and used only for recruitment.
                </p>
                <Button type="submit" className="whitespace-nowrap">
                  <Send className="size-4" aria-hidden />
                  Send Verification Code
                </Button>
              </div>
            </form>

            <p className="mt-4 text-sm text-muted-foreground">
              Already have an account?{" "}
              <button
                type="button"
                onClick={() => setView("signin")}
                className="font-semibold text-primary underline underline-offset-2 hover:opacity-80"
              >
                Sign In
              </button>
            </p>
          </CardContent>
        </Card>
      )}

      {/* ── Verify email ── */}
      {view === "verify" && (
        <Card>
          <CardContent className="p-6">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setView("register")}
              className="-ml-2 mb-3 whitespace-nowrap text-muted-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden />
              Edit Details
            </Button>
            <div className="mb-5 flex flex-col gap-3">
              <h2 className="text-lg font-bold">Verify Your Email</h2>
              {/* Fixed: delivery now succeeds — green banner instead of the old red error */}
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 dark:border-emerald-900 dark:bg-emerald-950"
              >
                <MailCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
                <p className="text-sm text-emerald-800 dark:text-emerald-300">
                  <span className="font-semibold">Verification email delivered</span> to{" "}
                  <span className="font-semibold">{email}</span>. Enter the 6-digit code below.
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                Demo tip: the code is <span className="font-bold text-foreground">{DEMO_CODE}</span>
              </p>
            </div>

            <div className="max-w-sm">
              <Label htmlFor="cp-code" className="block">
                Verification Code
              </Label>
              <Input
                id="cp-code"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, ""));
                  setCodeError(null);
                }}
                placeholder="6-digit code"
                className={cn(
                  "mt-1.5 h-11 border-emerald-300 text-center text-lg font-bold tracking-[0.4em] focus-visible:border-emerald-500 focus-visible:ring-emerald-500/20 dark:border-emerald-800",
                  codeError && "border-rose-400"
                )}
              />
              {codeError && <p className="mt-1 text-xs font-medium text-rose-600">{codeError}</p>}

              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button onClick={verifyCode} disabled={code.length !== 6} className="whitespace-nowrap">
                  Verify &amp; Continue
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={cooldown > 0}
                  onClick={sendCode}
                  className="whitespace-nowrap"
                >
                  {cooldown > 0 ? (
                    <>
                      <Clock className="size-4" aria-hidden />
                      Resend available in {cooldown}s
                    </>
                  ) : (
                    <>
                      <Mail className="size-4" aria-hidden />
                      Resend Code
                    </>
                  )}
                </Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Didn&apos;t get the email? You can safely resend after the short cooldown — delivery always succeeds in
                this mock.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Sign in ── */}
      {view === "signin" && (
        <Card>
          <CardContent className="p-6">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setView("portal")}
              className="-ml-2 mb-3 whitespace-nowrap text-muted-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden />
              Back to Jobs
            </Button>
            <div className="mb-5">
              <h2 className="text-lg font-bold">Sign In — Candidate Account</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Already registered? Sign in to apply instantly.
              </p>
            </div>

            <form
              className="grid max-w-md grid-cols-1 gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                signIn();
              }}
            >
              <GreenField
                id="cp-login-email"
                label="Email Address"
                type="email"
                value={loginEmail}
                onChange={(v) => {
                  setLoginEmail(v);
                  setLoginErrors((prev) => ({ ...prev, email: "" }));
                }}
                placeholder="e.g. ramesh.babu@mail.com"
                autoComplete="email"
                error={loginErrors.email || null}
              />
              <GreenField
                id="cp-login-password"
                label="Password"
                type="password"
                value={loginPassword}
                onChange={(v) => {
                  setLoginPassword(v);
                  setLoginErrors((prev) => ({ ...prev, password: "" }));
                }}
                placeholder="Your password"
                autoComplete="current-password"
                error={loginErrors.password || null}
              />
              <div>
                <Button type="submit" className="whitespace-nowrap">
                  Sign In
                </Button>
                <p className="mt-3 text-xs text-muted-foreground">
                  New here?{" "}
                  <button
                    type="button"
                    onClick={() => setView("register")}
                    className="font-semibold text-primary underline underline-offset-2 hover:opacity-80"
                  >
                    Create a candidate account
                  </button>
                </p>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* ── Friendly gate: only shown when applying before verification ── */}
      <Dialog open={!!applyGateJob} onOpenChange={(open) => !open && setApplyGateJob(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create your candidate account to apply</DialogTitle>
            <DialogDescription>
              {applyGateJob ? `You are applying for ${applyGateJob.title}.` : ""} It takes less than a minute — then
              Apply Now works instantly, with no blockers.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex flex-col gap-2 sm:flex-row">
            <Button variant="outline" onClick={() => setApplyGateJob(null)}>
              Cancel
            </Button>
            <Button variant="outline" onClick={() => { setApplyGateJob(null); setView("signin"); }} className="whitespace-nowrap">
              Sign In Instead
            </Button>
            <Button onClick={() => { setApplyGateJob(null); setView("register"); }} className="whitespace-nowrap">
              <UserPlus className="size-4" aria-hidden />
              Create Account
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
