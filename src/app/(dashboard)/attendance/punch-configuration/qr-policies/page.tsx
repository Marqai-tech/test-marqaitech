'use client';

/**
 * QR PASS POLICIES — sub-screen of Punch Configuration.
 *
 * The tenant admin's pre-configuration for the QR workflows (owner's
 * scenarios 2026-12-24):
 *   • which punch validates an approved hourly permission (QR → per-request
 *     QR pass with optional validity + mandatory-selfie option)
 *   • visitor gate-pass selfie proof + default validity
 *
 * LIVES at /attendance/punch-configuration/qr-policies (tenant-admin only).
 */
import { QrPolicyCards, SubScreenHeader } from '../punchConfigSections';

export default function QrPoliciesPage() {
  return (
    <div className="space-y-4">
      <SubScreenHeader
        title="QR Pass Policies"
        desc="Pre-configure how hourly permissions and visitor gate passes are validated — QR pass issuance, mandatory selfie and visitor selfie proof."
      />
      <QrPolicyCards />
    </div>
  );
}
