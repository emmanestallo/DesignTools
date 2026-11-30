// ICD_TEST_JS (Library Manager): the IHP MOS varactor sg13_hv_svaricap in VACASK.
// tests/run.sh tests/t_vacask_varactor.js <out>. A scratch workspace in <out>/ws, library var_ihp:
//   cv     C(V) at 2.4 GHz, well 0..1.2 V, both gates at 0.6 V (the var_tb of t_ihp_rf.js): VACASK through the deck's
//          varactor shim (v(2,4) -> 0) against ngspice through the netlister, within 1e-4 relative (C and Q)
//   noise  a VACASK transient-noise run with the varactor completes (substrate diode as icd_sp_diode), and the AC
//          capacitance of the same deck (with the patched diode) equals the plain VACASK value
//   diodes an analogLib diode and sg13g2_antennanp (PDK diodes) in a transient-noise run: no flicker abort, same OP
// Skipped (pass false, reason) when VACASK is not installed.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  for (const [g, f] of [['Netlist', '../shared/netlist.js'], ['Raw', '../shared/raw.js']]) if (typeof window[g] === 'undefined') await load(f);
  Host.fs.rm(dir);
  const ws = Workspace.create(dir);
  const lib = 'var_ihp', T = 'ihp-sg13g2', DEV = 'sg13g2_pr';
  ws.createLib(lib, T, dir + '/' + lib);
  LM.openWorkspace(dir);
  const t = Tech.get(T);
  const tools = Host.tools().tools;
  const R = { groups: {} };
  const group = (name, pass, detail) => { R.groups[name] = { pass: !!pass, ...detail }; };
  if (!tools.vacask) { group('vacask', false, { reason: 'VACASK not installed' }); return R; }

  const VAR1 = { w: '3.74u', l: '0.3u', Nx: '1' };
  const models = () => t.models().map((m) => ({ ...m, enabled: true }));
  const branch = (plot, src) => { const k = plot.vars.findIndex((v) => new RegExp(`^(i\\(${src}\\)|${src}#branch)$`, 'i').test(v.name)); return k < 0 ? null : { re: plot.re[k][0], im: plot.im ? plot.im[k][0] : 0 }; };
  // one AC point (and optionally a short transient-noise run in the same VACASK deck)
  async function simAC(cell, vars, freq, simName, tran = null) {
    const top = { lib, cell, view: 'schematic' };
    const nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', sim: simName, vars });
    if (nl.errors.length) return { errors: nl.errors };
    const rdir = `${OUT}/runs/${cell}_${simName}${tran ? '_tn' : ''}_${Object.values(vars).join('_')}`;
    Host.fs.rm(rdir); Host.fs.mkdir(rdir);
    const log = [];
    let deck;
    if (simName === 'vacask') {
      const analyses = { ac: { enabled: true, points: '1', fstart: freq, fstop: freq }, ...(tran ? { tran } : {}) };
      try { deck = Vacask.deck(top, { title: cell, vars, temp: '27', analyses, vaLoads: Vacask.stage(ws, nl, rdir), models: models() }, nl); } catch (e) { return { errors: [e.message] }; }
      Host.fs.writeText(rdir + '/input.sim', deck);
      Vacask.writeEmbeds(rdir, deck);
      const r = await Host.proc.run({ cmd: tools.vacask, args: ['input.sim'], cwd: rdir, env: Vacask.env(T), timeout: 600 }, (l) => log.push(l));
      log.push(...Vacask.convertResults(rdir, tran ? ['ac', 'tran'] : ['ac'], {}));
      if (r.code !== 0) log.push(`exit ${r.code}`);
    } else {
      deck = Netlist.simDeck(ws, top, { title: cell, tech: T, models: models(), vars, temp: '27', control: ['set filetype=binary', `ac lin 1 ${freq} ${freq}`, 'write ac.raw all', 'quit'] }, nl);
      Host.fs.writeText(rdir + '/input.cir', deck);
      await Host.proc.run({ cmd: tools.ngspice, args: ['-b', 'input.cir'], cwd: rdir, env: Tech.spiceEnv(T), timeout: 600 }, (l) => log.push(l));
    }
    const u8 = Host.fs.readBinary(`${rdir}/ac.raw`);
    const fatal = log.filter((l) => Vacask.FATAL.test(l) || /aborted|Flicker/.test(l));
    return { plot: u8 ? Raw.parse(u8)[0] : null, log: fatal.length ? fatal.slice(-6) : log.slice(-3), fatal, deck, dir: rdir, tranRaw: Host.fs.exists(`${rdir}/tran.raw`) };
  }
  // var_tb: VG1 (AC 1) on g1, VG2 on g2, VW (dc vw) on the well, substrate to ground
  {
    let n = 0;
    const insts = [], labels = [];
    const put = (l, cell, name, params, nets) => {
      const id = 'i' + n++, x = n * 300, y = 0;
      insts.push({ id, name, lib: l, cell, view: 'symbol', x, y, orient: 'R0', params });
      for (const p of ws.symbol(l, cell).pins) if (nets[p.name] != null) labels.push({ id: 'l' + n++, text: nets[p.name], x: x + p.x, y: y + p.y });
    };
    put('analogLib', 'vdc', 'VG1', { dc: '0.6', acm: '1', acp: '0' }, { PLUS: 'g1', MINUS: 'gnd!' });
    put('analogLib', 'vdc', 'VG2', { dc: '0.6', acm: '0', acp: '0' }, { PLUS: 'g2', MINUS: 'gnd!' });
    put('analogLib', 'vdc', 'VW', { dc: 'vw', acm: '0', acp: '0' }, { PLUS: 'w', MINUS: 'gnd!' });
    put(DEV, 'sg13_hv_svaricap', 'C1', VAR1, { G1: 'g1', W: 'w', G2: 'g2', B: 'gnd!' });
    ws.createCell(lib, 'var_tb');
    ws.write(lib, 'var_tb', 'schematic', 'schematic', { instances: insts, wires: [], pins: [], labels, notes: [] });
  }
  const F = 2.4e9, W = 2 * Math.PI * F;
  const cq = (r) => { const y = r.plot && branch(r.plot, 'vg1'); return y ? { C: -y.im / W, Q: y.im / y.re } : null; };

  // ---------------------------------------------------------------- cv
  {
    const vws = [0, 0.2, 0.4, 0.6, 0.8, 1.0, 1.2];
    const rows = [];
    let deckShim = null;
    for (const v of vws) {
      const ng = await simAC('var_tb', { vw: String(v) }, '2.4g', 'ngspice');
      const vk = await simAC('var_tb', { vw: String(v) }, '2.4g', 'vacask');
      if (deckShim == null && vk.deck) deckShim = /subckt sg13_hv_svaricap_icd\(/.test(vk.deck) && /\) sg13_hv_svaricap_icd w=/.test(vk.deck) && !vk.deck.split('\n').some((l) => !/^\s*\/\//.test(l) && /\bv\(2,4\)/.test(l));
      const a = cq(ng), b = cq(vk);
      const relC = a && b ? Math.abs(b.C - a.C) / a.C : null, relQ = a && b ? Math.abs(b.Q - a.Q) / a.Q : null;
      rows.push({ vw: v, C_ngspice_fF: a ? +(a.C * 1e15).toPrecision(7) : ng.errors || ng.log, C_vacask_fF: b ? +(b.C * 1e15).toPrecision(7) : vk.errors || vk.log,
        Q_ngspice: a ? +a.Q.toPrecision(6) : null, Q_vacask: b ? +b.Q.toPrecision(6) : null, relC, relQ, pass: relC != null && relC < 1e-4 && relQ < 1e-4 });
    }
    group('cv', deckShim && rows.every((r) => r.pass), { deckShim, rows, note: 'G1 to AC ground through VG1 (G2, W AC-grounded), w=3.74u l=0.3u Nx=1, 2.4 GHz' });
  }

  // ---------------------------------------------------------------- noise
  {
    const tran = { enabled: true, stop: '50p', step: '1p', maxstep: '1p', noisefmax: '100g', noisefmin: '1g', noiseseed: '1' };
    const plain = await simAC('var_tb', { vw: '0.6' }, '2.4g', 'vacask');
    const tn = await simAC('var_tb', { vw: '0.6' }, '2.4g', 'vacask', tran);
    const a = cq(plain), b = cq(tn);
    const rel = a && b ? Math.abs(b.C - a.C) / a.C : null;
    const diode = !!(tn.deck && /model dsubw icd_sp_diode/.test(tn.deck) && /embed "icd_sp_diode\.va" <<<FILE/.test(tn.deck));
    group('noise', diode && tn.tranRaw && !tn.fatal.length && rel != null && rel < 1e-9, { diode, tranRaw: tn.tranRaw, fatal: tn.fatal, C_plain_fF: a && a.C * 1e15, C_tn_fF: b && b.C * 1e15, rel, errors: tn.errors });
  }

  // ---------------------------------------------------------------- diodes: any sp_diode in transient noise
  // an analogLib diode and the PDK's dantenna diode subcircuit: a VACASK transient-noise run completes, and its operating
  // point equals the one of the same deck without noise. ICDesigner has no IHP diode device, and the PDK's VACASK
  // sg13g2_antennanp cannot be read by VACASK (it passes m=1 to dantenna, which has no parameter m), so the dantenna
  // instance is added to the netlisted deck as a line
  {
    const insts = [], labels = [];
    let n = 0;
    const put = (l, cell, name, params, nets) => {
      const id = 'd' + n++, x = n * 300, y = 600;
      insts.push({ id, name, lib: l, cell, view: 'symbol', x, y, orient: 'R0', params });
      for (const p of ws.symbol(l, cell).pins) { const k = nets[p.name] != null ? p.name : Object.keys(nets).find((q) => q.toLowerCase() === p.name.toLowerCase()); if (k != null) labels.push({ id: 'm' + n++, text: nets[k], x: x + p.x, y: y + p.y }); }
    };
    put('analogLib', 'vdc', 'VB', { dc: '1' }, { PLUS: 'b', MINUS: 'gnd!' });
    put('analogLib', 'res', 'R1', { r: '1k' }, { P: 'b', M: 'a' });
    put('analogLib', 'diode', 'D1', { is: '1e-14', n: '1', area: '1' }, { P: 'a', M: 'gnd!' });
    put('analogLib', 'vdc', 'VDD', { dc: '1.2' }, { PLUS: 'vdd', MINUS: 'gnd!' });
    put('analogLib', 'vdc', 'VA2', { dc: '0.6' }, { PLUS: 'c', MINUS: 'gnd!' });
    put('analogLib', 'res', 'R2', { r: '10k' }, { P: 'c', M: 'a2' });
    put('analogLib', 'res', 'R3', { r: '1meg' }, { P: 'a2', M: 'gnd!' });
    ws.createCell(lib, 'dio_tb');
    ws.write(lib, 'dio_tb', 'schematic', 'schematic', { instances: insts, wires: [], pins: [], labels, notes: [] });
    const top = { lib, cell: 'dio_tb', view: 'schematic' };
    const run = async (tag, analyses) => {
      const nl = Netlist.build(ws, top, { mode: 'sim', top: 'tb', sim: 'vacask', vars: {} });
      if (nl.errors.length) return { errors: nl.errors };
      const rdir = `${OUT}/runs/dio_${tag}`;
      Host.fs.rm(rdir); Host.fs.mkdir(rdir);
      let deck;
      nl.vacaskPdks = ['ihp-sg13g2'];   // the PDK's models (cornerDIO.lib) for the dantenna line
      try { deck = Vacask.deck(top, { title: 'dio', vars: {}, temp: '27', analyses, vaLoads: Vacask.stage(ws, nl, rdir), models: models() }, nl); } catch (e) { return { errors: [e.message] }; }
      deck = deck.replace('\ncontrol\n', '\nXDA (0 a2) dantenna l=780n w=780n\n\ncontrol\n');
      Host.fs.writeText(rdir + '/input.sim', deck);
      Vacask.writeEmbeds(rdir, deck);
      const log = [];
      const r = await Host.proc.run({ cmd: tools.vacask, args: ['input.sim'], cwd: rdir, env: Vacask.env(T), timeout: 600 }, (l) => log.push(l));
      Vacask.convertResults(rdir, Object.keys(analyses), {});
      const u8 = Host.fs.readBinary(rdir + '/op.raw');
      const p = u8 ? Raw.parse(u8)[0] : null;
      const val = (nm) => { const k = p ? p.vars.findIndex((v) => v.name === nm) : -1; return k < 0 ? null : p.re[k][0]; };
      return { code: r.code, fatal: log.filter((l) => /abort|Flicker|error/i.test(l)).slice(-4), va: val('v(a)'), va2: val('v(a2)'), tranRaw: Host.fs.exists(rdir + '/tran.raw'), deck };
    };
    const plain = await run('plain', { op: { enabled: true } });
    const noisy = await run('noise', { op: { enabled: true }, tran: { enabled: true, stop: '10n', step: '10p', maxstep: '10p', noisefmax: '1g', noisefmin: '1meg', noiseseed: '1' } });
    const deck = noisy.deck || '';
    const subst = /model dm_d1 icd_sp_diode/.test(deck) && /embed "diodes\.lib" <<<FILE/.test(deck) && /^load "icd_sp_diode\.va"/m.test(deck) && deck.indexOf('load "icd_sp_diode.va"') < deck.indexOf('include "cornerDIO.lib"');
    const same = plain.va != null && plain.va === noisy.va && plain.va2 === noisy.va2;
    const plainDeck = plain.deck || '';
    group('diodes', subst && same && noisy.tranRaw && !noisy.fatal.length && !/icd_sp_diode/.test(plainDeck),
      { subst, same, op: { plain: [plain.va, plain.va2], noise: [noisy.va, noisy.va2] }, tranRaw: noisy.tranRaw, fatal: noisy.fatal, errors: noisy.errors || plain.errors });
  }

  R.pass = Object.values(R.groups).every((g) => g.pass);
  R.summary = Object.fromEntries(Object.entries(R.groups).map(([k, g]) => [k, g.pass]));
  return R;
})();
