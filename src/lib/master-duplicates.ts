/**
 * HRMS_BUG_288 / HRMS_BUG_289 — duplicate master rows (EmployeeMasterItem).
 *
 * Names are unique per tenant and type. Sub departments and employee sub types
 * are unique per parent — the "Department Name" / "Employee Type Name" held in
 * `extra` — so "Logistics" may exist under two different departments but only
 * once under Operations. Keys are case-insensitive and trimmed.
 *
 * Pure helpers (no DB) shared by the API route and the unit check.
 */

/** Human label for the "parent" of a type, used in duplicate messages. */
export const PARENT_LABEL: Record<string, string> = {
  sub_department: 'department',
  employee_sub_type: 'employee type',
};

export function duplicateKeyOf(type: string, name: unknown, extra: unknown): string {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return '';
  const parented = type === 'sub_department' || type === 'employee_sub_type';
  return parented ? `${n}|${String(extra || '').trim().toLowerCase()}` : n;
}

export function duplicateKey(type: string, it: { name?: unknown; extra?: unknown }): string {
  return duplicateKeyOf(type, it.name, it.extra);
}

export interface DuplicateRow { id: string; name: string; code: string | null; extra: string | null; status: string }

/** 409 message for a create/update that collides with an existing row. */
export function duplicateMessage(type: string, one: string, dup: DuplicateRow): string {
  const parent = PARENT_LABEL[type];
  const where = parent && dup.extra ? ` under ${dup.extra}` : '';
  const inactive = String(dup.status || 'active').toLowerCase() === 'inactive';
  const article = /^[aeiou]/i.test(one) ? 'An' : 'A';
  return `${article} ${one} named "${dup.name}"${where} already exists${dup.code ? ` (${dup.code})` : ''}`
    + `${inactive ? ' — it is inactive, so it is hidden from dropdowns. Reactivate it instead of creating a duplicate.' : '.'}`;
}

/**
 * Hides duplicate rows from a list (lowest sortOrder wins; an ACTIVE duplicate
 * wins over an inactive one so the list and the active-only dropdowns agree on
 * the same canonical row). Rows are never deleted — employees keep referencing
 * them. `items` must already be ordered by sortOrder. Returns the kept rows and
 * the number hidden.
 */
export function hideDuplicateMasterItems<T extends { name?: unknown; extra?: unknown; status?: unknown }>(
  type: string,
  items: T[],
): { items: T[]; hidden: number } {
  const keyOf = (it: T) => duplicateKey(type, it);
  const isActive = (it: T) => String(it.status || 'active').toLowerCase() === 'active';
  const canonicalIndex = new Map<string, number>();
  items.forEach((it, idx) => {
    const k = keyOf(it);
    if (!k) return;
    const cur = canonicalIndex.get(k);
    if (cur === undefined) { canonicalIndex.set(k, idx); return; }
    if (!isActive(items[cur]) && isActive(it)) canonicalIndex.set(k, idx);
  });
  let hidden = 0;
  const kept = items.filter((it, idx) => {
    const k = keyOf(it);
    if (!k || canonicalIndex.get(k) === idx) return true;
    hidden++;
    return false;
  });
  return { items: kept, hidden };
}

/** Plain-name de-duplication for dropdown option lists (keeps first occurrence). */
export function uniqueNames<T extends { name?: unknown }>(items: T[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of items) {
    const n = String(it.name || '').trim();
    if (!n) continue;
    const k = n.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}
