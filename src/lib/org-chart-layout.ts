/**
 * feat(org-chart) — pure, framework-free helpers behind the /org-chart page.
 *
 *   buildOrgTree()      flat employee list → reporting tree (roots, cycle guard)
 *   layoutOrgTree()     tidy top-down layout: subtree widths, x/y per card
 *   layoutByDepartment() department view: one section per department, cards stacked
 *   filterTree()        keep the nodes matching a predicate + their management chain
 *   searchContext()     matching people + ancestors + direct reports (and the rest dimmed)
 *
 * Everything here is deterministic and side-effect free so it can be unit
 * checked with Bun directly (`bun -e "import ... from './src/lib/org-chart-layout'"`).
 */

export interface OrgPersonLike {
  id: string;
  reportingManagerId: string | null;
}

export interface OrgTreeNode<T> {
  id: string;
  person: T;
  /** 0 for roots */
  depth: number;
  children: OrgTreeNode<T>[];
}

export interface OrgLayoutOptions {
  cardWidth: number;
  cardHeight: number;
  /** horizontal gap between sibling cards */
  siblingGap: number;
  /** vertical distance between the top of a parent card and the top of its children */
  rowGap: number;
  /** horizontal gap between independent roots */
  rootGap: number;
  /** empty margin around the drawing */
  padding: number;
}

export const ORG_CHART_DEFAULTS: OrgLayoutOptions = {
  cardWidth: 270,
  cardHeight: 70,
  siblingGap: 24,
  rowGap: 150,
  rootGap: 60,
  padding: 40,
};

/** Hard cap on reporting-line depth — protects the recursive walks from bad data. */
const MAX_DEPTH = 60;

export interface LaidOutNode<T> {
  id: string;
  person: T;
  depth: number;
  /** top-left of the card, in layout units */
  x: number;
  y: number;
  width: number;
  height: number;
  /** horizontal extent of this node plus all of its descendants */
  subtreeWidth: number;
  children: LaidOutNode<T>[];
  parent: LaidOutNode<T> | null;
  /** number of direct reports (also available when the subtree is collapsed) */
  reportCount: number;
}

export interface OrgTreeLayout<T> {
  roots: LaidOutNode<T>[];
  /** every node in depth-first order */
  nodes: LaidOutNode<T>[];
  byId: Map<string, LaidOutNode<T>>;
  width: number;
  height: number;
  /** number of levels (0 for an empty tree) */
  depth: number;
  options: OrgLayoutOptions;
}

/**
 * Build the reporting tree from a flat list.
 *
 * Root rules: reportingManagerId is null, points outside the list, or points at
 * the person themself (self-manager). Reporting loops (A → B → A) are broken
 * by promoting the loop member that comes first in the input to a root, so a
 * cycle degrades into one connected tree instead of scattering its members.
 * Children keep the input order (the API sorts by first name).
 */
export function buildOrgTree<T extends OrgPersonLike>(persons: T[]): OrgTreeNode<T>[] {
  if (persons.length === 0) return [];

  const byId = new Map<string, T>();
  for (const p of persons) if (!byId.has(p.id)) byId.set(p.id, p);
  const order = new Map<string, number>();
  persons.forEach((p, i) => { if (!order.has(p.id)) order.set(p.id, i); });

  // Pass 1 — definite roots (no manager / unknown manager / self-manager).
  const rootIds: string[] = [];
  const placed = new Set<string>();
  for (const p of persons) {
    if (!byId.has(p.id) || placed.has(p.id)) continue;
    const mid = p.reportingManagerId;
    if (!mid || mid === p.id || !byId.has(mid)) {
      rootIds.push(p.id);
      placed.add(p.id);
    }
  }

  // Pass 2 — everyone else must reach a placed node going UP. If the walk
  // revisits a node, the person hangs off (or sits inside) a reporting loop:
  // promote the loop member with the lowest input index to a root.
  for (const p of persons) {
    if (placed.has(p.id)) continue;
    const path: string[] = [];
    const seen = new Set<string>([p.id]);
    let cursor = p.reportingManagerId;
    let cycle: string[] | null = null;
    let guard = 0;
    while (cursor && byId.has(cursor) && guard++ <= persons.length) {
      if (placed.has(cursor)) break;
      if (seen.has(cursor)) {
        cycle = cursor === p.id ? [p.id, ...path] : path.slice(path.indexOf(cursor));
        break;
      }
      seen.add(cursor);
      path.push(cursor);
      cursor = byId.get(cursor)!.reportingManagerId;
    }
    if (cycle) {
      let best = cycle[0];
      for (const id of cycle) if ((order.get(id) ?? 0) < (order.get(best) ?? 0)) best = id;
      rootIds.push(best);
      placed.add(best);
    }
  }

  // Children index: every non-root person hangs under their manager.
  const childrenOf = new Map<string, string[]>();
  const rootSet = new Set(rootIds);
  for (const p of persons) {
    if (rootSet.has(p.id)) continue;
    const mid = p.reportingManagerId;
    if (!mid || !byId.has(mid)) continue;
    const list = childrenOf.get(mid);
    if (list) list.push(p.id);
    else childrenOf.set(mid, [p.id]);
  }

  // Depth-first assembly with a visited set (belt and braces against cycles).
  const visited = new Set<string>();
  const toNode = (id: string, depth: number): OrgTreeNode<T> => {
    visited.add(id);
    const kids = (childrenOf.get(id) || []).filter((cid) => !visited.has(cid));
    const node: OrgTreeNode<T> = { id, person: byId.get(id)!, depth, children: [] };
    if (depth < MAX_DEPTH) node.children = kids.map((cid) => toNode(cid, depth + 1));
    else for (const cid of kids) visited.add(cid);
    return node;
  };
  const roots = rootIds.map((id) => toNode(id, 0));

  // Anything still unvisited (should not happen) is surfaced as a root rather
  // than silently dropped.
  for (const p of persons) {
    if (!visited.has(p.id)) {
      visited.add(p.id);
      roots.push({ id: p.id, person: p, depth: 0, children: [] });
    }
  }
  return roots;
}

/** Total number of nodes in a tree. */
export function countTreeNodes<T>(nodes: OrgTreeNode<T>[]): number {
  let n = 0;
  const walk = (list: OrgTreeNode<T>[]) => {
    for (const node of list) { n += 1; walk(node.children); }
  };
  walk(nodes);
  return n;
}

/**
 * Classic tidy top-down layout.
 *
 * Post-order pass: a node's subtree width is its card width or the sum of its
 * children's subtree widths plus sibling gaps, whichever is larger. Pre-order
 * pass: children are laid out left-to-right under the parent's slot and the
 * parent card is centred over them. Rows are `rowGap` apart; independent roots
 * sit on one top row separated by `rootGap`, centred as a group.
 */
export function layoutOrgTree<T>(
  roots: OrgTreeNode<T>[],
  options: Partial<OrgLayoutOptions> = {},
): OrgTreeLayout<T> {
  const opts = { ...ORG_CHART_DEFAULTS, ...options };
  const byId = new Map<string, LaidOutNode<T>>();
  const nodes: LaidOutNode<T>[] = [];

  // Convert to mutable layout nodes (keeps the input tree untouched).
  const convert = (node: OrgTreeNode<T>, parent: LaidOutNode<T> | null): LaidOutNode<T> => {
    const ln: LaidOutNode<T> = {
      id: node.id,
      person: node.person,
      depth: node.depth,
      x: 0,
      y: 0,
      width: opts.cardWidth,
      height: opts.cardHeight,
      subtreeWidth: opts.cardWidth,
      children: [],
      parent,
      reportCount: node.children.length,
    };
    ln.children = node.children.map((c) => convert(c, ln));
    return ln;
  };
  const layoutRoots = roots.map((r) => convert(r, null));

  // Post-order: subtree widths.
  const measure = (node: LaidOutNode<T>): number => {
    if (node.children.length === 0) {
      node.subtreeWidth = opts.cardWidth;
    } else {
      let sum = 0;
      for (const c of node.children) sum += measure(c);
      sum += opts.siblingGap * (node.children.length - 1);
      node.subtreeWidth = Math.max(opts.cardWidth, sum);
    }
    return node.subtreeWidth;
  };
  let totalWidth = 0;
  for (const r of layoutRoots) totalWidth += measure(r);
  if (layoutRoots.length > 1) totalWidth += opts.rootGap * (layoutRoots.length - 1);

  // Pre-order: positions.
  let maxDepth = 0;
  const place = (node: LaidOutNode<T>, left: number) => {
    node.x = left + (node.subtreeWidth - node.width) / 2;
    node.y = opts.padding + node.depth * opts.rowGap;
    if (node.depth > maxDepth) maxDepth = node.depth;
    nodes.push(node);
    byId.set(node.id, node);
    let cursor = left;
    for (const c of node.children) {
      place(c, cursor);
      cursor += c.subtreeWidth + opts.siblingGap;
    }
  };
  // Roots sit on one top row, left to right, separated by rootGap.
  let cursor = opts.padding;
  for (const r of layoutRoots) {
    place(r, cursor);
    cursor += r.subtreeWidth + opts.rootGap;
  }

  const height = layoutRoots.length === 0 ? 0 : opts.padding * 2 + maxDepth * opts.rowGap + opts.cardHeight;
  const width = layoutRoots.length === 0 ? 0 : totalWidth + opts.padding * 2;
  return { roots: layoutRoots, nodes, byId, width, height, depth: layoutRoots.length === 0 ? 0 : maxDepth + 1, options: opts };
}

/**
 * Prune a tree to the nodes for which `keep` is true, plus every ancestor of
 * such a node (so the management chain above a filtered department stays
 * visible and the tree remains connected). Returns new node objects.
 */
export function filterTree<T>(roots: OrgTreeNode<T>[], keep: (person: T) => boolean): OrgTreeNode<T>[] {
  const walk = (list: OrgTreeNode<T>[]): OrgTreeNode<T>[] => {
    const out: OrgTreeNode<T>[] = [];
    for (const node of list) {
      const kids = walk(node.children);
      if (keep(node.person) || kids.length > 0) out.push({ ...node, children: kids });
    }
    return out;
  };
  return walk(roots);
}

/**
 * Collapse the subtrees below every id in `collapsed` (their cards stay, with
 * `reportCount` intact so the badge can show "+n"); everything else is kept.
 */
export function collapseTree<T>(roots: OrgTreeNode<T>[], collapsed: Set<string>): OrgTreeNode<T>[] {
  if (collapsed.size === 0) return roots;
  const walk = (list: OrgTreeNode<T>[]): OrgTreeNode<T>[] =>
    list.map((node) => (collapsed.has(node.id) ? { ...node, children: [] } : { ...node, children: walk(node.children) }));
  return walk(roots);
}

export interface SearchContext {
  /** direct hits */
  matches: Set<string>;
  /** ancestors + direct reports of a hit (kept for context, drawn dimmed) */
  context: Set<string>;
  /** matches ∪ context */
  visible: Set<string>;
}

/**
 * Resolve a search: hits plus their ancestors (walking reportingManagerId)
 * and their direct reports. People outside `visible` are pruned once the query
 * is long enough; people in `context` are drawn dimmed.
 */
export function searchContext<T extends OrgPersonLike>(persons: T[], isMatch: (person: T) => boolean): SearchContext {
  const matches = new Set<string>();
  for (const p of persons) if (isMatch(p)) matches.add(p.id);
  const context = new Set<string>();
  if (matches.size > 0) {
    const byId = new Map(persons.map((p) => [p.id, p] as const));
    // ancestors
    for (const id of matches) {
      const seen = new Set<string>([id]);
      let cursor = byId.get(id)?.reportingManagerId ?? null;
      let guard = 0;
      while (cursor && byId.has(cursor) && !seen.has(cursor) && guard++ <= persons.length) {
        context.add(cursor);
        seen.add(cursor);
        cursor = byId.get(cursor)!.reportingManagerId;
      }
    }
    // direct reports
    for (const p of persons) {
      if (p.reportingManagerId && matches.has(p.reportingManagerId)) context.add(p.id);
    }
  }
  const visible = new Set<string>([...matches, ...context]);
  return { matches, context, visible };
}

export interface DepartmentSection {
  key: string;
  label: string;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DepartmentLayout<T> {
  nodes: LaidOutNode<T>[];
  sections: DepartmentSection[];
  width: number;
  height: number;
}

export interface DepartmentLayoutOptions {
  cardWidth: number;
  cardHeight: number;
  /** vertical gap between stacked cards */
  cardGap: number;
  /** gap between department columns */
  columnGap: number;
  /** height reserved for the department header */
  headerHeight: number;
  /** columns wrap into a new row beyond this width */
  maxRowWidth: number;
  padding: number;
}

export const DEPARTMENT_DEFAULTS: DepartmentLayoutOptions = {
  cardWidth: ORG_CHART_DEFAULTS.cardWidth,
  cardHeight: ORG_CHART_DEFAULTS.cardHeight,
  cardGap: 12,
  columnGap: 28,
  headerHeight: 40,
  maxRowWidth: 1560,
  padding: 40,
};

/**
 * Department view: one column per department (header: name + count) with that
 * department's cards stacked below. Columns flow left → right and wrap into a
 * new row once `maxRowWidth` is reached. Input order is preserved inside a
 * column; departments are ordered by first appearance (sorted by name).
 */
export function layoutByDepartment<T extends OrgPersonLike & { department: string | null }>(
  persons: T[],
  options: Partial<DepartmentLayoutOptions> = {},
): DepartmentLayout<T> {
  const opts = { ...DEPARTMENT_DEFAULTS, ...options };
  const groups = new Map<string, T[]>();
  for (const p of persons) {
    const key = p.department?.trim() || 'Unassigned';
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  const keys = Array.from(groups.keys()).sort((a, b) => (a === 'Unassigned' ? 1 : b === 'Unassigned' ? -1 : a.localeCompare(b)));

  const nodes: LaidOutNode<T>[] = [];
  const sections: DepartmentSection[] = [];
  const columnWidth = opts.cardWidth;
  let cursorX = opts.padding;
  let cursorY = opts.padding;
  let rowHeight = 0;
  let maxX = opts.padding;

  for (const key of keys) {
    const members = groups.get(key)!;
    const bodyHeight = members.length * opts.cardHeight + Math.max(0, members.length - 1) * opts.cardGap;
    const sectionHeight = opts.headerHeight + bodyHeight;
    if (cursorX > opts.padding && cursorX + columnWidth - opts.padding > opts.maxRowWidth) {
      cursorX = opts.padding;
      cursorY += rowHeight + opts.columnGap;
      rowHeight = 0;
    }
    sections.push({ key, label: key, count: members.length, x: cursorX, y: cursorY, width: columnWidth, height: sectionHeight });
    let cardY = cursorY + opts.headerHeight;
    for (const p of members) {
      nodes.push({
        id: p.id,
        person: p,
        depth: 0,
        x: cursorX,
        y: cardY,
        width: opts.cardWidth,
        height: opts.cardHeight,
        subtreeWidth: opts.cardWidth,
        children: [],
        parent: null,
        reportCount: 0,
      });
      cardY += opts.cardHeight + opts.cardGap;
    }
    rowHeight = Math.max(rowHeight, sectionHeight);
    cursorX += columnWidth + opts.columnGap;
    maxX = Math.max(maxX, cursorX - opts.columnGap);
  }

  const width = keys.length === 0 ? 0 : maxX + opts.padding;
  const height = keys.length === 0 ? 0 : cursorY + rowHeight + opts.padding;
  return { nodes, sections, width, height };
}

/** Two-letter initials for the avatar circle ("Priya Nair" → "PN"). */
export function initialsOf(firstName: string, lastName: string, fallback = ''): string {
  const raw = `${firstName || ''} ${lastName || ''}`.trim() || fallback || '?';
  const parts = raw.split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] || '?';
  const b = parts.length > 1 ? parts[parts.length - 1][0] : (parts[0]?.[1] || '');
  return (a + b).toUpperCase();
}

/** Deterministic pastel palette index for a person (stable across renders). */
export const AVATAR_PALETTES: Array<{ bg: string; fg: string }> = [
  { bg: '#d1fae5', fg: '#065f46' }, // mint
  { bg: '#ede9fe', fg: '#5b21b6' }, // lavender
  { bg: '#ffedd5', fg: '#9a3412' }, // peach
  { bg: '#e0f2fe', fg: '#075985' }, // sky
  { bg: '#ffe4e6', fg: '#9f1239' }, // rose
  { bg: '#fef9c3', fg: '#854d0e' }, // yellow
];

export function paletteIndexFor(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return hash % AVATAR_PALETTES.length;
}

/** Truncate text to `max` characters with an ellipsis (chars, not pixels). */
export function truncateText(text: string, max: number): string {
  const s = (text || '').trim();
  if (s.length <= max) return s;
  return s.slice(0, Math.max(1, max - 1)).trimEnd() + '…';
}

export const TEXT_LIMITS = { name: 24, designation: 28, department: 30 } as const;

export const ZOOM_MIN = 50;
export const ZOOM_MAX = 150;
export const ZOOM_STEP = 10;
export const ZOOM_DEFAULT = 100;

export function clampZoom(value: number): number {
  const stepped = Math.round(value / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, stepped));
}

export function nextZoom(current: number, direction: 1 | -1): number {
  return clampZoom(current + direction * ZOOM_STEP);
}
