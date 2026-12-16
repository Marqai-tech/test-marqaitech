import type { ReactNode } from 'react';
import { NewOnboardingShell } from '@/components/new-onboarding/shell';

/**
 * NEW ONBOARDING module — route-group layout.
 * Renders the standalone 3Boxes product shell (sidebar + header) exactly
 * as specified in the approved screen designs. Kept in its own route group
 * so the module is fully independent from the legacy Onboarding modules.
 */
export default function NewOnboardingLayout({ children }: { children: ReactNode }) {
  return <NewOnboardingShell>{children}</NewOnboardingShell>;
}
