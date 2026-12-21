'use client';

/**
 * EMPLOYEE PUNCH CONFIGURATION (Employee Punch Access) — sub-screen of
 * Punch Configuration.
 *
 * The employee list with the punch types each person may use — Web /
 * Selfie Punch / Biometric device / QR toggles + the selfie requirement
 * level — searched and PATCHed per change, applied instantly.
 *
 * LIVES at /attendance/punch-configuration/employee-access.
 */
import { EmployeePunchList, SubScreenHeader } from '../punchConfigSections';

export default function EmployeeAccessPage() {
  return (
    <div className="space-y-4">
      <SubScreenHeader
        title="Employee Punch Configuration"
        desc="Who can punch with Web / Selfie Punch / Biometric / QR — the Selfie Punch toggle governs the live-camera punch on BOTH web and mobile app."
      />
      <EmployeePunchList />
    </div>
  );
}
