/**
 * examkit.js —— 学习通答题工具链（统一入口）
 *
 * 三种页面类型自动识别，不再逐轮试探：
 *   exam   ：考试页 reVersionTestStartNew（.questionLi + 题号列表）
 *   work   ：章节测验/作业页（.TiMu 块，含连线 select、填空 UEditor、阅读多小题）
 *   preview：整卷预览页（一次拿全卷题目）
 *
 * 用法：
 *   node examkit.js probe                    # 只报页面类型与控件统计（一行，约 100 tokens）
 *   node examkit.js extract [limit]          # 导出题目 JSON + 精简文本
 *   node examkit.js fill answers.json        # 写入 + 回读校验 + 一行汇总
 *   node examkit.js verify                   # 只校验，不写
 *
 * 环境变量：CDP_PORT（默认 9222）、CDP_TARGET（指定 targetId，用于本地测试）
 *
 * 答案文件（自动按控件类型匹配，不需要写 kind）：
 *   "7":  "ACD"                 选项点击（单选/多选/判断）
 *   "8":  "will come"           文本写入（input / textarea / UEditor）
 *   "9":  "a|b|c"               多空按顺序对位
 *   "10": ["herself","two"]     等价写法（数组）
 *   连线题：按 select 顺序给字母，如 "11": "EDCAB"
 */
const fs = require('fs');
const PORT = process.env.CDP_PORT || 9222;
const BASE = `http://127.0.0.1:${PORT}`;
const WS_DIR = process.env.DSH_WS || __dirname;

/* ---------------- CDP 底座 ---------------- */
async function pages() {
  return (await (await fetch(`${BASE}/json/list`)).json()).filter(t => t.type === 'page');
}
async function pickTarget() {
  const ps = await pages();
  if (process.env.CDP_TARGET) {
    const t = ps.find(x => x.id === process.env.CDP_TARGET);
    if (t) return t;
    throw new Error('CDP_TARGET 未找到: ' + process.env.CDP_TARGET);
  }
  const real = ps.find(t => (t.url || '').includes('reVersionTestStartNew'));
  if (real) return real;
  const work = ps.find(t => (t.url || '').includes('studentstudy'));
  if (work) return work;
  throw new Error('没有找到考试页/学习页（可用 CDP_TARGET 指定）');
}
function connect(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.onopen = () => res(ws);
    ws.onerror = () => rej(new Error('ws 连接失败'));
  });
}
let seq = 0, pend = new Map(), WS = null;
function send(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq; pend.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pend.has(id)) { pend.delete(id); reject(new Error('timeout ' + method)); } }, 15000);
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
async function conn() {
  if (WS) return WS;
  const t = await pickTarget();
  WS = await connect(t.webSocketDebuggerUrl);
  wire(WS);
  await send(WS, 'Runtime.enable');
  return WS;
}
function reset() { try { WS && WS.close(); } catch {} WS = null; pend = new Map(); }
async function ev(expr, timeout = 4) {
  for (let k = 0; k < timeout; k++) {
    try {
      const ws = await conn();
      const r = await send(ws, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
      if (r.exceptionDetails) throw new Error('EXC');
      return r.result.value;
    } catch (e) { reset(); await new Promise(s => setTimeout(s, 350)); }
  }
  return null;
}
/* 在指定 iframe 里执行（作业页的 UEditor / 课程 iframe） */
async function evInFrame(urlPart, expr) {
  const ws = await conn();
  const tree = await send(ws, 'Page.getFrameTree');
  const walk = (n, out = []) => { out.push({ id: n.frame.id, url: n.frame.url || '' }); (n.childFrames || []).forEach(c => walk(c, out)); return out; };
  const frames = walk(tree.frameTree);
  const fr = frames.find(f => f.url.includes(urlPart));
  if (!fr) return null;
  const w = await send(ws, 'Page.createIsolatedWorld', { frameId: fr.id, worldName: 'dsh', grantUniveralAccess: true });
  const r = await send(ws, 'Runtime.evaluate', { expression: expr, contextId: w.executionContextId, returnByValue: true, awaitPromise: true, userGesture: true });
  if (r.exceptionDetails) return null;
  return r.result.value;
}

/* ---------------- 页面侧脚本 ---------------- */
const PROBE = `(function(){
  const ti = document.querySelectorAll('.TiMu');
  const ql = document.querySelectorAll('.questionLi');
  const card = document.querySelectorAll('ul.topicNumber_list li');
  const isPreview = location.href.includes('preview');
  let kind = 'unknown';
  if (ti.length) kind = 'work';
  else if (ql.length) kind = isPreview ? 'preview' : 'exam';
  const types = {};
  ti.forEach((e,i)=>{const t=(e.querySelector('.Zy_TItle')||{}).innerText||'';const m=t.match(/【([^】]+)】/);const k=m?m[1]:'?';types[k]=(types[k]||0)+1;});
  // 字体反爬检测：页面挂了 font-cxsecret（超星随机码点字体），innerText 不是原文，读题必须改走截图
  let scrambled = false; let why = '';
  try {
    if (Array.from(document.fonts || []).some(f => /cxsecret/i.test(f.family || ''))) { scrambled = true; why = 'font-cxsecret'; }
  } catch (e) {}
  if (!scrambled) {
    const sample = ti.length ? ((ti[0].querySelector('.Zy_TItle') || {}).innerText || '') : ((ql[0] || {}).innerText || '');
    const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []);
    const rare = cjk.filter(c => c >= '\u5400' && c <= '\u56ff').length;
    if (cjk.length >= 8 && rare / cjk.length > 0.3) { scrambled = true; why = 'rare-cjk'; }
  }
  return JSON.stringify({kind, url:location.href.slice(0,70), blocks: kind==='work'?ti.length:ql.length, card:card.length, types, scrambled, why,
    sel:document.querySelectorAll('.TiMu select').length,
    ed:document.querySelectorAll('.TiMu iframe').length,
    ta:document.querySelectorAll('.TiMu textarea').length,
    inp:document.querySelectorAll('.questionLi input[type=text]').length});
})()`;

const EXTRACT_WORK = (limit) => `(function(){
  const out=[]; const blocks=Array.from(document.querySelectorAll('.TiMu'));
  blocks.forEach((el,i)=>{
    if (${limit} && i>=${limit}) return;
    const tb=el.querySelector('.Zy_TItle')||{};
    let stem=(tb.innerText||'').replace(/\\u00a0/g,' ').replace(/[ \\t]+/g,' ').trim();
    const m=stem.match(/【([^】]+)】/); const type=m?m[1]:'';
    const opts=Array.from(el.querySelectorAll('ul.Zy_ulTop li, ul.Zy_ulBottom li')).map(li=>{
      const n=li.querySelector('.num_option');
      return {l:n?(n.getAttribute('data')||n.innerText.trim()):'', t:(li.innerText||'').replace(/\\s+/g,' ').trim().slice(0,80)};
    });
    const sels=Array.from(el.querySelectorAll('select')).map(s=>({cur:s.value,opts:Array.from(s.options).map(o=>o.text.trim())}));
    const eds=Array.from(el.querySelectorAll('iframe')).map(f=>{try{return (f.contentDocument.body.innerText||'').trim().slice(0,30)}catch(e){return '?'}});
    const tas=Array.from(el.querySelectorAll('textarea')).map(t=>(t.value||'').trim().slice(0,30));
    const data=(el.innerText||'').replace(/\\u00a0/g,' ').replace(/[ \\t]+/g,' ').replace(/\\n{2,}/g,'\\n').trim();
    out.push({no:i+1,type,stem:stem.slice(0,300),opts,sels,eds,tas,data:data.slice(0,2600)});
  });
  return JSON.stringify(out);
})()`;

const EXTRACT_EXAM = `(function(){
  const out=[]; const qs=Array.from(document.querySelectorAll('.questionLi'));
  qs.forEach((q,i)=>{
    const h=(q.querySelector('h3.mark_name')||{}).innerText||'';
    const boxes=Array.from(q.querySelectorAll('.answerBg')).map(b=>{
      const n=b.querySelector('.num_option,.num_option_dx');
      return {l:n?(n.getAttribute('data')||n.innerText.trim()):'', t:(b.querySelector('.answer_p')||{}).innerText||''};
    });
    out.push({no:i+1, stem:h.replace(/\\s+/g,' ').trim().slice(0,300), opts:boxes});
  });
  return JSON.stringify(out);
})()`;

const FILL_WORK = (ansJson) => `(function(){
  const ANS=${ansJson};
  const blocks=Array.from(document.querySelectorAll('.TiMu'));
  const isSel=li=>{const n=li.querySelector('.num_option,.num_option_dx'); return n?/check_answer|cur_answer|selected|checked/i.test(n.className)||/check_answer|cur_answer|selected/i.test(li.className):false;};
  const report=[];
  blocks.forEach((blk,idx)=>{
    const no=idx+1; let a=ANS[String(no)];
    if (a===undefined||a==='') { report.push({no,skip:1}); return; }
    if (Array.isArray(a)) a=a.join('|');
    a=String(a);
    let done=0,total=0,note='';
    const sels=Array.from(blk.querySelectorAll('select'));
    const eds=Array.from(blk.querySelectorAll('iframe'));
    const uls=Array.from(blk.querySelectorAll('ul')).filter(u=>u.querySelector('li'));
    if (sels.length && /^[A-Z]+$/.test(a) && !eds.length) {
      total=sels.length;
      a.split('').forEach((v,k)=>{
        const s=sels[k]; if(!s){note+=' noSel'+k;return;}
        if (s.value===v) { done++; return; }
        s.value=v; s.dispatchEvent(new Event('change',{bubbles:true})); s.dispatchEvent(new Event('input',{bubbles:true}));
        if((s.value||'')===v) done++; else note+=' sel'+k+'='+s.value;
      });
    } else if (eds.length) {
      const parts=a.split('|');
      total=Math.min(eds.length, parts.length);
      for (let k=0;k<eds.length;k++){
        const v=parts[k]!==undefined?parts[k]:(eds.length===1?parts[0]:'');
        if (v==='') { note+=' empty'+k; continue; }
        let d; try{ d=eds[k].contentDocument; }catch(e){ note+=' cross'+k; continue; }
        if(!d||!d.body){ note+=' noBody'+k; continue; }
        if((d.body.innerText||'').trim()===v){ done++; continue; }
        d.body.innerHTML='<p>'+v+'</p>';
        d.body.dispatchEvent(new Event('input',{bubbles:true}));
        if(((d.body.innerText||'').trim())===v) done++; else note+=' ed'+k;
      }
      const tas=Array.from(blk.querySelectorAll('textarea'));
      tas.forEach((t,k)=>{ const v=parts[k]!==undefined?parts[k]:parts[0];
        const s=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
        s.call(t,v||''); t.dispatchEvent(new Event('input',{bubbles:true})); t.dispatchEvent(new Event('change',{bubbles:true})); });
    } else {
      // 选项：按 ul 分组，组间用 | 分隔（阅读题一块多小题）；组内多选写多个字母
      const parts = a.split('|');
      total = parts.length;
      for (let k = 0; k < parts.length; k++) {
        const g = parts[k];
        const ul = uls[k];
        if (!ul) { note += ' noUl' + k; continue; }
        const lis = Array.from(ul.querySelectorAll('li'));
        const findLi = L => lis.find(li => {
          const n = li.querySelector('.num_option, .num_option_dx');
          if (!n) return false;
          // 优先 data（单选/判断都是 A/B、true/false）；多选题的部分版本 num_option 无 data，
          // 退化到 num_option 文本、再退化到 li 文本首字母
          const keys = [
            (n.getAttribute('data') || '').trim(),
            (n.innerText || '').trim(),
            (li.innerText || '').trim().split(/\s+/)[0]
          ];
          return keys.some(k => k && (k === L || k.toUpperCase() === L.toUpperCase()));
        });
        // 整体匹配优先：判断题的 data 是 true/false 这类整词
        const whole = findLi(g);
        if (whole) {
          if (!isSel(whole)) whole.click();
          done++;
          continue;
        }
        let ok = true;
        for (const L of g.split('')) {
          const li = findLi(L);
          if (!li) { ok = false; note += ' noOpt' + k + ':' + L; continue; }
          if (!isSel(li)) li.click();
        }
        if (ok) done++;
      }
    }
    report.push({no,done,total,note});
  });
  const bad=report.filter(r=>!r.skip && r.done!==r.total);
  return JSON.stringify({filled:report.filter(r=>!r.skip).length- bad.length, bad});
})()`;

const FILL_EXAM = (ansJson) => `(function(){
  const ANS=${ansJson};
  const blocks=Array.from(document.querySelectorAll('.questionLi'));
  const isSel=b=>{const n=b.querySelector('.num_option,.num_option_dx'); if(n&&/check_answer/.test(n.className))return true; return b.getAttribute('aria-checked')==='true';};
  const report=[];
  blocks.forEach((q,idx)=>{
    const no=idx+1, a=ANS[String(no)];
    if(a===undefined||a===''){report.push({no,skip:1});return;}
    const boxes=Array.from(q.querySelectorAll('.answerBg'));
    const ins=Array.from(q.querySelectorAll('input[type=text],textarea'));
    let done=0,total=0,note='';
    if(boxes.length && /^[A-Z]+$/.test(String(a))){
      const want=String(a).split('').map(c=>c.charCodeAt(0)-65); total=want.length;
      boxes.forEach((b,i)=>{ const need=want.includes(i); if(need!==isSel(b)) b.click(); });
      const sel=Array.from(q.querySelectorAll('.answerBg')).map((b,i)=>isSel(b)?i:-1).filter(i=>i>=0);
      done = JSON.stringify(sel)===JSON.stringify(want)? want.length:0;
      if(done===0) note=' sel='+JSON.stringify(sel);
    } else if(ins.length){
      const parts=String(a).split('|'); total=Math.min(ins.length,parts.length);
      ins.forEach((el,k)=>{ const v=parts[k]!==undefined?parts[k]:parts[0];
        const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        const s=Object.getOwnPropertyDescriptor(proto,'value').set;
        s.call(el,v); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); el.blur();
        if((el.value||'').trim()===v) done++; else note+=' in'+k+':'+el.value;
      });
    } else note=' noControl';
    report.push({no,done,total,note});
  });
  const bad=report.filter(r=>!r.skip && r.done!==r.total);
  return JSON.stringify({filled:report.filter(r=>!r.skip).length-bad.length, bad});
})()`;

/* ---------------- 运行环境路由 ----------------
 * 作业/测验页的题目在 doHomeWorkNew 这个 iframe 里，考试页在顶层框架。
 * 统一在 probe 时判定一次，后续所有表达式都送到同一个环境执行。
 */
let RUN_MODE = 'top';
const WORK_FRAME_HINT = 'doHomeWorkNew';
async function run(expr) {
  if (RUN_MODE === 'frame') {
    const v = await evInFrame(WORK_FRAME_HINT, expr);
    if (v !== null && v !== undefined) return v;
    RUN_MODE = 'top';
  }
  const top = await ev(expr);
  // 顶层拿不到题目时，尝试作业 iframe
  if ((top === null || top === undefined || top === 'null') && RUN_MODE === 'top') {
    const inFrame = await evInFrame(WORK_FRAME_HINT, expr);
    if (inFrame) { RUN_MODE = 'frame'; return inFrame; }
  }
  return top;
}
async function detectMode() {
  const top = await ev(PROBE);
  try {
    const p = JSON.parse(top || '{}');
    if (p.kind === 'work' || p.kind === 'exam' || p.kind === 'preview') { RUN_MODE = 'top'; return p; }
  } catch {}
  const inFrame = await evInFrame(WORK_FRAME_HINT, PROBE);
  if (inFrame) {
    try {
      const p = JSON.parse(inFrame);
      RUN_MODE = 'frame';
      return p;
    } catch {}
  }
  return { kind: 'unknown' };
}

/* ---------------- 主流程 ---------------- */
(async () => {
  const cmd = process.argv[2];
  if (!cmd) { console.log('用法: probe | extract [limit] | fill answers.json | verify'); process.exit(1); }

  if (cmd === 'probe') {
    const p = await detectMode();
    console.log(JSON.stringify(p));
    process.exit(0);
  }

  if (cmd === 'extract') {
    const limit = parseInt(process.argv[3] || '0', 10);
    const probe = await detectMode();
    let raw = null;
    if (probe.kind === 'work') raw = await run(EXTRACT_WORK(limit));
    else raw = await run(EXTRACT_EXAM);
    if (!raw) { console.log('EXTRACT_FAIL'); process.exit(1); }
    const list = JSON.parse(raw);
    fs.writeFileSync(WS_DIR + '/exam_extract.json', JSON.stringify(list, null, 1), 'utf8');
    const lines = [];
    list.forEach(q => {
      lines.push(`--- ${q.no} [${q.type || ''}] ---`);
      lines.push(q.stem);
      (q.opts || []).forEach(o => lines.push(`   ${o.l}. ${o.t}`));
      if (q.sels && q.sels.length) lines.push(`   [下拉 x${q.sels.length}] ${JSON.stringify(q.sels[0].opts)}`);
      if (q.eds && q.eds.length) lines.push(`   [富文本 x${q.eds.length}]`);
    });
    fs.writeFileSync(WS_DIR + '/exam_extract.txt', lines.join('\n'), 'utf8');
    console.log(`EXTRACT_OK kind=${probe.kind} blocks=${list.length} json=exam_extract.json txt=exam_extract.txt`);
    process.exit(0);
  }

  if (cmd === 'verify' || cmd === 'fill') {
    const probe = await detectMode();
    let ans = {};
    if (cmd === 'fill') {
      const f = process.argv[3];
      if (!f) { console.log('缺少答案文件'); process.exit(1); }
      ans = JSON.parse(fs.readFileSync(f, 'utf8'));
    }
    const payload = JSON.stringify(cmd === 'verify' ? {} : ans);
    let raw = null;
    if (probe.kind === 'work') raw = await run(FILL_WORK(payload));
    else raw = await run(FILL_EXAM(payload));
    if (!raw) { console.log('FILL_FAIL'); process.exit(1); }
    const r = JSON.parse(raw);
    console.log(`OK filled=${r.filled} bad=${(r.bad || []).length}`);
    (r.bad || []).forEach(b => console.log(`  ✗ ${b.no} done=${b.done}/${b.total} ${b.note || ''}`));
    fs.writeFileSync(WS_DIR + '/exam_fill_log.json', JSON.stringify(r, null, 1), 'utf8');
    process.exit(0);
  }

  console.log('未知命令');
  process.exit(1);
})().catch(e => { console.log('FATAL ' + e.message); process.exit(1); });
