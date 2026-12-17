const fs = require('fs');
const PORT = process.env.CDP_PORT || 9222;
const BASE = `http://127.0.0.1:${PORT}`;

async function list() { return (await (await fetch(`${BASE}/json/list`)).json()); }

async function pick(match) {
  const ts = (await list()).filter(t => t.type === 'page');
  return ts.find(t => t.id === match) || ts.find(t => (t.url || '').includes(match)) || ts.find(t => (t.title || '').includes(match));
}

function connect(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.onopen = () => res(ws);
    ws.onerror = () => rej(new Error('ws'));
  });
}

let seq = 0;
let pend = new Map();
function send(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pend.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pend.has(id)) { pend.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
  });
}
function wire(ws) {
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pend.has(m.id)) {
      const p = pend.get(m.id); pend.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
    }
  });
}

const targetMatch = process.argv[3];
let ws = null;
async function ensure() {
  if (ws) return ws;
  const t = await pick(targetMatch);
  if (!t) throw new Error('NO_TARGET');
  ws = await connect(t.webSocketDebuggerUrl);
  wire(ws);
  await send(ws, 'Runtime.enable');
  return ws;
}
function drop() { try { ws && ws.close(); } catch {} ws = null; pend = new Map(); }

const CLICK_AND_READ = (idx, want) => `(async () => {
  const li = document.querySelectorAll('ul.topicNumber_list li');
  if (!li[${idx}]) return JSON.stringify({err:'NO_IDX'});
  li[${idx}].click();
  await new Promise(r => setTimeout(r, 380));
  const q = document.querySelector('.questionLi');
  if (!q) return JSON.stringify({err:'NOQ'});
  const info = ((q.querySelector('h3.mark_name span')||{}).innerText||'').trim();
  const stem = ((q.querySelector('h3.mark_name')||{}).innerText||'').replace(/\\s+/g,' ').trim();
  const o = Array.from(q.querySelectorAll('.answerBg'));
  const txt = o.map(d => (d.innerText||'').replace(/\\s+/g,' ').trim());
  const sel = o.map(d => /check_answer|cur_answer|selected|active/i.test(d.className));
  const want = ${JSON.stringify(want || [])};
  if (want.length) {
    for (let i = 0; i < o.length; i++) {
      const need = want.includes(i);
      if (need !== !!sel[i]) { o[i].click(); await new Promise(r => setTimeout(r, 110)); }
    }
    await new Promise(r => setTimeout(r, 220));
  }
  const sel2 = Array.from(q.querySelectorAll('.answerBg')).map(d => /check_answer|cur_answer|selected|active/i.test(d.className));
  return JSON.stringify({no:${idx + 1}, info, stem, opts:txt, sel:sel2});
})()`;

(async () => {
  const mode = process.argv[2];
  const total = parseInt(process.argv[4] || '70', 10);
  let answers = {};
  let outFile = null;
  if (mode === 'fill') {
    answers = JSON.parse(fs.readFileSync(process.argv[5], 'utf8'));
    outFile = process.argv[6] || null;
  } else {
    outFile = process.argv[5] || null;
  }
  const results = [];
  let fails = 0;
  for (let i = 0; i < total; i++) {
    let want = [];
    if (mode === 'fill') {
      const a = answers[String(i + 1)];
      if (!a) { results.push({ no: i + 1, skipped: true }); continue; }
      want = a.split('').map(c => c.charCodeAt(0) - 65);
    }
    let r = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await ensure();
        const res = await send(ws, 'Runtime.evaluate', {
          expression: CLICK_AND_READ(i, want), awaitPromise: true, returnByValue: true, userGesture: true
        });
        if (res.exceptionDetails) { r = { err: 'EXC', no: i + 1 }; break; }
        r = JSON.parse(res.result.value);
        if (r && !r.err) break;
      } catch (e) {
        drop();
        await new Promise(s => setTimeout(s, 700));
      }
    }
    if (!r || r.err) { fails++; results.push(r || { no: i + 1, err: 'none' }); }
    else results.push(r);
    process.stderr.write(`\r${i + 1}/${total}   `);
  }
  const text = JSON.stringify(results, null, 1);
  if (outFile) fs.writeFileSync(outFile, text, 'utf8');
  console.log('\ndone fails=' + fails + ' out=' + (outFile || 'stdout'));
  try { ws && ws.close(); } catch {}
  process.exit(0);
})().catch(e => { console.log('FATAL', e.message); process.exit(1); });
