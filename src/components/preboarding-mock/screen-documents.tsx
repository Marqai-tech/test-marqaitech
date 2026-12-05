'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 3 — REVIEW DOCUMENTS (mock, rq design system)
// ─────────────────────────────────────────────────────────────

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { CANDIDATES, DOC_CHECKLIST, reviewStatus, docProgress, type MockCandidate, type DocFile } from './data';
import { Card, CardHead, StatusChip, Who, Th, Row, Btn, FilterChips, ProgressDots, MetaCells, Empty } from './ui';

const RV_LABEL: Record<string, string> = {
  not_uploaded: 'Not uploaded',
  uploading: 'Uploading…',
  in_review: 'Awaiting review',
  rejected: 'Re-upload needed',
  approved: 'All approved',
};
const RV_TONE: Record<string, 'mut' | 'info' | 'warn' | 'bad' | 'ok'> = {
  not_uploaded: 'mut',
  uploading: 'info',
  in_review: 'warn',
  rejected: 'bad',
  approved: 'ok',
};

const DOC_ICON: Record<string, string> = {
  'Aadhaar Card': '🪪',
  'PAN Card': '💳',
  'Passport-size Photograph': '📷',
  'Educational Certificates': '🎓',
  'Experience Letter (previous employer)': '💼',
};

export function DocumentsScreen({ selectedId }: { selectedId: string | null }) {
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<MockCandidate | null>(
    CANDIDATES.find((c) => c.id === selectedId) ?? CANDIDATES.find((c) => reviewStatus(c) === 'in_review') ?? null
  );

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: CANDIDATES.length, not_uploaded: 0, uploading: 0, in_review: 0, rejected: 0, approved: 0 };
    CANDIDATES.forEach((x) => c[reviewStatus(x)]++);
    return c;
  }, []);
  const rows = filter === 'all' ? CANDIDATES : CANDIDATES.filter((c) => reviewStatus(c) === filter);

  return (
    <div>
      <div className="pb-onb">
        <span className="ic">📂</span>
        <div>
          <b>Step 2 — Review Documents</b>
          <p>Approve or reject each uploaded file. Rejections require remarks — the candidate gets notified to re-upload.</p>
        </div>
      </div>

      <FilterChips
        chips={[
          { key: 'all', label: 'All', count: counts.all },
          { key: 'not_uploaded', label: 'Not uploaded', count: counts.not_uploaded },
          { key: 'uploading', label: 'Uploading', count: counts.uploading },
          { key: 'in_review', label: 'Awaiting review', count: counts.in_review },
          { key: 'rejected', label: 'Re-upload needed', count: counts.rejected },
          { key: 'approved', label: 'All approved', count: counts.approved },
        ]}
        value={filter}
        onChange={setFilter}
      />

      <div className="pb-split">
        <Card>
          <CardHead title="Candidates — document status" sub={`${rows.length} shown · click a row to review files`} />
          <div className="pb-twrap">
            <table className="pb-tbl">
              <thead>
                <tr>
                  <Th>Candidate</Th>
                  <Th>Uploaded</Th>
                  <Th>Progress</Th>
                  <Th>Review Status</Th>
                  <Th right>Action</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => {
                  const rs = reviewStatus(c);
                  const p = docProgress(c);
                  return (
                    <Row key={c.id} sel={selected?.id === c.id} onClick={() => setSelected(c)}>
                      <td><Who c={c} /></td>
                      <td>{p.uploaded}/{p.total}</td>
                      <td><ProgressDots done={p.uploaded} total={p.total} rej={rs === 'rejected'} cur={rs === 'in_review' || rs === 'uploading'} /></td>
                      <td><StatusChip tone={RV_TONE[rs]}>{RV_LABEL[rs]}</StatusChip></td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        {rs === 'in_review' ? (
                          <Btn variant="pri" size="row">Review →</Btn>
                        ) : rs === 'rejected' ? (
                          <Btn size="row" onClick={() => toast('Candidate notified (mock)', { icon: '🔔' })}>View remarks</Btn>
                        ) : rs === 'approved' ? (
                          <span style={{ fontSize: 11, color: 'var(--pbok)', fontWeight: 600 }}>✔ Done</span>
                        ) : (
                          <span style={{ fontSize: 11, color: 'var(--pbmut)' }}>waiting…</span>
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
          {selected ? <ReviewPanel key={selected.id} c={selected} /> : (
            <Card>
              <Empty icon="📂" title="Select a candidate" text="Pick any row to review their uploaded documents file by file." />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function ReviewPanel({ c }: { c: MockCandidate }) {
  const [docs, setDocs] = useState<DocFile[]>(c.documents.map((d) => ({ ...d })));
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [remarks, setRemarks] = useState('');

  const set = (name: string, patch: Partial<DocFile>) => setDocs((ds) => ds.map((d) => (d.name === name ? { ...d, ...patch } : d)));

  const approve = (name: string) => {
    set(name, { status: 'approved', remarks: undefined });
    toast.success(`${name} approved (mock)`);
  };
  const openReject = (name: string) => {
    setRejecting(name);
    setRemarks('');
  };
  const confirmReject = () => {
    if (!rejecting) return;
    if (!remarks.trim()) {
      toast.error('Remarks are required when rejecting');
      return;
    }
    set(rejecting, { status: 'rejected', remarks: remarks.trim() });
    toast.success(`Re-upload requested with remarks (mock)`);
    setRejecting(null);
  };

  const approvedCount = docs.filter((d) => d.status === 'approved').length;
  const allDone = docs.length > 0 && docs.every((d) => !d.required || d.status === 'approved');

  return (
    <Card>
      <CardHead title={`Review — ${c.name}`} sub={`${c.role} · ${approvedCount}/${docs.length} approved`} />
      <div className="pb-cbody">
        <MetaCells items={[
          { l: 'Invitation', v: 'Accepted' },
          { l: 'Joining', v: c.joiningDate },
          { l: 'Uploaded', v: `${docProgress(c).uploaded}/${docProgress(c).total} files` },
        ]} />

        <div style={{ height: 12 }} />
        {docs.map((d) => {
          const isRejecting = rejecting === d.name;
          return (
            <div key={d.name} className={`pb-doc ${d.status === 'approved' ? 'appr' : d.status === 'rejected' ? 'rej' : ''}`} style={{ alignItems: 'flex-start' }}>
              <span style={{ fontSize: 18, marginTop: 1 }}>{DOC_ICON[d.name] ?? '📄'}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <span className="nm">{d.name} {d.required ? <span style={{ color: 'var(--pbbad)' }}>*</span> : <span className="pb-sub" style={{ display: 'inline' }}>(optional)</span>}</span>
                <span className="st">
                  {d.status === 'not_uploaded' && 'Not uploaded yet'}
                  {d.status === 'uploading' && 'Candidate is uploading…'}
                  {d.status === 'pending_review' && `Uploaded ${c.offerAcceptedOn} · PDF · 1.2 MB`}
                  {d.status === 'approved' && '✔ Approved'}
                  {d.status === 'rejected' && `✕ Rejected — ${d.remarks ?? ''}`}
                </span>

                {isRejecting && (
                  <div style={{ marginTop: 8 }}>
                    <div className="pb-f">
                      <label>Reason for rejection <span className="req">*</span></label>
                      <textarea className="pb-inp" rows={2} placeholder="e.g. Image not legible — please re-upload a clear scan" value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 6, justifyContent: 'flex-end' }}>
                      <Btn size="sm" onClick={() => setRejecting(null)}>Cancel</Btn>
                      <Btn variant="badf" size="sm" onClick={confirmReject} disabled={!remarks.trim()}>Send re-upload request</Btn>
                    </div>
                  </div>
                )}
              </div>
              {!isRejecting && (
                <div className="ac">
                  {d.status === 'pending_review' && (
                    <>
                      <Btn variant="ok" size="row" onClick={() => approve(d.name)}>✔ Approve</Btn>
                      <Btn variant="bad" size="row" onClick={() => openReject(d.name)}>✕ Reject</Btn>
                    </>
                  )}
                  {d.status === 'approved' && <StatusChip tone="ok">approved</StatusChip>}
                  {d.status === 'rejected' && <StatusChip tone="bad">rejected</StatusChip>}
                  {d.status === 'uploading' && <StatusChip tone="info">uploading</StatusChip>}
                  {d.status === 'not_uploaded' && <StatusChip tone="mut">waiting</StatusChip>}
                </div>
              )}
            </div>
          );
        })}

        {docs.length === 0 && (
          <div className="pb-empty" style={{ padding: '24px 12px' }}>
            <span className="ic">⏳</span>
            <b>Waiting for upload</b>
            <span>{c.name.split(' ')[0]} hasn&apos;t uploaded any documents yet — they&apos;ll appear here automatically.</span>
          </div>
        )}

        {/* Legend */}
        <div style={{ display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap', fontSize: 10.5, color: 'var(--pbink2)' }}>
          <span><span className="pb-chip pb-c-bad">*</span> required document</span>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderTop: '1px solid var(--pbline)', background: '#faf9fe' }}>
        <span style={{ fontSize: 11, color: 'var(--pbmut)' }}>{allDone ? 'All required documents approved — ready for BGV' : 'Approve all required files to unlock BGV'}</span>
        <Btn variant="pri" disabled={!allDone} onClick={() => toast.success('Moving to BGV step (mock)')}>Proceed to BGV →</Btn>
      </div>
    </Card>
  );
}
