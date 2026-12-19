'use client';

/**
 * EMPLOYEE GEO FENCE CONFIGURATION — sub-screen of Punch Configuration.
 *
 * The Fence Matrix: which office geofence(s) validate each employee's
 * punch. Tick cells per employee, or bulk-assign a whole department /
 * designation / grade with the group applicator. Unassigned employees
 * validate against every active fence (the tenant default).
 *
 * LIVES at /attendance/punch-configuration/geo-fences.
 */
import { FenceMatrix, SubScreenHeader } from '../punchConfigSections';

export default function GeoFencesPage() {
  return (
    <div className="space-y-4">
      <SubScreenHeader
        title="Employee Geo Fence Configuration"
        desc="Assign which office geofence(s) validate each employee's punch — individually, or a whole department / designation / grade in one shot."
      />
      <FenceMatrix />
    </div>
  );
}
