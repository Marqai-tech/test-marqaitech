'use client';

/**
 * PUNCH TYPES (Custom Punch Type) — sub-screen of Punch Configuration.
 *
 * The four punch-type cards (Selfie Punch, Web Punch, Biometric, QR Code
 * Punch) with their master switches and per-type tuning, plus the selfie
 * face-training approvals queue, and the Save & sync / Reset / Sync
 * devices actions.
 *
 * LIVES at /attendance/punch-configuration/punch-types.
 */
import { PunchTypeCards, SelfieApprovals, SubScreenHeader } from '../punchConfigSections';

export default function PunchTypesPage() {
  return (
    <div className="space-y-4">
      <SubScreenHeader
        title="Custom Punch Type"
        desc="Choose and tune the punch channels the company uses — Selfie Punch, Web Punch, Biometric and QR Code."
      />
      <PunchTypeCards />
      <SelfieApprovals />
    </div>
  );
}
