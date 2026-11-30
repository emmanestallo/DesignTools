// ICD_TEST_JS (Library Manager): connectivity is kept when schematic objects move, rotate or mirror.
// Each case edits a fresh copy of a schematic and compares the net partition (which pins and ports are
// connected together) before and after; wires must stay orthogonal.
(async () => {
  const OUT = window.host.launch.args.testOut || '/tmp';
  const dir = OUT + '/ws';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  await load('../../tests/demo_lib.js');
  const ws = ICDDemo.build(dir);
  const A = (name, cell, x, y, params, orient = 'R0') => ({ id: 'i' + name, name, lib: 'analogLib', cell, view: 'symbol', x, y, orient, params });
  ws.createCell('demo_sky', 'movetest');
  ws.write('demo_sky', 'movetest', 'schematic', 'schematic', {
    // R0 and R1 touch pin to pin; port a sits on R0.P; R2 hangs on a wire by a label in the middle of a segment
    instances: [A('R0', 'res', 0, 0, { r: '1k' }), A('R1', 'res', 0, -60, { r: '1k' }), A('R2', 'res', 100, 0, { r: '1k' }), A('C0', 'cap', 200, 0, { c: '1p', ic: '' })],
    wires: [{ id: 'w1', pts: [[100, -30], [100, -60], [200, -60], [200, -30]] }, { id: 'w2', pts: [[100, 30], [160, 30]] }],
    pins: [{ id: 'p1', name: 'a', dir: 'in', x: 0, y: 30, orient: 'R0' }, { id: 'p2', name: 'b', dir: 'out', x: 0, y: -90, orient: 'R0' }],
    labels: [{ id: 'l1', text: 'mid', x: 150, y: -60 }, { id: 'l2', text: 'top', x: 130, y: 30 }, { id: 'l3', text: 'top', x: 200, y: 30 }],
    notes: [],
  });
  LM.openWorkspace(dir);
  const results = {};
  for (const [cell, cases] of [
    ['inv', ['move M1 30,20', 'move M0 -20,0', 'rotate M0', 'mirror M1', 'reorient M1 MY', 'ghost M0 R90 20,20', 'move wire w1 -20,0', 'move M0+M1 0,40']],
    ['inv_tb', ['move I0 40,-30', 'rotate I0', 'move V1 0,20']],
    ['movetest', ['move R1 40,-20', 'move R0 20,0', 'move R2 0,30', 'move C0 30,10', 'rotate R2', 'move wire w1 0,-20']],
  ]) {
    await Host.openWindow('editor', { open: { lib: 'demo_sky', cell, view: 'schematic' }, workspace: dir });
    await sleep(1200);
    const r = await Host.dev.eval('editor', `(async (cases) => {
      const ed = Shell.active.ed;
      const sig = () => {
        const c = Conn.extract(ed.ws, ed.data);
        const nets = [];
        for (const n of c.nets.values()) {
          const m = n.conns.map((x) => (x.port ? 'port:' + x.port : x.inst + '.' + x.pin)).sort();
          if (m.length) nets.push((n.auto ? '' : n.name + '=') + m.join(','));
        }
        return nets.sort();
      };
      const ortho = () => ed.data.wires.every((w) => w.pts.every((p, i) => i === 0 || p[0] === w.pts[i - 1][0] || p[1] === w.pts[i - 1][1]));
      const byName = (n) => ed.data.instances.find((i) => i.name === n);
      const orig = JSON.stringify(ed.data);
      const out = {};
      for (const c of cases) {
        ed.data = JSON.parse(orig); ed.invalidate();
        const before = sig();
        const t = c.split(' ');
        const ids = t[1].split('+').map((n) => (t[0] === 'move' && t[1] === 'wire' ? null : byName(n).id));
        if (t[0] === 'move' && t[1] === 'wire') { ed.selectOnly([t[2]]); const [dx, dy] = t[3].split(',').map(Number); ed.moveObjects(ed.selected(), dx, dy, true); }
        else if (t[0] === 'move') { ed.selectOnly(ids); const [dx, dy] = t[2].split(',').map(Number); ed.moveObjects(ed.selected(), dx, dy, true); }
        else if (t[0] === 'rotate') { ed.selectOnly(ids); ed.rotateSel('R90'); }
        else if (t[0] === 'mirror') { ed.selectOnly(ids); ed.rotateSel('MY'); }
        else if (t[0] === 'reorient') { const o = byName(t[1]); ed.selectOnly([o.id]); ed.change(() => ed.setOrient ? ed.setOrient(o, t[2]) : (o.orient = t[2])); }
        else if (t[0] === 'ghost') {
          ed.selectOnly(ids); ed.startMove(false); ed.ghostRotate(t[2]);
          const [dx, dy] = t[3].split(',').map(Number); ed.dropGhost([ed.ghost.ref[0] + dx, ed.ghost.ref[1] + dy]);
        }
        ed.invalidate();
        // a moved pin put down on a wire that stays there: that short is the move's, not the rewiring's
        const landed = [];
        const before0 = JSON.parse(orig);
        const on = (pn, pts) => pts.some((q, i) => i > 0 && Geom.onSeg(pn.x, pn.y, pts[i - 1][0], pts[i - 1][1], q[0], q[1], 0.01));
        for (const id of ids.filter(Boolean)) {
          const inst = ed.data.instances.find((i) => i.id === id);
          if (!inst) continue;
          for (const pn of Conn.instPins(ed.ws, inst)) for (const w0 of before0.wires) {
            const w = ed.data.wires.find((x) => x.id === w0.id);
            if (w && on(pn, w0.pts) && on(pn, w.pts)) landed.push(inst.name + '.' + pn.name + ' on ' + w0.id);
          }
        }
        const after = sig();
        const same = JSON.stringify(before) === JSON.stringify(after);
        // a pin put down on a wire can only merge nets: every net before must lie within one net after
        const members = (n) => n.slice(n.indexOf('=') + 1).split(',');
        const merged = before.every((n) => after.filter((a) => members(n).every((m) => members(a).includes(m))).length === 1);
        out[c] = same && ortho() ? 'ok' : !same && ortho() && landed.length && merged ? 'ok (a moved pin lands on a wire: ' + landed.join(', ') + ')'
          : { same, merged, ortho: ortho(), landed, lost: before.filter((x) => !after.includes(x)), got: after.filter((x) => !before.includes(x)) };
      }
      ed.data = JSON.parse(orig); ed.invalidate(); ed.setDirty(false);
      return out;
    })(${JSON.stringify(cases)})`);
    results[cell] = r.value || r.error;
  }
  return results;
})();
