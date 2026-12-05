'use client';

// ─────────────────────────────────────────────────────────────
// SCREEN 7 — SETTINGS (mock, rq design system)
// ─────────────────────────────────────────────────────────────

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Card, CardHead, Btn, SectionTitle } from './ui';
import { DOC_CHECKLIST } from './data';

export function SettingsScreen() {
  // Document checklist
  const [docs, setDocs] = useState(DOC_CHECKLIST.map((d) => ({ ...d, on: d.required })));
  const [newDoc, setNewDoc] = useState('');

  // BGV timing
  const [bgvMode, setBgvMode] = useState<'strict' | 'parallel'>('strict');
  const [strictGate, setStrictGate] = useState(true);

  // Invitation gates
  const [requireJoining, setRequireJoining] = useState(true);
  const [requireCtc, setRequireCtc] = useState(false);

  // Full access rule
  const [fullAccessRule, setFullAccessRule] = useState<'bgv_passed' | 'on_creation'>('bgv_passed');

  // Notifications
  const [notifyReject, setNotifyReject] = useState(true);
  const [notifyBgv, setNotifyBgv] = useState(true);
  const [expiryDays, setExpiryDays] = useState(14);

  const toggleDoc = (name: string) => setDocs((ds) => ds.map((d) => (d.name === name ? { ...d, on: !d.on } : d)));
  const removeDoc = (name: string) => setDocs((ds) => ds.filter((d) => d.name !== name));
  const addDoc = () => {
    const t = newDoc.trim();
    if (!t) return;
    setDocs((ds) => [...ds, { name: t, required: false, on: true }]);
    setNewDoc('');
    toast.success(`"${t}" added to checklist (mock)`);
  };

  const save = () => toast.success('Settings saved (mock) — applied to all future candidates');

  return (
    <div>
      <div className="pb-onb">
        <span className="ic">⚙️</span>
        <div>
          <b>Settings</b>
          <p>Configure the preboarding pipeline. Changes apply to future candidates — in-flight candidates keep their current checklist.</p>
        </div>
      </div>

      <div className="pb-split" style={{ gridTemplateColumns: 'minmax(0,1fr) 360px' }}>
        <div>
          {/* Document checklist */}
          <Card>
            <CardHead title="Document checklist" sub="Documents the candidate must upload after accepting the invitation" />
            <div className="pb-cbody">
              {docs.map((d) => (
                <div key={d.name} className="pb-doc" style={{ cursor: 'default' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <span className="nm">📄 {d.name}</span>
                    <span className="st">{d.required ? 'Required by default — cannot be turned off' : 'Optional'}</span>
                  </div>
                  <div className="ac">
                    {!d.required && (
                      <button className="pb-chip pb-c-bad" style={{ cursor: 'pointer', border: 'none' }} onClick={() => removeDoc(d.name)} type="button">remove</button>
                    )}
                    <button className={`pb-tgl ${d.on ? 'on' : ''}`} onClick={() => !d.required && toggleDoc(d.name)} disabled={d.required} type="button" style={{ opacity: d.required ? 0.5 : 1, cursor: d.required ? 'not-allowed' : 'pointer' }} aria-label={`toggle ${d.name}`} />
                  </div>
                </div>
              ))}
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <input className="pb-inp" placeholder="Add a custom document, e.g. Relieving Letter" value={newDoc} onChange={(e) => setNewDoc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addDoc()} />
                <Btn variant="pri" size="sm" onClick={addDoc}>+ Add</Btn>
              </div>
            </div>
          </Card>

          {/* BGV timing */}
          <Card>
            <CardHead title="BGV timing" sub="When background verification runs in the pipeline" />
            <div className="pb-cbody">
              <div style={{ display: 'flex', gap: 8, marginBottom: 4 }}>
                <button className={`pb-fchip ${bgvMode === 'strict' ? 'on' : ''}`} onClick={() => setBgvMode('strict')} type="button" style={{ borderRadius: 10, padding: '8px 14px' }}>
                  🔒 Strict — after all documents approved
                </button>
                <button className={`pb-fchip ${bgvMode === 'parallel' ? 'on' : ''}`} onClick={() => setBgvMode('parallel')} type="button" style={{ borderRadius: 10, padding: '8px 14px' }}>
                  ⚡ Parallel — right after invitation acceptance
                </button>
              </div>
              <div className="pb-hint2" style={{ marginTop: 6 }}>
                {bgvMode === 'strict'
                  ? 'BGV starts only after HR approves every required document (Step 2 → Step 3). Safer, slightly slower.'
                  : 'BGV starts immediately when the candidate accepts the invitation, running alongside document collection. Faster, but documents are unverified when the vendor begins.'}
              </div>
            </div>
          </Card>

          {/* Full access rule */}
          <Card>
            <CardHead title="Full access rule" sub="When a created employee login gets unrestricted access" />
            <div className="pb-cbody">
              <div style={{ display: 'flex', gap: 8 }}>
                <button className={`pb-fchip ${fullAccessRule === 'bgv_passed' ? 'on' : ''}`} onClick={() => setFullAccessRule('bgv_passed')} type="button" style={{ borderRadius: 10, padding: '8px 14px' }}>
                  🔑 After BGV passes
                </button>
                <button className={`pb-fchip ${fullAccessRule === 'on_creation' ? 'on' : ''}`} onClick={() => setFullAccessRule('on_creation')} type="button" style={{ borderRadius: 10, padding: '8px 14px' }}>
                  ⚡ Immediately on creation
                </button>
              </div>
              <div className="pb-hint2" style={{ marginTop: 6 }}>
                {fullAccessRule === 'bgv_passed'
                  ? 'Employee login stays restricted (Not Full Access) until the vendor clears BGV. Recommended.'
                  : 'Employees get full system access as soon as their login is created, before BGV completes. Riskier.'}
              </div>
            </div>
          </Card>
        </div>

        <div>
          {/* Invitation gates */}
          <Card>
            <CardHead title="Invitation gates" />
            <div className="pb-cbody">
              <div className="pb-setrow">
                <div>
                  <b>Require joining date before sending</b>
                  <p>Block invitation if the joining date is missing on the offer.</p>
                </div>
                <button className={`pb-tgl ${requireJoining ? 'on' : ''}`} onClick={() => setRequireJoining(!requireJoining)} type="button" aria-label="toggle joining date gate" />
              </div>
              <div className="pb-setrow">
                <div>
                  <b>Require approved CTC before sending</b>
                  <p>Block invitation until CTC is approved in the offer module.</p>
                </div>
                <button className={`pb-tgl ${requireCtc ? 'on' : ''}`} onClick={() => setRequireCtc(!requireCtc)} type="button" aria-label="toggle CTC gate" />
              </div>
              <div className="pb-setrow">
                <div>
                  <b>Invitation expiry</b>
                  <p>Link expires if not accepted within N days.</p>
                </div>
                <input className="pb-inp" style={{ width: 64, textAlign: 'center' }} type="number" value={expiryDays} onChange={(e) => setExpiryDays(Number(e.target.value) || 0)} />
              </div>
            </div>
          </Card>

          {/* Strict BGV gate on create employee */}
          <Card>
            <CardHead title="Create Employee guard" />
            <div className="pb-cbody">
              <div className="pb-setrow">
                <div>
                  <b>Require BGV initiated before creating employee</b>
                  <p>When on, the Create Employee button stays disabled until BGV has at least been initiated (passed not required).</p>
                </div>
                <button className={`pb-tgl ${strictGate ? 'on' : ''}`} onClick={() => setStrictGate(!strictGate)} type="button" aria-label="toggle strict gate" />
              </div>
            </div>
          </Card>

          {/* Notifications */}
          <Card>
            <CardHead title="Notifications" />
            <div className="pb-cbody">
              <div className="pb-setrow">
                <div>
                  <b>Notify candidate on rejection</b>
                  <p>Automatic email with your remarks when a document is rejected.</p>
                </div>
                <button className={`pb-tgl ${notifyReject ? 'on' : ''}`} onClick={() => setNotifyReject(!notifyReject)} type="button" aria-label="toggle rejection notify" />
              </div>
              <div className="pb-setrow">
                <div>
                  <b>Notify HR on BGV result</b>
                  <p>Email + in-app alert when the vendor reports pass or fail.</p>
                </div>
                <button className={`pb-tgl ${notifyBgv ? 'on' : ''}`} onClick={() => setNotifyBgv(!notifyBgv)} type="button" aria-label="toggle BGV notify" />
              </div>
            </div>
          </Card>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Btn onClick={() => toast('Changes reverted (mock)')}>Revert</Btn>
            <Btn variant="pri" onClick={save}>Save settings</Btn>
          </div>
        </div>
      </div>
    </div>
  );
}
