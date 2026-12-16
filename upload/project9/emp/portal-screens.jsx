// ============ Employee Portal — Profile, Update Requests, Edit Log, Resignation ============
// Employee's own audit trail — mirrors HR Edit Log rows for Fatima Khan (+ older history)
const MY_LOG = [
  ['24 Nov 2026, 10:42', 'Madhuri N', 'Bank Details', 'Account Number', 'XXXX 4521', 'XXXX 8830', 'Update Request', 'UR-2026-0187'],
  ['12 Nov 2026, 17:48', 'Aarav Mehta', 'Personal', 'Mobile', '+91 90000 11111', '+91 90000 22222', 'Self Service', 'UR-2026-0142'],
  ['03 Oct 2026, 10:15', 'Madhuri N', 'Address', 'Current Address', 'Himayatnagar, Hyderabad', 'Madhapur, Hyderabad', 'Update Request', 'UR-2026-0098'],
  ['01 Apr 2026, 09:00', 'System', 'Payroll', 'CTC', '₹ 14,40,000', '₹ 16,20,000', 'Bulk Import', 'Annual appraisal'],
  ['01 Apr 2026, 09:00', 'Madhuri N', 'Job', 'Designation', 'Developer', 'Senior Developer', 'Manual', 'Promotion'],
  ['01 Apr 2026, 09:00', 'Madhuri N', 'Job', 'Level', 'L4', 'L3', 'Manual', 'Promotion'],
  ['15 Jan 2025, 11:30', 'Madhuri N', 'Job', 'Reporting Manager', 'Priya Sharma', 'Aarav Mehta', 'Manual', 'Team change'],
];
const EXIT_QS = [
  { q: 'What is the main reason you are leaving?', type: 'chips', opts: ['Better opportunity', 'Compensation', 'Career growth', 'Higher studies', 'Relocation', 'Personal / Family', 'Work-life balance', 'Manager relationship'], multi: true },
  { q: 'How satisfied were you with your role overall?', type: 'scale' },
  { q: 'How would you rate support from your manager?', type: 'scale' },
  { q: 'Would you recommend us as a place to work?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
  { q: 'Would you consider rejoining in future?', type: 'chips', opts: ['Yes', 'Maybe', 'No'] },
];
function ExitQ({ n, item, val, set }) {
  return (
    <div className="q-card"><h5><span>{n}</span>{item.q}</h5>
      {item.type === 'scale' ? <div className="scale">{[1, 2, 3, 4, 5].map(x => <i key={x} className={val === x ? 'on' : ''} onClick={() => set(x)}>{x}</i>)}</div>
        : <div className="chips">{item.opts.map(o => { const on = item.multi ? (val || []).includes(o) : val === o;
          return <span key={o} className={`chip ${on ? 'on' : ''}`} onClick={() => set(item.multi ? (on ? val.filter(x => x !== o) : [...(val || []), o]) : o)}>{o}</span>; })}</div>}
    </div>
  );
}
const SRC_TONE = { Manual: 'blue', 'Bulk Import': 'purple' };

// ---------- Update Requests ----------
// Only the fields captured at onboarding (HR on Add Employee + employee in ESS) are requestable.
function NewRequest({ initCat, onCancel, onSubmit }) {
  const [cat, setCat] = React.useState(REQ_CATS.find(x => x.k === initCat) ? initCat : 'Bank Details');
  const c = REQ_CATS.find(x => x.k === cat);
  const [vals, setVals] = React.useState({});
  const [doc, setDoc] = React.useState(null);
  const [rem, setRem] = React.useState('');
  const [ack, setAck] = React.useState(false);
  React.useEffect(() => { setVals({}); setDoc(null); }, [cat]);
  const picked = c.fields.filter(x => vals[x.f]?.on && vals[x.f]?.v);
  const changes = picked.map(x => [x.f, x.v, vals[x.f].v]);
  const major = picked.some(x => x.major) || c.by === 'HR';
  const docReq = !!c.doc && picked.some(x => x.major) && c.by !== 'HR';
  const ok = changes.length > 0 && (!docReq || doc) && ack;
  const set = (f, patch) => setVals(v => ({ ...v, [f]: { ...v[f], ...patch } }));
  const hrCats = REQ_CATS.filter(x => x.by === 'HR'), youCats = REQ_CATS.filter(x => x.by === 'You');
  const Pick = ({ x }) => (
    <button className={cat === x.k ? 'on' : ''} onClick={() => setCat(x.k)}>
      <div className="row jb"><Icon name={x.ic} size={17} />{x.major && <span className="appr-badge"><Icon name="shield" size={10} />HR approval</span>}</div>
      <b>{x.k}</b><span>{x.fields.length} fields · {x.fields.map(f => f.f).slice(0, 2).join(', ')}…</span>
    </button>);
  const n0 = 1, step = (i) => i;
  return (
    <Card title="New update request" sub="Only the details captured during your onboarding are shown — pick a section, tick the fields to change and enter the new value">
      <Section title="1 · What do you want to change?">
        <div className="src-h"><span className="src-tag hr">HR</span>Entered by HR when your record was created</div>
        <div className="req-pick" style={{ marginBottom: 14 }}>{hrCats.map(x => <Pick key={x.k} x={x} />)}</div>
        <div className="src-h"><span className="src-tag you">You</span>Filled by you in the onboarding profile (ESS)</div>
        <div className="req-pick">{youCats.map(x => <Pick key={x.k} x={x} />)}</div>
      </Section>
      <Section title={'2 · ' + c.k} sub={c.src}
        right={<span className={'src-tag ' + (c.by === 'HR' ? 'hr' : 'you')}>{c.by === 'HR' ? 'Entered by HR' : 'Filled by you'}</span>}>
        {c.by === 'HR' && <div className="info-b a mb12"><Icon name="shield" size={15} /><div><b>These were set by HR during onboarding.</b> {c.note}</div></div>}
        <div className="chg-wrap">
          <div className="chg-row h"><span /><span>Field</span><span>Value on record (onboarding)</span><span>Requested Value</span></div>
          {c.fields.map(x => {
            const s = vals[x.f] || {};
            return <div key={x.f} className={'chg-row ' + (s.on ? 'on' : '')}>
              <span className={'cbx ' + (s.on ? 'on' : '')} onClick={() => set(x.f, { on: !s.on })} style={{ cursor: 'pointer' }}>{s.on && <Icon name="check" size={11} stroke={3} />}</span>
              <b className="sm row g6">{x.f}{x.major && <span className="hr-tag" title="Change needs HR approval"><Icon name="shield" size={9} />HR</span>}</b>
              <span className="cur">{x.v}</span>
              {x.opts ? <div className="sel"><select className="inp" value={s.v || ''} disabled={!s.on} onChange={e => set(x.f, { v: e.target.value })}><option value="" disabled>Select</option>{x.opts.filter(o => o !== x.v).map(o => <option key={o}>{o}</option>)}</select><Icon name="down" size={14} /></div>
                : <input className="inp" disabled={!s.on} type={/Date of|Expiry/.test(x.f) ? 'date' : 'text'} value={s.v || ''} placeholder={s.on ? 'New value' : '—'} onChange={e => set(x.f, { v: /IFSC|PAN|Name as on/.test(x.f) ? e.target.value.toUpperCase() : e.target.value })} />}
            </div>;
          })}
        </div>
        {cat === 'Bank Details' && <div className="info-b mt12"><Icon name="info" size={15} /><div>Enter the full account number — it's masked after submission. Account holder name must match your PAN. Requests approved after the 25th apply from next month's payroll.</div></div>}
      </Section>
      {c.doc && <Section title="3 · Supporting document" sub={c.doc + (docReq ? '' : ' · optional for the fields you picked')}>
        {doc ? <div className="att" style={{ marginTop: 0 }}><Icon name="paperclip" size={14} /><a>{doc}</a><span className="muted xs">Uploaded</span><div className="f1" /><Btn small variant="ghost" icon="trash" onClick={() => setDoc(null)} /></div>
          : <div onClick={() => setDoc(cat.toLowerCase().replace(/[^a-z]+/g, '_') + '_proof.pdf')}><Dropzone label="Upload proof" sub="PDF, JPG, PNG up to 5 MB" /></div>}
      </Section>}
      <Section title={(c.doc ? 4 : 3) + ' · Remarks for the reviewer'}>
        <Grid cols={2}>
          <Field label="Remarks" span={2}><Textarea value={rem} onChange={e => setRem(e.target.value)} placeholder="Why is this change needed?" /></Field>
        </Grid>
        <div style={{ marginTop: 12 }}><span className="chk" onClick={() => setAck(!ack)}><span className={'cbx ' + (ack ? 'on' : '')}>{ack && <Icon name="check" size={11} stroke={3} />}</span>I confirm the new details are correct and match my documents.</span></div>
      </Section>
      <div className="ffoot">
        <span className="muted xs">{changes.length ? <><b>{changes.length}</b> field{changes.length > 1 ? 's' : ''} selected · </> : ''}{major ? <><b>Goes to:</b> {ME.mgr} (advisory) → {ME.hr}, HR (approver)</> : <><b>Goes to:</b> {ME.mgr} → applied on approval</>}</span>
        <div className="row g8"><Btn onClick={onCancel}>Cancel</Btn>
          <Btn variant="primary" icon="send" disabled={!ok} onClick={() => onSubmit({ id: 'UR-2026-0' + (200 + Math.floor(Math.random() * 50)), cat, date: '12 Dec 2026', s: 'Pending', major, changes, doc, remarks: rem || '—',
            flow: major ? [['Submitted by you', '12 Dec 2026, just now', 'done'], ['Manager review (advisory)', ME.mgr + ' · Pending', 'cur'], ['HR approval', ME.hr], ['Applied to your profile', 'From effective date set by HR']]
              : [['Submitted by you', '12 Dec 2026, just now', 'done'], ['Manager approval', ME.mgr + ' · Pending', 'cur'], ['Applied to your profile', 'On approval']] })}>Submit Request</Btn></div>
      </div>
    </Card>
  );
}
function EmpRequests({ reqs, setReqs, mode, initCat, setMode }) {
  const [tab, setTab] = React.useState('All');
  const [sel, setSel] = React.useState(0);
  const cnt = s => reqs.filter(r => s === 'All' || r.s === s).length;
  const list = reqs.filter(r => tab === 'All' || r.s === tab);
  const r = list[sel] || list[0];
  return (
    <>
      <PageHeader icon="inbox" title="Update Requests" sub="Ask HR to change your profile details and track each request"
        actions={mode !== 'new' && <Btn variant="primary" icon="plus" onClick={() => setMode('new')}>New Request</Btn>} />
      <div className="info-b a mb12"><Icon name="shield" size={15} /><div><b>You can request changes only to details captured at onboarding.</b> Fields marked HR need proof and HR approval — e.g. DOB, ID numbers, bank and anything HR entered for you.</div></div>
      {mode === 'new' ? <NewRequest initCat={initCat} onCancel={() => setMode(null)} onSubmit={q => { setReqs([q, ...reqs]); setMode(null); setTab('All'); setSel(0); toast('Request submitted · ' + (q.major ? 'sent for HR approval' : 'sent to your manager')); }} /> : <>
        <Tabs tabs={[['All', cnt('All')], ['Pending', cnt('Pending')], ['Approved', cnt('Approved')], ['Rejected', cnt('Rejected')]]} value={tab} onChange={t => { setTab(t); setSel(0); }} />
        {!r ? <Card><div className="empty-st">No requests here.</div></Card> :
        <div className="cols-split">
          <Card pad={false}><div>{list.map((q, i) => (
            <div key={q.id} className={`my-req ${r === q ? 'on' : ''}`} onClick={() => setSel(i)}>
              <span className="ic-sq"><Icon name={(REQ_CATS.find(c => c.k === q.cat) || {}).ic || 'edit'} size={14} /></span>
              <div className="f1"><div className="row jb"><b>{q.cat}</b><span className="muted xs">{q.date}</span></div>
                <div className="row jb mt4"><span className="muted xs mono">{q.id} · {q.changes.length} field{q.changes.length > 1 ? 's' : ''}</span><div className="row g6">{q.major && <span className="appr-badge"><Icon name="shield" size={10} />HR</span>}<Status s={q.s} /></div></div></div>
            </div>))}</div></Card>
          <Card title={`${r.cat} change request`} sub={`${r.id} · raised ${r.date}`} actions={<div className="row g6">{r.major && <span className="appr-badge"><Icon name="shield" size={10} />Requires HR approval</span>}<Status s={r.s} /></div>}>
            <table className="diff">
              <thead><tr><th>Field</th><th>Current Value</th><th>Requested Value</th></tr></thead>
              <tbody>{r.changes.map(([f, a, b]) => <tr key={f}><td className="strong">{f}</td><td><s>{a}</s></td><td className="new">{b}</td></tr>)}</tbody>
            </table>
            {r.doc && <div className="att"><Icon name="paperclip" size={14} />Supporting document: <a>{r.doc}</a><Btn small variant="ghost" icon="eye">Preview</Btn></div>}
            <Section title="Your remarks"><div className="quote">{r.remarks}</div></Section>
            {r.reviewer && <Section title="Reviewer response" right={r.eff && <span className="muted xs">Effective from <b>{r.eff}</b></span>}>
              <div className={`info-b ${r.s === 'Rejected' ? 'a' : 'g'}`}><Avatar name={r.reviewer} size={24} /><div><b>{r.reviewer}</b> · {r.s}<div>{r.comment}</div></div></div>
            </Section>}
            <Section title="Approval progress"><Timeline items={r.flow.map(([t, s, st]) => ({ t, s, state: st }))} /></Section>
            <div className="ffoot">
              <span className="muted xs">{r.s === 'Pending' ? 'You can withdraw until a reviewer acts on it' : r.s === 'Rejected' ? 'Fix the issue and raise a fresh request' : 'Changes are now on your profile and in your edit log'}</span>
              <div className="row g8">
                {r.s === 'Pending' && <Btn icon="x" onClick={() => { setReqs(reqs.filter(x => x !== r)); setSel(0); toast('Request withdrawn', 'blue'); }}>Withdraw</Btn>}
                {r.s === 'Rejected' && <Btn variant="primary" icon="refresh" onClick={() => setMode('new', r.cat)}>Raise again</Btn>}
              </div>
            </div>
          </Card>
        </div>}
      </>}
    </>
  );
}

// ---------- Edit Log (own record only) ----------
function EmpEditLog() {
  const [sec, setSec] = React.useState('');
  const rows = MY_LOG.filter(l => !sec || l[2] === sec);
  return (
    <>
      <PageHeader icon="edit" title="My Edit Log" sub="Every change made to your employee record — who changed it, when, and why"
        actions={<Btn icon="download" onClick={() => toast('Downloading my_edit_log.pdf', 'blue')}>Download</Btn>} />
      <Card pad={false}>
        <div className="toolbar">
          <SearchBox placeholder="Search field…" />
          <div className="sel"><select className="inp" value={sec} onChange={e => setSec(e.target.value)}><option value="">All sections</option>{['Personal', 'Address', 'Bank Details', 'Job', 'Payroll'].map(o => <option key={o}>{o}</option>)}</select><Icon name="down" size={14} /></div>
          <Select options={['Update Request', 'Self Service', 'Manual', 'Bulk Import']} placeholder="All sources" />
          <Input type="date" defaultValue="2025-01-01" style={{ width: 150 }} /><span className="muted">to</span><Input type="date" defaultValue="2026-12-09" style={{ width: 150 }} />
        </div>
        <Table cols={[
          { k: 0, h: 'Timestamp', r: r => <span className="mono xs">{r[0]}</span> },
          { k: 1, h: 'Changed By', r: r => <div className="row g8"><Avatar name={r[1]} size={24} />{r[1]}</div> },
          { k: 2, h: 'Section', r: r => <Badge>{r[2]}</Badge> },
          { k: 3, h: 'Field' },
          { k: 4, h: 'Old Value', r: r => <s className="muted">{r[4]}</s> },
          { k: 5, h: 'New Value', r: r => <span className="new-v">{r[5]}</span> },
          { k: 6, h: 'Source', r: r => <Badge tone={SRC_TONE[r[6]] || 'gray'}>{r[6]}</Badge> },
          { k: 7, h: 'Reference', r: r => <span className="muted xs mono">{r[7]}</span> },
        ]} rows={rows} />
        <div className="pager"><span className="muted xs">Showing {rows.length} of {rows.length} entries · read-only</span></div>
      </Card>
    </>
  );
}

// ---------- Apply Resignation (self) ----------
function EmpResign() {
  const [ans, setAns] = React.useState({});
  const [buy, setBuy] = React.useState('No');
  const [ack, setAck] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const done = Object.keys(ans).filter(k => ans[k] && (!Array.isArray(ans[k]) || ans[k].length)).length;
  if (sent) return (<>
    <PageHeader icon="logout" title="Apply Resignation" sub="Your resignation has been submitted" />
    <div className="cols-2-1"><Card title="Resignation submitted" sub="RES-2026-0019 · 12 Dec 2026" actions={<Status s="In Review" />}>
      <div className="notice-calc"><div><span>Resignation date</span><b>12 Dec 2026</b></div><div><span>Notice period</span><b>30 days</b></div><div><span>Last working day (tentative)</span><b>08 Jan 2027</b></div></div>
      <Timeline items={[{ t: 'Submitted by you', s: '12 Dec 2026', state: 'done' }, { t: 'Reporting Manager', s: `${ME.mgr} · Pending`, state: 'cur' }, { t: 'HR Review', s: ME.hr }, { t: 'Notice period & handover', s: 'Tracked by HR' }, { t: 'Exit clearance & F&F', s: 'IT, Admin, Finance, Payroll' }]} />
      <div className="ffoot"><span className="muted xs">You can withdraw before your manager approves</span><Btn icon="x" onClick={() => { setSent(false); toast('Resignation withdrawn', 'blue'); }}>Withdraw</Btn></div>
    </Card></div></>);
  return (
    <>
      <PageHeader icon="logout" title="Apply Resignation" sub="Submit your resignation and a short exit survey. Your manager and HR will review it." />
      <div className="cols-2-1">
        <Card>
          <Section title="Your Details" sub="Pre-filled from your profile">
            <Grid cols={3}>
              <Field label="Employee"><LockedInput value={`${ME.name}`} /></Field>
              <Field label="Employee ID"><LockedInput value={ME.id} /></Field>
              <Field label="Department"><LockedInput value={ME.dept} /></Field>
              <Field label="Designation"><LockedInput value={ME.desig} /></Field>
              <Field label="Reporting Manager"><LockedInput value={ME.mgr} /></Field>
              <Field label="Date of Joining"><LockedInput value={ME.doj} /></Field>
            </Grid>
          </Section>
          <Section title="Resignation Details">
            <Grid cols={3}>
              <Field label="Resignation Date" req><Input type="date" defaultValue="2026-12-09" /></Field>
              <Field label="Notice Period" hint="As per your policy"><LockedInput value="30 days" /></Field>
              <Field label="Last Working Day" hint="Auto-calculated"><LockedInput value="08 Jan 2027" /></Field>
              <Field label="Request early release / buyout?"><div className="radios">{['No', 'Yes'].map(o => <span key={o} className={`rad ${buy === o ? 'on' : ''}`} onClick={() => setBuy(o)}><i />{o}</span>)}</div></Field>
              {buy === 'Yes' && <Field label="Preferred Last Working Day" req hint="Needs manager + HR approval"><Input type="date" /></Field>}
              {buy === 'Yes' && <Field label="Shortfall days" hint="Recovered in F&F if not waived"><LockedInput value="—" /></Field>}
              <Field label="Reason for Resignation" req span={buy === 'Yes' ? 3 : 1}><Select options={['Better opportunity', 'Higher studies', 'Relocation', 'Personal / Family', 'Health', 'Other']} /></Field>
              <Field label="Personal Email (post-exit)" req hint="For relieving letter & F&F"><Input defaultValue="fatima.khan95@gmail.com" /></Field>
              <Field label="Personal Mobile" req><Input defaultValue="+91 90000 22222" /></Field>
              <Field label="Resignation Letter / Message to Manager" req span={3}><Textarea rows={3} placeholder="Dear Aarav, I would like to formally resign from my position as Senior Developer…" /></Field>
            </Grid>
          </Section>
          <Section title="Quick exit survey" sub="Confidential · shared only with HR" right={<span className="muted xs"><b style={{ color: '#15803d' }}>{done}</b>/5 answered</span>}>
            <div className="bar" style={{ marginBottom: 14 }}><i style={{ width: `${done / 5 * 100}%`, animation: 'none' }} /></div>
            {EXIT_QS.map((q, k) => <ExitQ key={k} n={k + 1} item={q} val={ans[k]} set={v => setAns({ ...ans, [k]: v })} />)}
            <Field label="Anything else you'd like to share? (optional)"><Textarea rows={2} /></Field>
          </Section>
          <Section title="Attachment"><Dropzone label="Upload signed resignation letter (optional)" /></Section>
          <Section title="Declaration"><span className="chk" onClick={() => setAck(!ack)}><span className={`cbx ${ack ? 'on' : ''}`}>{ack && <Icon name="check" size={11} stroke={3} />}</span>I confirm this is accurate and I'll complete handover and return company assets before my last working day.</span></Section>
          <div className="ffoot"><span className="muted xs">Goes to {ME.mgr} → {ME.hr} (HR)</span><div className="row g8"><Btn>Cancel</Btn><Btn variant="primary" icon="send" disabled={!ack} onClick={() => { setSent(true); toast('Resignation submitted to your manager'); }}>Submit Resignation</Btn></div></div>
        </Card>
        <div className="stack">
          <Card title="What happens next">
            <Timeline items={[{ t: 'You submit', s: 'Today' }, { t: 'Manager review', s: ME.mgr }, { t: 'HR review', s: `${ME.hr} · confirms LWD` }, { t: 'Notice period & handover', s: '30 days' }, { t: 'Exit clearance & F&F', s: 'Settled within 45 days of LWD' }]} />
          </Card>
          <Card title="Assets to return" sub="As issued to you">
            <div className="ev-list">{[['laptop', 'MacBook Pro 14" · MQ-LT-0217'], ['idcard', 'ID & access card'], ['key', 'GitHub, Jira, VPN access']].map(([ic, t]) => <div key={t} className="ev"><span className="ic-sq"><Icon name={ic} size={13} /></span><div><b>{t}</b></div></div>)}</div>
          </Card>
          <div className="info-b"><Icon name="info" size={15} /><div>Leave balance is adjusted against notice period as per policy. Unused EL is encashed in F&F.</div></div>
        </div>
      </div>
    </>
  );
}

Object.assign(window, { MY_LOG, EmpRequests, EmpEditLog, EmpResign });
