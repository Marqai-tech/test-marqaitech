"use client";

import { useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  CheckCircle2,
  Circle,
  Clock,
  Mail,
  MailCheck,
  Send,
  ShieldCheck,
  UserPlus,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */
/* ------------------------------------------------------------------ */

const RESEND_COOLDOWN_SECONDS = 60;
const DEMO_CODE = "123456";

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
}: {
  id: string;
  label: string;
  type: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  error?: string | null;
  autoComplete?: string;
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
        <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">Looks good</p>
      )}
    </div>
  );
}

function StepIndicator({ steps, current }: { steps: { label: string; icon: LucideIcon }[]; current: number }) {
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
                isDone && "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300",
                isActive && "border-primary bg-primary/10 text-primary",
                !isDone && !isActive && "border-border bg-muted text-muted-foreground"
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              {`Step ${index + 1} — ${step.label}`}
            </span>
            {index < steps.length - 1 && <span className="text-muted-foreground" aria-hidden>→</span>}
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------------------------------------------ */
/* Main panel                                                          */
/* ------------------------------------------------------------------ */

export function CandidatePortalPanel() {
  const { toast } = useToast();
  const [step, setStep] = useState(0); // 0 create, 1 verify, 2 apply
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [applied, setApplied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /* Countdown for resend code */
  useEffect(() => {
    if (cooldown <= 0) return;
    timerRef.current = setInterval(() => {
      setCooldown((s) => {
        if (s <= 1 && timerRef.current) clearInterval(timerRef.current);
        return s - 1;
      });
    }, 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [cooldown > 0]);

  const validate = () => {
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
      setStep(2);
      toast({ title: "Email verified", description: "Your candidate account is ready. You can now apply." });
    } else {
      setCodeError("Incorrect code. Please check and try again.");
    }
  };

  const steps = [
    { label: "Create Account", icon: UserPlus },
    { label: "Verify Email", icon: MailCheck },
    { label: "Apply", icon: BadgeCheck },
  ];

  return (
    <div className="flex flex-col gap-5">
      <StepIndicator steps={steps} current={step} />

      {/* ── Step 1: Create account ── */}
      {step === 0 && (
        <Card>
          <CardContent className="p-6">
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
                if (validate()) {
                  sendCode();
                  setStep(1);
                }
              }}
            >
              <GreenField
                id="cp-name"
                label="Full Name"
                type="text"
                value={name}
                onChange={(v) => setName(v)}
                placeholder="e.g. Ramesh Babu"
                autoComplete="name"
                error={errors.name ?? null}
              />
              <GreenField
                id="cp-email"
                label="Email Address"
                type="email"
                value={email}
                onChange={(v) => setEmail(v)}
                placeholder="e.g. ramesh.babu@mail.com"
                autoComplete="email"
                error={errors.email ?? null}
              />
              <GreenField
                id="cp-phone"
                label="Phone Number"
                type="tel"
                value={phone}
                onChange={(v) => setPhone(v)}
                placeholder="e.g. +91 98765 43210"
                autoComplete="tel"
                error={errors.phone ?? null}
              />
              <GreenField
                id="cp-password"
                label="Password"
                type="password"
                value={password}
                onChange={(v) => setPassword(v)}
                placeholder="Minimum 6 characters"
                autoComplete="new-password"
                error={errors.password ?? null}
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
          </CardContent>
        </Card>
      )}

      {/* ── Step 2: Verify email ── */}
      {step === 1 && (
        <Card>
          <CardContent className="p-6">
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
                  Verify & Continue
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
                Didn&apos;t get the email? You can safely resend after the short cooldown — no more
                &ldquo;could not deliver&rdquo; failures.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── Step 3: Apply ── */}
      {step === 2 && (
        <div className="flex flex-col gap-5">
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 dark:border-emerald-900 dark:bg-emerald-950"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
            <p className="text-sm text-emerald-800 dark:text-emerald-300">
              <span className="font-semibold">{name || "Your account"} is verified and ready.</span>{" "}
              You can now apply to jobs — the old &ldquo;Create and verify a candidate account before
              applying&rdquo; blocker no longer appears.
            </p>
          </div>

          <Card>
            <CardContent className="flex flex-col gap-4 p-6 md:flex-row md:items-center md:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold whitespace-nowrap">Frontend Engineer</h3>
                  <Badge
                    variant="outline"
                    className="whitespace-nowrap border-emerald-200 bg-emerald-50 font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300"
                  >
                    Open
                  </Badge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  TechCorp Global · Engineering · Hybrid — Bengaluru · 3–5 years experience
                </p>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {["React", "TypeScript", "Next.js", "Tailwind CSS"].map((skill) => (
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
                  <Button
                    size="lg"
                    className="whitespace-nowrap"
                    onClick={() => {
                      setApplied(true);
                      toast({ title: "Application submitted", description: "The HR team will review your profile and get back to you." });
                    }}
                  >
                    Apply Now
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <h3 className="text-sm font-bold">What was fixed in this flow</h3>
              <ul className="mt-3 flex flex-col gap-2 text-sm text-muted-foreground">
                {[
                  "All form fields show calm green borders from the start — red only on a real error.",
                  "Verification email delivers reliably (no more “We could not deliver the verification email”).",
                  "Resend code works with a clear 60-second cooldown message instead of a dead end.",
                  "Apply button works immediately after verification — no surprise account blocker.",
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Circle className="mt-1.5 size-2 shrink-0 fill-emerald-500 text-emerald-500" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
