'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 4 — INITIATE BGV (mock, rq design system)
// ─────────────────────────────────────────────────────────────

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { CANDIDATES, type MockCandidate } from './data';
import { Card, CardHead, StatusChip, Who, Th, Row, Btn, FilterChips, MetaCells, Empty } from './ui';

const BGV_LABEL: Record<string, string> = {
  not_initiated: 'Not initiated',
  in_process: 'In process',
  passed: 'Passed',
  failed: 'Failed',
};
const BGV_TONE: Record<string, 'mut' | 'warn' | 'ok' | 'bad'> = {
  not_initiated: 'mut',
  in_process: 'warn',
  passed: 'ok',
  failed: 'bad',
};

export function BgvScreen({ selectedId }: { selectedId: string | null }) {
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<MockCandidate | null>(
    CANDIDATES.find((c) => c.id === selectedId) ?? CANDIDATES.find((c) => c.bgv.status === 'not_initiated' && c.documents.every((d) => d.status === 'approved')) ?? null
  );

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: CANDIDATES.length, not_initiated: 0, in_process: 0, passed: 0, failed: 0 };
    CANDIDATES.forEach((x) => c[x.bgv.status]++);
    return c;
  }, []);
  const rows = filter === 'all' ? CANDIDATES : CANDIDATES.filter((c) => c.bgv.status === filter);

  const docsApproved = (c: MockCandidate) => c.documents.length > 0 && c.documents.filter((d) => d.required).every((d) => d.status === 'approved');

  return (
    <div>
      <div className="pb-onb">
        <span className="ic">🛡️</span>
        <div>
          <b>Step 3 — Initiate BGV</b>
          <p>Send the candidate to a background verification vendor. Results sync back automatically via webhook.</p>
        </div>
      </div>

      <FilterChips
        chips={[
          { key: 'all', label: 'All', count: counts.all },
          { key: 'not_initiated', label: 'Not initiated', count: counts.not_initiated },
          { key: 'in_process', label: 'In process', count: counts.in_process },
          { key: 'passed', label: 'Passed', count: counts.passed },
          { key: 'failed', label: 'Failed', count: counts.failed },
        ]}
        value={filter}
        onChange={setFilter}
      />

      <div className="pb-split">
        <Card>
          <CardHead title="Candidates — BGV status" sub={`${rows.length} shown · vendor updates arrive automatically`} />
          <div className="pb-twrap">
            <table className="pb-tbl">
              <thead>
                <tr>
                  <Th>Candidate</Th>
                  <Th>Documents</Th>
                  <Th>BGV Status</Th>
                  <Th>Vendor</Th>
                  <Th>Initiated</Th>
                  <Th right>Action</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const st = c.bgv.status;
                  const ready = docsApproved(c) && st === 'not_initiated';
                  return (
                    <Row key={c.id} sel={selected?.id === c.id} onClick={() => setSelected(c)}>
                      <td><Who c={c} /></td>
                      <td>{docsApproved(c) ? <StatusChip tone="ok">approved</StatusChip> : <StatusChip tone="mut">pending</StatusChip>}</td>
                      <td><StatusChip tone={BGV_TONE[st]}>{BGV_LABEL[st]}</StatusChip></td>
                      <td>{c.bgv.vendor ?? <span className="pb-mut">—</span>}</td>
                      <td>{c.bgv.initiatedOn ?? <span className="pb-mut">—</span>}</td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {ready ? (
                          <Btn variant="pri" size="row" onClick={() => toast.success(`BGV initiated with AuthBridge for ${c.name} (mock)`)}>Initiate BGV →</Btn>
                        ) : st === 'in_process' ? (
                          <span style={{ fontSize: 11, color: 'var(--pbwarn)', fontWeight: 600 }}>⏳ awaiting vendor</span>
                        ) : st === 'passed' ? (
                          <span style={{ fontSize: 11, color: 'var(--pbok)', fontWeight: 600 }}>✔ cleared</span>
                        ) : st === 'failed' ? (
                          <Btn variant="bad" size="row" onClick={() => setSelected(c)}>View report</Btn>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--pbmut)' }}>docs pending</span>
                        )}
                      </td>
                    </Row>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="pb-panel">
          {selected ? <BgvPanel c={selected} /> : (
            <Card>
              <Empty icon="🛡️" title="Select a candidate" text="Pick any row to see vendor details, checks timeline, and initiate or review BGV." />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function BgvPanel({ c }: { c: MockCandidate }) {
  const docsReady = c.documents.length > 0 && c.documents.filter((d) => d.required).every((d) => d.status === 'approved');
  const st = c.bgv.status;

  const vendorChecks =
    st === 'not_initiated'
      ? []
      : [
          { name: 'Identity (Aadhaar + PAN)', state: 'done', note: 'Matched with uploaded documents' },
          { name: 'Address verification', state: 'done', note: 'Confirmed' },
          { name: 'Education verification', state: st === 'passed' ? 'done' : st === 'failed' ? 'done' : 'now', note: st === 'in_process' ? 'University response pending' : 'Verified' },
          { name: 'Employment history', state: st === 'failed' ? 'rej' : st === 'in_process' ? 'now' : 'done', note: st === 'failed' ? 'Tenure mismatch at InfoEdge (2022–24) — stated 26 months, verified 19 months' : 'All employers confirmed' },
          { name: 'Criminal record check', state: st === 'in_process' ? 'now' : 'done', note: st === 'in_process' ? 'Court records search in progress' : 'No records found' },
        ];

  return (
    <Card>
      <CardHead title={`BGV — ${c.name}`} sub={`${c.role} · ${c.department}`} ml={<StatusChip tone={BGV_TONE[st]}>{BGV_LABEL[st]}</StatusChip>} />
      <div className="pb-cbody">
        <MetaCells items={[
          { l: 'Vendor', v: c.bgv.vendor ?? '—' },
          { l: 'Initiated', v: c.bgv.initiatedOn ?? '—' },
          { l: 'Reference', v: st === 'not_initiated' ? '—' : `BGV-${c.id.slice(-2).toUpperCase()}${String(2026)}${c.id.slice(-2)}` },
        ]} />

        {st !== 'not_initiated' && (
          <>
            <div style={{ height: 16 }} />
            <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.6px', textTransform: 'uppercase', color: 'var(--pbmut)', marginBottom: 2 }}>Vendor checks</div>
            <div className="pb-tl">
              {vendorChecks.map((v, i) => (
                <div key={i} className={`pb-te ${v.state}`}>
                  <b>{v.name}</b> — {v.state === 'done' ? 'completed' : v.state === 'now' ? 'in progress' : 'discrepancy found'}
                  <span style={{ display: 'block', fontSize: 10.5, color: 'var(--pbmut)' }}>{v.note}</span>
                </div>
              ))}
            </div>
          </>
        )}

        {st === 'failed' && (
          <div style={{ marginTop: 12, border: '1px solid #f0caca', background: 'var(--pbbadsoft)', borderRadius: 11, padding: '10px 13px', fontSize: 12, color: 'var(--pbbad)', lineHeight: 1.55 }}>
            <b>Vendor report summary:</b> {c.bgv.note} HR decision required — continue hire, request clarification, or withdraw.
          </div>
        )}

        {st === 'not_initiated' && !docsReady && (
          <div style={{ marginTop: 12, border: '1px solid #f3dfb6', background: 'var(--pbwarnsoft)', borderRadius: 11, padding: '10px 13px', fontSize: 12, color: 'var(--pbwarn)', lineHeight: 1.55 }}>
            BGV can only be initiated after all required documents are approved (Step 2).
          </div>
        )}
      </div>
      {st === 'not_initiated' ? (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderTop: '1px solid var(--pbline)', background: '#faf9fe' }}>
          <span style={{ fontSize: 11, color: 'var(--pbmut)' }}>Vendor: AuthBridge · est. 5–7 days</span>
          <Btn variant="pri" disabled={!docsReady} onClick={() => toast.success(`BGV initiated with AuthBridge for ${c.name} (mock)`)}>Initiate BGV →</Btn>
        </div>
      ) : st === 'failed' ? (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '12px 18px', borderTop: '1px solid var(--pbline)', background: '#faf9fe' }}>
          <Btn variant="warnb" onClick={() => toast('Clarification requested from vendor (mock)', { icon: '📝' })}>Request clarification</Btn>
          <Btn variant="badf" onClick={() => toast('HR head notified for decision (mock)', { icon: '⚠️' })}>Escalate to HR head</Btn>
        </div>
      ) : (
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--pbline)', background: '#faf9fe' }}>
          <span style={{ fontSize: 11, color: 'var(--pbmut)', marginRight: 'auto' }}>Webhook-synced · no manual refresh needed</span>
          {st === 'passed' && <StatusChip tone="ok">✔ ready for Create Employee</StatusChip>}
          {st === 'in_process' && <StatusChip tone="warn">⏳ in process</StatusChip>}
        </div>
      )}
    </Card>
  );
}
