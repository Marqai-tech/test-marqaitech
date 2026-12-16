/** Reset the demo preboarding candidate's wizard state in the LOCAL embedded
 *  Postgres so the candidate-portal flow can be re-recorded from scratch.
 *
 *  Clears: portalDetails, submission/declaration state, document uploads,
 *  document review state. Keeps the candidate account + offer + preboarding row.
 *
 *  Run: node scripts/reset-demo-candidate-local.mjs
 */
import pg from 'pg';

const URL = process.env.LOCAL_PG_URL || 'postgresql://postgres:postgres@127.0.0.1:5433/postgres';
const c = new pg.Client({ connectionString: URL });
await c.connect();

const EMAIL = 'rohan.mehta@e2etest.dev';

await c.query(
  `UPDATE "PreboardingCandidate"
     SET "portalDetails"=NULL, "portalSubmittedAt"=NULL, "declarationAcceptedAt"=NULL,
         "declarationName"=NULL, "correctionNote"=NULL, "correctionSetAt"=NULL,
         "onboardingStatus"='pending', status='offer_accepted', "backgroundCheckStatus"='pending',
         "hrVerified"=false, "updatedAt"=NOW()
   WHERE LOWER("candidateEmail")=$1`,
  [EMAIL],
);
await c.query(
  `UPDATE "OnboardingDocument"
     SET status='pending', "fileName"=NULL, "fileData"=NULL, "fileMimeType"=NULL, "fileSize"=NULL,
         "documentNumber"=NULL, "issueDate"=NULL, "expiryDate"=NULL, "uploadedAt"=NULL,
         "reviewedById"=NULL, "reviewedAt"=NULL, "reviewNotes"=NULL, "rejectionReason"=NULL, "updatedAt"=NOW()
   WHERE LOWER("candidateEmail")=$1`,
  [EMAIL],
);
const pb = await c.query(`SELECT status, "onboardingStatus", "portalDetails" IS NULL as cleared FROM "PreboardingCandidate" WHERE LOWER("candidateEmail")=$1`, [EMAIL]);
console.log('preboarding:', pb.rows[0]);
const d = await c.query(`SELECT "documentType", status FROM "OnboardingDocument" WHERE LOWER("candidateEmail")=$1 ORDER BY "documentType"`, [EMAIL]);
console.log(d.rows);
console.log('RESET DONE');
await c.end();
