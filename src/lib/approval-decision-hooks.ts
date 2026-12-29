/**
 * Approval-engine decision hooks (HRMS_BUG_575) — additive dispatch point.
 *
 * `decideApprovalStep` in approvalEngine.ts commits the step + chain status and
 * nothing else; the business rows behind a request (Transfer, Promotion, …)
 * are finalized elsewhere. Transfers self-heal on their list load; for the
 * Promotion chain that meant a request fully approved from My Approvals left
 * the Promotion row 'pending' until HR pressed Approve again.
 *
 * This module is the type-dispatch called right after an engine decision:
 *   promotion → syncPromotionFromEngine (approve → apply side effects,
 *                reject → mark rejected)
 * Other request types keep their existing finalize paths; add new cases here
 * (dynamic import per type) rather than growing the engine itself.
 * The handle is forwarded as `unknown` (every engine caller passes its own DbLike);
 * the promotion effects cast it to the raw-SQL shape they need.
 */

// Type-only import (erased at build time) — the runtime import stays dynamic below.
import type { PromotionDb } from '@/lib/promotion-effects';

export interface EngineDecidedRequest {
  requestType: string;
  refTable: string;
  refId: string;
  requestNo: string;
  tenantId: string;
  status: string;
  currentLevel: number;
  totalLevels: number;
  steps: Array<{ levelNo: number; status: string; decidedBy: string | null }>;
}

/**
 * Run the business-row sync for a request whose chain just completed
 * (approved) or stopped (rejected). Never throws into the engine.
 */
export async function afterEngineDecision(
  db: unknown,
  tenantId: string,
  req: EngineDecidedRequest,
  actorUserId: string | null,
): Promise<void> {
  if (!req) return;
  try {
    if (req.requestType === 'promotion' && String(req.refTable).toLowerCase() === 'promotion') {
      const { syncPromotionFromEngine } = await import('@/lib/promotion-effects');
      await syncPromotionFromEngine(db as PromotionDb, tenantId, req, actorUserId);
    }
  } catch (e) {
    // The promotion list load self-heals (lazy sync) — log and move on.
    console.warn('[approval-engine] decision hook failed for', req.requestNo, e instanceof Error ? e.message : e);
  }
}
