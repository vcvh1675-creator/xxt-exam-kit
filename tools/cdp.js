const fs = require('fs');

const PORT = process.env.CDP_PORT || 9222;
const BASE = `http://127.0.0.1:${PORT}`;

async function list() {
  const r = await fetch(`${BASE}/json/list`);
  return await r.json();
}

async function pick(match) {
  const ts = (await list()).filter(t => t.type === 'page');
  if (!match) return ts[0];
  return ts.find(t => t.id === match) ||
    ts.find(t => (t.url || '').includes(match)) ||
    ts.find(t => (t.title || '').includes(match));
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('ws error'));
  });
}

let seq = 0;
const pending = new Map();
function send(ws, method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    ws.send(JSON.stringify(msg));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('timeout ' + method)); } }, 60000);
  });
}

function wire(ws) {
  ws.addEventListener('message', ev => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    }
  });
}

function walkFrames(node, out = []) {
  out.push({ id: node.frame.id, url: node.frame.url });
  for (const c of (node.childFrames || [])) walkFrames(c, out);
  return out;
}

(async () => {
  const cmd = process.argv[2];
  if (cmd === 'list') {
    for (const t of (await list()).filter(t => t.type === 'page')) {
      console.log(t.id, '|', (t.title || '').slice(0, 45), '|', (t.url || '').slice(0, 120));
    }
    return;
  }
  const target = await pick(process.argv[3]);
  if (!target) { console.log('NO_TARGET'); process.exit(2); }
  const ws = await connect(target.webSocketDebuggerUrl);
  wire(ws);
  try {
    if (cmd === 'eval') {
      const code = fs.existsSync(process.argv[4] || '') ? fs.readFileSync(process.argv[4], 'utf8') : process.argv[4];
      const r = await send(ws, 'Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true, userGesture: true });
      if (r.exceptionDetails) console.log('EXCEPTION', JSON.stringify(r.exceptionDetails).slice(0, 600));
      const v = r.result && r.result.value;
      console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1));
    } else if (cmd === 'frames') {
      const tree = await send(ws, 'Page.getFrameTree');
      for (const f of walkFrames(tree.frameTree)) console.log(f.id, '|', f.url.slice(0, 130));
    } else if (cmd === 'evalf') {
      const match = process.argv[4];
      const code = fs.existsSync(process.argv[5] || '') ? fs.readFileSync(process.argv[5], 'utf8') : process.argv[5];
      const tree = await send(ws, 'Page.getFrameTree');
      const frames = walkFrames(tree.frameTree);
      const fr = frames.find(f => f.url.includes(match)) || frames.find(f => f.id === match);
      if (!fr) { console.log('NO_FRAME'); return; }
      const w = await send(ws, 'Page.createIsolatedWorld', { frameId: fr.id, worldName: 'dsh', grantUniveralAccess: true });
      const r = await send(ws, 'Runtime.evaluate', { expression: code, contextId: w.executionContextId, returnByValue: true, awaitPromise: true, userGesture: true });
      if (r.exceptionDetails) console.log('EXCEPTION', JSON.stringify(r.exceptionDetails).slice(0, 600));
      const v = r.result && r.result.value;
      console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1));
    } else if (cmd === 'nav') {
      const r = await send(ws, 'Page.navigate', { url: process.argv[4] });
      console.log(JSON.stringify(r));
      await new Promise(res => setTimeout(res, 2500));
    }
  } finally {
    try { ws.close(); } catch {}
  }
  process.exit(0);
})().catch(e => { console.log('FATAL', e.message); process.exit(1); });
