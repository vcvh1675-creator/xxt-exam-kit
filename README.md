# xxt-exam-kit · 学习通网页版自动答题工具链

> 通过 Chrome DevTools Protocol（CDP）驱动已登录的 Edge，在**页面内**读取题目、写入答案、回读校验。
> 不移动鼠标、不抢焦点、不装浏览器扩展、不依赖任何第三方服务。适用于学习通（mooc1 / mooc2-ans）的**考试页**和**章节测验 / 作业页**。

```
┌─────────────┐   CDP (127.0.0.1:9222)   ┌──────────────────────────────┐
│  examkit.js │ ───────────────────────▶ │  Edge（你的登录态，真实配置）  │
│  fill5.js   │   Runtime.evaluate        │   ├─ 考试页  .questionLi      │
│  cdp.js     │                          │   ├─ 作业页  .TiMu (iframe)   │
└─────────────┘                          │   └─ UEditor iframe / select  │
                                          └──────────────────────────────┘
```

---

## ✨ 特性

- **三类页面自动识别**：考试页（一题一屏）、章节测验/作业页（一页 30 题左右）、整卷预览页
- **自动穿透 iframe**：作业页题目在 `doHomeWorkNew` 帧里，工具自己切进去
- **六种控件通吃**：单选 / 多选 / 判断（点选项）、连线题（`select` 下拉）、填空题与简答题（`input` / `textarea` / UEditor `contenteditable`）
- **写 + 校验一次完成**：写完立刻回读，只报异常题号，可重复执行（幂等）
- **零依赖**：只需要 Node.js ≥ 20（内置 `fetch` / `WebSocket`），不用 npm install
- **纯本地**：不联网、不上传答案、不引用外部脚本

---

## 📦 目录结构

```
xxt-exam-kit/
├─ README.md
├─ LICENSE
├─ .gitignore
├─ tools/
│  ├─ edge-cdp.ps1    一键：目录联接 → 关 Edge → 带 9222 启动 → 校验
│  ├─ examkit.js      主入口：probe / extract / fill / verify
│  ├─ fill5.js        考试页专用：靠「下一题」线性推进写入
│  ├─ cdp.js          底层 CDP 客户端：list / eval / evalf / frames / nav
│  ├─ cdp_new.js      新开标签页
│  ├─ driver.js       备用的逐题遍历读取器
│  └─ ex_detail.py    从 extract 结果里抽指定题号的完整原文（连线词表、阅读文章）
└─ examples/
   └─ answers.example.json
```

---

## 🚀 快速开始

### 0. 前置

- Windows + Microsoft Edge（已登录学习通）
- Node.js ≥ 20：确认 `node -v` 可用
- PowerShell 5.1 / 7

### 1. 让 Edge 可被调试

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\edge-cdp.ps1
# 看到  CDP OK Edg/1xx.x.x.x  即可
```

**原理**：Edge/Chrome 禁止在**默认配置目录**开启 `--remote-debugging-port`。脚本给真实 `User Data` 建了一个 NTFS 目录联接（默认 `%LOCALAPPDATA%\edge-cdp-link`），再用联接路径当 `--user-data-dir` 启动——登录态、Cookie、扩展全部保留，端口也开了。

> 为什么不复制配置到别的目录？Cookie 走 v20 应用绑定加密（ABE），拷出去的库解不开，等于没登录。

常用参数：

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\edge-cdp.ps1 -Port 9222 -LinkDir D:\edge_link -ProfileDir Default
powershell -ExecutionPolicy Bypass -File .\tools\edge-cdp.ps1 -NoKill          # 不关闭已有 Edge（自己保证它是可调试实例）
powershell -ExecutionPolicy Bypass -File .\tools\edge-cdp.ps1 -EdgePath "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
```

### 2. 打开卷子，判断页面类型

在 Edge 里正常打开考试/测验页面，然后：

```powershell
node .\tools\examkit.js probe
```

输出示例：

```json
{"kind":"work","blocks":31,"types":{"连线题":2,"填空题":11,"单选题":10,"判断题":5,"阅读理解":3},"sel":10,"ed":11}
{"kind":"exam","blocks":1,"card":70}
{"kind":"preview","blocks":70}
```

| kind | 页面 | 用什么写 |
|---|---|---|
| `exam` | 考试页 `exam-ans/exam/test/reVersionTestStartNew` | `fill5.js` |
| `work` | 章节测验 / 作业页 `mooc-ans/work/doHomeWorkNew` | `examkit.js fill` |
| `preview` | 整卷预览（只读） | 只用来读全卷 |

### 3. 提取题目 → 出答案 → 写入

#### A. 作业页 / 章节测验（`kind=work`）

```powershell
node .\tools\examkit.js extract
# 产出 exam_extract.json + exam_extract.txt（精简版：题干 + 选项 + 控件标记）
# 连线题词表、阅读原文较长时按题号补取：
python .\tools\ex_detail.py "1,2,29,30,31"
```

把答案写成一个 JSON（见下节），然后：

```powershell
node .\tools\examkit.js fill .\my-answers.json
# OK filled=31 bad=0
#   ✗ 4 done=0/2 noOpt0:f      ← 只有异常项才会打印
```

#### B. 考试页（`kind=exam`，一题一屏）

```powershell
# ① 点「整卷预览」（异步开窗，等 5~8 秒再看 list）
node .\tools\cdp.js eval "reVersionTestStartNew" "document.querySelector('a.completeBtn').click()"

# ② 预览页一次性提取全卷 → 存成 raw.json，自己整理成答案 JSON

# ③ 点预览页的「返回」回到答题页
node .\tools\cdp.js eval "exam/preview" "Array.from(document.querySelectorAll('a')).find(e=>e.innerText.trim()==='返回').click()"

# ④ 线性写入（内部每题点「下一题」+ 回读校验）
node .\tools\fill5.js .\my-answers.json 70
# 完成 70 题：写入成功 70，待核 0，跳过 0
```

> 预览页提取全卷用的表达式：

```js
(function(){const qs=Array.from(document.querySelectorAll('.questionLi'));
return JSON.stringify(qs.map((q,i)=>{
  const stem=((q.querySelector('h3.mark_name')||{}).innerText||'').replace(/\s+/g,' ')
    .replace(/^\d+\.\s*\([^)]*\)\s*标记\s*/,'').trim();
  const opts=Array.from(q.querySelectorAll('.answerBg')).map(d=>((d.querySelector('.answer_p')||{}).innerText||'').replace(/\s+/g,' ').trim());
  return {i:i+1, stem, opts};}));})()
```

---

## 📝 答案文件格式

一个 JSON，键是题号，值按控件类型**自动路由**，不需要写类型：

```json
{
  "1":  "CEDAB",
  "2":  "sleepy|fall asleep|awake|get around|before",
  "3":  "pieces|bread",
  "14": "D",
  "16": "ACD",
  "24": "true",
  "29": "false|true|true|false",
  "30": "D|B|C"
}
```

| 值的样子 | 含义 | 写到哪里 |
|---|---|---|
| `"D"` | 单选 | 点第 4 个 `.answerBg` |
| `"ACD"` | 多选 / 多答案 | 点对应的几个选项 |
| `"true"` / `"false"` | 判断题 | 匹配 `data="true"` / `data="false"` 的选项（作业页）或 A/B（考试页） |
| `"a\|b\|c"` | 多空填空 | 按空顺序：`input` / `textarea` / UEditor iframe |
| `"D\|B\|C"` | 阅读多小题 | 按块内 `ul` 分组依次点选 |
| `"CEDAB"` | 连线题 | 按 `select` 顺序赋值（整块只有 select 时生效） |

数组写法等价：`"10": ["herself","two"]`。

---

## 🧠 工作原理（实现要点）

| 环节 | 做法 |
|---|---|
| 连接 | `http://127.0.0.1:9222/json/list` 拿页面 target，WebSocket 连上后只发 `Runtime.evaluate` |
| 进 iframe | `Page.getFrameTree` 找 `doHomeWorkNew` → `Page.createIsolatedWorld` → 带 `contextId` 执行 |
| 选项选中态 | 单选/判断看 `span.num_option` 是否带 `check_answer`；多选看 `div[aria-checked="true"]` |
| 点击选项 | 直接 `li.click()` / `.answerBg.click()`，触发页面自己的 `onclick` 处理函数 |
| 下拉连线 | `select.value = 'C'` + 派发 `change`、`input` 事件 |
| UEditor 填空 | 找到 `.TiMu` 里的 `iframe` → `contentDocument.body.innerHTML = '<p>答案</p>'` → 派发 `input`；同时同步隐藏 `textarea` |
| 回读校验 | 写完再读一遍：选中态 / `input.value` / 编辑器 `innerText`，不一致进「待核」清单 |
| 幂等 | 已选中的选项不重复点；已相同的文本框不重复写，所以可以放心重跑 |
| 目标锁定 | 只认 `reVersionTestStartNew` / `studentstudy`，都没有就报错退出，绝不猜页面 |

---

## ⚠️ 踩坑记录（已内置规避）

| 现象 | 原因 | 处理 |
|---|---|---|
| 端口不监听 | 默认配置目录禁止调试 | 目录联接 `edge-cdp.ps1` |
| 换配置目录后要重新登录 | v20 应用绑定加密 | 不拷配置，只换路径 |
| 回读有值但页面是空的 | 写到了隐藏 `textarea`，真正可见的是 UEditor | 写 iframe 的 body |
| 判断题匹配不到 | 作业页 `data` 是 `true`/`false` 整词 | 先整体匹配，再退化单字母 |
| 逐题遍历 70 条全一样 | 该版题号列表点击不翻页 | 走「整卷预览」一次拿全 |
| 点预览没反应 | `topreview()` 异步开窗有延迟 | 等 5~8 秒再列页面 |
| 答案写到了「考试码」页 | 只按 URL 含 `exam/test` 匹配会误命中 | 只认两种明确 URL，否则报错 |
| 误触交卷 | 点题号区（紧挨着交卷按钮） | 考试页只点「下一题」线性前进 |
| 浏览器重启后考场标签丢了 | 会话未恢复 | 从考试列表重进，或点预览页「返回」 |

---

## 💰 成本参考（实测，配 LLM 使用时）

| 场景 | tokens | 时间 |
|---|---|---|
| 考试页 70 题（全新，不查题库） | 15k~22k | 4~6 分钟 |
| 作业页 31 题（全新） | 10k~12k | 2~3 分钟 |
| 同一份卷子复用已有答案 | 5k~7k | 1~2 分钟 |

省 token 的办法：不截图（用文本回读）、只抽需要题的完整原文（`ex_detail.py`）、同卷复用答案。

---

## 🗺️ Roadmap

- [ ] 支持 Chrome / Chromium（改 `edge-cdp.ps1` 的路径探测即可）
- [ ] `--dry-run` 只校验不写入
- [ ] 答案文件指纹索引：首题题干 → 自动匹配已有答案
- [ ] 富文本编辑器适配更多（Quill / TinyMCE）
- [ ] macOS / Linux 启动脚本

---

## 🤝 贡献

欢迎 Issue / PR：

1. Fork 本仓库
2. 新建分支 `feat/xxx`
3. 提交前确保不包含任何**个人数据**（见下）
4. 发 PR 描述改动点

### 请不要提交这些内容

- 任何账号 Cookie、Token、Session
- 真实姓名、学号、学校、课程 ID、班级 ID
- 具体试卷的答案文件、题库、截图
- 任何能定位到个人的 URL 参数（`enc=`、`cpi=`、`uid=` 等）

---

## 📄 License

[MIT](LICENSE)

## 声明

本项目仅用于学习 Chrome DevTools Protocol、浏览器自动化与前端 DOM 交互技术。使用者应自行确保其使用场景符合所在学校/机构的规定。
