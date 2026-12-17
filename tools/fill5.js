/**
 * fill5.js —— 学习通用：混合题型自动作答（选择 / 判断 / 填空 / 简答 / 多空）
 *
 * 用法：
 *   node fill5.js <answers.json> <总题数> <输出日志.json> [起始题号]
 *
 * 答案文件格式（自动识别题型，不需要你写 kind）：
 *   "5":  "ACD"           选择题/判断题 → 点选项
 *   "8":  "conduct"       填空题单空   → 写输入框
 *   "9":  "a|b|c"         填空题多空   → 按输入框顺序对位
 *   "10": "简述……"        简答题       → 写 contenteditable / UEditor
 *
 * 判定逻辑：题干里若有 .answerBg 且答案形如 A-H 字母 → 按选项处理；
 *           否则若有 input/textarea/contenteditable → 按文本写入。
 */
const fs = require('fs');
const PORT = process.env.CDP_PORT || 9222;
const BASE = `http://127.0.0.1:${PORT}`;

const args = process.argv.slice(2);
const ANS_FILE = args[0];
const TOTAL = parseInt(args[1] || '70', 10);
const OUT_FILE = args[2] || null;
const START = parseInt(args[3] || '1', 10);

async function pages() {
  return (await (await fetch(`${BASE}/json/list`)).json()).filter(t => t.type === 'page');
}
async function pick(match) {
  const ps = await pages();
  // 1) 显式指定目标（最稳）：CDP_TARGET=<targetId>
  if (process.env.CDP_TARGET) {
    const t = ps.find(t => t.id === process.env.CDP_TARGET);
    if (t) return t;
  }
  // 2) 优先真正的答题页，避免误匹配 examcode / 本地测试页等其他 URL
  const real = ps.find(t => (t.url || '').includes('reVersionTestStartNew'));
  if (real) return real;
  // 3) 找不到答题页就报错，绝不猜一个页面写进去
  throw new Error('NO_EXAM_PAGE（没有找到答题页；本地测试请设 CDP_TARGET=<targetId>）');
}
function connect(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.onopen = () => res(ws);
    ws.onerror = () => rej(new Error('ws connect fail'));
  });
}
let seq = 0, pend = new Map();
function send(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pend.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pend.has(id)) { pend.delete(id); reject(new Error('timeout ' + method)); } }, 15000);
  });
}
function wire(ws) {
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pend.has(m.id)) {
      const p = pend.get(m.id); pend.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    }
  });
}
let WS = null;
async function conn() {
  if (WS) return WS;
  const t = await pick('exam/test');
  if (!t) throw new Error('NO_TARGET（考场页面没开）');
  WS = await connect(t.webSocketDebuggerUrl);
  wire(WS);
  await send(WS, 'Runtime.enable');
  return WS;
}
function reset() { try { WS && WS.close(); } catch {} WS = null; pend = new Map(); }
async function ev(expr) {
  for (let k = 0; k < 4; k++) {
    try {
      const ws = await conn();
      const r = await send(ws, 'Runtime.evaluate', {
        expression: expr, returnByValue: true, awaitPromise: true, userGesture: true
      });
      if (r.exceptionDetails) throw new Error('EXC');
      return r.result.value;
    } catch (e) { reset(); await new Promise(s => setTimeout(s, 400)); }
  }
  return null;
}

/* ---------- 页面侧脚本 ---------- */

// 读取当前题：题号 / 选项数 / 选中态 / 输入框数 / 是否富文本
const STATE_JS = `(function(){
  const q = document.querySelector('.questionLi');
  if (!q) return JSON.stringify({err:'NOQ'});
  const h = (q.querySelector('h3.mark_name')||{}).innerText || '';
  const m = h.trim().match(/^(\\d+)\\s*[.．]/);
  const boxes = Array.from(q.querySelectorAll('.answerBg'));
  const isSel = b => {
    const s = b.querySelector('.num_option,.num_option_dx');
    if (s && /check_answer/.test(s.className)) return true;
    return b.getAttribute('aria-checked') === 'true';
  };
  const ins = Array.from(q.querySelectorAll('input[type=text],input[type=number],textarea'))
    .filter(e => !/display\\s*:\\s*none/.test(getComputedStyle(e).display));
  const eds = Array.from(q.querySelectorAll('[contenteditable=true]'));
  return JSON.stringify({
    num: m ? parseInt(m[1]) : 0,
    boxes: boxes.length,
    sel: boxes.map(isSel),
    inputs: ins.length,
    values: ins.map(e => e.value || ''),
    editors: eds.length,
    editorText: eds.map(e => (e.innerText || '').slice(0, 40))
  });
})()`;

// 写入：选择题点选；文本题用原生 setter + input/change + blur
const APPLY_JS = (ans) => `(function(){
  const q = document.querySelector('.questionLi');
  if (!q) return JSON.stringify({err:'NOQ'});
  const ansRaw = ${JSON.stringify(ans)};
  const boxes = Array.from(q.querySelectorAll('.answerBg'));
  const isSel = b => {
    const s = b.querySelector('.num_option,.num_option_dx');
    if (s && /check_answer/.test(s.className)) return true;
    return b.getAttribute('aria-checked') === 'true';
  };
  const isChoice = boxes.length > 0 && /^[A-H]{1,6}$/.test(ansRaw);

  if (isChoice) {
    const want = ansRaw.split('').map(c => c.charCodeAt(0) - 65);
    for (let i = 0; i < boxes.length; i++) {
      const need = want.includes(i);
      if (need !== isSel(boxes[i])) boxes[i].click();
    }
    return JSON.stringify({mode:'choice', sel: Array.from(document.querySelectorAll('.questionLi .answerBg')).map(isSel)});
  }

  const parts = ansRaw.split('|');
  const ins = Array.from(q.querySelectorAll('input[type=text],input[type=number],textarea'))
    .filter(e => !/display\\s*:\\s*none/.test(getComputedStyle(e).display));
  if (ins.length) {
    const missing = [];
    for (let i = 0; i < ins.length; i++) {
      let v;
      if (parts[i] !== undefined) v = parts[i];
      else if (ins.length === 1) v = parts[0] || '';
      else { v = ''; missing.push(i + 1); }
      const el = ins[i];
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
      if (i === ins.length - 1) { el.focus(); el.blur(); }
    }
    return JSON.stringify({ mode: 'input', values: ins.map(e => e.value), missing });
  }

  const eds = Array.from(q.querySelectorAll('[contenteditable=true]'));
  if (eds.length) {
    const ed = eds[0];
    ed.focus();
    ed.innerHTML = '<p>' + ansRaw + '</p>';
    ed.dispatchEvent(new Event('input', { bubbles: true }));
    ed.blur();
    // UEditor 兜底
    try { if (window.UE && UE.getEditor) { const id = ed.id || ed.closest('[id]') && ed.closest('[id]').id; if (id) UE.getEditor(id).setContent('<p>' + ansRaw + '</p>'); } } catch(e){}
    return JSON.stringify({mode:'editor', values: eds.map(e => (e.innerText||'').slice(0,60))});
  }
  return JSON.stringify({err:'NO_INPUT'});
})()`;

const NEXT_JS = `(function(){
  const a = document.querySelector('.nextDiv a.jb_btn') || document.querySelector('a.jb_btn');
  if (!a) return 'NONEXT';
  a.click(); return 'next';
})()`;

const GOTO_JS = (i) => `(function(){
  const l = document.querySelectorAll('ul.topicNumber_list li');
  if (!l[${i}]) return 'NOIDX';
  l[${i}].click(); return 'goto';
})()`;

async function waitNum(target, maxMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const s = await ev(STATE_JS);
    try { const o = JSON.parse(s); if (o && o.num === target) return o; } catch {}
    await new Promise(r => setTimeout(r, 300));
  }
  return null;
}

/* ---------- 主流程 ---------- */
(async () => {
  if (!ANS_FILE) { console.log('用法: node fill5.js answers.json 总题数 [日志.json] [起始题]'); process.exit(1); }
  const answers = JSON.parse(fs.readFileSync(ANS_FILE, 'utf8'));
  const log = [];

  if (!(await waitNum(START, 3000))) { await ev(GOTO_JS(START - 1)); await waitNum(START, 9000); }

  for (let i = START; i <= TOTAL; i++) {
    const ans = answers[String(i)];
    if (ans === undefined || ans === '') { log.push({ no: i, skip: true }); continue; }

    let st = await waitNum(i, 4000);
    if (!st) { await ev(GOTO_JS(i - 1)); st = await waitNum(i, 9000); }

    let res = null;
    for (let k = 0; k < 3; k++) {
      const r = await ev(APPLY_JS(String(ans)));
      try { res = r ? JSON.parse(r) : null; } catch {}
      if (res && !res.err) break;
      await new Promise(s => setTimeout(s, 600));
    }

    // 回读校验
    let ok = false, detail = null;
    const chk = await ev(STATE_JS);
    try {
      const c = JSON.parse(chk);
      if (res && res.mode === 'choice') {
        const want = String(ans).split('').map(x => x.charCodeAt(0) - 65);
        ok = JSON.stringify(c.sel.map((v, j) => v ? j : -1).filter(j => j >= 0)) === JSON.stringify(want);
        detail = c.sel;
      } else if (res && (res.mode === 'input' || res.mode === 'editor')) {
        const parts = String(ans).split('|');
        ok = c.values.every((v, j) => (v || '').trim() === (parts[j] !== undefined ? parts[j] : parts[0]).trim())
          || (c.editorText || []).some(t => (t || '').includes(String(ans).slice(0, 10)));
        detail = res.mode === 'input' ? c.values : c.editorText;
      }
    } catch {}

    log.push({ no: i, ans, mode: res && res.mode, ok, detail, jumped: !st });
    if (i < TOTAL) { await ev(NEXT_JS); }
    process.stderr.write(`\r${i}/${TOTAL}${ok ? '' : ' !'}   `);
  }

  if (OUT_FILE) fs.writeFileSync(OUT_FILE, JSON.stringify(log, null, 1), 'utf8');
  const bad = log.filter(x => x.ok === false);
  const skipped = log.filter(x => x.skip);
  console.log(`\n完成 ${log.length} 题：写入成功 ${log.filter(x => x.ok).length}，待核 ${bad.length}，跳过 ${skipped.length}`);
  if (bad.length) console.log('待核题号: ' + bad.map(b => `${b.no}(${b.ans}→${JSON.stringify(b.detail)})`).join(' '));
  try { WS && WS.close(); } catch {}
  process.exit(0);
})().catch(e => { console.log('FATAL', e.message); process.exit(1); });
