import { redirect } from 'next/navigation'

// The Holiday Master moved to /attendance/holidays (attendance module) so the
// sidebar shows the ATTENDANCE menu on that screen. This keeps old links and
// bookmarks working.
export default function HolidayMasterRedirect() {
  redirect('/attendance/holidays')
}
