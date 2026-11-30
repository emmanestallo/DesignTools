// ICD_TEST_JS (Library Manager): the layout toolbar at a given window size, both side panels open, on an IHP layout with
// the longest layer name selected (TopMetal2.drawing 134/0): DRC, LVS and EM must be fully visible; the layer name
// gives way. Screenshots of the layout, schematic and symbol toolbars.
//   tests/run.sh tests/t_em_toolbar.js <out> libmgr --size 1500x920     (also 1400x860, 1100x720)
// The result ([test] {...}) has pass:false if a button is clipped; at small sizes (--test-arg small=1) the clipping is
// only reported.
(async () => {
  const A = window.host.launch.args, OUT = A.testOut || '/tmp/t_em_toolbar', small = A.small === '1';
  const R = { pass: true, failed: [], values: {}, shots: [] };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
  try {
    await load('../../tests/demo_lib.js');
    await load('../../tests/demo_layouts.js');
    const dir = OUT + '/ws';
    const ws = ICDDemo.build(dir);
    ws.write('demo_ihp', 'inv', 'layout', 'layout', ICDDemo.invLayout('ihp-sg13g2'));
    LM.openWorkspace(dir);
    const sz = `${window.outerWidth}x${window.outerHeight}`;
    await Host.openWindow('editor', { open: { lib: 'demo_ihp', cell: 'inv', view: 'layout' }, workspace: dir });
    await sleep(2000);
    const r = await Host.dev.eval('editor', `(async () => {
      const ed = Shell.active.ed;
      Shell.side.open = true; Shell.insp.open = true; Shell.layoutBody();
      ed.active = '134/0'; Shell.updateToolbar(); ed.fit();
      await new Promise((r) => setTimeout(r, 300));
      const bar = document.querySelector('.ed-toolbar').getBoundingClientRect();
      const btn = (t) => { const b = [...document.querySelectorAll('.ed-toolbar button')].find((x) => x.textContent.trim() === t); const q = b && b.getBoundingClientRect(); return q ? { left: Math.round(q.left), right: Math.round(q.right), visible: q.right <= bar.right + 0.5 && q.width > 20 } : null; };
      const lab = document.querySelector('.ed-toolbar span.small.tlayer'), lr = lab.getBoundingClientRect();
      return { window: innerWidth + 'x' + innerHeight, bar: [Math.round(bar.left), Math.round(bar.right)], DRC: btn('DRC'), LVS: btn('LVS'), EM: btn('EM'),
        label: { text: lab.textContent, title: lab.title, width: Math.round(lr.width), full: lab.scrollWidth, ellipsis: lab.scrollWidth > lab.clientWidth } };
    })()`);
    R.values.layout = r.value || r.error;
    const v = r.value || {};
    const allVisible = ['DRC', 'LVS', 'EM'].every((k) => v[k] && v[k].visible);
    if (!small && !allVisible) { R.pass = false; R.failed.push('DRC, LVS and EM fully visible'); }
    if (!(v.label && v.label.title === 'TopMetal2.drawing 134/0')) { R.pass = false; R.failed.push('layer name kept in the tooltip'); }
    await sleep(300);
    await Host.dev.snapshot('editor', `${OUT}/toolbar_layout_${sz}.png`); R.shots.push(`toolbar_layout_${sz}.png`);
    if (!small) for (const view of ['schematic', 'symbol']) {
      await Host.openWindow('editor', { open: { lib: 'demo_sky', cell: 'inv', view }, workspace: dir });
      await sleep(1500);
      await Host.dev.eval('editor', 'Shell.active.ed.fit && Shell.active.ed.fit(), 1');
      await sleep(300);
      await Host.dev.snapshot('editor', `${OUT}/toolbar_${view}_${sz}.png`); R.shots.push(`toolbar_${view}_${sz}.png`);
    }
  } catch (err) { R.pass = false; R.failed.push('exception: ' + (err && err.stack ? err.stack : err)); }
  return R;
})();
