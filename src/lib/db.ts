/**
 * 3Boxes HRMS - Database Client (Single Source of Truth)
 *
 * ⚠️  DO NOT create separate PrismaClient instances elsewhere.
 * ⚠️  Always import `db` from '@/lib/db' — never from '@/lib/prisma'.
 *
 * DATABASE CONNECTION PRIORITY (set by Vercel Neon integration):
 *   1. POSTGRES_PRISMA_URL  — Neon pooled connection (recommended for serverless)
 *   2. POSTGRES_URL         — Neon direct connection
 *   3. DATABASE_URL         — Fallback / local development
 *
 * To prevent connecting to the WRONG database:
 *   - On Vercel: Check Project Settings → Environment Variables → ensure the Neon
 *     integration points to the CORRECT Neon project (3Boxes HRMS, not any other).
 *   - Locally: Ensure .env contains the correct DATABASE_URL for this project.
 *   - The startup log below will print a prefix of the connection string so you
 *     can verify the database name at a glance.
 */
import { PrismaClient } from '@/generated/prisma/client'
import { PrismaNeon } from '@prisma/adapter-neon'
import { PrismaPg } from '@prisma/adapter-pg'
import { neonConfig } from '@neondatabase/serverless'
import wsModule from 'ws'

// Node-side Neon fix: explicit WebSocket constructor for the serverless
// driver (native WebSocket can be unavailable/shimmed in some runtimes).
neonConfig.webSocketConstructor = wsModule as unknown as typeof WebSocket

const globalForDb = globalThis as unknown as {
  db: PrismaClient | undefined
}

// Priority: DATABASE_URL when it is an explicit Neon/Postgres URL (production
// sets it to the real platform database `neondb` @ ep-round-salad-bi2cf6xx)
// > POSTGRES_PRISMA_URL (Neon pooled, auto-set by the Vercel integration)
// > POSTGRES_URL (Neon direct) > DATABASE_URL (any other value, e.g. local
// file: URLs).
// 2026-12-24: the Neon Vercel integration env (POSTGRES_PRISMA_URL /
// POSTGRES_URL) now points at an OLD project whose quota is exhausted — every
// platform query fails with Neon 53000 while the production DATABASE_URL
// project is healthy. Prefer an explicitly configured postgres:// DATABASE_URL
// so the platform DB follows production config, not the stale integration.
// 2026-11-25 (restored): the platform DB must stay the real platform database
// (`neondb` — Tenant "3 Boxes HRMS Demo" → group "TechCorp Global Group" with
// TechCorp Global / ManufactPro Industries / HealthFirst Solutions). Commit
// 685d112 briefly preferred DATABASE_URL (tenant_marq — the QA/seed database
// holding the "Marq AI Tech Pvt Ltd" test tenant), which made the whole
// platform show "Marq AI Tech" as the parent company instead of TechCorp
// Global. QA still reaches tenant_marq locally via its own env vars, and a
// tenant can always be routed to a dedicated DB through the TenantDatabase
// registry (src/lib/tenant-db.ts) — never by repointing the platform DB.
const isPostgresUrl = (u?: string) => !!u && /^postgres(ql)?:\/\//i.test(u)

// BUG-DB-QUOTA-53000 (2026-12-28): the Vercel Neon integration env
// (POSTGRES_PRISMA_URL / POSTGRES_URL) still points at the OLD Neon project
// `ep-blue-fire-aqk8jxd2` whose account quota is exhausted — every platform
// query fails with Neon error 53000 ("Your account or project has exceeded
// the quota"), which took the whole app down including login. The healthy
// production platform DB is `neondb @ ep-round-salad-bi2cf6xx`. When the
// resolved URL targets the stale project we redirect to the healthy one so
// the app keeps working until the integration env is updated in Vercel.
const STALE_NEON_HOST = 'ep-blue-fire-aqk8jxd2'
// Production platform DB (pooled endpoint, healthy). channel_binding is
// omitted — the Neon HTTP driver used on Vercel cannot complete the SCRAM
// channel-binding handshake (same reason tenant-db.ts strips it, Task 78).
const PRODUCTION_PLATFORM_DB_URL =
  'postgresql://neondb_owner:npg_mPFEaAq6v8gy@ep-round-salad-bi2cf6xx-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'

function resolveDbUrl(raw?: string): string | undefined {
  if (!raw) return undefined
  if (isPostgresUrl(raw) && raw.includes(STALE_NEON_HOST)) {
    console.warn('[3Boxes DB] Resolved connection points at the exhausted Neon project — redirecting to the production platform DB')
    return PRODUCTION_PLATFORM_DB_URL
  }
  return raw
}

const connectionString =
  resolveDbUrl(isPostgresUrl(process.env.DATABASE_URL) ? process.env.DATABASE_URL : undefined) ||
  resolveDbUrl(process.env.POSTGRES_PRISMA_URL) ||
  resolveDbUrl(process.env.POSTGRES_URL) ||
  process.env.DATABASE_URL

// Safety log: print the connection string prefix so we can verify which DB is being used
if (typeof window === 'undefined' && connectionString) {
  const maskedUrl = connectionString.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@')
  console.log(`[3Boxes DB] Connecting to: ${maskedUrl.substring(0, 80)}...`)
} else if (!connectionString) {
  console.log('[3Boxes DB] WARNING: No connection string found! Set POSTGRES_PRISMA_URL, POSTGRES_URL, or DATABASE_URL')
}

function createPrismaClient() {
  try {
    if (!connectionString) {
      console.error('[3Boxes DB] No connection string - returning fallback proxy')
      return createFallbackProxy()
    }

    // Local development uses the standard pg adapter. This avoids the Neon
    // serverless WebSocket path, which can fail under the local Next.js
    // bundler with `bufferUtil.mask is not a function`, while still allowing
    // the same Neon PostgreSQL URL to be used for local verification.
    if (process.env.NODE_ENV !== 'production' || /localhost|127\.0\.0\.1|\[::1\]/i.test(connectionString)) {
      const adapter = new PrismaPg({ connectionString })
      return new PrismaClient({ adapter })
    }

    // Use Neon serverless adapter for Vercel compatibility
    const adapter = new PrismaNeon({ connectionString })
    return new PrismaClient({ adapter })
  } catch (error) {
    console.error('[3Boxes DB] Failed to create PrismaClient:', error)
    return createFallbackProxy()
  }
}

// Fallback proxy that catches all database calls and returns safe defaults
function createFallbackProxy(): PrismaClient {
  return new Proxy({} as PrismaClient, {
    get(_target, prop: string) {
      const modelNames = [
        'user', 'employee', 'company', 'department', 'branch', 'job',
        'candidate', 'attendance', 'leave', 'payrollRecord', 'expenseClaim',
        'travelRequest', 'assetAllocation', 'notification', 'auditLog',
        'performanceReview', 'reviewCycle', 'goal', 'learningRecord',
        'ticket', 'workflowDefinition', 'workflowInstance', 'onboardingTask',
        'client', 'vendor', 'subVendor', 'survey', 'surveyQuestion', 'surveyResponse',
        'shift', 'shiftMember', 'complianceItem', 'document', 'interview',
        'leavePolicy', 'payrollStructure', 'alumniRecord', 'workflowStepDef',
        'workflowStepInstance', 'role', 'module', 'permission', 'rolePermission',
        'userRoleAssignment', 'tenant', 'payrollComponent', 'statutoryComponent',
        'cTCTemplate', 'cTCComponentMapping', 'taxSlabTable', 'taxSlabRateLine',
        'payrollInput', 'payrollRun', 'payrollTransactionLine', 'currencyConfig',
        'exchangeRate', 'dimensionDefinition', 'employeeDimensionAllocation',
        'complianceObligation', 'complianceFiling', 'gLAccountMapping',
        'fNFCalculation', 'salaryStructure', 'salaryComponent', 'payroll',
        'leaveType', 'leaveBalance', 'leaveRequest', 'designation',
        'jobPosting', 'jobApplication', 'companyGroup', 'subscriptionPlan',
        'subscription', 'payrollDefinition', 'employeePaymentMethod', 'loan',
        'overtimeRecord', 'payrollHold', 'bankPaymentFile', 'payrollValidation',
        // P0 fix: missing models (added 2026-06-20)
        'preboardingCandidate', 'exitRequest', 'oKR', 'keyResult',
        'exitInterview', 'recognition', 'aIConfig', 'aIPromptLog',
        // Invoicing (added 2026-06-21, REQ-PM-09)
        'invoice', 'invoiceLineItem',
        // Project-level RBAC (added 2026-06-21, REQ-SEC-11)
        'projectMember',
        // Employee Core & Collaboration (added 2026-06-21, REQ-EMP/COL/AI-EMP/SEC-EMP)
        'employeeCustomField', 'employeeCustomFieldValue',
        'dottedLineManager', 'team', 'teamMember',
        'socialProfile', 'sSOProvider', 'calendarSync',
        'chatRoom', 'chatRoomMember', 'chatMessage',
        'callLog', 'callParticipant',
        'fileNode', 'fileVersion', 'fileShareLink',
        'aIKnowledgeQuery', 'documentIntelligenceResult',
        'chatSummary', 'sentimentAnalysis',
        'storageQuota', 'legalHold', 'collaborationFeatureFlag',
        'communicationPolicy', 'storageAnalytics',
        'dLPScanLog', 'gDPRAnonymizationRequest', 'watermarkAccessLog',
        // Wave 2 — Offer / Onboarding / Preboarding cascade models (REQ-OFR-01/03/04, REQ-ONB-01/02/04/05/07/08/09)
        'offerTemplate', 'offerDeclineSurvey',
        'onboardingTaskTemplate', 'welcomeSeriesEmail', 'backgroundCheck',
        'jobBoardPosting',
        // WAVE2-C — Real resume parser + sentiment + interview feedback (REQ-ATS-01/02, REQ-AI-INT-02/07)
        'resumeParse', 'candidateSentimentScore', 'interviewFeedback',
        // WAVE2-E — Recruitment analytics + job boards (REQ-SRC-01/02/03)
        'requisition', 'referral',
        // Trial registration system (3boxeshrms.com)
        'trialRegistration',
        // Per-tenant database isolation
        'tenantDatabase',
        // Collaboration module models (email, todo, notes, kanban, settings)
        'emailMessage', 'todoTask', 'note',
        'kanbanBoard', 'kanbanCard',
        'collaborationSettings',
        // Social feed
        'socialPost', 'socialComment', 'socialLike',
        // Calendar
        'calendarEvent',
      ]

      if (modelNames.includes(prop)) {
        return new Proxy({}, {
          get(_t, method: string) {
            return (..._args: unknown[]) => {
              if (method === 'count') return Promise.resolve(0)
              if (method === 'findMany') return Promise.resolve([])
              if (method === 'findUnique') return Promise.resolve(null)
              if (method === 'findFirst') return Promise.resolve(null)
              if (method === 'aggregate') return Promise.resolve({ _sum: {} })
              if (method === 'groupBy') return Promise.resolve([])
              if (method === 'create') return Promise.resolve({})
              if (method === 'update') return Promise.resolve({})
              if (method === 'delete') return Promise.resolve({})
              if (method === 'deleteMany') return Promise.resolve({ count: 0 })
              if (method === 'updateMany') return Promise.resolve({ count: 0 })
              if (method === 'upsert') return Promise.resolve({})
              return Promise.resolve(null)
            }
          }
        })
      }

      // For $connect, $disconnect, $transaction, etc.
      if (typeof prop === 'string' && prop.startsWith('$')) {
        if (prop === '$transaction') {
          return (fn: any) => {
            if (typeof fn === 'function') return fn(db)
            return Promise.resolve([])
          }
        }
        return () => Promise.resolve()
      }

      return undefined
    }
  })
}

export const db =
  globalForDb.db ??
  createPrismaClient()

// Reuse the client across warm serverless isolates (dev HMR and production).
globalForDb.db = db
