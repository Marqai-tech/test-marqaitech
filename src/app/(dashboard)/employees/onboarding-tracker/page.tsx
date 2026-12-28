'use client';
/**
 * HR Onboarding Tracker — list page.
 *
 * BUG_416/469 — selecting a joiner no longer opens an inline panel / narrow
 * side drawer: every row navigates to the FULL detail page
 * (/employees/onboarding-tracker/[employeeId]) that carries a "Back to list".
 * All section verification lives there (see [employeeId]/page.tsx).
 */
import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import type { ChangeEvent, MouseEvent } from 'react';
import {
  Icon, Avatar, Badge, Btn, PageHeader, Card, Input, Select, Grid, Tabs, toast,
  getAuthHeaders, apiUrl,
} from '@/components/emp-ui';
import '../emp-styles.css';
import {
  type Joiner,
  type LifecycleStatus,
  LIFECYCLE_LABELS,
  LIFECYCLE_TONES,
  stageToLifecycle,
  fmtDate,
} from './_meta';

export default function OnboardingTrackerPage() {
  const router = useRouter();
  const [joiners, setJoiners] = useState<Joiner[]>([]);
  const [bucket, setBucket] = useState<string>('All');
  const [filter, setFilter] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  // "Loading" is derived: the latest refresh (refreshKey) has not landed yet.
  // Starts at -1 so the first paint is a spinner without a sync setState.
  const [loadedKey, setLoadedKey] = useState(-1);
  const loading = loadedKey !== refreshKey;

  // BUG_416/469 — a full page (with "Back to list"), never a narrow drawer.
  const openDetail = (id: string) =>
    router.push(`/employees/onboarding-tracker/${encodeURIComponent(id)}`);

  // Fetch joiners whenever refreshKey changes
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/employees/onboarding-tracker?limit=100'), { headers: getAuthHeaders() })
      .then((r) => r.json().catch(() => ({})))
      .then((json: { joiners?: Joiner[] }) => {
        if (cancelled) return;
        setJoiners(json.joiners || []);
      })
      .catch(() => { /* leave empty */ })
      .finally(() => { if (!cancelled) setLoadedKey(refreshKey); });
    return () => { cancelled = true; };
  }, [refreshKey]);

  // Decorate each joiner with a lifecycleStatus (from API if available, else
  // derived from the legacy `stage` field).
  const joinersWithLc = useMemo(
    () =>
      joiners.map((j) => ({
        ...j,
        lifecycleStatus:
          (j.lifecycleStatus as LifecycleStatus | undefined) ||
          stageToLifecycle(j.stage, typeof j.invited === 'string' ? j.invited : undefined),
      })),
    [joiners],
  );

  const count = (k: LifecycleStatus): number =>
    joinersWithLc.filter((j) => j.lifecycleStatus === k).length;

  const stats: { label: string; value: number; tone: string; sub: string }[] = [
    {
      label: 'Pending Joining',
      value: count('pending_joining') + count('invitation_sent'),
      tone: 'blue',
      sub: 'Invited / awaiting acceptance',
    },
    {
      label: 'In Progress',
      value: count('profile_in_progress'),
      tone: 'blue',
      sub: 'Employee filling profile',
    },
    {
      label: 'Awaiting HR Verification',
      value:
        count('submitted_for_verification') +
        count('verification_in_progress') +
        count('resubmitted'),
      tone: 'amber',
      sub: 'Submitted by employee',
    },
    {
      label: 'Needs Correction',
      value: count('needs_correction'),
      tone: 'red',
      sub: 'Sent back to employee',
    },
    {
      label: 'Pending Approval',
      value: count('pending_approval'),
      tone: 'purple',
      sub: 'Activation approval chain',
    },
    {
      label: 'Activated',
      value: count('active'),
      tone: 'green',
      sub: 'Onboarding complete',
    },
  ];

  // High-level bucket tabs (in addition to the detailed lifecycle Select filter)
  const bucketTabs: [string, number][] = [
    ['All', joinersWithLc.length],
    ['Awaiting Verification',
      count('submitted_for_verification') + count('verification_in_progress') + count('resubmitted')],
    ['Needs Correction', count('needs_correction')],
    ['In Approval', count('pending_approval')],
    ['Activated', count('active')],
  ];

  const inBucket = (lc: LifecycleStatus): boolean => {
    if (bucket === 'All') return true;
    if (bucket === 'Awaiting Verification')
      return ['submitted_for_verification', 'verification_in_progress', 'resubmitted'].includes(lc);
    if (bucket === 'Needs Correction') return lc === 'needs_correction';
    if (bucket === 'In Approval') return lc === 'pending_approval';
    if (bucket === 'Activated') return lc === 'active';
    return true;
  };

  const filterOptions = ['All', ...Object.values(LIFECYCLE_LABELS)];

  const filteredList = useMemo(() => {
    const lower = search.trim().toLowerCase();
    return joinersWithLc.filter((j) => {
      const lc = j.lifecycleStatus as LifecycleStatus;
      if (!inBucket(lc)) return false;
      if (filter !== 'All' && LIFECYCLE_LABELS[lc] !== filter) return false;
      if (lower && !(`${j.name} ${j.employeeId}`.toLowerCase().includes(lower))) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinersWithLc, bucket, filter, search]);

  // BUG_428 — rows flagged by the API as sharing a mobile / email / name.
  const duplicateCount = filteredList.filter((j) => !!j.duplicateOf).length;

  return (
    <div className="content-in">
      <PageHeader
        icon="userCheck"
        title="Onboarding Tracker"
        sub="Verify what new joiners filled in ESS, send corrections back section-by-section, and route through the activation approval chain (§6, §7, §9)"
        actions={
          <>
            <Btn icon="download" onClick={() => toast('Exporting onboarding tracker…', 'blue')}>
              Export
            </Btn>
            <Btn variant="primary" icon="userPlus" onClick={() => router.push('/employees/add')}>
              Add Employee
            </Btn>
          </>
        }
      />

      <Grid cols={6} gap={12} style={{ marginBottom: 16 }}>
        {stats.map((s) => (
          <div key={s.label} className={`stat st-${s.tone}`}>
            <span>{s.label}</span>
            <b>{s.value}</b>
            <small>{s.sub}</small>
          </div>
        ))}
      </Grid>

      <Card
        pad={false}
        title="New joiners"
        sub={`${joinersWithLc.length} employees in onboarding`}
        actions={
          <div className="row g8 wrap">
            <Input
              placeholder="Search by name / ID…"
              value={search}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setSearch(e.target.value)}
              style={{ height: 32, width: 220 }}
            />
            <Select
              options={filterOptions}
              defaultValue={filter}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setFilter(e.target.value)}
              placeholder="All statuses"
            />
            <Btn small icon="sliders" onClick={() => setRefreshKey((k) => k + 1)} disabled={loading}>
              Refresh
            </Btn>
          </div>
        }
      >
        <Tabs tabs={bucketTabs} value={bucket} onChange={setBucket} />

        {/* BUG_428 — duplicates found by the API are summarised here. */}
        {duplicateCount > 0 && (
          <div className="warn" style={{ margin: '12px 16px 0' }}>
            <Icon name="alert" size={15} />
            <div>
              {duplicateCount} joiner{duplicateCount === 1 ? '' : 's'} share{duplicateCount === 1 ? 's' : ''} a mobile number, email or name with another record —
              {' '}open the joiner to compare and remove the duplicate.
            </div>
          </div>
        )}

        {loading ? (
          <div className="center muted" style={{ padding: 60, textAlign: 'center' }}>
            <div
              style={{
                width: 36,
                height: 36,
                border: '3px solid #eef2f0',
                borderTopColor: '#16a34a',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
                margin: '0 auto 12px',
              }}
            />
            Loading onboarding tracker…
          </div>
        ) : filteredList.length === 0 ? (
          <div className="empty-st">
            <Icon name="userCheck" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No new joiners in this stage.</div>
            <div className="muted xs">
              Add employees and they&apos;ll appear here for onboarding verification.
            </div>
          </div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Joiner</th>
                  <th>Dept · Desig</th>
                  <th>Joining</th>
                  <th>Manager</th>
                  <th>Lifecycle</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {filteredList.map((j) => {
                  const lc = j.lifecycleStatus as LifecycleStatus;
                  // BUG_474 — "Activated" only once the lifecycle is active (the
                  // legacy `status` column / hrApproved flag may be set earlier).
                  const activated = lc === 'active';
                  const dup = j.duplicateOf;
                  return (
                    <tr
                      key={j.id}
                      className="click"
                      onClick={() => openDetail(j.id)}
                    >
                      <td>
                        <div className="row g10">
                          <Avatar name={j.name} photo={typeof j.photoUrl === 'string' ? j.photoUrl : undefined} />
                          <div>
                            <div className="strong">{j.name}</div>
                            <div className="muted xs mono">{j.employeeId}</div>
                            {/* BUG_428 — same mobile / email / name as another record */}
                            {dup && (
                              <div className="mt4">
                                <span
                                  className="badge b-red"
                                  title={`Possible duplicate — same ${dup.field === 'name' ? 'name' : dup.field === 'email' ? 'email' : 'mobile number'} as ${dup.name} (${dup.employeeId})`}
                                style={{ cursor: 'help' }}
                                >
                                  Possible duplicate
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="xs">
                        {j.dept}
                        <div className="muted">{j.desig}</div>
                      </td>
                      <td className="xs">{fmtDate(j.doj)}</td>
                      <td className="xs">{j.mgr}</td>
                      <td>
                        <Badge tone={LIFECYCLE_TONES[lc]}>{LIFECYCLE_LABELS[lc]}</Badge>
                        <div className="mt4">
                          {/* BUG_417 / BUG_062 — business wording instead of the internal
                              "HR flag 0 / 1": Activated = ESS access enabled; Not
                              Activated = opens once HR approves the profile. */}
                          <span
                            className="ot-hrflag"
                            title={activated ? 'Activated — ESS access enabled' : 'Not activated yet — ESS access opens once HR approves the profile'}
                            style={{
                              display: 'inline-flex', alignItems: 'center', gap: 4,
                              fontSize: 10, fontWeight: 600, padding: '1px 7px', borderRadius: 999,
                              background: activated ? '#dcfce7' : '#f1f5f3',
                              color: activated ? '#15803d' : '#64748b',
                            }}
                          >
                            {activated ? 'Activated' : 'Not Activated'}
                          </span>
                        </div>
                      </td>
                      <td className="xs" style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                        {/* BUG_416/469 — explicit affordance: the joiner opens on a
                            full page with "Back to list". */}
                        <Btn small icon="right" onClick={(e: MouseEvent<HTMLButtonElement>) => { e.stopPropagation(); openDetail(j.id); }}>
                          Open
                        </Btn>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="muted xs" style={{ marginTop: 10 }}>
        Select a joiner to open their Profile Sections on a full page — verify, send back for correction or approve and activate.
      </div>
    </div>
  );
}
