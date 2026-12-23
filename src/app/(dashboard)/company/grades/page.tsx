'use client';

/**
 * Grades — /company/grades (reference UI port)
 *
 * Grades are derived from designation levels (gradeCode/gradeName helpers).
 * Reference look: flat table card + Field specification card, with the
 * salary-range bars and employee counts computed from real records.
 */
import { useState } from 'react';
import { useCompanyData, gradeCode, gradeName, fmtSalary } from '@/components/company/useCompanyData';
import { CoIcon } from '@/components/company/co-icons';
import { CoPageH, CoStatus, CoMic, CoSearchIn } from '@/components/company/co-ui';

export default function GradesPage() {
  const { designations, loading } = useCompanyData();
  const [search, setSearch] = useState('');

  const q = search.toLowerCase();

  // Derive grades from designations
  const grades = designations.reduce((acc, d) => {
    const g = gradeCode(d.level);
    if (!acc[g]) acc[g] = { name: gradeName(d.level), code: g, level: d.level, min: d.minSalary || 0, max: d.maxSalary || 0, employees: 0, status: 'active' };
    acc[g].employees += d._count?.employees || 0;
    if (d.minSalary && (!acc[g].min || d.minSalary < acc[g].min)) acc[g].min = d.minSalary;
    if (d.maxSalary && (!acc[g].max || d.maxSalary > acc[g].max)) acc[g].max = d.maxSalary;
    return acc;
  }, {} as Record<string, { name: string; code: string; level: number; min: number; max: number; employees: number; status: string }>);

  const gradeList = Object.values(grades).filter((g) => g.name.toLowerCase().includes(q));
  const maxSalary = Math.max(...gradeList.map((g) => g.max), 1);

  return (
    <div>
      <CoPageH title="Grades" sub="Grades derived from designation and level — managed through Designations">
        <button
          className="btn btn-primary"
          onClick={() => { window.location.href = '/company/designations'; }}
        >
          <CoIcon name="pen" className="w-4 h-4" />Manage via Designations
        </button>
      </CoPageH>

      <div className="co-split">
        <div className="card">
          <div className="co-card-h"><div><h4>Grades</h4><p>{gradeList.length} of {Object.values(grades).length} shown</p></div></div>
          <div className="co-toolbar">
            <CoSearchIn value={search} onChange={setSearch} placeholder="Search grades" />
          </div>
          <table className="co-tbl flat">
            <thead><tr><th>Grade ID</th><th>Grade Name</th><th>Level</th><th>Salary Range</th><th>Employees</th><th>Status</th></tr></thead>
            <tbody>
              {loading.designations ? (
                <tr><td colSpan={6} className="co-empty">Loading grades…</td></tr>
              ) : gradeList.length === 0 ? (
                <tr><td colSpan={6} className="co-empty">No grades yet — grades appear once designations exist.</td></tr>
              ) : gradeList.map((g) => (
                <tr key={g.code}>
                  <td><span className="co-idb">{g.code}</span></td>
                  <td><div className="co-who"><CoMic icon="tag" color="#ec4899" bg="#fdf2f8" /><b>{g.name}</b></div></td>
                  <td><span className="co-type">Level {g.level}</span></td>
                  <td>
                    {g.min || g.max ? (
                      <div>
                        <div style={{ fontSize: 12, color: 'var(--ink-2)', marginBottom: 4 }}>{fmtSalary(g.min)} – {fmtSalary(g.max)}</div>
                        <div className="co-bar-row" style={{ gridTemplateColumns: '1fr', padding: 0 }}>
                          <div className="track"><i style={{ width: `${Math.round((g.max / maxSalary) * 100)}%`, background: '#ec4899' }} /></div>
                        </div>
                      </div>
                    ) : '—'}
                  </td>
                  <td><b>{g.employees}</b></td>
                  <td><CoStatus s="Active" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="co-card-h"><div><h4>Field specification</h4><p>From Company Module Masters</p></div></div>
          <div className="co-card-b">
            <div className="co-spec"><b>Grade ID</b><span className="co-type">Auto · GRD-001</span></div>
            <div className="co-spec"><b>Grade Name<em>*</em></b><span className="co-type">Derived · Level</span></div>
            <div className="co-spec"><b>Designation Name<em>*</em></b><span className="co-type">Relation</span></div>
            <div className="co-spec"><b>Level Name<em>*</em></b><span className="co-type">L1 – L5</span></div>
            <div style={{ marginTop: 12, fontSize: 11.5, color: 'var(--mute)' }}>
              Grades follow the designation levels — create designations with levels in <button className="link" onClick={() => { window.location.href = '/company/designations'; }}>Designations</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
