// ICD_TEST_JS (Library Manager): the Analysis window's cockpit UI on the demo workspace, checked through the DOM and
// ANA.state / ANA.runs against independent computations; screenshots a..i. The ANALYSES section is the list of chosen
// analyses (rows: switch, Space/Enter/Delete, remove) and the Choose Analyses dialog (types by group, live when-fields,
// drafts per type, OK/Apply/Cancel, arrow keys, the double-click guard); an old state lists its enabled analyses.
//   tests/run.sh tests/t_anaui.js <out>                                                  (checks + screenshots a-f, h, i)
//   tests/run.sh tests/t_anaui.js <out> libmgr --size 800x520 --test-arg mode=small      (narrow-window checks, screenshot g)
//   tests/run.sh tests/t_anaui.js <out> libmgr --size 760x480 --test-arg mode=small      (the same at the minimum size)
// The result ([test] {...}) has pass:false if a check failed or a page logged an error; the runner also prints
// "[ana] error: ..." for any console error, which must not appear.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut;
  const dir = OUT + '/ws';
  const R = { pass: true, failed: [], checks: 0, shots: [], notes: {} };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  // run fn(...args) in the newest Analysis window; it returns { fails: [..], ... }
  const ana = async (fn, ...args) => {
    const r = await Host.dev.eval('ana:last', `(async () => { const T = window.__T; const out = await (${fn})(...${JSON.stringify(args)}); return out; })()`);
    if (r.error) { R.pass = false; R.failed.push('eval: ' + r.error); return {}; }
    const v = r.value || {};
    for (const f of v.fails || []) { R.pass = false; R.failed.push(f); }
    R.checks += v.n || 0;
    return v;
  };
  const shot = async (name, wait = 400) => { await sleep(wait); await Host.dev.snapshot('ana:last', `${OUT}/${name}.png`); R.shots.push(`${OUT}/${name}.png`); };
  // test helpers inside the Analysis window
  const helpers = () => {
    window.__errs = [];
    window.addEventListener('error', (e) => window.__errs.push('uncaught: ' + e.message));
    const T = {
      fails: [], n: 0,
      ok(c, name, d = '') { T.n++; if (!c) T.fails.push(`${name}${d !== '' ? ' — ' + d : ''}`); },
      eq(a, b, name) { T.ok(JSON.stringify(a) === JSON.stringify(b), name, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`); },
      take() { const r = { fails: T.fails.concat(window.__errs.map((e) => 'page: ' + e)), n: T.n }; T.fails = []; T.n = 0; window.__errs = []; return r; },
      $: (s, el = document) => el.querySelector(s),
      $$: (s, el = document) => [...el.querySelectorAll(s)],
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      txt: (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null),
      key(el, key) { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); },
      type(el, v, ev = 'input') { el.value = v; el.dispatchEvent(new Event(ev, { bubbles: true })); },
      // an independent spec check (the three forms of the spec column)
      spec(s, v) {
        if (!s || typeof v !== 'number') return null;
        let m;
        if ((m = /^<\s*(\S+)$/.exec(s.trim()))) return v < parseSI(m[1]);
        if ((m = /^>\s*(\S+)$/.exec(s.trim()))) return v > parseSI(m[1]);
        if ((m = /^(\S+)\s+(\S+)$/.exec(s.trim()))) return v >= parseSI(m[1]) && v <= parseSI(m[2]);
        return null;
      },
    };
    window.__T = T;
    return { n: 0 };
  };
  const OUTPUTS = [
    { name: 'in', expr: 'v(in)', analysis: 'tran', plot: true, spec: '' },
    { name: 'out', expr: 'v(out)', analysis: 'tran', plot: true, spec: '' },
    { name: 'tpHL', expr: 'cross(v(out), vdd/2, 1, "fall") - cross(v(in), vdd/2, 1, "rise")', analysis: 'tran', plot: false, spec: '< 100p' },
    { name: 'tpLH', expr: 'cross(v(out), vdd/2, 1, "rise") - cross(v(in), vdd/2, 1, "fall")', analysis: 'tran', plot: false, spec: '< 80p' },
    { name: 'power', expr: '-average(i(V0))*vdd', analysis: 'tran', plot: false, spec: '< 10u' },
    { name: 'vout_op', expr: 'v(out)', analysis: 'op', plot: false, spec: '' },
  ];

  if (A.mode === 'small') {
    // a window opened without a workspace (fresh settings: no last workspace yet)
    await Host.openWindow('ana', { key: 'nows' });
    await sleep(1200);
    await shot('g0_no_workspace');
  }
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  LM.openWorkspace(dir);
  await Host.openWindow('ana', { key: 'demo_sky/inv_tb', lib: 'demo_sky', cell: 'inv_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  await Host.dev.eval('ana:last', `(${helpers})()`);

  if (A.mode === 'small') {
    const sz = await ana(async (outs) => {
      ANA.state.outputs = outs; ANA.renderRight(); await ANA.run(); await T.sleep(300);
      const W = window.innerWidth;
      const lw = ANA.leftEl.getBoundingClientRect().width;
      T.ok(lw <= W * 0.34 + 1, 'setup panel at most 34% of the window', `${lw} of ${W}`);
      T.ok(ANA.leftW > lw || ANA.leftW === lw, 'stored width kept');
      // the Analysis, Spec and Value cells of the first output row can be brought into view; Name stays visible
      const body = ANA.outBody, tr = T.$('.ana-outs tbody tr');
      for (const c of ['c-an', 'c-spec', 'c-val']) {
        const td = tr.querySelector('td.' + c);
        td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        await T.sleep(30);
        const r = td.getBoundingClientRect(), b = body.getBoundingClientRect(), nm = tr.querySelector('td.c-name').getBoundingClientRect();
        T.ok(r.left >= nm.right - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1, `${c} reachable at ${W}px, Name visible`, JSON.stringify([r.left, r.right, nm.left, nm.right, b.left, b.right]));
        T.ok(nm.left >= b.left - 1, `Name column stays in view at ${W}px`);
      }
      body.scrollLeft = 0;
      return { ...T.take(), w: W, h: window.innerHeight, leftW: lw, overflowX: document.querySelector('.ana-runbar').scrollWidth > document.querySelector('.ana-runbar').clientWidth + 1 };
    }, OUTPUTS);
    R.notes.small = { w: sz.w, h: sz.h, leftW: sz.leftW, runbarOverflow: sz.overflowX };
    await shot(`g_small_${sz.w}x${sz.h}`);
    return R;
  }

  // ------------------------------------------------------------ setup panel, run bar, cards (before any run)
  await ana(async () => {
    const tools = Host.tools().tools;
    // simulator seg <-> state.simulator
    const segBtn = (v) => T.$(`.ana-simseg button[data-sim="${v}"]`);
    T.eq(T.$$('.ana-simseg button').map((b) => b.dataset.sim), ['ngspice', 'xyce', 'vacask'], 'simulator seg buttons');
    T.ok(segBtn('ngspice').classList.contains('on') && ANA.state.simulator === 'ngspice', 'seg shows ngspice');
    for (const v of ['xyce', 'vacask']) {
      T.ok(segBtn(v).classList.contains('disabled') === !tools[v], `${v} disabled iff not installed`);
      segBtn(v).click();
      T.eq(ANA.state.simulator, tools[v] ? v : 'ngspice', `click ${v} -> state.simulator`);
      T.ok(segBtn(ANA.sim()).classList.contains('on'), `seg follows state after clicking ${v}`);
      T.ok(document.querySelector('.ana-status').textContent.includes(ANA.simLabel()), `status bar names ${ANA.simLabel()}`);
    }
    segBtn('ngspice').click();
    T.eq(ANA.state.simulator, 'ngspice', 'back to ngspice');
    // run matrix and analyses pills
    T.eq(T.txt(T.$('.ana-matrix')), '1 run · nominal', 'run matrix of one run');
    T.eq(T.$$('.ana-anpills .pill').map(T.txt), ['op', 'tran 20n'], 'analysis pills');
    // temperature chips <-> state.temps
    const add = T.$('.ana-add');
    add.value = '-40 125'; T.key(add, 'Enter');
    T.eq(ANA.state.temps, '27 -40 125', 'add temperatures');
    T.eq(T.$$('.ana-chip[data-temp]').map((c) => c.dataset.temp), ['27', '-40', '125'], 'temperature chips follow state.temps');
    T.eq(T.txt(T.$('.ana-matrix')), '3 temps = 3 runs', 'run matrix follows the temperatures');
    T.$('.ana-chip[data-temp="-40"] .x').click();
    T.eq(ANA.state.temps, '27 125', 'remove a temperature chip');
    T.$('.ana-chip[data-temp="125"] .x').click();
    T.eq(ANA.state.temps, '27', 'temperatures back to 27');
    T.eq(T.$$('.ana-chip[data-temp]').length, 1, 'one temperature chip');
    // corners: All / None
    const allLink = T.$$('.ana-qa').find((x) => x.textContent === 'All');
    allLink.click();
    T.eq(ANA.state.corners.length, Object.keys(Tech.get(ANA.tech).corners).length, 'All selects every corner');
    T.ok(T.$$('.ana-bycorner').length === ANA.state.models.length, 'with corners the sections show "corner"');
    T.$$('.ana-qa').find((x) => x.textContent === 'None').click();
    T.eq(ANA.state.corners, [], 'None clears the corners');
    // sweep preview (live) and its warnings
    const sel = T.$('.ana-sec[data-sec="sweep"] select');
    sel.value = 'vdd'; sel.dispatchEvent(new Event('change'));
    const vals = T.$('.ana-sweepvals');
    T.type(vals, '1.6:0.1:2.0');
    T.eq(T.txt(T.$('.ana-sweepprev')), '5 values: 1.6 … 2', 'sweep preview while typing');
    T.type(vals, '1:0.1:0');
    T.ok(/give no run/.test(T.txt(T.$('.ana-preview'))), 'sweep warning: no values');
    T.type(vals, '1.6 1.8 2.0', 'change');
    T.eq(ANA.state.sweep, { var: 'vdd', values: '1.6 1.8 2.0' }, 'sweep committed on change');
    T.eq(T.txt(T.$('.ana-matrix')), '3 sweep = 3 runs', 'run matrix with the sweep');
    ANA.state.sweep = { var: 'nosuch', values: '1 2' }; ANA.renderLeft();
    T.ok(/nosuch is not a design variable/.test(T.txt(T.$('.ana-preview'))), 'sweep warning: missing variable');
    ANA.state.sweep = { var: '', values: '' }; ANA.renderLeft();
    // collapsing a section persists (store + re-render)
    T.$('.ana-sec[data-sec="models"] .ana-sec-head').click();
    T.ok(T.$('.ana-sec[data-sec="models"]').classList.contains('closed') && store.get('ana.collapsed', {}).models === true, 'collapse models (stored)');
    ANA.render();
    T.ok(T.$('.ana-sec[data-sec="models"]').classList.contains('closed'), 'collapsed after a re-render');
    T.$('.ana-sec[data-sec="models"] .ana-sec-head').click();
    T.ok(!T.$('.ana-sec[data-sec="models"]').classList.contains('closed') && store.get('ana.collapsed', {}).models === false, 'expand models');
    // design variables: an empty value is flagged
    ANA.state.vars.push({ name: 'wn', value: '' }); ANA.renderLeft();
    T.ok(T.$$('.ana-vars tr.bad').length === 1 && /1 empty/.test(T.txt(T.$('.ana-sec[data-sec="vars"] .ana-sec-head'))), 'empty variable flagged');
    ANA.state.vars.pop(); ANA.renderLeft();
    // the list of chosen analyses: a new state lists op and tran; an enabled DC sweep without a source warns and counts
    // as incomplete
    const rowKeys = () => T.$$('.ana-row').map((r) => r.dataset.an);
    T.eq(rowKeys(), ['op', 'tran'], 'the list shows the chosen analyses only (op, tran)');
    T.ok(Analyses.ORDER.every((k) => ANA.state.analyses[k].added === (k === 'op' || k === 'tran')), 'state: added = op, tran');
    Object.assign(ANA.state.analyses.dc, { added: true, enabled: true, src: '' }); ANA.renderRight();
    const row = (k) => T.$(`.ana-row[data-an="${k}"]`);
    T.ok(row('dc').classList.contains('warn') && /no swept source/.test(T.$('.ana-row-issue', row('dc')).title), 'dc row warns without source');
    T.ok(/1 incomplete/.test(T.txt(T.$('.ana-runbar'))) && /1 incomplete/.test(T.txt(T.$('.ana-sec[data-sec="an"] .ana-sec-head'))), 'run bar and header count the incomplete analysis');
    row('dc').querySelector('.switch').click();
    T.ok(ANA.state.analyses.dc.enabled === false && row('dc').classList.contains('off') && !row('dc').classList.contains('warn'), 'dc switch disables');
    T.ok(!T.$$('.ana-anpills .pill').map(T.txt).some((t) => /^dc/.test(t)), 'disabled: no pill');
    row('dc').querySelector('.ana-row-del').click();
    T.eq(rowKeys(), ['op', 'tran'], 'remove button takes dc out of the list');
    T.ok(ANA.state.analyses.dc.added === false && ANA.state.analyses.dc.enabled === false, 'removed: added and enabled false');
    // an enabled analysis that is not in the list: no row, no pill, not in the deck
    Object.assign(ANA.state.analyses.ac, { added: false, enabled: true }); ANA.renderRight();
    T.ok(!row('ac') && !T.$$('.ana-anpills .pill').map(T.txt).some((t) => /^ac/.test(t)) && !Analyses.ngspiceLines(ANA.state.analyses, ANA.anaCtx()).some((l) => /^ac /.test(l)), 'enabled but not added: no row, no pill, no control line');
    ANA.state.analyses.ac.enabled = false;
    // the Analyses menu: Choose…, then the chosen analyses with their switch state
    const menu = ANA.analysesMenu();
    T.eq(menu.map((i) => i.label || i.type), ['Choose…', 'separator', 'DC operating point…', 'Transient…'], 'Analyses menu: Choose… and the list');
    T.eq(menu.filter((i) => i.checked != null).map((i) => i.checked), [true, true], 'Analyses menu: checked = enabled');
    // the empty state
    const keep = JSON.parse(JSON.stringify(ANA.state.analyses));
    for (const k of ['op', 'tran']) Analyses.removeFrom(ANA.state.analyses, k);
    ANA.renderRight();
    T.ok(!!T.$('.ana-list-empty .ana-choose-btn') && !T.$('.ana-row'), 'empty list: a short empty state with the Choose button');
    T.ok(/no analysis/.test(T.txt(T.$('.ana-anpills'))), 'empty list: the run bar says no analysis');
    ANA.state.analyses = keep; ANA.renderRight();
    // outputs: empty state, then the outputs with specs; an unparseable spec is flagged while typing
    T.ok(!!T.$('.ana-outbody .sim-empty'), 'outputs empty state');
    return T.take();
  });

  // ------------------------------------------------------------ single run with specs (tpLH fails)
  const single = await ana(async (outs) => {
    ANA.state.outputs = outs; ANA.renderRight();
    const spec = T.$('tr[data-out="tpHL"] td.c-spec input');
    T.type(spec, '> 60 dB');
    T.ok(spec.classList.contains('invalid'), 'garbage spec flagged while typing');
    T.type(spec, '< 100p');
    T.ok(!spec.classList.contains('invalid'), 'valid spec not flagged');
    const t0 = Date.now();
    await ANA.run();
    await T.sleep(300);
    const r = ANA.runs[0];
    T.ok(ANA.runs.length === 1 && r.ok, 'single run ok', JSON.stringify(ANA.runs.map((x) => [x.label, x.ok, x.error])));
    T.eq(ANA.bottom, 'log', 'single run keeps the log');
    for (const o of outs) {
      const v = r.values[o.name];
      const cell = T.$(`tr[data-out="${o.name}"] td.c-val`);
      if (typeof v === 'number') T.eq(T.txt(cell), fmtValue(v), `outputs Value ${o.name} = ANA.runs[0].values`);
      else T.ok(cell.textContent.includes(v.analysis), `outputs Value ${o.name} shows the waveform tag`);
      const pf = T.spec(o.spec, v);
      const pill = T.txt(T.$(`tr[data-out="${o.name}"] td.c-pass`));
      T.eq(pill, pf === true ? 'pass' : pf === false ? 'fail' : '', `pass pill ${o.name}`);
    }
    T.eq(T.txt(T.$(`tr[data-out="out"] td.c-type`)), 'wave', 'type badge waveform');
    T.eq(T.txt(T.$(`tr[data-out="vout_op"] td.c-type`)), 'op', 'type badge op value');
    T.eq(T.txt(T.$(`tr[data-out="tpHL"] td.c-type`)), 'scalar', 'type badge scalar');
    const nspec = outs.filter((o) => o.spec).length, npass = outs.filter((o) => o.spec && T.spec(o.spec, r.values[o.name])).length;
    const rs = T.txt(T.$('.ana-runstate'));
    T.ok(rs.includes('1/1 ok') && rs.includes(`specs ${npass}/${nspec} pass`), 'run bar result pills', rs);
    T.ok(/1\/1 ok/.test(T.txt(T.$('.ana-status'))), 'status bar 1/1 ok');
    T.ok(T.$$('.ana-runmap .ana-cell').length === 0, 'no run map for a single run');
    // log filter counts equal counts over ANA.lines
    const count = (k) => ANA.lines.filter((l) => l.kind === k).length;
    for (const [sev, k] of [['warn', 'warn'], ['error', 'error'], ['all', null]]) {
      T.$(`.ana-logseg button[data-sev="${sev}"]`).click();
      await T.sleep(50);
      T.eq(T.$$('.ana-log .ana-ll').length, k ? count(k) : ANA.lines.length, `log filter ${sev}`);
      T.eq(T.txt(T.$(`.ana-logseg button[data-sev="${sev}"] .n`)), String(k ? count(k) : ANA.lines.length), `log seg count ${sev}`);
    }
    const f = T.$('.ana-logfilt');
    T.type(f, 'NGSPICE');
    T.eq(T.$$('.ana-log .ana-ll').length, ANA.lines.filter((l) => l.text.toLowerCase().includes('ngspice')).length, 'log text filter');
    T.type(f, '');
    // O(1) append: a line appended while shown, no full re-render
    const first = T.$('.ana-log .ana-ll');
    ANA.log('[probe] appended line', 'warn');
    await T.sleep(80);
    T.ok(T.$('.ana-log .ana-ll') === first && T.txt(T.$$('.ana-log .ana-ll').pop()).endsWith('appended line'), 'log append keeps the existing rows');
    ANA.lines.pop(); ANA.renderBottom();
    return { ...T.take(), s: (Date.now() - t0) / 1000 };
  }, OUTPUTS);
  R.notes.single_s = single.s;
  await shot('a_single_log');
  // design variables: pinned below the scrolling sections; with 5 variables at least 3 rows fully visible
  const vars = await ana(async () => {
    window.__baseVars = ANA.state.vars.map((v) => ({ ...v }));
    ANA.state.vars = [...window.__baseVars, { name: 'wn', value: '1' }, { name: 'wp', value: '2' }, { name: 'ln', value: '0.15' }, { name: 'cl', value: '20f' }];
    ANA.renderLeft();
    await T.sleep(50);
    const panel = ANA.leftEl.getBoundingClientRect(), sc = T.$('.ana-vars-scroll').getBoundingClientRect(), head = T.$('.ana-vars thead').getBoundingClientRect();
    const rows = T.$$('.ana-vars tbody tr');
    const full = rows.filter((tr) => { const r = tr.getBoundingClientRect(); return r.height > 0 && r.top >= Math.max(panel.top, sc.top, head.bottom) - 0.5 && r.bottom <= Math.min(panel.bottom, sc.bottom) + 0.5; }).length;
    T.eq(rows.length, 5, 'five variable rows');
    T.ok(full >= 3, 'at least 3 variable rows fully visible at the default size', `${full} visible`);
    T.ok(!T.$('.ana-left-scroll .ana-sec[data-sec="vars"]') && Math.abs(T.$('.ana-varsec').getBoundingClientRect().bottom - panel.bottom) < 1.5, 'variables pinned at the bottom of the setup panel, outside the scroll area');
    T.$('.ana-varsec .ana-sec-head').click();
    T.ok(T.$('.ana-varsec').classList.contains('closed') && store.get('ana.collapsed', {}).vars === true, 'collapse variables (stored)');
    ANA.render();
    T.ok(T.$('.ana-varsec').classList.contains('closed'), 'variables stay collapsed after a re-render');
    T.$('.ana-varsec .ana-sec-head').click();
    T.ok(!T.$('.ana-varsec').classList.contains('closed') && store.get('ana.collapsed', {}).vars === false, 'expand variables (stored)');
    ANA.state.vars.push({ name: 'vbias', value: '0.9' });
    ANA.renderLeft();
    return { ...T.take(), full };
  });
  R.notes.varRowsVisible = vars.full;
  await shot('j_six_vars');
  await ana(async () => { ANA.state.vars = window.__baseVars; ANA.renderLeft(); return T.take(); });
  await ana(async () => {
    T.$('.panel-tab[data-tab="netlist"]').click();
    await T.sleep(50);
    T.eq(T.$$('.ana-nl .ana-nl-line').length, ANA.lastDeck.split('\n').length, 'netlist panel line count');
    T.ok(T.$$('.ana-nl .ana-nl-line.cmt').length > 0 && T.$$('.ana-nl .ana-nl-line.dir').length > 0 && T.$$('.ana-nl .ana-nl-line.el').length > 0, 'netlist line classes present');
    T.eq(T.$$('.ana-nl .ana-nl-line .code').map((c) => c.textContent).join('\n'), ANA.lastDeck, 'netlist text is the deck, unchanged');
    return T.take();
  });
  await shot('d_netlist');
  // ------------------------------------------------------------ the Choose Analyses dialog
  await ana(async () => { T.$('.ana-row[data-an="tran"] .ana-row-edit').click(); await T.sleep(100); T.ok(!!T.$('.modal.ana-choose'), 'the edit button opens the Choose Analyses dialog'); return T.take(); });
  await shot('h_analysis_dialog', 300);
  await ana(async () => {
    const S = ANA.state, A0 = JSON.parse(JSON.stringify(S.analyses)), tools = Host.tools().tools;
    const esc = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const btn = (label) => T.$$('.modal .modal-buttons .vs-button').find((b) => b.textContent === label);
    const sel = () => (T.$('.ana-ch-type.sel') || {}).dataset.an;
    const field = (key) => T.$(`.ana-ch-form [data-key="${key}"]:is(input, select)`);
    const shown = (key) => { const r = T.$(`.ana-ch-form .form-row[data-key="${key}"], .ana-ch-form .form-check[data-key="${key}"]`); return !!r && !r.hidden; };
    const setv = (key, v) => {
      const el = field(key);
      if (!el) { T.ok(false, `field ${key} exists`); return; }
      if (el.tagName === 'SELECT') { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); } else T.type(el, v);
    };
    const rowKeys = () => T.$$('.ana-row').map((r) => r.dataset.an);
    const row = (k) => T.$(`.ana-row[data-an="${k}"]`);
    const issueText = () => T.txt(T.$('.ana-ch-issue'));
    T.eq(sel(), 'tran', 'the edit button preselects its type');
    T.ok(document.activeElement === T.$('.ana-ch-type.sel'), 'focus on the selected type (visible focus ring)');
    esc();
    await T.sleep(30);
    T.ok(!T.$('.modal-overlay'), 'Esc closes the dialog');
    // Choose… opens it on the first type not in the list; the types grouped as the registry says
    T.$('.ana-sec[data-sec="an"] .ana-sec-head .ana-choose-btn').click();
    await T.sleep(30);
    T.ok(!!T.$('.modal.ana-choose'), 'Choose… opens the dialog');
    T.eq(sel(), 'dc', 'Choose… preselects the first type not in the list');
    T.eq(T.$$('.ana-ch-type').map((e) => e.dataset.an), Analyses.CHOOSE_ORDER, 'every type, by group');
    T.eq(T.$$('.ana-ch-group').map(T.txt), Analyses.GROUPS, 'group headings');
    T.eq(T.$$('.ana-ch-type.in').map((e) => e.dataset.an), ['op', 'tran'], 'the types in the list are marked');
    T.eq(T.$$('.ana-ch-type[aria-checked="true"]').length, 1, 'exactly one type selected (radio)');
    T.ok(T.$('.ana-ch-form .form-row[data-key="src"] .form-label').classList.contains('req'), 'required field marked');
    T.ok(T.$('.ana-ch-en input').checked, 'a type not yet in the list starts enabled');
    T.ok(/no swept source/.test(issueText()), 'the issue of the draft is shown', issueText());
    // live when: the outer sweep fields appear and disappear with the outer source
    setv('src', 'V1'); setv('start', '0.1');
    T.ok(!/no swept source/.test(issueText()), 'the issue follows the draft live', issueText());
    T.ok(!shown('start2'), 'outer start hidden without an outer source');
    setv('src2', 'V0');
    T.ok(shown('start2') && shown('stop2') && shown('step2'), 'outer sweep fields appear live');
    setv('start2', '1'); setv('src2', '');
    T.ok(!shown('start2'), 'outer sweep fields disappear live');
    // AC: the sweep variable shows and hides its fields; a typed value in a hidden field survives
    T.$('.ana-ch-type[data-an="ac"]').click();
    T.eq(sel(), 'ac', 'click selects AC');
    T.ok(shown('fstart') && !shown('swsrc') && !shown('swstart'), 'ac: frequency sweep fields');
    setv('sweep', 'source');
    T.ok(shown('swsrc') && shown('swstart') && shown('freq') && !shown('fstart'), 'sweep variable = source DC value: its fields appear, the frequency sweep fields go');
    T.ok(T.$('.ana-ch-form .form-row[data-key="swsrc"] .form-label').classList.contains('req'), 'the swept source is required now');
    setv('swstart', '0.3');
    setv('sweep', 'freq');
    T.ok(!shown('swstart') && shown('fstart'), 'back to frequency: the sweep fields hidden');
    setv('sweep', 'temp');
    T.ok(shown('swstart') && field('swstart').value === '0.3' && !shown('swsrc'), 'temperature: the start typed before survived');
    // switching types keeps the drafts
    T.$('.ana-ch-type[data-an="dc"]').click();
    T.eq([field('src').value, field('start').value, field('start2').value], ['V1', '0.1', '1'], 'switching types keeps the drafts');
    T.ok(!!T.$('.ana-ch-type[data-an="dc"] .ed') && !!T.$('.ana-ch-type[data-an="ac"] .ed'), 'edited types are marked');
    // Apply: the shown type into the list, the dialog stays, the other drafts stay drafts
    btn('Apply').click();
    T.ok(!!T.$('.modal.ana-choose'), 'Apply keeps the dialog open');
    T.ok(S.analyses.dc.added === true && S.analyses.dc.enabled === true && S.analyses.dc.src === 'V1' && S.analyses.dc.start === '0.1' && S.analyses.dc.start2 === '1', 'Apply commits the shown type', JSON.stringify(S.analyses.dc));
    T.ok(S.analyses.ac.added === false && S.analyses.ac.sweep === 'freq', 'Apply leaves the other types alone');
    T.eq(rowKeys(), ['op', 'tran', 'dc'], 'the list behind follows Apply');
    T.ok(T.$('.ana-ch-type[data-an="dc"]').classList.contains('in') && !T.$('.ana-ch-type[data-an="dc"] .ed'), 'dc marked in the list, no longer edited');
    // Cancel: the AC draft is gone
    btn('Cancel').click();
    T.ok(!T.$('.modal-overlay') && S.analyses.ac.added === false && S.analyses.ac.sweep === 'freq' && S.analyses.ac.swstart === '', 'Cancel discards the drafts');
    // OK: the shown type and every edited one
    ANA.openAnalysis(null);
    await T.sleep(30);
    T.eq(sel(), 'tf', 'Choose… now preselects the next type not in the list');
    T.$('.ana-ch-type[data-an="noise"]').click();
    setv('out', 'vx'); setv('src', 'V1');
    T.$('.ana-ch-type[data-an="ac"]').click();
    btn('OK').click();
    T.ok(!T.$('.modal-overlay'), 'OK closes');
    T.eq(rowKeys(), ['op', 'tran', 'dc', 'ac', 'noise'], 'OK adds the shown type (ac) and the edited one (noise)');
    T.ok(S.analyses.tf.added === false && S.analyses.noise.out === 'vx' && S.analyses.noise.enabled === true, 'not shown and not edited: not added; the edited values committed');
    // Esc discards; Enter in a text field is OK
    ANA.openAnalysis('tran'); await T.sleep(30);
    setv('stop', '99n'); esc(); await T.sleep(30);
    T.ok(!T.$('.modal-overlay') && S.analyses.tran.stop === '20n', 'Esc discards the typed value');
    ANA.openAnalysis('tran'); await T.sleep(30);
    setv('stop', '30n');
    T.key(field('stop'), 'Enter');
    await T.sleep(30);
    T.ok(!T.$('.modal-overlay') && S.analyses.tran.stop === '30n', 'Enter in a text field is OK');
    // arrow keys move the selection among the types
    ANA.openAnalysis('op'); await T.sleep(30);
    T.key(T.$('.ana-ch-type.sel'), 'ArrowDown');
    T.ok(sel() === 'dc' && document.activeElement && document.activeElement.dataset.an === 'dc', 'ArrowDown: next type, focused');
    T.key(document.activeElement, 'ArrowUp');
    T.eq(sel(), 'op', 'ArrowUp: previous type');
    T.key(document.activeElement, 'End');
    T.eq(sel(), 'sp', 'End: last type');
    esc(); await T.sleep(30);
    // a stored value that is not in the design stays visible
    S.analyses.noise.src = 'VGONE';
    ANA.openAnalysis('noise'); await T.sleep(30);
    T.ok(field('src').value === 'VGONE' && [...field('src').options].some((o) => o.value === 'VGONE' && /VGONE \(not in the schematic\)/.test(o.textContent)), 'a stored source not in the schematic stays visible');
    T.ok(/not in the top schematic/.test(issueText()), 'and the issue says so', issueText());
    setv('src', 'V1');
    // the Enabled check
    const en = T.$('.ana-ch-en input');
    en.checked = false; en.dispatchEvent(new Event('change', { bubbles: true }));
    btn('OK').click();
    T.ok(S.analyses.noise.added === true && S.analyses.noise.enabled === false && row('noise').classList.contains('off'), 'Enabled off: in the list, switched off');
    // rows: Space, Enter, double-click, Delete
    row('ac').focus();
    T.key(row('ac'), ' ');
    T.ok(S.analyses.ac.enabled === false && document.activeElement === row('ac'), 'Space switches the row off, the focus stays');
    T.key(row('ac'), ' ');
    T.ok(S.analyses.ac.enabled === true, 'Space switches it on');
    T.key(row('ac'), 'Enter'); await T.sleep(30);
    T.ok(!!T.$('.modal.ana-choose') && sel() === 'ac', 'Enter opens the setup of the row');
    esc(); await T.sleep(30);
    row('ac').querySelector('.args').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await T.sleep(30);
    T.ok(!!T.$('.modal.ana-choose') && sel() === 'ac', 'double-click opens the setup of the row');
    esc(); await T.sleep(30);
    row('ac').focus();
    T.key(row('ac'), 'Delete');
    T.ok(S.analyses.ac.added === false && !row('ac') && document.activeElement === row('noise'), 'Delete removes the row, the focus goes to the next one');
    // removing and choosing again keeps the settings
    row('noise').querySelector('.ana-row-del').click();
    T.ok(S.analyses.noise.added === false && S.analyses.noise.out === 'vx' && S.analyses.noise.src === 'V1', 'removed: the settings are kept');
    ANA.openAnalysis('noise'); await T.sleep(30);
    T.ok(field('out').value === 'vx' && field('src').value === 'V1' && T.$('.ana-ch-en input').checked, 'chosen again: the kept settings, enabled');
    btn('OK').click();
    T.ok(S.analyses.noise.added === true && S.analyses.noise.enabled === true && S.analyses.noise.out === 'vx', 'chosen again: in the list with its settings');
    // the dialog survives the second click of the double-click that opened it
    row('tran').querySelector('.ana-row-edit').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    T.$('.modal-overlay').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    T.ok(!!T.$('.modal-overlay'), 'the second click of a double-click keeps the dialog');
    esc(); await T.sleep(30);
    // a type the simulator cannot run: dimmed with the reason, selectable, its form shows the issue
    if (tools.xyce) {
      ANA.setSim('xyce');
      ANA.openAnalysis('tf'); await T.sleep(30);
      const it = T.$('.ana-ch-type[data-an="tf"]');
      T.ok(it.classList.contains('na') && /not available with Xyce/.test(it.title) && sel() === 'tf' && /not available with Xyce/.test(issueText()), 'Xyce: tf dimmed with the reason, selectable, issue in the form', [it.title, issueText()]);
      esc(); await T.sleep(30);
      ANA.setSim('ngspice');
    }
    S.analyses = A0; ANA.renderRight();
    T.eq(rowKeys(), ['op', 'tran'], 'list restored');
    return T.take();
  });

  // ------------------------------------------------------------ 3 corners x 3 temperatures
  await ana(() => {
    ANA.state.analyses.op.enabled = false;
    ANA.state.corners = ['tt', 'ff', 'ss']; ANA.state.temps = '-40 27 125';
    ANA.state.outputs = ANA.state.outputs.filter((o) => o.name !== 'vout_op');
    ANA.render();
    T.eq(T.txt(T.$('.ana-matrix')), '3 corners × 3 temps = 9 runs', 'run matrix 3 x 3');
    window.__run = ANA.run();
    return T.take();
  });
  let mid = null;
  for (let k = 0; k < 400; k++) {
    await sleep(100);
    const m = await Host.dev.eval('ana:last', 'ANA.running ? { done: ANA.running.done, total: ANA.running.total, cells: [...document.querySelectorAll(".ana-runmap .ana-cell")].map((c) => c.className.replace("ana-cell ", "")), text: document.querySelector(".ana-rtext").textContent, fill: document.querySelector(".ana-prog .fill").style.width } : null');
    if (m.value && m.value.done >= 2 && m.value.done < m.value.total) { mid = m.value; break; }
  }
  if (mid) await shot('b_midrun', 50);
  R.notes.mid = mid;
  const multi = await ana(async () => {
    await window.__run;
    await T.sleep(400);
    const runs = ANA.runs;
    T.eq(runs.length, 9, 'nine runs');
    T.ok(runs.every((r) => r.ok), 'all runs ok', JSON.stringify(runs.map((r) => [r.label, r.ok, r.error])));
    T.eq(T.$$('.ana-runmap .ana-cell').map((c) => c.className), runs.map(() => 'ana-cell ok'), 'run map cells reach ok');
    T.eq(ANA.bottom, 'results', 'bottom switches to Results after the multi-run');
    T.ok(T.$('.panel-tab[data-tab="results"]').classList.contains('active'), 'Results tab active');
    T.ok(T.txt(T.$('.ana-runstate')).includes('9/9 ok'), 'run bar 9/9 ok');
    // outputs table Min/Max/Pass vs an independent computation
    for (const o of ANA.state.outputs) {
      const nums = runs.filter((r) => r.ok && typeof r.values[o.name] === 'number').map((r) => r.values[o.name]);
      const cells = T.$$(`tr[data-out="${o.name}"] td.c-val`);
      if (nums.length) {
        T.eq(T.txt(cells[0]), fmtValue(Math.min(...nums)), `Min ${o.name}`);
        T.eq(T.txt(cells[1]), fmtValue(Math.max(...nums)), `Max ${o.name}`);
      } else T.eq([T.txt(cells[0]), T.txt(cells[1])], ['—', '—'], `Min/Max ${o.name} empty`);
      if (o.spec) T.eq(T.txt(T.$(`tr[data-out="${o.name}"] td.c-pass`)), `${runs.filter((r) => T.spec(o.spec, r.values[o.name]) === true).length}/${runs.length}`, `Pass ${o.name}`);
    }
    // results matrix: rows, sort cycle, summary, worst case
    const labels = () => T.$$('.ana-res tbody tr td.c-run').map((td) => td.textContent);
    T.eq(labels(), runs.map((r) => r.label), 'results rows in run order');
    const th = () => T.$('.ana-res th[data-out="tpHL"]');
    const byV = runs.map((r, i) => [r.values.tpHL, i]);
    th().click();
    T.eq(labels(), byV.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => runs[x[1]].label), 'sort ascending');
    th().click();
    T.eq(labels(), byV.slice().sort((a, b) => b[0] - a[0] || a[1] - b[1]).map((x) => runs[x[1]].label), 'sort descending');
    th().click();
    T.eq(labels(), runs.map((r) => r.label), 'third click: run order');
    const col = ANA.state.outputs.findIndex((o) => o.name === 'tpHL') + 2;
    const tp = runs.map((r) => r.values.tpHL);
    const foot = (k) => T.txt(T.$$(`.ana-res tfoot tr.sum-${k} td`)[col]);
    T.eq([foot('min'), foot('max'), foot('mean')], [fmtValue(Math.min(...tp)), fmtValue(Math.max(...tp)), fmtValue(tp.reduce((a, b) => a + b, 0) / tp.length)], 'pinned summary min/max/mean');
    const worstRow = T.$$('.ana-res tbody tr').find((tr) => tr.children[col].classList.contains('worst'));
    T.eq(worstRow && worstRow.dataset.run, runs[tp.indexOf(Math.max(...tp))].name, 'worst case of "< 100p" = largest tpHL');
    T.ok(T.$$('.ana-res td .ana-range').length > 0, 'in-cell range bars with 9 runs');
    // CSV text vs an independently built string
    const outs = ANA.state.outputs;
    const cell = (v) => (typeof v === 'number' ? String(v) : v && typeof v === 'object' ? '' : v == null ? '' : String(v));
    const want = ['run,status,' + outs.map((o) => o.name).join(','), ...runs.map((r) => [r.label, 'ok', ...outs.map((o) => cell(r.values[o.name]))].join(','))].join('\n') + '\n';
    T.eq(AnaView.csv(runs, outs), want, 'CSV text');
    T.ok(T.$$('.ana-res tbody tr').length === 9 && !!T.$('.ana-csv'), 'results rows and CSV button');
    // specs pill and Pass header tooltips: the counting rule; failing outputs with their worst value and run
    const RULE = 'An output counts as passing only when its spec passes in every run; a failed run fails every spec.';
    const tip = T.$('.ana-specs').title;
    const tl = runs.map((r) => r.values.tpLH), wi = tl.indexOf(Math.max(...tl));
    T.ok(tip.includes(RULE), 'specs pill tooltip states the rule', tip);
    T.ok(tip.includes(`tpLH < 80p: worst ${fmtValue(tl[wi])} (${runs[wi].label})`), 'specs pill tooltip lists tpLH with its worst value and run', tip);
    T.ok(!/tpHL|power/.test(tip.split('Failing:')[1] || ''), 'passing outputs are not listed', tip);
    T.ok(T.$('.ana-outs th.c-pass').title.includes(RULE), 'Pass header tooltip states the rule');
    // drag to reorder: the grip of the first output dropped on the lower half of the third row
    const names = () => ANA.state.outputs.map((o) => o.name);
    const before = names();
    const dt = new DataTransfer();
    T.$(`tr[data-out="${before[0]}"] .ana-grip`).dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    const tr3 = T.$(`tr[data-out="${before[2]}"]`), box = tr3.getBoundingClientRect();
    tr3.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: box.bottom - 2 }));
    tr3.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: box.bottom - 2 }));
    T.eq(names(), [before[1], before[2], before[0], ...before.slice(3)], 'drag reorders state.outputs');
    T.eq(T.$$('.ana-outs tbody tr').map((tr) => tr.dataset.out), names(), 'table follows the new order');
    ANA.moveOutput(2, 0);
    T.eq(names(), before, 'order restored');
    return T.take();
  });
  void multi;
  // Plot This Run: the waveform window gets that run only; then all runs again
  await ana(() => { ANA.plotSubset([ANA.runs[4]]); return { n: 0 }; });
  await sleep(1200);
  const one = await Host.dev.eval('wave', 'JSON.stringify(Wave.datasets.map((d) => d.label))');
  R.checks++;
  if (one.value !== JSON.stringify(['inv_tb ff 27C'])) { R.pass = false; R.failed.push('plot this run: ' + JSON.stringify(one)); }
  await ana(() => { ANA.plotOutputs(); return { n: 0 }; });
  await sleep(1200);
  await shot('c_results');
  const wave = await Host.dev.eval('wave', 'Wave.traces.size');
  R.notes.waveTraces = wave.value;
  if (!(wave.value > 0)) { R.pass = false; R.failed.push('waveform window received no traces: ' + JSON.stringify(wave)); }
  R.checks++;
  await Host.setSettings({ themeID: 'lightModern' });
  await shot('f_results_light', 700);
  await Host.setSettings({ themeID: 'darkPlus' });
  await shot('f2_results_darkplus', 700);
  await Host.setSettings({ themeID: 'darkModern' });
  await sleep(400);

  // ------------------------------------------------------------ AC with a 3-value sweep (RC low-pass)
  ws.createCell('demo_sky', 'rc_tb');
  const E = (name, cell, x, y, params, orient = 'R0') => ({ id: 'i' + name, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient, params });
  ws.write('demo_sky', 'rc_tb', 'schematic', 'schematic', {
    instances: [E('V0', 'vdc', 0, 0, { dc: '0', acm: '1', acp: '0' }), E('gnd0', 'gnd', 0, -30, {}), E('R0', 'res', 60, 30, { r: 'rval' }, 'R90'),
      E('C0', 'cap', 120, 0, { c: '1p', ic: '' }), E('gnd1', 'gnd', 120, -30, {})],
    wires: [{ id: 'w1', pts: [[0, 30], [30, 30]] }, { id: 'w2', pts: [[90, 30], [120, 30]] }],
    pins: [], labels: [{ id: 'l1', text: 'in', x: 10, y: 30 }, { id: 'l2', text: 'out', x: 110, y: 30 }], notes: [],
  });
  await Host.openWindow('ana', { key: 'demo_sky/rc_tb', lib: 'demo_sky', cell: 'rc_tb', view: 'schematic', workspace: dir });
  await sleep(1500);
  await Host.dev.eval('ana:last', `(${helpers})()`);
  await ana(async () => {
    ANA.state.vars = [{ name: 'rval', value: '1k' }];
    ANA.state.analyses.op.enabled = false; ANA.state.analyses.tran.enabled = false;
    ANA.state.analyses.ac = { enabled: true, type: 'dec', points: '50', fstart: '1meg', fstop: '100g' };
    ANA.state.sweep = { var: 'rval', values: '500 1k 2k' };
    ANA.state.outputs = [
      { name: 'gain', expr: 'v(out)', analysis: 'ac', plot: true, spec: '' },
      { name: 'f3db', expr: 'bw(v(out), 3)', analysis: 'ac', plot: false, spec: '> 100meg' },
      { name: 'phase_f3db', expr: 'value(ph(v(out)), bw(v(out), 3))', analysis: 'ac', plot: false, spec: '' },
      { name: 'gain_1g', expr: 'value(db20(v(out)), 1g)', analysis: 'ac', plot: false, spec: '-20 0' },
    ];
    ANA.render();
    T.eq(T.txt(T.$('.ana-matrix')), '3 sweep = 3 runs', 'AC sweep matrix');
    T.ok(T.$$('.ana-anpills .pill').map(T.txt).join(' ') === 'ac 1M–100G', 'AC pill', T.$$('.ana-anpills .pill').map(T.txt).join(' '));
    await ANA.run();
    await T.sleep(300);
    T.ok(ANA.runs.length === 3 && ANA.runs.every((r) => r.ok), 'AC sweep runs ok');
    const f = ANA.runs.map((r) => r.values.f3db);
    T.ok(Math.abs(f[0] / f[1] - 2) < 0.02 && Math.abs(f[1] / f[2] - 2) < 0.02, 'f3db scales as 1/R', JSON.stringify(f));
    T.eq(ANA.bottom, 'results', 'AC sweep shows the results');
    return T.take();
  });
  await shot('e_ac_sweep');

  // ------------------------------------------------------------ error case: a failing run and an expression error
  await ana(async () => {
    ANA.state.sweep = { var: 'rval', values: '1k 1k*' };
    ANA.state.outputs.push({ name: 'oops', expr: 'nosuch(v(out))', analysis: 'ac', plot: false, spec: '' });
    await ANA.run();
    await T.sleep(300);
    T.ok(ANA.runs.length === 2 && ANA.runs[0].ok && !ANA.runs[1].ok, 'one run fails', JSON.stringify(ANA.runs.map((r) => [r.label, r.ok, r.error])));
    T.eq(ANA.bottom, 'log', 'a failure keeps the log in front');
    T.ok(T.txt(T.$('.ana-runstate')).includes('1/2 ok') && !!T.$('.ana-runstate .pill.err'), 'run bar shows the failure');
    T.ok(T.$$('.ana-runmap .ana-cell.fail').length === 1 && T.$$('.ana-runmap .ana-cell.ok').length === 1, 'run map: one ok, one failed');
    T.ok(/^error/.test(ANA.runs[0].values.oops) && !!T.$('tr[data-out="oops"] .pill.err'), 'expression error shown as an error pill');
    T.ok(/1 failed run/.test(T.$('.ana-specs').title), 'specs tooltip names the failed run', T.$('.ana-specs').title);
    T.$('.ana-logseg button[data-sev="error"]').click();
    await T.sleep(50);
    T.eq(T.$$('.ana-log .ana-ll').length, ANA.lines.filter((l) => l.kind === 'error').length, 'Errors filter count');
    T.ok(T.$$('.ana-log .ana-ll').length > 0, 'some error lines');
    return T.take();
  });
  await shot('i_error_case');
  // log volume: 10000 appended lines (trimmed to at most 8000), batched appends, filter over the full log
  const vol = await ana(async () => {
    T.$('.ana-logseg button[data-sev="all"]').click();
    const t0 = performance.now();
    for (let i = 0; i < 10000; i++) ANA.log(`[r${i % 9}] line ${i}${i % 10 === 0 ? ' warning' : ''}`, i % 10 === 0 ? 'warn' : '');
    const tAppend = performance.now() - t0;
    await T.sleep(300);
    T.ok(ANA.lines.length <= 8000, 'log trimmed to 8000 lines', ANA.lines.length);
    T.eq(T.$$('.ana-log .ana-ll').length, ANA.lines.length, 'log rows = ANA.lines after trimming');
    T.eq(T.txt(T.$('.ana-logseg button[data-sev="warn"] .n')), String(ANA.lines.filter((l) => l.kind === 'warn').length), 'warning count after trimming');
    const t1 = performance.now();
    T.type(T.$('.ana-logfilt'), 'line 99');
    const tFilter = performance.now() - t1;
    T.eq(T.$$('.ana-log .ana-ll').length, ANA.lines.filter((l) => l.text.toLowerCase().includes('line 99')).length, 'text filter over the full log');
    T.type(T.$('.ana-logfilt'), '');
    T.ok(tAppend < 1000 && tFilter < 1000, 'log append and filter fast', `${tAppend.toFixed(0)} ms / ${tFilter.toFixed(0)} ms`);
    return { ...T.take(), tAppend, tFilter };
  });
  R.notes.log10k = { appendMs: Math.round(vol.tAppend), filterMs: Math.round(vol.tFilter) };
  await ana(async () => { ANA.showResults(); await T.sleep(50); T.ok(T.$$('.ana-res tbody tr.failed').length === 1, 'failed row in the results'); return T.take(); });
  await shot('i2_error_results');
  // ------------------------------------------------------------ a state of an older version (no list): the enabled analyses are listed
  await ana(async () => {
    const old = { design: { lib: 'demo_sky', cell: 'inv_tb', view: 'schematic' }, models: [], corners: [], temps: '27', vars: [{ name: 'vdd', value: '1.8' }],
      analyses: { op: { enabled: false }, tran: { enabled: true, stop: '7n', step: '', start: '', maxstep: '', uic: false }, dc: { enabled: false, src: '', start: '0', stop: '1.8', step: '0.01' },
        ac: { enabled: true, type: 'dec', points: '20', fstart: '1', fstop: '10g' }, noise: { enabled: false, out: 'out', ref: '', src: '', points: '20', fstart: '1', fstop: '10g' } },
      outputs: [], sweep: { var: '', values: '' }, options: '', includes: [], annotateOp: true, parallel: 4, simulator: 'ngspice' };
    T.ok(!ANA.ws.write('demo_sky', 'inv_tb', 'anastate_old', 'ana', old), 'old state written');
    ANA.load('demo_sky', 'inv_tb', 'schematic', 'anastate_old');
    await T.sleep(100);
    T.eq(T.$$('.ana-row').map((r) => r.dataset.an), ['tran', 'ac'], 'an old state lists exactly the analyses that were enabled');
    T.eq(Analyses.ORDER.filter((k) => ANA.state.analyses[k].added), ['tran', 'ac'], 'old state: added = enabled');
    T.eq(T.$$('.ana-anpills .pill').map(T.txt), ['tran 7n', 'ac 1–10G'], 'old state: run-bar pills');
    return T.take();
  });
  return R;
})();
