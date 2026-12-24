/**
 * QR image renderer — GET /api/qr-pass/image?t=<raw-token>&s=<size>
 *
 * Draws the tiny `hrms://v1/<token>` payload as an SVG with a generous
 * quiet zone (margin 3) using the free `qrcode` npm package. The RAW
 * TOKEN ONLY EXISTS IN THIS IMAGE — the server stores only its SHA-256
 * hash, so a leaked DB backup cannot forge an active pass.
 *
 * Auth: the requester must hold the token (it is returned only to the
 * holder at issue time — the token itself is the bearer capability of
 * viewing this image). No session required to DRAW the image (the
 * capability is the token); consuming still needs the guard desk.
 */
import { NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { parseQrPayload, buildQrPayload, qrCodeOptions } from '@/lib/qr-pass';

export { OPTIONS };

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const raw = parseQrPayload(url.searchParams.get('t') || '');
    if (!raw || /^GP-/.test(raw)) return fail('Invalid token parameter', 400);
    const scale = Math.min(1024, Math.max(120, Number(url.searchParams.get('s')) || 240));

    const svg = await QRCode.toString(buildQrPayload(raw), {
      ...qrCodeOptions(),
      width: scale,
    });
    return new NextResponse(svg, {
      status: 200,
      headers: {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'no-store', // QR passes are live credentials
      },
    });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'QR render failed', 500);
  }
}
