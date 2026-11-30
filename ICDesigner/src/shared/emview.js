'use strict';
// The layout editor's EM panel and overlay without the DOM (src/editor/layout.js, EM section): port numbering and
// labels, the layer choices of the port dialogs, mesh lines thinned to the screen, the panel's status line and the
// result figures in engineering units. Runs in the pages and in node (tests/emview_test.js).
// Units as in em.js: port boxes in nm, mesh lines in µm, frequencies in Hz.

const EMView = (() => {
  const um = (v) => (+(v / 1000).toFixed(4)).toString();
  const normBox = (b) => [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];

  // ------------------------------------------------------------ ports
  // n = 1..N in list order (the port number is the position: delete and reorder renumber)
  function renumber(ports) { ports.forEach((p, i) => { p.n = i + 1; }); return ports; }
  const typeLabel = (p) => (p.type === 'via' ? 'via' : p.type === 'inplane' ? 'in-plane' : String(p.type || ''));
  const layersOf = (p) => (p.type === 'via' ? `${p.from || '?'} → ${p.to || '?'}` : p.layer || '?');
  function boxText(b) {
    if (!Array.isArray(b) || b.length !== 4) return '—';
    const n = normBox(b);
    return `(${um(n[0])}, ${um(n[1])}) – (${um(n[2])}, ${um(n[3])})`;
  }
  // unit vector of a direction ('x', '-y', 'z' ...): [dx, dy, dz]
  function dirVec(dir) {
    const s = String(dir || '');
    const sg = s.startsWith('-') ? -1 : 1;
    const a = s.replace(/^[-+]/, '');
    return [a === 'x' ? sg : 0, a === 'y' ? sg : 0, a === 'z' ? sg : 0];
  }

  // ------------------------------------------------------------ layer choices
  // Height rank of a stackup layer among the PDK's metals (metals: the tech's metal names, bottom to top). The stackup
  // files list their layers in different orders (legacy bottom-up, latest top-down with relative references), so the
  // order comes from the metal list; MIM sits between the two top metal groups, every other non-metal layer
  // (Activ, sheets, SUBGND, BACKSIDEGND) below Metal1.
  function rank(name, metals) {
    const i = metals.indexOf(name);
    if (i >= 0) return i;
    if (/^MIM/.test(name)) { const t = metals.findIndex((m) => /^TopMetal/.test(m)); return t > 0 ? t - 0.5 : metals.length; }
    return -1;
  }
  const isRef = (l) => l.type === 'conductor' || l.type === 'sheet' || l.name === 'SUBGND';
  // in-plane port layers: the stackup's conductors and sheets, file order
  function planeLayers(stackup) {
    return ((stackup && stackup.layers) || []).filter((l, i, a) => isRef(l) && a.findIndex((x) => x.name === l.name) === i).map((l) => l.name);
  }
  // via port ends: the same layers plus GND (the bottom of the simulation box)
  function viaLayers(stackup) { return [...planeLayers(stackup), 'GND']; }
  // reference layers of a via port at a pin on metal: the layers below it, nearest first, SUBGND preferred as default
  function lowerLayers(stackup, metal, metals) {
    const r0 = rank(metal, metals);
    const list = planeLayers(stackup).filter((n) => n !== metal && rank(n, metals) < r0);
    list.sort((a, b) => rank(b, metals) - rank(a, metals));
    list.push('GND');
    const def = list.includes('SUBGND') ? 'SUBGND' : list[0];
    return { list, def };
  }

  // ------------------------------------------------------------ mesh
  // screen positions of the mesh lines (µm) inside [lo, hi] px, each at least minPx from the last one drawn;
  // toPx: µm -> px, monotonic. O(n).
  function screenLines(lines, toPx, lo, hi, minPx = 2) {
    const out = [];
    let last = -Infinity;
    for (const v of lines || []) {
      const p = toPx(v);
      if (p < lo || p > hi) continue;
      if (Math.abs(p - last) < minPx) continue;
      out.push(p);
      last = p;
    }
    // a decreasing map gives descending px: the spacing rule above still holds
    return out;
  }
  // count and spacing of one axis' lines (µm)
  function axisInfo(lines) {
    const l = lines || [];
    let mn = Infinity, mx = 0;
    for (let i = 1; i < l.length; i++) { const d = l[i] - l[i - 1]; if (d < mn) mn = d; if (d > mx) mx = d; }
    return { count: l.length, min: l.length > 1 ? mn : null, max: l.length > 1 ? mx : null };
  }
  const cellsText = (m) => (m && m.cells ? `${m.cells.join(' × ')} = ${fmtCount(m.ncells)} cells` : '—');
  function fmtCount(n) {
    if (!Number.isFinite(n)) return '—';
    if (n >= 1e9) return `${+(n / 1e9).toPrecision(3)} G`;
    if (n >= 1e6) return `${+(n / 1e6).toPrecision(3)} M`;
    if (n >= 1e4) return `${+(n / 1e3).toPrecision(3)} k`;
    return String(n);
  }

  // ------------------------------------------------------------ status and figures
  function fmtTime(sec) {
    if (!Number.isFinite(sec)) return '—';
    const s = Math.round(sec);
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
    return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`;
  }
  const fmtDb = (v) => (Number.isFinite(v) ? `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)} dB` : '—');
  // st: { kind: 'none'|'meshing'|'mesh'|'running'|'done'|'failed'|'cancelled', mesh, progress, excitation, limit,
  //       decay (EM.decay of the current excitation), elapsed, seconds, notConverged, error }; stale: the shown mesh or
  //       result no longer matches the layout, ports or setup
  // the decay rate and the estimated time to the end criterion of the running excitation
  function decayText(d) {
    if (!d || !Number.isFinite(d.rate)) return '';
    const r = d.rate >= 1 ? d.rate.toFixed(2) : +d.rate.toPrecision(2);
    return `${r} dB/1000 steps${Number.isFinite(d.etaSec) ? ` · ~${fmtTime(d.etaSec)} left` : ''}`;
  }
  function status(st, stale = false) {
    const s = st || { kind: 'none' };
    let text;
    switch (s.kind) {
      case 'meshing': text = 'meshing…'; break;
      case 'mesh': text = `mesh: ${cellsText(s.mesh)}`; break;
      case 'running': {
        const e = s.excitation, p = s.progress;
        const parts = [e ? `excitation ${e.k} of ${e.of}` : 'starting'];
        if (p) parts.push(`timestep ${p.timestep}`, `energy ${fmtDb(p.energyDb)} / ${fmtDb(s.limit)}`);
        const dt = decayText(s.decay);
        if (dt) parts.push(dt);
        parts.push(fmtTime(s.elapsed));
        text = `running: ${parts.join(' · ')}`;
        break;
      }
      case 'done': text = `done in ${fmtTime(s.seconds)}${s.notConverged ? ' · NOT CONVERGED' : ''}`; break;
      case 'failed': text = `failed: ${s.error || 'see the output'}`; break;
      case 'cancelled': text = 'cancelled'; break;
      default: text = 'not run';
    }
    const isStale = !!stale && (s.kind === 'mesh' || s.kind === 'done');
    return { text: isStale ? `STALE · ${text}` : text, kind: isStale ? 'stale' : s.kind === 'done' && s.notConverged ? 'notconv' : s.kind };
  }
  const fmtNum = (v, unit, scale = 1, digits = 4) => (v == null || !Number.isFinite(v) ? '—' : `${+(v / scale).toPrecision(digits)}${unit ? ' ' + unit : ''}`);
  const fmtGHz = (f) => fmtNum(f, 'GHz', 1e9);
  // rows [label, value] of EM.summary(net, { freq })
  function figures(sum) {
    if (!sum) return [];
    if (sum.error) return [['', sum.error]];
    const d = sum.nports >= 2 ? ' (diff)' : '';
    return [
      [`L${d}`, fmtNum(sum.l, 'nH', 1e-9)],
      [`Q${d}`, fmtNum(sum.q, '', 1, 3)],
      [`R${d}`, fmtNum(sum.r, 'Ω', 1, 4)],
      // 3 ports (centre tap): the common mode, the two ends tied against the tap
      ...(sum.nports === 3 ? [['L (cm)', fmtNum(sum.lcm, 'nH', 1e-9)], ['R (cm)', fmtNum(sum.rcm, 'Ω', 1, 4)]] : []),
      ['Peak Q', sum.peakQ == null ? '—' : `${fmtNum(sum.peakQ, '', 1, 3)} at ${fmtGHz(sum.peakQFreq)}`],
      ['Self-resonance', sum.srf == null ? 'none in range' : fmtGHz(sum.srf)],
    ];
  }
  // rows [label, value] of the run's result.json
  function resultRows(res, file) {
    if (!res) return [];
    const ts = (res.timesteps || []).map((t) => (t == null ? '?' : String(t)));
    return [
      ['File', file || (res.snp ? String(res.snp).split(/[\\/]/).pop() : '—')],
      ['Ports', String(res.nports)],
      ['Frequency', `${fmtGHz(res.fstart)} – ${fmtGHz(res.fstop)}, ${res.numfreq} points`],
      ['Mesh', res.cells ? `${res.cells.join(' × ')} = ${fmtCount(res.ncells)} cells` : '—'],
      ['Timesteps', ts.length ? ts.join(', ') : '—'],
      ...(Array.isArray(res.converged) ? [['Converged', convergedText(res)]] : []),
      ['Run time', fmtTime(res.seconds)],
    ];
  }
  // whether every excitation reached the end criterion (result.json: converged, stopped, energy_limit)
  function convergedText(res) {
    const st = res.stopped || [];
    if (!st.length) return res.converged.every((c) => c === true) ? 'yes' : res.converged.some((c) => c === false) ? 'no' : 'not reported';
    return 'NO: ' + st.map((x) => `excitation ${x.k} (port ${x.port}) stopped by the ${x.reason} at ${fmtDb(x.energy_db)}`).join('; ')
      + (Number.isFinite(res.energy_limit) ? `, end criterion ${fmtDb(res.energy_limit)}` : '');
  }
  // the runner's gap check (mesh.json / a refused job: gap): { layer, gap, geff, angle, cell, at, port, level, merged,
  // pitch, use } in µm; geff = gap / (|nx| + |ny|): any cell up to it resolves the gap (angle: of the edge from the
  // nearest axis); level error: the final mesh merges the conductors (merged), in cells of pitch there; use: the cell
  // to use (geff, or the smallest effective gap of the layout when that is smaller)
  const gapEdge = (g) => {
    const a = g.angle || 0;
    return a < 0.5 ? 'an axis-parallel edge' : a > 44.5 ? 'a 45° edge' : `an edge at ${+a.toFixed(1)}° to the axes`;
  };
  function gapText(g) {
    if (!g) return '';
    const n = (v) => String(+(+v).toFixed(3));
    const ge = g.geff != null ? g.geff : g.gap;
    const port = g.port ? `, the gap of port ${g.port}` : '';
    const head = `${g.layer}: gap ${n(g.gap)} µm across ${gapEdge(g)} at (${n(g.at[0])}, ${n(g.at[1])}) µm${port} resolves with any cell of at most ${n(ge)} µm`;
    const use = g.use != null && g.use < ge ? ` (use at most ${n(g.use)} µm: the smallest effective gap of the layout)` : '';
    return g.level === 'error'
      ? `${head}; the cell in metal is ${n(g.cell)} µm: the mesh merges the conductors${use}`
      : `${head}; the cell in metal of ${n(g.cell)} µm is marginal (a cell of ${n(ge / 1.25)} µm or less has a 25 % margin)`;
  }

  // one line of the setup for the panel
  function setupText(s) {
    const B = { pec: 'PEC box', mur: 'MUR absorbing', pml: 'PML absorbing' };
    const tl = parseFloat(s.tlimit);
    return `${s.stackup} · ${s.fstart}–${s.fstop} Hz, ${s.points} points · cell ${s.cell} µm · ${s.cpw} cells/λ · margin ${s.margin} µm · end ${s.energy} dB · ${B[s.boundary] || s.boundary} · merge ${s.merge} µm`
      + (tl > 0 ? ` · limit ${s.tlimit} min per excitation` : '') + (s.gapCheck === 'warn' ? ' · gap check warns' : '');
  }

  return { setupText, renumber, typeLabel, layersOf, boxText, dirVec, rank, planeLayers, viaLayers, lowerLayers, screenLines, axisInfo, cellsText, fmtCount,
    fmtTime, fmtDb, status, decayText, figures, resultRows, convergedText, gapText, fmtGHz };
})();

if (typeof module !== 'undefined') module.exports = { EMView };
