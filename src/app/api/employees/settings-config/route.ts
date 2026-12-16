import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { ensureSchemaSynced } from '@/lib/schema-sync';

// §4.1 / §4.2 — GET the employee settings (mandatory fields config + Employee ID format)
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const settings = await db.setting.findMany({
      where: {
        OR: [
          { key: { startsWith: 'employee_' } },
        ],
      },
    });

    const config: Record<string, unknown> = {};
    for (const s of settings) {
      try {
        config[s.key] = JSON.parse(s.value);
      } catch {
        config[s.key] = s.value;
      }
    }

    return NextResponse.json({ settings: config });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[settings-config GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §4.1 / §4.2 — POST: persist employee settings (mandatory fields + Employee ID format)
export async function POST(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'super_admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
    }

    const body = await request.json();
    const { key, value, category } = body as { key: string; value: unknown; category?: string };

    if (!key) {
      return NextResponse.json({ error: 'Missing key' }, { status: 400 });
    }
    if (!auth.tenantId) {
      return NextResponse.json({ error: 'Tenant ID required' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const valueStr = typeof value === 'string' ? value : JSON.stringify(value);
    const cat = category || 'employee';

    // Upsert the setting (find by key + tenantId)
    const existing = await db.setting.findFirst({ where: { key, tenantId: auth.tenantId } });
    if (existing) {
      await db.setting.update({ where: { id: existing.id }, data: { value: valueStr, category: cat } });
    } else {
      await db.setting.create({
        data: {
          key,
          value: valueStr,
          category: cat,
          dataType: typeof value === 'object' ? 'json' : typeof value,
          tenantId: auth.tenantId,
        },
      });
    }

    return NextResponse.json({ ok: true, message: `Setting "${key}" saved` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[settings-config POST] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
