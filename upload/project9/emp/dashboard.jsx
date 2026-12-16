// ============ Employee Dashboard (employee's own home) ============
function IdCard() {
  const [flip, setFlip] = React.useState(false);
  return (
    <div className={`idc ${flip ? 'flip' : ''}`} onClick={() => setFlip(!flip)} title="Tap to flip">
      <div className="idc-in">
        <div className="idc-f">
          <div className="idc-top"><span className="row g8"><span className="logo sm"><i /><i /><i /></span><b>MARQAITECH</b></span><span>EMPLOYEE</span></div>
          <div className="idc-mid">
            <div className="idc-ph">FK</div>
            <div><h4>{ME.name}</h4><p>{ME.desig} · {ME.dept}</p><span className="idc-id">{ME.id}</span></div>
          </div>
          <div className="idc-bot"><div className="idc-bar" /><span className="idc-hint"><Icon name="refresh" size={11} />Tap to flip</span></div>
        </div>
        <div className="idc-b">
          <div className="idc-top"><b>Card details</b><span>VALID TILL DEC 2027</span></div>
          <dl>
            <dt>Location</dt><dd>{ME.branch}</dd>
            <dt>Joined</dt><dd>{ME.doj}</dd>
            <dt>Blood group</dt><dd><span className="bg">{ME.blood}</span></dd>
            <dt>Emergency</dt><dd>Imran Khan · +91 98490 33211</dd>
          </dl>
          <div className="idc-bot"><span className="idc-hint">If found, return to Marqaitech, Madhapur, Hyderabad</span></div>
        </div>
      </div>
    </div>
  );
}

function MhRing({ pct, icon, delay = 0 }) {
  const [p, setP] = React.useState(0);
  React.useEffect(() => { const t = setTimeout(() => setP(pct), 250 + delay); return () => clearTimeout(t); }, [pct]);
  const r = 19, c = 2 * Math.PI * r;
  return (
    <span className="mh-ring">
      <svg width="44" height="44" viewBox="0 0 44 44">
        <defs><linearGradient id="mhg" x1="0" x2="1"><stop offset="0" stopColor="#4ade80" /><stop offset="1" stopColor="#2dd4bf" /></linearGradient></defs>
        <circle className="tr" cx="22" cy="22" r={r} />
        <circle className="pg" cx="22" cy="22" r={r} stroke="url(#mhg)" strokeDasharray={c} strokeDashoffset={c * (1 - p / 100)} />
      </svg>
      <span><Icon name={icon} size={15} /></span>
    </span>
  );
}

function MeHero({ go, open, pending, openReqs }) {
  const [now, setNow] = React.useState(new Date());
  React.useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  const h = now.getHours();
  const greet = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const time = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const date = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const stats = [
    { l: 'With Marqaitech', v: <>3<em>y</em> 6<em>m</em></>, s: `since ${ME.doj}`, pct: 70, ic: 'briefcase', go: () => go('profile', null, null, 'Job & Employment') },
    { l: 'Profile strength', v: <><CountUp to={86} /><em>%</em></>, s: '2 items to finish', pct: 86, ic: 'user', go: () => go('profile', null, null, 'Overview') },
    { l: 'Open requests', v: <CountUp to={openReqs} />, s: `${pending} awaiting HR`, pct: 50, ic: 'inbox', go: () => go('requests') },
    { l: 'Documents', v: <><CountUp to={11} /><em>/12</em></>, s: '1 needs re-upload', pct: 92, ic: 'file', go: () => go('profile', null, null, 'Documents') },
  ];
  return (
    <section className="mh">
      <div className="mh-bg"><i /><i /><i /></div>
      <div className="mh-top">
        <div>
          <span className="mh-chip"><span className="wx" /><b>{date}</b> · {time} · Hyderabad</span>
          <h1>{greet}, <span className="nm">{ME.first}</span></h1>
          <p>You have <b>{open} things</b> waiting on you and <b>{pending} request{pending !== 1 ? 's' : ''}</b> with HR. Everything else on your profile is up to date.</p>
          <div className="mh-cta">
            <span className="mh-btn pri" onClick={() => go('requests', 'new')}><Icon name="edit" size={14} />Update my details</span>
            <span className="mh-btn" onClick={() => toast('ID card downloaded as PDF')}><Icon name="download" size={14} />ID card</span>
            <span className="mh-btn" onClick={() => go('editlog')}><Icon name="list" size={14} />Edit log</span>
          </div>
        </div>
        <div className="mh-idw"><IdCard /></div>
      </div>
      <div className="mh-stats">{stats.map((s, i) => (
        <div key={s.l} className="mh-st" onClick={s.go}>
          <MhRing pct={s.pct} icon={s.ic} delay={i * 120} />
          <div><small>{s.l}</small><b>{s.v}</b><i>{s.s}</i></div>
        </div>))}
      </div>
    </section>
  );
}

function EmpDashboard({ go, reqs }) {
  const [todo, setTodo] = React.useState({});
  const [wish, setWish] = React.useState({});
  const tasks = [
    ['shield', 'amber', 'Acknowledge updated Code of Conduct', 'Policy v4.2 · takes ~4 min', 'Due 15 Dec', 'Review'],
    ['file', 'red', 'Re-upload address proof', 'HR returned it: image was blurred', 'Due 18 Dec', 'Upload'],
    ['phone', 'blue', 'Add a second emergency contact', 'Recommended for everyone', null, 'Add'],
    ['laptop', 'purple', 'Confirm your assigned assets', 'Annual asset verification · 3 items', 'Due 31 Dec', 'Confirm'],
  ];
  const open = tasks.filter((_, i) => !todo[i]).length;
  const pend = reqs.filter(r => r.s === 'Pending');
  const stepsOf = r => r.flow.map(([t, d]) => [t.replace(' by you', '').replace(' (advisory)', ''), d.split(' · ').slice(-1)[0]]);
  const curOf = r => { const i = r.flow.findIndex(f => f[2] === 'cur'); return i < 0 ? r.flow.length : i; };
  return (<>
    <MeHero go={go} open={open} pending={pend.length} openReqs={pend.length} />

    <div className="me-row a">
      <div className="me-card">
        <div className="me-ch"><div><h3>Needs your attention <span className="n">{open}</span></h3><p>Clear these to keep your record compliant</p></div></div>
        <div className="me-cb"><div className="todo">{tasks.map(([ic, tone, t, s, due, cta], i) =>
          <div key={i} className={`td ${todo[i] ? 'done' : ''}`}>
            <span className={`td-ic ${tone}`}><Icon name={todo[i] ? 'check' : ic} size={16} stroke={todo[i] ? 2.6 : 1.8} /></span>
            <div style={{ minWidth: 0 }}><b>{t}</b><span>{s}{due && <> · <span className="due">{due}</span></>}</span></div>
            {todo[i] ? <Badge tone="green">Done</Badge> : <Btn small onClick={() => { setTodo({ ...todo, [i]: true }); toast(t + ' — done'); }}>{cta}</Btn>}
          </div>)}
        </div></div>
      </div>

      <div className="me-card">
        <div className="me-ch"><div><h3>Request tracker</h3><p>Follow every change you've asked HR for</p></div><span className="me-link" onClick={() => go('requests')}>All requests<Icon name="right" size={13} /></span></div>
        <div className="me-cb">
          {reqs.slice(0, 3).map(r => (
            <div key={r.id} className="rq" style={{ cursor: 'pointer' }} onClick={() => go('requests')}>
              <div className="rq-h"><div><b>{r.cat} change</b><span>{r.changes.map(c => c[0]).slice(0, 2).join(', ')} · raised {r.date.slice(0, 6)}</span></div>
                {r.s === 'Pending' && r.major ? <span className="appr-badge"><Icon name="shield" size={10} />HR approval</span> : <Status s={r.s === 'Approved' ? 'Completed' : r.s} />}</div>
              <div className="rq-steps">{stepsOf(r).map(([l, d], j) =>
                <div key={j} className={`rq-s ${j < curOf(r) || r.s !== 'Pending' ? 'done' : j === curOf(r) ? 'cur' : ''}`}><i />{l}{d && <em>{d}</em>}</div>)}
              </div>
            </div>))}
        </div>
      </div>
    </div>

    <div className="me-card" style={{ marginBottom: 16 }}>
      <div className="me-ch"><div><h3>My journey at Marqaitech</h3><p>Milestones from your employee record</p></div><span className="me-link" onClick={() => go('profile', null, null, 'Job & Employment')}>Job history<Icon name="right" size={13} /></span></div>
      <div className="jr">
        <div className="jr-track">
          <div className="jr-line" />
          <div className="jr-fill" style={{ width: 'calc(100% / 6 * 3.9)' }} />
          <span className="jr-now" style={{ left: 'calc(100% / 12 + 100% / 6 * 3.9)' }}>You are here</span>
          {[
            ['Jun 2023', 'Joined', 'Developer · Hyderabad HQ', 'big', 'userPlus'],
            ['Dec 2023', 'Confirmed', 'Probation completed', '', 'check'],
            ['Apr 2024', 'Moved to Platform team', 'Under Aarav Mehta', '', 'transfer'],
            ['Apr 2025', 'Promoted', 'Senior Developer · L3', 'big', 'trend'],
            ['Apr 2027', 'Next review cycle', 'Eligible for L2', 'fut', 'chart'],
            ['Jun 2027', '4-year anniversary', 'In 6 months', 'fut', 'cake'],
          ].map(([d, t, s, cls, ic], i) => (
            <div key={i} className={`jr-m ${cls}`}>
              <span className="jr-dot"><Icon name={ic} size={11} stroke={2.4} /></span>
              <small>{d}</small><b>{t}</b><span>{s}</span>
            </div>))}
        </div>
      </div>
    </div>

    <div className="me-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
      <div className="me-card">
        <div className="me-ch"><div><h3>Assets with me</h3><p>Issued by IT · return on exit</p></div><span className="me-link" onClick={() => go('profile', null, null, 'Assets')}>Details<Icon name="right" size={13} /></span></div>
        <div className="me-cb">
          {[['laptop', 'MacBook Pro 14" M3', 'Issued 12 Jun 2023', 'MQ-LT-0412'], ['idcard', 'Access card', 'HQ · Floors 3 & 4', 'AC-30981'], ['phone', 'Headset — Jabra Evolve2', 'Issued 02 Feb 2025', 'MQ-HS-0077']].map(([ic, t, s, tag]) =>
            <div key={tag} className="as"><span className="asset-ic"><Icon name={ic} size={16} /></span><div style={{ minWidth: 0 }}><b>{t}</b><span>{s}</span></div><span className="mono">{tag}</span></div>)}
          <div className="row jb mt8"><span className="muted xs">Something missing or faulty?</span><span className="me-link" onClick={() => toast('IT ticket raised', 'blue')}>Report an issue</span></div>
        </div>
      </div>

      <div className="me-card">
        <div className="me-ch"><div><h3>Celebrate your colleagues</h3><p>This week</p></div></div>
        <div className="me-cb">
          {[['Kavya Joshi', 'Birthday · today', 'cake', '#ec4899'], ['Arjun Nair', '3 yrs at Marqaitech · Sat', 'briefcase', '#16a34a'], ['Neha Gupta', 'Joined Platform team · Mon', 'userPlus', '#2563eb'], ['Rohan Kulkarni', 'Birthday · 16 Dec', 'cake', '#ec4899']].map(([n, s, ic, c]) =>
            <div key={n} className="cel">
              <span className="cel-av"><Avatar name={n} size={36} /><i style={{ color: c }}><Icon name={ic} size={10} stroke={2.4} /></i></span>
              <div style={{ minWidth: 0 }}><b>{n}</b><span>{s}</span></div>
              <button className={`wish ${wish[n] ? 'on' : ''}`} onClick={() => { setWish({ ...wish, [n]: true }); if (!wish[n]) toast(`Wishes sent to ${n.split(' ')[0]}`); }}>
                {wish[n] ? <><Icon name="check" size={12} stroke={2.6} />Sent</> : 'Wish'}</button>
            </div>)}
        </div>
      </div>
    </div>
  </>);
}

Object.assign(window, { EmpDashboard, IdCard });
