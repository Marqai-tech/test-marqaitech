'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 1 — DASHBOARD (mock, rq design system)
// ─────────────────────────────────────────────────────────────

import { CANDIDATES, ACTIVITY, PIPELINE_COUNTS, currentStage, STAGE_LABEL, type StageKey, type ActivityItem } from './data';
import { Card, CardHead, StatusChip, Who, StepDots, Th, Row, cx } from './ui';

const STAGE_TONE: Record<StageKey, string> = {
  invitation: '#8b87a3',
  documents: '#0b6fb8',
  bgv: '#b45309',
  employee: '#7c3aed',
  done: '#0e9f6e',
};

const ACT_ICON: Record<ActivityItem['kind'], { cls: string; emoji: string }> = {
  success: { cls: 'pb-c-ok', emoji: '✔' },
  info: { cls: 'pb-c-info', emoji: 'ℹ' },
  warning: { cls: 'pb-c-warn', emoji: '!' },
  danger: { cls: 'pb-c-bad', emoji: '✕' },
};

export function DashboardScreen({ onNavigate, onSelect }: { onNavigate: (t: string) => void; onSelect: (id: string, t: string) => void }) {
  const total = CANDIDATES.length;
  const n = (f: (c: typeof CANDIDATES[0]) => boolean) => CANDIDATES.filter(f).length;
  const bgvProc = n((c) => c.bgv.status === 'in_process');
  const bgvPass = n((c) => c.bgv.status === 'passed');
  const bgvFail = n((c) => c.bgv.status === 'failed');
  const full = n((c) => c.employee.fullAccess);
  const notFull = n((c) => c.employee.status === 'created' && !c.employee.fullAccess);

  const attention = [
    { id: 'c-08', name: 'Karan Patel', issue: 'BGV failed — employment discrepancy', tone: 'bad' as const },
    { id: 'c-07', name: 'Ananya Iyer', issue: 'PAN Card rejected 3 days ago', tone: 'warn' as const },
    { id: 'c-09', name: 'Vikram Singh', issue: 'Invitation expired — no response', tone: 'warn' as const },
    { id: 'c-04', name: 'Rohan Mehta', issue: '4 documents awaiting your review', tone: 'info' as const },
  ];

  const kpis = [
    { l: 'Hired', v: total, s: 'in preboarding pipeline', ic: '👥', cls: 'pb-c-brand', go: 'invitation' },
    { l: 'BGV In Process', v: bgvProc, s: 'avg turnaround 5–7 days', ic: '⏳', cls: 'pb-c-warn', go: 'bgv' },
    { l: 'BGV Passed', v: bgvPass, s: 'cleared all checks', ic: '✓', cls: 'pb-c-ok', go: 'bgv' },
    { l: 'BGV Failed', v: bgvFail, s: 'needs HR decision', ic: '✕', cls: 'pb-c-bad', go: 'bgv' },
    { l: 'Full Access', v: full, s: 'employee + BGV passed', ic: '🔑', cls: 'pb-c-ok', go: 'employee' },
    { l: 'Not Full Access', v: notFull, s: 'restricted — BGV pending', ic: '🔒', cls: 'pb-c-warn', go: 'employee' },
  ];

  return (
    <div>
      {/* KPI row — 6 approved metrics */}
      <div className="pb-kpis">
        {kpis.map((k) => (
          <div key={k.l} className="pb-kpi" onClick={() => onNavigate(k.go)}>
            <div className="pb-fsec" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div className="l">{k.l}</div>
                  <div className="v">{k.v}</div>
                  <div className="s">{k.s}</div>
                </div>
                <span className={`pb-chip ${k.cls} ic`}>{k.ic}</span>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="pb-grid2" style={{ gridTemplateColumns: 'minmax(0,1fr) 330px' }}>
        <div>
          {/* Pipeline funnel */}
          <Card>
            <CardHead title="Pipeline overview" sub={`Where all ${total} hired candidates currently stand`} ml={<a onClick={() => onNavigate('reports')} style={{ cursor: 'pointer', color: 'var(--pbbrand2)', fontWeight: 600 }}>Full report →</a>} />
            <div className="pb-cbody" style={{ paddingBottom: 12 }}>
              {(Object.keys(STAGE_TONE) as StageKey[]).map((k) => {
                const count = PIPELINE_COUNTS[k];
                const pct = Math.max((count / total) * 100, 6);
                return (
                  <div key={k} className="pb-bar" onClick={() => onNavigate(k === 'done' ? 'employee' : k)}>
                    <span className="t">{STAGE_LABEL[k]}</span>
                    <div className="tr">
                      <div className="fi" style={{ width: `${pct}%`, background: STAGE_TONE[k] }}>{count}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* All candidates table */}
          <Card>
            <CardHead title="Candidates in pipeline" sub="Every hired candidate · click a row to open their current step" ml={<span>{total} total</span>} />
            <div className="pb-twrap">
              <table className="pb-tbl">
                <thead>
                  <tr>
                    <Th>Candidate</Th>
                    <Th>Joining</Th>
                    <Th>Steps</Th>
                    <Th>Current Step</Th>
                    <Th>Access</Th>
                  </tr>
                </thead>
                <tbody>
                  {CANDIDATES.map((c) => {
                    const stage = currentStage(c);
                    return (
                      <Row key={c.id} onClick={() => onSelect(c.id, stage === 'done' ? 'employee' : stage)}>
                        <td><Who c={c} /></td>
                        <td>
                          {c.joiningDate}
                          <span className="pb-sub">{c.joiningInDays !== null ? (c.joiningInDays <= 0 ? 'today' : `in ${c.joiningInDays}d`) : ''}</span>
                        </td>
                        <td><StepDots stage={stage} failed={c.bgv.status === 'failed'} /></td>
                        <td>
                          {stage === 'done' ? <StatusChip tone="ok">Completed</StatusChip> : stage === 'bgv' && c.bgv.status === 'failed' ? <StatusChip tone="bad">BGV Failed</StatusChip> : <StatusChip tone="brand">{STAGE_LABEL[stage]}</StatusChip>}
                        </td>
                        <td>
                          {c.employee.status === 'created' ? (
                            c.employee.fullAccess ? <StatusChip tone="ok">Full Access</StatusChip> : <StatusChip tone="warn">Not Full Access</StatusChip>
                          ) : (
                            <span className="pb-mut" style={{ fontSize: 11 }}>—</span>
                          )}
                        </td>
                      </Row>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </div>

        <div>
          {/* Needs attention */}
          <Card>
            <CardHead title="Needs your attention" />
            <div className="pb-cbody" style={{ paddingTop: 10 }}>
              {attention.map((a) => (
                <div key={a.id} className="pb-att" onClick={() => onSelect(a.id, a.id === 'c-08' ? 'bgv' : a.id === 'c-09' ? 'invitation' : a.id === 'c-04' ? 'documents' : 'documents')}>
                  <div>
                    <b>{a.name}</b>
                    <span>{a.issue}</span>
                  </div>
                  <StatusChip tone={a.tone}>{a.tone === 'bad' ? 'urgent' : a.tone === 'warn' ? 'action' : 'review'}</StatusChip>
                </div>
              ))}
            </div>
          </Card>

          {/* Recent activity */}
          <Card>
            <CardHead title="Recent activity" />
            <div className="pb-cbody" style={{ paddingTop: 4, maxHeight: 300 }} >
              <div className="pb-tl" style={{ marginTop: 0 }}>
                {ACTIVITY.map((a, i) => (
                  <div key={i} className={cx('pb-te', a.kind === 'success' ? 'done' : a.kind === 'danger' ? 'rej' : a.kind === 'warning' ? 'now' : '')}>
                    <b>{a.who}</b> {a.what}
                    {a.detail && <span style={{ display: 'block', fontSize: 10.5, color: 'var(--pbmut)' }}>{a.detail}</span>}
                    <span className="tt">{a.when}</span>
                  </div>
                ))}
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
