'use strict';
// ngspice raw files (binary and ASCII; several plots per file).
// parse(u8) -> [{ title, date, plotname, complex, vars: [{ name, type }], n, re: [Float64Array], im: [Float64Array] | null }]

const Raw = (() => {
  function parse(u8) {
    const plots = [];
    let pos = 0;
    const len = u8.length;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const line = () => {
      let e = pos;
      while (e < len && u8[e] !== 10) e++;
      let s = '';
      for (let i = pos; i < e; i++) s += String.fromCharCode(u8[i]);
      pos = Math.min(len, e + 1);
      return s.replace(/\r$/, '');
    };
    while (pos < len) {
      const p = { title: '', date: '', plotname: '', complex: false, vars: [], n: 0, re: [], im: null };
      let nv = 0, np = 0, mode = null;
      while (pos < len) {
        const l = line();
        if (!l.trim()) continue;
        const m = /^([A-Za-z. ]+):\s*(.*)$/.exec(l);
        if (!m) continue;
        const key = m[1].trim().toLowerCase(), val = m[2];
        if (key === 'title') p.title = val;
        else if (key === 'date') p.date = val;
        else if (key === 'plotname') p.plotname = val;
        else if (key === 'flags') p.complex = /complex/i.test(val);
        else if (key === 'no. variables') nv = parseInt(val, 10);
        else if (key === 'no. points') np = parseInt(val, 10);
        else if (key === 'variables') {
          const first = val.trim();
          const lines = [];
          if (first) lines.push(first);
          while (lines.length < nv && pos < len) lines.push(line());
          for (const vl of lines) {
            const t = vl.trim().split(/\s+/);
            p.vars.push({ name: (t[1] || '').toLowerCase(), type: t[2] || '' });
          }
        } else if (key === 'binary') { mode = 'binary'; break; }
        else if (key === 'values') { mode = 'ascii'; break; }
      }
      if (!mode) break;
      const stride = p.complex ? 16 : 8;
      if (mode === 'binary') {
        const avail = Math.floor((len - pos) / (stride * nv));
        const n = Math.min(np || avail, avail);
        p.n = n;
        p.re = p.vars.map(() => new Float64Array(n));
        if (p.complex) p.im = p.vars.map(() => new Float64Array(n));
        let o = pos;
        for (let i = 0; i < n; i++) {
          for (let k = 0; k < nv; k++) {
            p.re[k][i] = dv.getFloat64(o, true);
            if (p.complex) { p.im[k][i] = dv.getFloat64(o + 8, true); o += 16; } else o += 8;
          }
        }
        pos = o;
      } else {
        const re = p.vars.map(() => []), im = p.complex ? p.vars.map(() => []) : null;
        let count = 0;
        while (pos < len && count < np) {
          const l = line();
          if (!l.trim()) continue;
          if (/^[A-Za-z]/.test(l)) { pos -= l.length + 1; break; }
          const t = l.trim().split(/\s+/);
          const vals = [t[t.length - 1]];
          for (let k = 1; k < nv; k++) vals.push(line().trim());
          vals.forEach((s, k) => {
            if (p.complex) { const [a, b] = s.split(','); re[k].push(parseFloat(a)); im[k].push(parseFloat(b)); } else re[k].push(parseFloat(s));
          });
          count++;
        }
        p.n = count;
        p.re = re.map((a) => Float64Array.from(a));
        if (p.complex) p.im = im.map((a) => Float64Array.from(a));
      }
      // dB vectors of a complex plot (ngspice's sp: NF, NFmin) and sp's Rn are real numbers stored as complex: marked
      // real, so that expressions and the waveform viewer read them as real (not their magnitude, not in dB of dB)
      if (p.complex && p.im) {
        const sp = /^sp\b|s-parameter/i.test(p.plotname);
        p.vars.forEach((v, k) => { if ((v.type === 'decibel' || (sp && v.name === 'rn')) && p.im[k].every((x) => x === 0)) v.real = true; });
      }
      plots.push(p);
    }
    return plots;
  }

  // analysis kind of a plot name
  function kind(p) {
    const n = (p.plotname || '').toLowerCase();
    if (n.includes('transient')) return 'tran';
    if (n.includes('ac analysis')) return 'ac';
    if (n.includes('dc transfer')) return 'dc';
    if (n.includes('noise spectral')) return 'noise';
    if (n.includes('integrated noise')) return 'noiseint';
    if (n.includes('operating point')) return 'op';
    if (n.includes('transfer function')) return 'tf';
    if (n.includes('s-parameter') || /^sp analysis/.test(n)) return 'sp';
    if (n.includes('noise figure')) return 'nf';
    if (n.includes('pole-zero')) return 'pz';
    if (n.includes('sensitivity')) return 'sens';
    return n.split(' ')[0] || 'plot';
  }
  const UNITS = { time: 's', frequency: 'Hz', voltage: 'V', current: 'A', 'voltage-density': 'V/√Hz', 'current-density': 'A/√Hz', temp: '°C',
    impedance: 'Ω', resistance: 'Ω', admittance: 'S', inductance: 'H', capacitance: 'F', decibel: 'dB' };     // sparam, quality: dimensionless
  const unitOf = (type) => UNITS[type] || (/voltage/.test(type) ? 'V' : /current/.test(type) ? 'A' : '');

  // one plot -> binary raw file (the layout parse reads: little-endian doubles, point-major, complex as re/im pairs)
  function write(p) {
    const nv = p.vars.length, n = p.n;
    const head = [`Title: ${p.title || ''}`, `Date: ${p.date || new Date().toString()}`, `Plotname: ${p.plotname || ''}`,
      `Flags: ${p.complex ? 'complex' : 'real'}`, `No. Variables: ${nv}`, `No. Points: ${n}`, 'Variables:',
      ...p.vars.map((v, i) => `\t${i}\t${v.name}\t${v.type || 'notype'}`), 'Binary:', ''].join('\n');
    const hb = new TextEncoder().encode(head);
    const stride = p.complex ? 16 : 8;
    const out = new Uint8Array(hb.length + n * nv * stride);
    out.set(hb, 0);
    const dv = new DataView(out.buffer);
    let o = hb.length;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < nv; k++) {
        dv.setFloat64(o, p.re[k][i], true);
        if (p.complex) { dv.setFloat64(o + 8, p.im ? p.im[k][i] : 0, true); o += 16; } else o += 8;
      }
    }
    return out;
  }

  return { parse, write, kind, unitOf };
})();

if (typeof module !== 'undefined') module.exports = { Raw };
