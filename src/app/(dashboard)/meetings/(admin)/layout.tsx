import type { Metadata } from 'next';
import '@/components/meetings/meetings.css';
import { DataProvider } from '@/components/meetings/DataProvider';
import MeetingsAccessGuard from '@/components/meetings/MeetingsAccessGuard';
import { Toasts } from '@/components/meetings/ui';

export const metadata: Metadata = {
  title: 'Meetings Module',
  description:
    'Meetings module — dashboard, scheduling, room booking, minutes, action items, rooms. Part of the 3Boxes HRMS Collaboration suite.',
};

/**
 * /meetings/* admin pages — thin layout. The pages render inside the
 * STANDARD HRMS dashboard shell (global Sidebar + Header + profile
 * dropdown from the (dashboard) layout, exactly like Calls/Chat/etc.),
 * so the module chrome is visually identical to every other module.
 *
 * The (admin) route group scopes this layout to the admin pages only —
 * /meetings/room/[roomName] (WebRTC deep links) sits outside it and keeps
 * running under the bare (dashboard) shell, untouched.
 *
 * RBAC: MeetingsAccessGuard keeps employee self-service roles OUT of every
 * admin Meetings page (dashboard, schedule, all, rooms, book-room, minutes,
 * actions) even when opened by direct URL — they are returned to their own
 * /my-meetings module with the denied banner. API layer rejects their writes
 * with 403 regardless.
 */
export default function MeetingsAdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <MeetingsAccessGuard>
      <DataProvider>
        {/* Same scoping wrapper the module design system expects; the pages
            render their own .content. Toasts must stay INSIDE .meetings-root
            (its CSS is scoped under .meetings-root) — this preserves the
            module's toast behaviour now that the standalone shell is gone. */}
        <div className="meetings-root">
          {children}
          <Toasts />
        </div>
      </DataProvider>
    </MeetingsAccessGuard>
  );
}
