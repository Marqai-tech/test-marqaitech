/**
 * Preview proxy — serves the PRODUCTION 3boxes-hrms app on localhost:3000
 * so the sandbox preview panel can render it (strips X-Frame-Options).
 */
const TARGET = 'https://3boxes-hrms-psi.vercel.app';

const HOP = new Set([
  'host', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'accept-encoding', 'content-length',
]);

Bun.serve({
  port: 3000,
  idleTimeout: 60,
  async fetch(req) {
    const url = new URL(req.url);
    const upstream = TARGET + url.pathname + url.search;

    const fwd = new Headers();
    for (const [k, v] of req.headers) {
      if (HOP.has(k.toLowerCase())) continue;
      fwd.set(k, v);
    }

    const method = req.method;
    const body = method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer();

    let res: Response;
    try {
      res = await fetch(upstream, {
        method,
        headers: fwd,
        body,
        redirect: 'manual',
      });
    } catch (e) {
      return new Response('proxy upstream error: ' + (e as Error).message, { status: 502 });
    }

    const out = new Headers();
    for (const [k, v] of res.headers) {
      const lk = k.toLowerCase();
      if (lk === 'set-cookie') continue; // handled below
      if (['x-frame-options', 'content-security-policy', 'content-encoding', 'strict-transport-security'].includes(lk)) continue;
      if (lk === 'location') {
        out.set('location', v.replace(TARGET, ''));
        continue;
      }
      out.set(k, v);
    }
    const cookies = res.headers.getSetCookie?.() ?? [];
    for (const c of cookies) out.append('set-cookie', c);

    return new Response(res.body, { status: res.status, headers: out });
  },
});

console.log('[preview-proxy] listening on :3000 ->', TARGET);
