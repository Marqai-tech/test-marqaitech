// ─────────────────────────────────────────────────────────────
// PREBOARDING MOCK — CSS
// Exact design system extracted from the live requisitions page
// (3boxes-hrms-inky.vercel.app/requisitions): Segoe UI, indigo
// ink palette, same radii / font sizes / component patterns.
// ─────────────────────────────────────────────────────────────

export const pbCss = `
:root{
  --pbink:#1e1b3a; --pbink2:#4b4766; --pbmut:#8b87a3; --pbline:#e6e4f0;
  --pbbg:#f6f5fb; --pbbrand:#4f46e5; --pbbrand2:#4338ca; --pbbrandsoft:#eef0fe;
  --pbok:#0e9f6e; --pboksoft:#e3f7ef;
  --pbwarn:#b45309; --pbwarnsoft:#fdf3e0;
  --pbbad:#c2373b; --pbbadsoft:#fdeaea;
  --pbinfo:#0b6fb8; --pbinfosoft:#e5f2fb;
  --pbviolet:#7c3aed; --pbvioletsoft:#f3ecfe;
}
.pb-shell{font-family:'Segoe UI',system-ui,-apple-system,sans-serif;background:var(--pbbg);color:var(--pbink);min-height:100vh;display:flex;flex-direction:column;}

/* ── Page frame (same as .rq-page) ── */
.pb-page{max-width:1180px;margin:0 auto;padding:18px 24px 60px;width:100%;}
.pb-page h1{font-size:22px;letter-spacing:-.2px;font-weight:700;}
.pb-mut{color:var(--pbmut);}
.pb-ink2{color:var(--pbink2);}
.pb-sub{display:block;font-size:10.5px;color:var(--pbmut);margin-top:1px;font-weight:400;}

/* ── Buttons (same as .rq-btn family) ── */
.pb-btn{border-radius:9px;padding:9px 16px;font-size:13px;font-weight:600;border:1px solid var(--pbline);background:#fff;cursor:pointer;color:var(--pbink);transition:.15s;font-family:inherit;display:inline-flex;align-items:center;gap:6px;justify-content:center;}
.pb-btn:hover{border-color:#c9cdfa;}
.pb-btn.pri{background:var(--pbbrand);border-color:var(--pbbrand);color:#fff;}
.pb-btn.pri:hover{background:var(--pbbrand2);}
.pb-btn.ok{background:var(--pbok);border-color:var(--pbok);color:#fff;}
.pb-btn.ok:hover{filter:brightness(.94);}
.pb-btn.bad{background:#fff;border-color:#f0caca;color:var(--pbbad);}
.pb-btn.bad:hover{background:var(--pbbadsoft);}
.pb-btn.badf{background:var(--pbbad);border-color:var(--pbbad);color:#fff;}
.pb-btn.warnb{background:#fff;border-color:#f3dfb6;color:var(--pbwarn);}
.pb-btn.warnb:hover{background:var(--pbwarnsoft);}
.pb-btn.sm{padding:6px 12px;font-size:12px;border-radius:8px;}
.pb-btn.row{padding:5px 10px;font-size:11.5px;border-radius:8px;line-height:1.2;}
.pb-btn:disabled{opacity:.55;cursor:not-allowed;}

/* ── Cards (same as .rq-card / .rq-chead) ── */
.pb-card{background:#fff;border:1px solid var(--pbline);border-radius:14px;overflow:hidden;margin-bottom:16px;}
.pb-chead{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--pbline);flex-wrap:wrap;}
.pb-chead h3{font-size:14px;}
.pb-chead .ml{margin-left:auto;font-size:11.5px;color:var(--pbmut);}
.pb-cbody{padding:16px 18px;}

/* ── Filter chips (same as .rq-fchip) ── */
.pb-fchip{border:1px solid var(--pbline);border-radius:18px;padding:5px 12px;font-size:11.5px;background:#f9f8fd;color:var(--pbink2);cursor:pointer;transition:.15s;font-family:inherit;}
.pb-fchip:hover{border-color:#c9cdfa;}
.pb-fchip.on{background:var(--pbbrandsoft);border-color:#c9cdfa;color:var(--pbbrand2);font-weight:600;}
.pb-fchip .n{font-size:10px;background:#fff;border:1px solid var(--pbline);border-radius:9px;padding:0 6px;margin-left:4px;font-weight:700;color:var(--pbink2);}
.pb-fchip.on .n{background:var(--pbbrand);border-color:var(--pbbrand);color:#fff;}
.pb-chiprow{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px;}

/* ── Status chips (same as .rq-chip) ── */
.pb-chip{font-size:10px;font-weight:700;border-radius:12px;padding:3px 9px;white-space:nowrap;display:inline-block;}
.pb-c-ok{background:var(--pboksoft);color:var(--pbok);}
.pb-c-warn{background:var(--pbwarnsoft);color:var(--pbwarn);}
.pb-c-bad{background:var(--pbbadsoft);color:var(--pbbad);}
.pb-c-info{background:var(--pbinfosoft);color:var(--pbinfo);}
.pb-c-vio{background:var(--pbvioletsoft);color:var(--pbviolet);}
.pb-c-mut{background:#f1f0f8;color:var(--pbink2);}
.pb-c-brand{background:var(--pbbrandsoft);color:var(--pbbrand2);}

/* ── Table (same as .rq-tbl) ── */
.pb-twrap{overflow-x:auto;}
.pb-tbl{width:100%;border-collapse:collapse;font-size:12.5px;}
.pb-tbl th{text-align:left;padding:9px 16px;background:#faf9fe;color:var(--pbmut);font-size:10px;text-transform:uppercase;letter-spacing:.5px;border-bottom:1px solid var(--pbline);white-space:nowrap;}
.pb-tbl td{padding:11px 16px;border-bottom:1px solid #f2f1f9;vertical-align:middle;}
.pb-tbl tr:last-child td{border-bottom:none;}
.pb-row{cursor:pointer;transition:.12s;}
.pb-row:hover{background:#faf9fe;}
.pb-row.sel{background:var(--pbbrandsoft);}

/* ── Avatar ── */
.pb-av{width:30px;height:30px;border-radius:50%;color:#fff;font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;}
.pb-av.lg{width:44px;height:44px;font-size:15px;}
.pb-who{display:flex;align-items:center;gap:9px;}
.pb-who b{font-size:12.5px;font-weight:700;color:var(--pbink);display:block;}
.pb-who .pb-sub{margin-top:1px;}

/* ── Progress dots (same as .rq-pdots) ── */
.pb-pdots{display:inline-flex;gap:3px;vertical-align:middle;}
.pb-pd{width:7px;height:7px;border-radius:50%;background:#e4e2f0;}
.pb-pd.on{background:var(--pbbrand);}
.pb-pd.cur{background:var(--pbwarn);box-shadow:0 0 0 2px var(--pbwarnsoft);}
.pb-pd.rej{background:var(--pbbad);}

/* ── Timeline (same as .rq-tl) ── */
.pb-tl{border-left:2px solid var(--pbline);margin:14px 0 0 7px;padding-left:15px;}
.pb-te{position:relative;margin-bottom:14px;font-size:12px;line-height:1.5;color:var(--pbink2);}
.pb-te::before{content:'';position:absolute;left:-21.5px;top:4px;width:9px;height:9px;border-radius:50%;background:#c9cdfa;}
.pb-te.done::before{background:var(--pbok);}
.pb-te.now::before{background:var(--pbwarn);}
.pb-te.rej::before{background:var(--pbbad);}
.pb-te b{color:var(--pbink);font-size:12.5px;}
.pb-te .tt{font-size:10.5px;color:var(--pbmut);display:block;margin-top:1px;}

/* ── Inputs (same as .rq-inp) ── */
.pb-inp{border:1px solid var(--pbline);border-radius:9px;padding:9px 12px;font-size:13px;background:#fff;width:100%;color:var(--pbink);outline:none;font-family:inherit;}
.pb-inp:focus{border-color:#c9cdfa;box-shadow:0 0 0 2px var(--pbbrandsoft);}
.pb-f label{display:block;font-size:11.5px;font-weight:600;margin-bottom:5px;}
.pb-f label .req{color:var(--pbbad);}
.pb-hint2{font-size:10.5px;color:var(--pbmut);margin-top:4px;line-height:1.4;}
textarea.pb-inp{resize:vertical;min-height:64px;}

/* ── Meta cells (same as .rq-dm) ── */
.pb-dm{flex:1;min-width:110px;background:#faf9fe;border:1px solid var(--pbline);border-radius:10px;padding:8px 10px;}
.pb-dm .l{font-size:9px;font-weight:800;letter-spacing:.5px;text-transform:uppercase;color:var(--pbmut);}
.pb-dm .v{font-size:12px;font-weight:600;margin-top:2px;}
.pb-dmeta{display:flex;gap:7px;margin-top:12px;flex-wrap:wrap;}

/* ── Tabs ── */
.pb-tabs{display:flex;gap:4px;background:#fff;border:1px solid var(--pbline);border-radius:12px;padding:5px;margin-bottom:16px;overflow-x:auto;}
.pb-tab{border:1px solid transparent;background:none;border-radius:9px;padding:8px 14px;font-size:12.5px;font-weight:600;color:var(--pbmut);cursor:pointer;white-space:nowrap;transition:.15s;font-family:inherit;display:inline-flex;align-items:center;gap:6px;}
.pb-tab:hover{color:var(--pbbrand2);background:#faf9fe;}
.pb-tab.on{background:var(--pbbrandsoft);border-color:#c9cdfa;color:var(--pbbrand2);}
.pb-tab .n{font-size:10px;font-weight:700;background:#fff;border:1px solid var(--pbline);border-radius:9px;padding:0 6px;color:var(--pbink2);}
.pb-tab.on .n{background:var(--pbbrand);border-color:var(--pbbrand);color:#fff;}

/* ── KPI cards (dashboard) ── */
.pb-kpis{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin-bottom:16px;}
@media(max-width:1100px){.pb-kpis{grid-template-columns:repeat(3,1fr);}}
@media(max-width:640px){.pb-kpis{grid-template-columns:repeat(2,1fr);}}
.pb-kpi{background:#fff;border:1px solid var(--pbline);border-radius:14px;padding:14px 16px;cursor:pointer;transition:.15s;}
.pb-kpi:hover{border-color:#c9cdfa;box-shadow:0 4px 14px rgba(79,70,229,.08);transform:translateY(-1px);}
.pb-kpi .l{font-size:9.5px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;color:var(--pbmut);}
.pb-kpi .v{font-size:26px;font-weight:800;letter-spacing:-.5px;margin-top:6px;line-height:1;}
.pb-kpi .s{font-size:10.5px;color:var(--pbmut);margin-top:5px;}
.pb-kpi .ic{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:14px;float:right;}

/* ── Two-column workspace ── */
.pb-split{display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:16px;align-items:start;}
@media(max-width:1020px){.pb-split{grid-template-columns:1fr;}}
.pb-panel{position:sticky;top:68px;}

/* ── Funnel bars ── */
.pb-bar{display:flex;align-items:center;gap:10px;margin-bottom:8px;cursor:pointer;}
.pb-bar .t{width:110px;text-align:right;font-size:11.5px;color:var(--pbink2);flex-shrink:0;font-weight:600;}
.pb-bar .tr{height:26px;flex:1;background:#f1f0f8;border-radius:8px;overflow:hidden;}
.pb-bar .fi{height:100%;border-radius:8px;display:flex;align-items:center;justify-content:flex-end;padding:0 9px;color:#fff;font-size:11px;font-weight:700;transition:width .5s;min-width:26px;}

/* ── Attention list ── */
.pb-att{display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid var(--pbline);background:#faf9fe;border-radius:11px;padding:9px 12px;margin-bottom:8px;cursor:pointer;transition:.15s;}
.pb-att:hover{border-color:#c9cdfa;background:var(--pbbrandsoft);}
.pb-att b{font-size:12px;display:block;}
.pb-att span{font-size:10.5px;color:var(--pbmut);}

/* ── Doc rows in review panel ── */
.pb-doc{display:flex;align-items:center;gap:10px;border:1px solid var(--pbline);border-radius:11px;padding:10px 12px;margin-bottom:8px;background:#fff;transition:.15s;}
.pb-doc.appr{border-color:#bfe8d7;background:var(--pboksoft);}
.pb-doc.rej{border-color:#f0caca;background:var(--pbbadsoft);}
.pb-doc .nm{font-size:12.5px;font-weight:700;}
.pb-doc .st{font-size:10.5px;color:var(--pbmut);margin-top:1px;display:block;}
.pb-doc .ac{margin-left:auto;display:flex;gap:6px;flex-shrink:0;}

/* ── Toggle switch ── */
.pb-tgl{position:relative;width:40px;height:22px;border-radius:11px;background:#d9d7e8;border:none;cursor:pointer;transition:.2s;flex-shrink:0;}
.pb-tgl.on{background:var(--pbbrand);}
.pb-tgl::after{content:'';position:absolute;top:2.5px;left:2.5px;width:17px;height:17px;border-radius:50%;background:#fff;transition:.2s;box-shadow:0 1px 2px rgba(0,0,0,.2);}
.pb-tgl.on::after{left:20.5px;}
.pb-setrow{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:13px 0;border-bottom:1px solid #f2f1f9;}
.pb-setrow:last-child{border-bottom:none;}
.pb-setrow b{font-size:13px;font-weight:600;display:block;}
.pb-setrow p{font-size:11px;color:var(--pbmut);margin-top:2px;line-height:1.5;max-width:420px;}

/* ── Email preview ── */
.pb-mail{border:1px solid var(--pbline);border-radius:12px;overflow:hidden;}
.pb-mail .mh{background:#faf9fe;border-bottom:1px solid var(--pbline);padding:10px 14px;}
.pb-mail .mh .s{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.5px;color:var(--pbmut);}
.pb-mail .mh .t{font-size:12.5px;font-weight:700;margin-top:2px;}
.pb-mail .mb{padding:14px;font-size:12.5px;line-height:1.65;color:var(--pbink2);}
.pb-mail .mb b{color:var(--pbink);}
.pb-cta{display:inline-block;background:var(--pbbrand);color:#fff;border-radius:9px;padding:8px 16px;font-size:12px;font-weight:600;}

/* ── Banner (same as .rq-onb) ── */
.pb-onb{display:flex;gap:14px;align-items:center;background:linear-gradient(120deg,#eef0fe 0%,#f6effe 100%);border:1px solid #dcd9f5;border-radius:14px;padding:13px 16px;margin:0 0 16px;}
.pb-onb .ic{width:38px;height:38px;border-radius:11px;background:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0;box-shadow:0 1px 3px rgba(30,27,58,.08);}
.pb-onb b{font-size:13px;}
.pb-onb p{font-size:11.5px;color:var(--pbink2);margin-top:2px;line-height:1.5;}

/* ── Reports ── */
.pb-bars{display:flex;align-items:flex-end;gap:14px;height:150px;padding:0 4px;}
.pb-bcol{flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;height:100%;justify-content:flex-end;}
.pb-bcol .b{width:100%;max-width:44px;border-radius:7px 7px 3px 3px;background:var(--pbbrand);transition:.4s;position:relative;}
.pb-bcol .b.warn{background:var(--pbwarn);}
.pb-bcol .b.ok{background:var(--pbok);}
.pb-bcol .b.bad{background:var(--pbbad);}
.pb-bcol .b:hover{filter:brightness(1.12);}
.pb-bcol .v{font-size:10.5px;font-weight:800;color:var(--pbink);}
.pb-bcol .t{font-size:9.5px;color:var(--pbmut);font-weight:600;text-align:center;line-height:1.2;}

/* ── Sidebar (dashboard chrome, dark like real app) ── */
.sb-side{width:228px;background:#0f172a;min-height:100vh;display:flex;flex-direction:column;position:sticky;top:0;flex-shrink:0;}
.sb-logo{display:flex;align-items:center;gap:9px;padding:16px 16px 14px;border-bottom:1px solid #1e293b;}
.sb-logo .lg{width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#4f46e5,#7c3aed);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:13px;flex-shrink:0;}
.sb-logo b{color:#fff;font-size:13px;letter-spacing:-.2px;}
.sb-logo span{display:block;font-size:9px;color:#64748b;font-weight:600;letter-spacing:.4px;text-transform:uppercase;}
.sb-nav{flex:1;padding:10px 10px;overflow-y:auto;}
.sb-sec{font-size:9px;font-weight:800;letter-spacing:.8px;text-transform:uppercase;color:#475569;padding:12px 8px 5px;}
.sb-it{display:flex;align-items:center;gap:9px;padding:8px 10px;border-radius:8px;font-size:12.5px;color:#94a3b8;cursor:pointer;transition:.15s;margin-bottom:1px;font-weight:500;}
.sb-it:hover{background:#1e293b;color:#e2e8f0;}
.sb-it.on{background:var(--pbbrand);color:#fff;font-weight:600;}
.sb-it .ic{font-size:14px;width:18px;text-align:center;flex-shrink:0;}
.sb-it .bdg{margin-left:auto;font-size:9px;font-weight:700;background:#1e293b;color:#94a3b8;border-radius:8px;padding:1px 6px;}
.sb-it.on .bdg{background:rgba(255,255,255,.2);color:#fff;}
.sb-user{border-top:1px solid #1e293b;padding:12px;display:flex;align-items:center;gap:9px;}
.sb-user b{color:#e2e8f0;font-size:12px;display:block;}
.sb-user span{font-size:10px;color:#64748b;}

/* ── Topbar ── */
.sb-top{height:54px;background:#fff;border-bottom:1px solid var(--pbline);display:flex;align-items:center;gap:14px;padding:0 20px;position:sticky;top:0;z-index:30;}
.sb-crumb{font-size:12.5px;color:var(--pbmut);}
.sb-crumb b{color:var(--pbink);font-weight:700;}
.sb-top .ml{margin-left:auto;display:flex;align-items:center;gap:12px;}

/* ── Mock footer ── */
.pb-mockbar{position:fixed;bottom:0;left:0;right:0;background:#1e1b3a;color:#c9cdfa;font-size:11px;letter-spacing:.3px;padding:7px 18px;display:flex;align-items:center;gap:8px;z-index:50;justify-content:center;font-family:'Segoe UI',system-ui,sans-serif;}
.pb-mockbar .dot{width:8px;height:8px;border-radius:50%;background:#f59e0b;animation:pb-blink 1.6s infinite;}
@keyframes pb-blink{0%,100%{opacity:1}50%{opacity:.35}}
.pb-shell{padding-bottom:34px;}

/* ── Section title (same as .rq-fsec .fs-t) ── */
.pb-fsec{margin-bottom:14px;}
.pb-fsec .fs-t{display:flex;align-items:center;gap:8px;font-size:11px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;color:var(--pbbrand2);margin-bottom:10px;}
.pb-fsec .fs-t .n{width:18px;height:18px;border-radius:50%;background:var(--pbbrandsoft);color:var(--pbbrand2);display:flex;align-items:center;justify-content:center;font-size:10px;}

/* scrollbars inside panels */
.pb-scroll{overflow-y:auto;}
.pb-scroll::-webkit-scrollbar{width:8px;height:8px;}
.pb-scroll::-webkit-scrollbar-thumb{background:#d3d1e4;border-radius:8px;border:2px solid #fff;}
.pb-scroll::-webkit-scrollbar-track{background:transparent;}

/* layout helpers */
.pb-grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px;}
@media(max-width:900px){.pb-grid2{grid-template-columns:1fr;}}
.pb-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:40px 20px;gap:8px;}
.pb-empty .ic{width:44px;height:44px;border-radius:13px;background:var(--pbbrandsoft);color:var(--pbbrand2);display:flex;align-items:center;justify-content:center;font-size:20px;}
.pb-empty b{font-size:13px;}
.pb-empty span{font-size:11.5px;color:var(--pbmut);max-width:230px;line-height:1.5;}
`;
