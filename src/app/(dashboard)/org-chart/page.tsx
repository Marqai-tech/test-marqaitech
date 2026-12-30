'use client';

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type SyntheticEvent,
} from 'react';
import toast from 'react-hot-toast';
import { Icon, getAuthHeaders } from '@/components/emp-ui';
import {
  AVATAR_PALETTES,
  TEXT_LIMITS,
  ZOOM_DEFAULT,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  buildOrgTree,
  clampZoom,
  collapseTree,
  filterTree,
  initialsOf,
  layoutByDepartment,
  layoutOrgTree,
  nextZoom,
  paletteIndexFor,
  searchContext,
  truncateText,
  type LaidOutNode,
  type OrgTreeLayout,
  type OrgTreeNode,
} from '@/lib/org-chart-layout';
import './org-chart.css';

/* ── Types ──────────────────────────────────────────────────────────────── */

/** Shape returned by GET /api/employees/org-chart (one entry per active employee). */
interface OrgPerson {
  id: string;
  employeeId: string;
  name: string;
  firstName: string;
  lastName: string;
  designation: string | null;
  department: string | null;
  branch: string | null;
  avatarUrl: string | null;
  reportingManagerId: string | null;
  status: string;
}

type Tree = OrgTreeNode<OrgPerson>[];
type ViewMode = 'hierarchy' | 'department';

/* ── Chart geometry (layout units = px at 100%) ─────────────────────────── */

const CARD_W = 270;
const CARD_H = 70;
/** report-count badge: 18px circle, 10px under the card */
const BADGE_R = 9;
const BADGE_GAP = 10;
/** vertical stub from the badge down to the horizontal connector bus */
const BUS_DROP = 24;
/** empty margin around the drawing inside the scroll container */
const STAGE_PAD = 24;
const ALL = '';
const EMPTY_SET: ReadonlySet<string> = new Set();

/* ── Small helpers ──────────────────────────────────────────────────────── */

function uniqueSorted(values: Array<string | null>): string[] {
  const set = new Set<string>();
  for (const v of values) if (v && v.trim()) set.add(v.trim());
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/** Every whitespace-separated token of the query must appear somewhere on the card. */
function matchesQuery(p: OrgPerson, q: string): boolean {
  const hay = `${p.name} ${p.employeeId} ${p.designation || ''} ${p.department || ''} ${p.branch || ''}`.toLowerCase();
  return q
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => hay.includes(token));
}

function hideBrokenImage(e: SyntheticEvent<SVGImageElement>) {
  // initials circle underneath stays visible as the fallback
  e.currentTarget.style.display = 'none';
}

/** Downscale a photo blob to a small square data URL (for PNG export). */
function downscaleToDataUrl(blob: Blob, size: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d');
        if (!ctx) throw new Error('canvas unavailable');
        ctx.drawImage(img, 0, 0, size, size);
        resolve(c.toDataURL('image/png'));
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('image decode failed'));
    };
    img.src = url;
  });
}

/**
 * An <img>-loaded SVG cannot fetch external resources, so avatar <image>
 * hrefs (the /api/employees/{id}/photo endpoint) are inlined as data URLs
 * before serialisation. Photos that cannot be fetched are dropped and the
 * initials circle drawn underneath becomes the visible fallback.
 */
async function inlineAvatarsForExport(svg: SVGSVGElement) {
  const images = Array.from(svg.querySelectorAll('image[data-avatar]'));
  await Promise.all(
    images.map(async (image) => {
      const src = image.getAttribute('href') || '';
      try {
        const res = await fetch(src);
        if (!res.ok) throw new Error(`photo ${res.status}`);
        const dataUrl = await downscaleToDataUrl(await res.blob(), 80);
        image.setAttribute('href', dataUrl);
      } catch {
        image.remove();
      }
    }),
  );
}

/* ── SVG pieces ─────────────────────────────────────────────────────────── */

interface CardProps {
  node: LaidOutNode<OrgPerson>;
  selected: boolean;
  dimmed: boolean;
  /** badge text (report count, or "+n" when collapsed); null = no badge */
  badge: string | null;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
}

const OrgCard = memo(function OrgCard({ node, selected, dimmed, badge, onSelect, onToggle }: CardProps) {
  const p = node.person;
  const pal = AVATAR_PALETTES[paletteIndexFor(p.id)];
  const initials = initialsOf(p.firstName, p.lastName, p.name);
  const clipId = `oc-clip-${p.id}`;

  const onKey = (e: ReactKeyboardEvent<SVGGElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(p.id);
    }
  };

  return (
    <g
      className="oc-card"
      data-card={p.id}
      transform={`translate(${node.x} ${node.y})`}
      opacity={dimmed ? 0.35 : 1}
      tabIndex={0}
      role="button"
      aria-pressed={selected}
      aria-label={`${p.name}${p.designation ? `, ${p.designation}` : ''}${badge ? `, ${badge.replace('+', '')} direct reports` : ''}`}
      onClick={() => onSelect(p.id)}
      onKeyDown={onKey}
    >
      {/* soft shadow: two faint offset plates (export-safe, no filters) */}
      <rect x={0} y={3} width={CARD_W} height={CARD_H} rx={10} fill="#0f172a" opacity={0.04} />
      <rect x={0} y={1.5} width={CARD_W} height={CARD_H} rx={10} fill="#0f172a" opacity={0.05} />
      <rect
        className="oc-card-bg"
        x={0}
        y={0}
        width={CARD_W}
        height={CARD_H}
        rx={10}
        fill="#ffffff"
        stroke={selected ? '#15803d' : '#e5e7eb'}
        strokeWidth={selected ? 2 : 1}
      />
      {/* avatar: pastel initials circle + photo (clipped) when available */}
      <circle cx={32} cy={35} r={20} fill={pal.bg} />
      <text x={32} y={35} dy=".36em" textAnchor="middle" fontSize={14} fontWeight={700} fill={pal.fg}>
        {initials}
      </text>
      {p.avatarUrl && (
        <image
          href={p.avatarUrl}
          x={12}
          y={15}
          width={40}
          height={40}
          clipPath={`url(#${clipId})`}
          preserveAspectRatio="xMidYMid slice"
          data-avatar="1"
          onError={hideBrokenImage}
        />
      )}
      <text x={64} y={25} fontSize={15} fontWeight={700} fill="#0f172a">
        {truncateText(p.name, TEXT_LIMITS.name)}
      </text>
      <text x={64} y={42} fontSize={13} fill="#64748b">
        {truncateText(p.designation || '—', TEXT_LIMITS.designation)}
      </text>
      <text x={64} y={58} fontSize={12} fontWeight={600} fill="#15803d">
        {truncateText(p.department || 'Unassigned', TEXT_LIMITS.department)}
      </text>
      {badge && (
        <g
          className="oc-badge"
          data-badge={p.id}
          transform={`translate(${CARD_W / 2} ${CARD_H + BADGE_GAP + BADGE_R})`}
          role="button"
          tabIndex={0}
          aria-label={badge.startsWith('+') ? `Expand ${badge.slice(1)} reports` : `Collapse ${badge} reports`}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(p.id);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              onToggle(p.id);
            }
          }}
        >
          <circle r={BADGE_R} fill="#15803d" />
          <text dy=".36em" textAnchor="middle" fontSize={11} fontWeight={700} fill="#ffffff">
            {badge}
          </text>
        </g>
      )}
    </g>
  );
});

/** Elbow connectors: parent bottom → bus (24px below the badge) → each child top. */
function Connectors({ layout }: { layout: OrgTreeLayout<OrgPerson> }) {
  const paths = useMemo(() => {
    const out: string[] = [];
    for (const n of layout.nodes) {
      if (n.children.length === 0) continue;
      const px = n.x + CARD_W / 2;
      const top = n.y + CARD_H;
      const busY = top + BADGE_GAP + BADGE_R * 2 + BUS_DROP;
      const first = n.children[0];
      const last = n.children[n.children.length - 1];
      let d = `M${px} ${top} V${busY} M${first.x + CARD_W / 2} ${busY} H${last.x + CARD_W / 2}`;
      for (const c of n.children) d += ` M${c.x + CARD_W / 2} ${busY} V${c.y}`;
      out.push(d);
    }
    return out;
  }, [layout]);
  return (
    <g fill="none" stroke="#cbd5e1" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
      {paths.map((d, i) => (
        <path key={i} d={d} />
      ))}
    </g>
  );
}

/* ── Page ───────────────────────────────────────────────────────────────── */

/** Fetches the chart nodes; throws an Error with a user-facing message. */
async function fetchOrgNodes(): Promise<OrgPerson[]> {
  const res = await fetch('/api/employees/org-chart', { headers: getAuthHeaders() });
  const data = (await res.json().catch(() => ({}))) as { nodes?: OrgPerson[]; error?: string };
  if (!res.ok) throw new Error(data.error || `Failed to load the org chart (${res.status})`);
  return Array.isArray(data.nodes) ? data.nodes : [];
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'Failed to load the org chart';
}

export default function OrgChartPage() {
  const [nodes, setNodes] = useState<OrgPerson[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [deptFilter, setDeptFilter] = useState(ALL);
  const [branchFilter, setBranchFilter] = useState(ALL);
  const [mode, setMode] = useState<ViewMode>('hierarchy');
  const [zoom, setZoom] = useState(ZOOM_DEFAULT);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [panning, setPanning] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const panRef = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const zoomAnchorRef = useRef<number | null>(null);

  /* ── data ── */
  // Initial load: state is only set after the request settles (never
  // synchronously inside the effect body), and a late response for an
  // unmounted page is ignored.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await fetchOrgNodes();
        if (cancelled) return;
        setError(null);
        setNodes(list);
      } catch (e) {
        if (cancelled) return;
        const msg = errorMessage(e);
        setError(msg);
        toast.error(msg);
        setNodes([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    (async () => {
      try {
        setError(null);
        setNodes(await fetchOrgNodes());
      } catch (e) {
        const msg = errorMessage(e);
        setError(msg);
        toast.error(msg);
        setNodes([]);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  /* ── filters ── */
  const departments = useMemo(() => uniqueSorted(nodes.map((n) => n.department)), [nodes]);
  const branches = useMemo(() => uniqueSorted(nodes.map((n) => n.branch)), [nodes]);
  const q = query.trim();

  const matchesDeptBranch = useCallback(
    (p: OrgPerson) => (!deptFilter || p.department === deptFilter) && (!branchFilter || p.branch === branchFilter),
    [deptFilter, branchFilter],
  );

  const fullTree = useMemo<Tree>(() => buildOrgTree(nodes), [nodes]);

  /** direct reports by manager id (over every loaded person, for the side panel) */
  const reportsOf = useMemo(() => {
    const map = new Map<string, OrgPerson[]>();
    for (const p of nodes) {
      const mid = p.reportingManagerId;
      if (!mid || mid === p.id) continue;
      const list = map.get(mid);
      if (list) list.push(p);
      else map.set(mid, [p]);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return map;
  }, [nodes]);
  const personById = useMemo(() => new Map(nodes.map((n) => [n.id, n] as const)), [nodes]);

  /** search: hits + ancestors + direct reports; short queries only dim */
  const search = useMemo(() => (q ? searchContext(nodes, (p) => matchesQuery(p, q)) : null), [q, nodes]);
  const pruneBySearch = q.length >= 2;

  /** department / branch filter (keeps the management chain) + search pruning */
  const baseTree = useMemo<Tree>(
    () => filterTree(fullTree, (p) => matchesDeptBranch(p) && (!search || !pruneBySearch || search.visible.has(p.id))),
    [fullTree, matchesDeptBranch, search, pruneBySearch],
  );
  /** report counts after filtering but before collapse (drives the badges) */
  const reportCountById = useMemo(() => {
    const map = new Map<string, number>();
    const walk = (list: Tree) => {
      for (const n of list) {
        map.set(n.id, n.children.length);
        walk(n.children);
      }
    };
    walk(baseTree);
    return map;
  }, [baseTree]);
  const shownTree = useMemo<Tree>(() => collapseTree(baseTree, collapsed), [baseTree, collapsed]);
  const hierarchyLayout = useMemo(() => layoutOrgTree(shownTree, { cardWidth: CARD_W, cardHeight: CARD_H }), [shownTree]);

  const deptPersons = useMemo(
    () => nodes.filter((p) => matchesDeptBranch(p) && (!search || !pruneBySearch || search.visible.has(p.id))),
    [nodes, matchesDeptBranch, search, pruneBySearch],
  );
  const deptLayout = useMemo(() => layoutByDepartment(deptPersons, { cardWidth: CARD_W, cardHeight: CARD_H }), [deptPersons]);

  const dimmed = useMemo(
    () => (search ? new Set(nodes.filter((p) => !search.matches.has(p.id)).map((p) => p.id)) : EMPTY_SET),
    [search, nodes],
  );

  const visibleCount = mode === 'hierarchy' ? hierarchyLayout.nodes.length : deptLayout.nodes.length;

  /* ── zoom (keeps the viewport centre anchored) ── */
  const scale = zoom / 100;
  const applyZoom = useCallback(
    (next: number) => {
      const el = scrollRef.current;
      if (el) zoomAnchorRef.current = (el.scrollLeft + el.clientWidth / 2 - STAGE_PAD) / scale;
      setZoom(clampZoom(next));
    },
    [scale],
  );
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = zoomAnchorRef.current;
    if (!el || anchor === null) return;
    zoomAnchorRef.current = null;
    el.scrollLeft = Math.max(0, anchor * scale + STAGE_PAD - el.clientWidth / 2);
  }, [zoom, scale]);

  // Ctrl / Cmd + wheel zooms (plain wheel keeps scrolling)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      applyZoom(zoom + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyZoom, zoom]);

  /* ── drag to pan ── */
  const onCanvasMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as Element | null;
    if (target?.closest?.('[data-card]')) return;
    const el = scrollRef.current;
    if (!el) return;
    panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
    setPanning(true);
  };
  useEffect(() => {
    if (!panning) return;
    const move = (e: MouseEvent) => {
      const el = scrollRef.current;
      const start = panRef.current;
      if (!el || !start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) start.moved = true;
      el.scrollLeft = start.left - dx;
      el.scrollTop = start.top - dy;
    };
    const up = () => {
      const start = panRef.current;
      panRef.current = null;
      setPanning(false);
      if (start && !start.moved) setSelectedId(null); // plain click on empty canvas clears the selection
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [panning]);

  // Escape closes the person panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ── interactions ── */
  const toggleCollapse = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Clicking a card with reports toggles its subtree AND selects it; a card
  // without reports just toggles its selection. The badge toggles only.
  const onCardActivate = useCallback(
    (id: string) => {
      if (mode === 'hierarchy' && (reportCountById.get(id) ?? 0) > 0) {
        toggleCollapse(id);
        setSelectedId(id);
        return;
      }
      setSelectedId((prev) => (prev === id ? null : id));
    },
    [mode, reportCountById, toggleCollapse],
  );

  const scrollCardIntoView = useCallback((id: string) => {
    const el = scrollRef.current?.querySelector(`[data-card="${id}"]`);
    if (el) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }, []);

  /* ── export PNG (SVG → Image → canvas → org-chart.png) ── */
  const exportPng = useCallback(async () => {
    const svg = svgRef.current;
    if (!svg) return;
    setExporting(true);
    try {
      const width = Number(svg.dataset.width || 0);
      const height = Number(svg.dataset.height || 0);
      if (!width || !height) throw new Error('Nothing to export');

      const clone = svg.cloneNode(true) as SVGSVGElement;
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', String(width));
      clone.setAttribute('height', String(height));
      clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
      clone.removeAttribute('class');
      // fonts + canvas background travel with the standalone SVG
      const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
      style.textContent = "text{font-family:Inter,'Noto Sans',system-ui,-apple-system,'Segoe UI',sans-serif}";
      clone.insertBefore(style, clone.firstChild);
      const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bg.setAttribute('x', '0');
      bg.setAttribute('y', '0');
      bg.setAttribute('width', String(width));
      bg.setAttribute('height', String(height));
      bg.setAttribute('fill', '#f8fafc');
      clone.insertBefore(bg, style.nextSibling);

      await inlineAvatarsForExport(clone);

      const xml = new XMLSerializer().serializeToString(clone);
      const svgUrl = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('The chart could not be rasterised'));
        img.src = svgUrl;
      });
      URL.revokeObjectURL(svgUrl);

      // 2x for crisp text, capped so huge charts stay within canvas limits
      const maxDim = Math.max(width, height);
      const outScale = Math.min(2, 16000 / maxDim, Math.sqrt(32e6 / (width * height)) || 1);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * outScale);
      canvas.height = Math.round(height * outScale);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('PNG encoding failed');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'org-chart.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast.success('Org chart exported as PNG');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  }, []);

  /* ── side panel data ── */
  const selectedPerson = selectedId ? personById.get(selectedId) ?? null : null;
  const selectedReports = selectedId ? reportsOf.get(selectedId) ?? [] : [];
  const selectedManager = selectedPerson?.reportingManagerId ? personById.get(selectedPerson.reportingManagerId) ?? null : null;

  const clipIds = useMemo(() => hierarchyLayout.nodes.filter((n) => n.person.avatarUrl).map((n) => n.person.id), [hierarchyLayout]);
  const deptClipIds = useMemo(() => deptLayout.nodes.filter((n) => n.person.avatarUrl).map((n) => n.person.id), [deptLayout]);

  const renderCard = (node: LaidOutNode<OrgPerson>, badge: string | null) => (
    <OrgCard
      key={node.id}
      node={node}
      selected={node.id === selectedId}
      dimmed={dimmed.has(node.id)}
      badge={badge}
      onSelect={onCardActivate}
      onToggle={toggleCollapse}
    />
  );

  return (
    <div className="oc-page">
      {/* ── header ── */}
      <header className="oc-header">
        <div className="oc-header-left">
          <span className="oc-header-icon" aria-hidden="true">
            <Icon name="org" size={22} />
          </span>
          <div>
            <h1>Org Chart</h1>
            <p>Visual reporting structure across the organization</p>
          </div>
        </div>
        <div className="oc-header-right">
          <div className="oc-seg" role="tablist" aria-label="Chart view">
            <button type="button" role="tab" aria-selected={mode === 'hierarchy'} onClick={() => setMode('hierarchy')}>
              Hierarchy
            </button>
            <button type="button" role="tab" aria-selected={mode === 'department'} onClick={() => setMode('department')}>
              Department
            </button>
          </div>
          <button type="button" className="oc-btn" onClick={() => void exportPng()} disabled={exporting || loading || visibleCount === 0}>
            <Icon name="download" size={15} />
            {exporting ? 'Exporting…' : 'Export PNG'}
          </button>
        </div>
      </header>

      {/* ── filters ── */}
      <div className="oc-filters">
        <div className="oc-filters-left">
          <label className="oc-search">
            <Icon name="search" size={15} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a person..."
              aria-label="Find a person"
            />
          </label>
          <div className="oc-select">
            <select value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="Filter by department">
              <option value={ALL}>All departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <Icon name="down" size={14} />
          </div>
          <div className="oc-select">
            <select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} aria-label="Filter by branch">
              <option value={ALL}>All branches</option>
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <Icon name="down" size={14} />
          </div>
        </div>
        <div className="oc-zoom" role="group" aria-label="Zoom">
          <button type="button" className="oc-zoom-btn" onClick={() => applyZoom(nextZoom(zoom, -1))} disabled={zoom <= ZOOM_MIN} aria-label="Zoom out" title="Zoom out">
            <Icon name="zoomOut" size={16} />
          </button>
          <button type="button" className="oc-zoom-val" onClick={() => applyZoom(ZOOM_DEFAULT)} title="Reset zoom to 100%" aria-label={`Zoom ${zoom} percent — reset to 100 percent`}>
            {zoom}%
          </button>
          <button type="button" className="oc-zoom-btn" onClick={() => applyZoom(nextZoom(zoom, 1))} disabled={zoom >= ZOOM_MAX} aria-label="Zoom in" title="Zoom in">
            <Icon name="zoomIn" size={16} />
          </button>
        </div>
      </div>

      {/* ── canvas ── */}
      <div className="oc-canvas-wrap">
        <div
          ref={scrollRef}
          className={`oc-canvas${panning ? ' is-panning' : ''}`}
          onMouseDown={onCanvasMouseDown}
          role="region"
          aria-label="Organization chart canvas. Drag to pan, Control plus scroll to zoom."
        >
          {loading ? (
            <div className="oc-state" role="status">
              <span className="oc-spin" aria-hidden="true" />
              <span>Loading organization chart…</span>
            </div>
          ) : error ? (
            <div className="oc-state" role="alert">
              <Icon name="alert" size={28} />
              <b>Could not load the org chart</b>
              <span>{error}</span>
              <button type="button" className="oc-btn" onClick={reload}>
                <Icon name="refresh" size={15} /> Retry
              </button>
            </div>
          ) : nodes.length === 0 ? (
            <div className="oc-state">
              <Icon name="users" size={28} />
              <b>No employees to show</b>
              <span>Active employees with a reporting manager will appear here.</span>
            </div>
          ) : visibleCount === 0 ? (
            <div className="oc-state">
              <Icon name="search" size={28} />
              <b>No matches</b>
              <span>Try a different name, department or branch.</span>
            </div>
          ) : (
            <div className="oc-stage">
              {mode === 'hierarchy' ? (
                <svg
                  ref={svgRef}
                  className="oc-svg"
                  width={hierarchyLayout.width * scale}
                  height={hierarchyLayout.height * scale}
                  viewBox={`0 0 ${hierarchyLayout.width} ${hierarchyLayout.height}`}
                  data-width={hierarchyLayout.width}
                  data-height={hierarchyLayout.height}
                  role="img"
                  aria-label={`Organization chart, ${visibleCount} people`}
                >
                  <defs>
                    {clipIds.map((id) => (
                      <clipPath key={id} id={`oc-clip-${id}`}>
                        <circle cx={32} cy={35} r={20} />
                      </clipPath>
                    ))}
                  </defs>
                  <Connectors layout={hierarchyLayout} />
                  {hierarchyLayout.nodes.map((n) => {
                    const count = reportCountById.get(n.id) ?? 0;
                    const isCollapsed = count > 0 && n.children.length === 0;
                    return renderCard(n, count > 0 ? (isCollapsed ? `+${count}` : String(count)) : null);
                  })}
                </svg>
              ) : (
                <svg
                  ref={svgRef}
                  className="oc-svg"
                  width={deptLayout.width * scale}
                  height={deptLayout.height * scale}
                  viewBox={`0 0 ${deptLayout.width} ${deptLayout.height}`}
                  data-width={deptLayout.width}
                  data-height={deptLayout.height}
                  role="img"
                  aria-label={`Organization chart by department, ${visibleCount} people`}
                >
                  <defs>
                    {deptClipIds.map((id) => (
                      <clipPath key={id} id={`oc-clip-${id}`}>
                        <circle cx={32} cy={35} r={20} />
                      </clipPath>
                    ))}
                  </defs>
                  {deptLayout.sections.map((s) => (
                    <g key={s.key} transform={`translate(${s.x} ${s.y})`}>
                      <text x={0} y={18} fontSize={14} fontWeight={700} fill="#0f172a">
                        {s.label}
                      </text>
                      <rect x={CARD_W - 34} y={4} width={34} height={18} rx={9} fill="#f1f5f9" />
                      <text x={CARD_W - 17} y={13} dy=".36em" textAnchor="middle" fontSize={11} fontWeight={700} fill="#475569">
                        {s.count}
                      </text>
                      <line x1={0} y1={38.5} x2={CARD_W} y2={38.5} stroke="#e2e8f0" strokeWidth={1} />
                    </g>
                  ))}
                  {deptLayout.nodes.map((n) => renderCard(n, null))}
                </svg>
              )}
            </div>
          )}
        </div>
        {!loading && !error && nodes.length > 0 && (
          <p className="oc-hint oc-canvas-hint" aria-hidden="true">
            Drag to pan · Ctrl + scroll to zoom · click a card for details · click the count badge to collapse
          </p>
        )}

        {/* ── person details ── */}
        {selectedPerson && (
          <aside className="oc-panel" role="complementary" aria-label={`Details for ${selectedPerson.name}`}>
            <button type="button" className="oc-panel-close" onClick={() => setSelectedId(null)} aria-label="Close details">
              <Icon name="x" size={15} />
            </button>
            <div className="oc-panel-head">
              <span
                className="oc-panel-avatar"
                style={{
                  background: AVATAR_PALETTES[paletteIndexFor(selectedPerson.id)].bg,
                  color: AVATAR_PALETTES[paletteIndexFor(selectedPerson.id)].fg,
                }}
              >
                {initialsOf(selectedPerson.firstName, selectedPerson.lastName, selectedPerson.name)}
              </span>
              <div>
                <b>{selectedPerson.name}</b>
                <span>{selectedPerson.designation || '—'}</span>
              </div>
            </div>
            <dl>
              <div>
                <dt>Employee ID</dt>
                <dd>{selectedPerson.employeeId || '—'}</dd>
              </div>
              <div>
                <dt>Department</dt>
                <dd>{selectedPerson.department || '—'}</dd>
              </div>
              <div>
                <dt>Branch</dt>
                <dd>{selectedPerson.branch || '—'}</dd>
              </div>
              <div>
                <dt>Reports to</dt>
                <dd>{selectedManager ? selectedManager.name : '—'}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>{selectedPerson.status === 'on_leave' ? 'On leave' : 'Active'}</dd>
              </div>
            </dl>
            <h4>Direct reports ({selectedReports.length})</h4>
            {selectedReports.length === 0 ? (
              <p className="oc-panel-empty">No direct reports</p>
            ) : (
              <ul>
                {selectedReports.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(r.id);
                        scrollCardIntoView(r.id);
                      }}
                    >
                      <i
                        style={{
                          background: AVATAR_PALETTES[paletteIndexFor(r.id)].bg,
                          color: AVATAR_PALETTES[paletteIndexFor(r.id)].fg,
                        }}
                      >
                        {initialsOf(r.firstName, r.lastName, r.name)}
                      </i>
                      {r.name}
                      <span>{r.designation || ''}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
