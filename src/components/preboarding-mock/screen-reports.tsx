'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 6 — REPORTS (mock, rq design system)
// ─────────────────────────────────────────────────────────────

import toast from 'react-hot-toast';
import { CANDIDATES, PIPELINE_COUNTS } from './data';
import { Card, CardHead, StatusChip, Who, Th, Btn } from './ui';

export function ReportsScreen() {
  const total = CANDIDATES.length;
  const bgvPass = CANDIDATES.filter((c) => c.bgv.status === 'passed').length;
  const bgvFail = CANDIDATES.filter((c) => c.bgv.status === 'failed').length;
  const bgvProc = CANDIDATES.filter((c) => c.bgv.status === 'in_process').length;
  const bgvNot = CANDIDATES.filter((c) => c.bgv.status === 'not_initiated').length;
  const full = CANDIDATES.filter((c) => c.employee.fullAccess).length;
  const created = CANDIDATES.filter((c) => c.employee.status === 'created').length;

  const months = [
    { m: 'Jul', hires: 2 },
    { m: 'Aug', hires: 3 },
    { m: 'Sep', hires: 1 },
    { m: 'Oct', hires: 4 },
    { m: 'Nov', hires: 7 },
    { m: 'Dec', hires: total - 17 > 0 ? total - 17 : 0 },
  ];
  const maxHires = Math.max(...months.map((x) => x.hires), 1);

  const deptCounts: Record<string, number> = {};
  CANDIDATES.forEach((c) => { deptCounts[c.department] = (deptCounts[c.department] ?? 0) + 1; });
  const depts = Object.entries(deptCounts).sort((a, b) => b[1] - a[1]);
  const maxDept = Math.max(...depts.map((d) => d[1]), 1);

  const exportCsv = (name: string) => toast.success(`${name} exported as CSV (mock)`);

  return (
    <div>
      <div className="pb-onb">
        <span className="ic">📊</span>
        <div>
          <b>Reports</b>
          <p>Preboarding summaries — BGV outcomes, access levels, hires and pipeline. Everything exportable as CSV.</p>
        </div>
      </div>

      {/* Row 1: BGV outcome + Access */}
      <div className="pb-grid2">
        <Card>
          <CardHead
            title="BGV outcomes"
            sub="All candidates that entered verification"
            ml={<Btn size="row" onClick={() => exportCsv('BGV report')}>⬇ Export CSV</Btn>}
          />
          <div className="pb-cbody">
            <div className="pb-bars">
              {[
                { t: 'Passed', v: bgvPass, cls: 'ok' },
                { t: 'In process', v: bgvProc, cls: 'warn' },
                { t: 'Failed', v: bgvFail, cls: 'bad' },
                { t: 'Not initiated', v: bgvNot, cls: '' },
              ].map((b) => (
                <div key={b.t} className="pb-bcol">
                  <span className="v">{b.v}</span>
                  <div className={`b ${b.cls}`} style={{ height: `${Math.max((b.v / total) * 100, 4)}%` }} />
                  <span className="t">{b.t}</span>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 14, marginTop: 12, fontSize: 10.5, color: 'var(--pbink2)', flexWrap: 'wrap' }}>
              <span>Pass rate: <b>{total ? Math.round((bgvPass / (bgvPass + bgvFail || 1)) * 100) : 0}%</b></span>
              <span>Fail rate: <b>{total ? Math.round((bgvFail / (bgvPass + bgvFail || 1)) * 100) : 0}%</b></span>
            </div>
          </div>
        </Card>

        <Card>
          <CardHead title="Access levels" sub="Of created employee logins" ml={<Btn size="row" onClick={() => exportCsv('Access report')}>⬇ Export CSV</Btn>} />
          <div className="pb-cbody">
            <div className="pb-bars">
              <div className="pb-bcol">
                <span className="v">{full}</span>
                <div className="b ok" style={{ height: `${(full / created) * 100}%` }} />
                <span className="t">Full Access</span>
              </div>
              <div className="pb-bcol">
                <span className="v">{created - full}</span>
                <div className="b warn" style={{ height: `${((created - full) / created) * 100}%` }} />
                <span className="t">Not Full Access</span>
              </div>
            </div>
            <div style={{ marginTop: 12, fontSize: 10.5, color: 'var(--pbink2)', lineHeight: 1.6 }}>
              Full Access = employee created <b>and</b> BGV passed. Restricted logins unlock automatically the moment BGV clears.
            </div>
          </div>
        </Card>
      </div>

      {/* Row 2: monthly hires + dept split */}
      <div className="pb-grid2">
        <Card>
          <CardHead title="Monthly hires" sub="Offer-accepted candidates per month" ml={<Btn size="row" onClick={() => exportCsv('Hires report')}>⬇ Export CSV</Btn>} />
          <div className="pb-cbody">
            <div className="pb-bars">
              {months.map((x) => (
                <div key={x.m} className="pb-bcol">
                  <span className="v">{x.hires}</span>
                  <div className="b" style={{ height: `${(x.hires / maxHires) * 100}%` }} />
                  <span className="t">{x.m}</span>
                </div>
              ))}
            </div>
          </div>
        </Card>

        <Card>
          <CardHead title="Hires by department" sub="Current pipeline" ml={<Btn size="row" onClick={() => exportCsv('Department report')}>⬇ Export CSV</Btn>} />
          <div className="pb-cbody" style={{ paddingTop: 10 }}>
            {depts.map(([d, n]) => (
              <div key={d} className="pb-bar" style={{ marginBottom: 6 }}>
                <span className="t">{d}</span>
                <div className="tr">
                  <div className="fi" style={{ width: `${(n / maxDept) * 100}%`, background: 'var(--pbviolet)' }}>{n}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Pipeline detail table */}
      <Card>
        <CardHead
          title="Pipeline detail"
          sub="Step-by-step status of every hired candidate"
          ml={<Btn size="row" variant="pri" onClick={() => exportCsv('Pipeline report')}>⬇ Export full report</Btn>}
        />
        <div className="pb-twrap">
          <table className="pb-tbl">
            <thead>
              <tr>
                <Th>Candidate</Th>
                <Th>Department</Th>
                <Th>Joining</Th>
                <Th>Invitation</Th>
                <Th>Documents</Th>
                <Th>BGV</Th>
                <Th>Employee</Th>
                <Th>Access</Th>
              </tr>
            </thead>
            <tbody>
              {CANDIDATES.map((c) => {
                const inv = c.invitation.status === 'accepted' ? 'ok' : c.invitation.status === 'sent' ? 'info' : c.invitation.status === 'expired' ? 'warn' : 'mut';
                const doc = c.documents.length ? (c.documents.every((d) => d.status === 'approved') ? 'ok' : c.documents.some((d) => d.status === 'rejected') ? 'bad' : 'warn') : 'mut';
                const bgv = c.bgv.status === 'passed' ? 'ok' : c.bgv.status === 'in_process' ? 'warn' : c.bgv.status === 'failed' ? 'bad' : 'mut';
                const emp = c.employee.status === 'created' ? 'ok' : 'mut';
                return (
                  <tr key={c.id} className="pb-row">
                    <td><Who c={c} sub={`${c.role}`} /></td>
                    <td>{c.department}</td>
                    <td>{c.joiningDate}</td>
                    <td><StatusChip tone={inv as 'ok'}>{c.invitation.status.replace('_', ' ')}</StatusChip></td>
                    <td><StatusChip tone={doc as 'ok'}>{c.documents.length ? `${c.documents.filter((d) => d.status === 'approved').length}/${c.documents.length}` : '—'}</StatusChip></td>
                    <td><StatusChip tone={bgv as 'ok'}>{c.bgv.status.replace('_', ' ')}</StatusChip></td>
                    <td>{c.employee.empId ? <b style={{ color: 'var(--pbbrand2)' }}>{c.employee.empId}</b> : '—'}</td>
                    <td>{c.employee.fullAccess ? <StatusChip tone="ok">full</StatusChip> : c.employee.status === 'created' ? <StatusChip tone="warn">restricted</StatusChip> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Summary strip */}
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
        {Object.entries(PIPELINE_COUNTS).map(([k, v]) => (
          <div key={k} className="pb-dm" style={{ flex: 1, minWidth: 110 }}>
            <div className="l">{k === 'done' ? 'completed' : k === 'employee' ? 'create employee' : k}</div>
            <div className="v">{v}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
