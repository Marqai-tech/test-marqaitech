// BUG-REC-003 (2026-12-29): server-side Experience validation.
// The requirement: "Experience should only accept numeric values. It should
// not accept any special characters or alphabets. Display appropriate
// validation message for invalid input."
// The UI already sanitizes as-you-type and shows the message; this module
// mirrors the exact same rules on the API boundary so a raw API call can
// never store letters / special characters in the DB.

/** Characters allowed while typing: digits, range separator (- / –), open-range plus, spaces. */
export function sanitizeExperienceInputServer(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s*years?\.?\s*$/i, '') // tolerate legacy "2-4 years" payloads
    .replace(/[^0-9\-–+\s]/g, '') // strip alphabets + invalid special chars
    .trim();
}

/** Valid numeric year patterns: "3", "3-5", "3–5", "8+". */
const EXPERIENCE_SERVER_RE = /^\d{1,2}\s*(?:[-–]\s*\d{1,2}\s*)?\+?$/;

/**
 * Returns null when the value is acceptable (empty = optional field),
 * or the validation message to reject the request with.
 */
export function experienceValidationError(raw: unknown): string | null {
  const original = String(raw ?? '').trim();
  if (!original) return null; // field is optional
  const clean = sanitizeExperienceInputServer(original);
  if (!clean || !EXPERIENCE_SERVER_RE.test(clean)) {
    return 'Enter experience in years using numbers only — e.g. 3 or 3-5 (no letters or special characters)';
  }
  const m = clean.match(/(\d{1,2})\s*[-–]\s*(\d{1,2})/);
  if (m && Number(m[1]) > Number(m[2])) {
    return 'Invalid range — the minimum experience cannot exceed the maximum';
  }
  if (m && Number(m[2]) > 50) {
    return 'Experience looks too large — enter years, e.g. 3-5';
  }
  const single = clean.match(/^(\d{1,2})\s*\+?$/);
  if (single && Number(single[1]) > 50) {
    return 'Experience looks too large — enter years, e.g. 3-5';
  }
  return null;
}
