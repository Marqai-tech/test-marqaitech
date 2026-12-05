'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 5 — CREATE EMPLOYEE (mock, rq design system)
// ─────────────────────────────────────────────────────────────

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { CANDIDATES, NEXT_EMP_ID, LAST_EMP_ID, type MockCandidate } from './data';
import { Card, CardHead, StatusChip, Who, Th, Row, Btn, FilterChips, MetaCells, Empty } from './ui';

export function EmployeeScreen({ selectedId }: { selectedId: string | null }) {
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<MockCandidate | null>(
    CANDIDATES.find((c) => c.id === selectedId) ?? CANDIDATES.find((c) => c.employee.status === 'not_created' && c.bgv.status === 'passed') ?? null
  );

  const counts = useMemo(() => {
    const eligible = CANDIDATES.filter((c) => c.employee.status === 'not_created' && (c.bgv.status === 'passed' || c.bgv.status === 'in_process')).length;
    return { all: CANDIDATES.length, eligible, created: CANDIDATES.filter((c) => c.employee.status === 'created').length, full: CANDIDATES.filter((c) => c.employee.fullAccess).length };
  }, []);
  const rows = filter === 'all' ? CANDIDATES : CANDIDATES.filter((c) => (filter === 'eligible' ? c.employee.status === 'not_created' : filter === 'created' ? c.employee.status === 'created' : c.employee.fullAccess));

  return (
    <div>
      <div className="pb-onb">
        <span className="ic">🧑‍💻</span>
        <div>
          <b>Step 4 — Create Employee</b>
          <p>Creates the employee record and login. Employee code continues automatically — next: <b>{NEXT_EMP_ID}</b> (last used {LAST_EMP_ID}).</p>
        </div>
      </div>

      <FilterChips
        chips={[
          { key: 'all', label: 'All', count: counts.all },
          { key: 'eligible', label: 'Ready to create', count: counts.eligible },
          { key: 'created', label: 'Created', count: counts.created },
          { key: 'full', label: 'Full Access', count: counts.full },
        ]}
        value={filter}
        onChange={setFilter}
      />

      <div className="pb-split">
        <Card>
          <CardHead title="Candidates — employee creation" sub={`${rows.length} shown · full access unlocks when BGV passes`} />
          <div className="pb-twrap">
            <table className="pb-tbl">
              <thead>
                <tr>
                  <Th>Candidate</Th>
                  <Th>BGV</Th>
                  <Th>Emp Code</Th>
                  <Th>Official Email</Th>
                  <Th>Access</Th>
                  <Th right>Action</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const st = c.employee.status;
                  const eligible = st === 'not_created' && (c.bgv.status === 'passed' || c.bgv.status === 'in_process');
                  return (
                    <Row key={c.id} sel={selected?.id === c.id} onClick={() => setSelected(c)}>
                      <td><Who c={c} /></td>
                      <td>
                        <StatusChip tone={c.bgv.status === 'passed' ? 'ok' : c.bgv.status === 'in_process' ? 'warn' : c.bgv.status === 'failed' ? 'bad' : 'mut'}>
                          {c.bgv.status === 'passed' ? 'passed' : c.bgv.status === 'in_process' ? 'in process' : c.bgv.status === 'failed' ? 'failed' : 'pending'}
                        </StatusChip>
                      </td>
                      <td>{c.employee.empId ? <b style={{ color: 'var(--pbbrand2)' }}>{c.employee.empId}</b> : <span className="pb-mut">—</span>}</td>
                      <td style={{ fontSize: 11.5 }}>{c.employee.officialEmail ?? <span className="pb-mut">—</span>}</td>
                      <td>
                        {st === 'created' ? (
                          c.employee.fullAccess ? <StatusChip tone="ok">Full Access</StatusChip> : <StatusChip tone="warn">Not Full Access</StatusChip>
                        ) : (
                          <span className="pb-mut" style={{ fontSize: 11 }}>—</span>
                        )}
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {eligible ? (
                          <Btn variant="pri" size="row">Create Employee →</Btn>
                        ) : st === 'created' ? (
                          <span style={{ fontSize: 11, color: 'var(--pbok)', fontWeight: 600 }}>✔ created</span>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--pbmut)' }}>not eligible</span>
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
          {selected ? <CreatePanel c={selected} /> : (
            <Card>
              <Empty icon="🧑‍💻" title="Select a candidate" text="Pick any row to see the auto-generated employee code, credentials and access level." />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function CreatePanel({ c }: { c: MockCandidate }) {
  const [pwd, setPwd] = useState('Marq@2026x');
  const st = c.employee.status;
  const eligible = st === 'not_created' && (c.bgv.status === 'passed' || c.bgv.status === 'in_process');
  const nextId = NEXT_EMP_ID;

  if (st === 'created') {
    return (
      <Card>
        <CardHead title={`Employee — ${c.name}`} sub={`${c.role} · ${c.department}`} ml={c.employee.fullAccess ? <StatusChip tone="ok">Full Access</StatusChip> : <StatusChip tone="warn">Not Full Access</StatusChip>} />
        <div className="pb-cbody">
          <MetaCells items={[
            { l: 'Employee code', v: <b style={{ color: 'var(--pbbrand2)' }}>{c.employee.empId}</b> },
            { l: 'Official email', v: c.employee.officialEmail },
            { l: 'Created on', v: 'Dec 4, 2026' },
          ]} />
          <div style={{ height: 14 }} />
          <div style={{ border: '1px solid #bfe8d7', background: 'var(--pboksoft)', borderRadius: 11, padding: '10px 13px', fontSize: 12, color: 'var(--pbok)', lineHeight: 1.55 }}>
            {c.employee.fullAccess
              ? '✔ Login credentials emailed. BGV passed — full system access granted.'
              : '⚠ Login created, but access is restricted until BGV passes. Full access unlocks automatically when the vendor clears the report.'}
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--pbline)', background: '#faf9fe' }}>
          <Btn size="sm" onClick={() => toast('Credentials re-sent (mock)', { icon: '📧' })}>Re-send credentials</Btn>
        </div>
      </Card>
    );
  }

  if (!eligible) {
    return (
      <Card>
        <CardHead title={`Create Employee — ${c.name}`} sub={c.role} />
        <div className="pb-cbody">
          <div style={{ border: '1px solid #f3dfb6', background: 'var(--pbwarnsoft)', borderRadius: 11, padding: '10px 13px', fontSize: 12, color: 'var(--pbwarn)', lineHeight: 1.55 }}>
            {c.bgv.status === 'failed'
              ? '✕ Cannot create employee — BGV failed. Resolve the discrepancy or get HR-head approval first.'
              : c.bgv.status === 'not_initiated'
                ? '⏳ Documents or BGV not complete yet. Create Employee unlocks after Step 2 (documents approved) and Step 3 (BGV initiated).'
                : 'Not eligible yet.'}
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <CardHead title={`Create Employee — ${c.name}`} sub={`${c.role} · ${c.department} · joining ${c.joiningDate}`} />
      <div className="pb-cbody">
        <MetaCells items={[
          { l: 'Next employee code', v: <b style={{ color: 'var(--pbbrand2)' }}>{nextId} ↦ {c.name.split(' ')[0]}</b> },
          { l: 'Auto-continues from', v: `${LAST_EMP_ID} (last created)` },
          { l: 'BGV', v: c.bgv.status === 'passed' ? '✔ passed — full access' : '⏳ in process — restricted access' },
        ]} />

        <div style={{ height: 14 }} />
        <div className="pb-f" style={{ marginBottom: 12 }}>
          <label>Official email <span className="req">*</span></label>
          <input className="pb-inp" readOnly value={`${c.name.toLowerCase().replace(/[^a-z]+/g, '.')}@marqaitech.com`} />
          <div className="pb-hint2">Auto-generated from the candidate&apos;s name.</div>
        </div>
        <div className="pb-f" style={{ marginBottom: 12 }}>
          <label>Temporary password <span className="req">*</span></label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input className="pb-inp" value={pwd} onChange={(e) => setPwd(e.target.value)} />
            <Btn size="sm" onClick={() => setPwd(`Marq@${Math.random().toString(36).slice(2, 7)}`)}>↻</Btn>
          </div>
          <div className="pb-hint2">Candidate is asked to change it on first login.</div>
        </div>

        <div className="pb-doc" style={{ cursor: 'default' }}>
          <span style={{ fontSize: 18 }}>📧</span>
          <div>
            <span className="nm">Email login credentials to candidate</span>
            <span className="st">Sent to {c.email} together with the welcome mail</span>
          </div>
          <div className="ac"><StatusChip tone="ok">enabled</StatusChip></div>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderTop: '1px solid var(--pbline)', background: '#faf9fe' }}>
        <span style={{ fontSize: 11, color: 'var(--pbmut)' }}>
          {c.bgv.status === 'passed' ? 'BGV passed → full access on creation' : 'BGV in process → restricted until passed'}
        </span>
        <Btn variant="pri" onClick={() => toast.success(`Employee ${nextId} created for ${c.name} — credentials emailed (mock)`)}>
          Create {nextId} →
        </Btn>
      </div>
    </Card>
  );
}
