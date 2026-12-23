/**
 * AES-256-GCM helpers for the scheduled-invitation temp password.
 *
 * The plaintext is needed at SEND time (the email carries the credentials),
 * so a scheduled invitation keeps it encrypted at rest until the email goes
 * out, then the column is wiped. Key derives from AUTH_SECRET/INVITE_SECRET.
 *
 * SERVER ONLY — lives apart from src/lib/invitation-email.ts so that module
 * stays importable from client components (the Add Employee preview modal).
 */
import crypto from 'crypto';

function invitationKey(): Buffer {
  const secret = process.env.INVITATION_SECRET || process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || '3boxes-hrms-invitation-fallback-key';
  return crypto.createHash('sha256').update(String(secret)).digest();
}

export function encryptForInvitation(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', invitationKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function decryptForInvitation(payload: string | null | undefined): string | null {
  try {
    if (!payload) return null;
    const [ivB64, tagB64, dataB64] = String(payload).split('.');
    if (!ivB64 || !tagB64 || !dataB64) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', invitationKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}
