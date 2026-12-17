/**
 * SELFIE FACE COMPARE — perceptual image comparison for Selfie Punch.
 *
 * A punch selfie is validated against the employee's APPROVED enrollment
 * ("test selfie" captured during the initial 270° training: front / left /
 * right). We use dHash (difference hash) perceptual hashing — a lightweight,
 * dependency-free comparison robust to lighting/brightness shifts that keeps
 * the same relative gradient structure for the same face. The distance
 * (Hamming distance between the two 64-bit hashes, 0..1 where 0 = identical)
 * is compared against MATCH_MAX_DISTANCE; below it → verified.
 */
import Jimp from 'jimp';

const HASH_SIZE = 8; // 8x8 dHash → 64 bits
export const MATCH_MAX_DISTANCE = 0.28; // ≤ ~18/64 bits differ → same person

async function dHash(buffer: Buffer): Promise<Buffer> {
  const img = await Jimp.read(buffer);
  // Center-crop to a square first (faces are centered in punch captures) so
  // background edges don't dominate the hash, then scale to 9x8 grayscale.
  const w = img.bitmap.width;
  const h = img.bitmap.height;
  const side = Math.min(w, h);
  img.crop((w - side) / 2, (h - side) / 2, side, side);
  img.resize(HASH_SIZE + 1, HASH_SIZE);
  const gray = new Uint8Array((HASH_SIZE + 1) * HASH_SIZE);
  img.scan(0, 0, HASH_SIZE + 1, HASH_SIZE, function (this: any, x, y, idx) {
    // Luma approximation from the bitmap's RGBA
    gray[y * (HASH_SIZE + 1) + x] = 0.299 * this.bitmap.data[idx] + 0.587 * this.bitmap.data[idx + 1] + 0.114 * this.bitmap.data[idx + 2];
  });
  // dHash: each bit = whether the pixel to the RIGHT is brighter
  const bits: boolean[] = [];
  for (let y = 0; y < HASH_SIZE; y++) {
    for (let x = 0; x < HASH_SIZE; x++) {
      const left = gray[y * (HASH_SIZE + 1) + x];
      const right = gray[y * (HASH_SIZE + 1) + x + 1];
      bits.push(right > left);
    }
  }
  // pack into a 64-bit BigInt → Buffer
  let n = 0n;
  for (let i = 0; i < bits.length; i++) if (bits[i]) n |= 1n << BigInt(63 - i);
  const out = Buffer.alloc(8);
  out.writeBigUInt64BE(n);
  return out;
}

function hammingDistance(a: Buffer, b: Buffer): number {
  let diff = 0n;
  for (let i = 0; i < 8; i++) {
    const x = BigInt(a.readUInt8(i)) ^ BigInt(b.readUInt8(i));
    // popcount
    let v = x;
    while (v > 0n) { diff += v & 1n; v >>= 1n; }
  }
  return Number(diff) / 64;
}

/**
 * Compare a punch selfie (data-URL string) against the enrolled reference
 * images. Returns { match, distance } — the best (lowest) distance across
 * the three enrolled views decides.
 */
export async function compareSelfieToEnrollment(
  punchSelfieDataUrl: string,
  enrollment: { frontImage: string; leftImage: string; rightImage: string },
): Promise<{ match: boolean; distance: number; bestView: 'front' | 'left' | 'right' }> {
  const toBuffer = (dataUrl: string) => Buffer.from(String(dataUrl).split(',')[1] || '', 'base64');
  const views: ('front' | 'left' | 'right')[] = ['front', 'left', 'right'];
  const images: Record<'front' | 'left' | 'right', string> = {
    front: enrollment.frontImage, left: enrollment.leftImage, right: enrollment.rightImage,
  };
  let best = 1; let bestView: 'front' | 'left' | 'right' = 'front';
  const punchHash = await dHash(toBuffer(punchSelfieDataUrl));
  for (const view of views) {
    try {
      const refHash = await dHash(toBuffer(images[view]));
      const d = hammingDistance(punchHash, refHash);
      if (d < best) { best = d; bestView = view; }
    } catch { /* unreadable view — skip it */ }
  }
  return { match: best <= MATCH_MAX_DISTANCE, distance: Math.round(best * 1000) / 1000, bestView };
}

/** Validate + clamp a client-submitted selfie data URL (max ~1MB). */
export function validateSelfieDataUrl(dataUrl: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof dataUrl !== 'string' || !/^data:image\/(png|jpe?g|webp);base64,/i.test(dataUrl)) {
    return { ok: false, error: 'Selfie must be a captured image (PNG / JPEG / WebP data URL)' };
  }
  const base64 = dataUrl.split(',')[1] || '';
  // base64 inflates 4/3 → enforce the 1MB cap on the decoded image size
  const decodedBytes = Math.floor(base64.length * 3 / 4);
  if (decodedBytes > 1_048_576) {
    return { ok: false, error: `Selfie image is too large (${(decodedBytes / 1048576).toFixed(1)}MB) — the cap is 1MB` };
  }
  if (decodedBytes < 1024) {
    return { ok: false, error: 'Selfie image is empty or corrupt' };
  }
  return { ok: true, value: dataUrl };
}
