# T2 实现报告：按会话统计 rtk 改写（含子代理）

> 实现者：session-impl　时间：2026-11-30　工作区：D:/Code/DSH-Rtk-rewrite
> 依据：`.planning/2026-12-01-rtk-session-stats/recon.md`（T1 侦察）+ lead 提供的内核事件签名
> 标注约定：**【自验】** = 我亲自跑命令/读原文/写探针实测；**【源码】** = 读第三方/内核原文；**【推断】** = 由前两者推得、未端到端实测

---

## 结论速览

| 问题 | 答案 |
|---|---|
| 改了哪些文件 | `index.js`、`lib/stats-plugin.js`、`lib/http.js`、`client/client.js`，新增 `lib/session-stats.js` |
| B 段选了哪个方案 | **B2 变体**：用内核 `tools/pre-execute` 瀑布观察绕过 ctx.shell 的 shell 调用，记成**独立的 `bypassed` 计数**（不是算进改写数） |
| 测试项数 | `RTK_TEST_FAST=1 node test.js` → 379/379 通过；`node test.js` → **616/616 通过**，0 失败，0 契约不一致 |
| 当前 profile 下真实读数 | **`改写 0 · 未改写 N`**（N = 本次对话实际执行的 ops_bash 次数），读数条显示「本次 N 次（改写 0 · 未改写 N）」 |
| C 段结论 | 一行可放开，但**不是** `dsh-ops-shell` 行加 `hidePwsh: false` —— 见 §C，写对了才生效 |

---

## A 段：ctx.shell 侧统计（完整实现）

### A1. 记录点

**`index.js` 的 `RtkShellExecutor.execute()`**，改写命中分支内、`super.execute` 之前（现文件 :435）：

```js
if (rewritten && rewritten !== spec.command) {
  log(JSON.stringify(spec.command), '->', JSON.stringify(rewritten));
  // Accounting only. Never awaited, never throws, never changes what runs.
  recordSessionRewrite(spec, rewritten);
  return super.execute({ ...spec, command: rewritten });
}
```

`recordSessionRewrite()`（index.js 新增的模块级函数）自己包在 try/catch 里，失败只 `warn` 一行，**不影响返回值、不改 spec、不 await**。改写路径的字节级行为不变（`{...spec, command}` 的 spread 原样保留，`dshEnv` 仍透传）。

选点理由（与 T1 建议一致）：`rtkRewrite()` 里拿不到 `spec.dshEnv`；`stats-plugin` 是读侧。这里四项事实（原文、改写后、workdir、会话）当场齐全。

### A2. 会话键

**`spec.dshEnv['DSH_SESSION_ID']`**（`index.js` 新增常量 `SESSION_ID_KEY = 'DSH_SESSION_ID'`）。
取不到时传空串，落进 `lib/session-stats.js` 的 `unknown` 桶 —— **不用 `process.env.DSH_SESSION_ID` 兜底**，那是进程级环境，多会话会串号（T1 §3.1 已论证）。

### A3. 存储

新增 `lib/session-stats.js`：

- `Map<sessionId, { entries, rewritten, bypassed }>`，进程内、不落盘、重启清零（「本次对话」语义）；
- 每会话明细上限 **500 条**（超出 `splice` 淘汰最旧），最多跟踪 **64 个会话**（超出淘汰最早创建的）；
- 每条记录：`{ at, kind, from, to, workdir, tool }`，读侧再补 `sessionId` / `subagent`；
- 导出 `recordRewrite` / `recordBypass` / `resolveRootSessionId` / `sessionSnapshot`（+ 两个仅供诊断的 `resetSessionStats` / `sessionBucketCount`，**没有路由暴露它们**）。

### A4. saved 口径 —— 不许混算

**会话口径只给次数，不给 token 数。** 理由：`saved_tokens` 是 rtk 执行完自己写进 `history.db` 的，改写本身不产生任何节省量。会话条目里没有 `saved` 字段（这是刻意的，不是遗漏）。

节省量仍由 `lib/stats.js` 从 history.db 读（项目/全局口径），在 UI 上**用分隔符与文字标签隔开**：

- 左边：`本次 12 次 (改写 3 · 未改写 9)` —— 纯次数；
- 右边：`7 次命令 · 省下 1.2K tokens (55.5%)` —— history.db；
- hover 里明写一句「本次会话只计次数：节省量来自 rtk history.db，属项目/全局口径」。

### A5. 父子上溯（子代理并入本次对话）

`resolveRootSessionId(ctx, id)`：

```js
while (depth < 10) {
  header = ctx.get('sessions')?.get(current)?.header;
  if (!header) return { id: current, resolved: false };
  const parent = header.parentSession ?? '';
  if (header.origin !== 'subagent' || parent === '' || header.delegationDepth === 0)
    return { id: current, resolved: true };
  current = parent;
}
```

- **不做前缀假设**：子会话是裸 uuid、父会话常带 `session-` 前缀，全程只做字符串相等比较；
- 深度上限 10 防环，另加 `parent === current` 自环保护；
- **解析不了不猜父会话**：`resolved: false` 的桶只累加进 `unattributed` 计数，不进 `commands`，UI 显示「N 条未归因」并说明原因。

### A6. HTTP

`GET /rtk-stats/api/summary` 返回值新增 `session`，旧字段 `ok` / `total` / `project` / `db` **原样保留**：

```json
{
  "ok": true,
  "total":   { "commands": 20, "saved": 1234, "input": 0, "output": 0, "pct": 55.5, "lastAt": "..." },
  "project": { "...": "同结构，无记录时为 null" },
  "db": "C:/Users/Sjc/AppData/Local/rtk/history.db",
  "session": {
    "id": "session-xxxx",
    "commands": 5,
    "rewritten": 2,
    "bypassed": 3,
    "unattributed": 0,
    "subagents": 1,
    "entries": [
      { "at": 1796049304053, "kind": "rewritten", "from": "git status", "to": "rtk git status",
        "workdir": "D:/Code/DSH-Rtk-rewrite", "tool": "ctx.shell",
        "sessionId": "session-xxxx", "subagent": false }
    ]
  }
}
```

**实测**（组合探针，见 §验证）：`commands 5 = rewritten 2 + bypassed 3`，`subagents 1`，`entries` 5 条，两种 kind 与子代理标记都对。

### A7. UI

`client/client.js` 的 `RtkStats` 组件：

- 席位名 `conversation.composer.dock`、`id: 'rtk-stats'`、`order: 5` **一个字没改**（test.js K 组 12 项照旧全绿）；
- 新增「本次 N 次（改写 X · 未改写 Y）」段，与 history.db 数字用 `·` 隔开；
- `title`（hover）列出本次会话最近 10 条明细（`✓ 命令 → 改写后 [ctx.shell]` / `✗ 子代理 命令 [ops_bash]`）+ 口径说明 + history.db 那一行；
- 显示条件放宽但仍有底线：**history.db 有数 或 本次会话有数 或 有未归因** 才渲染；两边全空仍返回 `null`（不占位把宿主自己的会话统计往下顶）；
- 兼容旧后端：响应里没有 `session` 字段时，行为与改造前完全一致（探针 F 场景实测）。

---

## B 段：ops_bash 这条绕过路径

### B1. 为什么只统计 ctx.shell 会恒为 0（复核 T1）

**【源码】**
- `dsh-ops/lib/shells/execution.js:142`：`subprocess.spawn({...})` —— 直连子进程，全包 grep `ctx.shell` 为空；
- `dsh-ops/lib/presets/config.js:64`：`hidePwsh: sw('hidePwsh', true)` 默认 true；
- `dsh-ops/lib/consumer/replacements.js:11-13`：win32 且 hidePwsh 时，`pwsh` / `pwsh_persistent` → `ops_bash`；
- 本机 profile `cordis.patch.yml:78-85` 的 `dsh-ops-shell` 行没覆盖 `hidePwsh` → 取默认 true。

**【自验】** 本会话 SDK 里 shell 类工具只有 `ops_bash` 一个。→ 当前 profile 下，rtk 改写一次都不会发生。

### B2. 选定方案：B2（内核 `tools/pre-execute` 观察）+ 独立计数

**没有改任何第三方文件**（dsh-ops / dsh-tool-* 一行没动），也没有伪造数据。

#### 事件签名（lead 提供 + 我核对第三方用法佐证）

- `tools/pre-execute` waterfall：`(exec, next) => Promise<PreToolDecision>`，`exec` 带 `name` / `arguments` / `agent`；
- 【源码】`dsh-ops/lib/components/download-guard/index.js:23-31` 实际用法：`ctx.on('tools/pre-execute', async (exec, next) => { const toolName = exec?.name; const args = exec?.arguments; ... })` —— 与签名一致；
- 【源码】`@openviking/dsh-memory-plugin/index.mjs:114-119`：`ctx.on("tools/pre-execute", guardVikingUri)` + `exec.agent?.session` —— 证明 `exec.agent.session` 可用。

#### 实现（`lib/stats-plugin.js`）

```js
export const BYPASS_SHELL_TOOLS = new Set(['ops_bash']);

ctx.effect(() => ctx.on('tools/pre-execute', (exec, next) => {
  try {
    const toolName = typeof exec?.name === 'string' ? exec.name : '';
    if (BYPASS_SHELL_TOOLS.has(toolName)) {
      recordBypass(executionSessionId(exec), { command: ..., workdir: ..., tool: toolName });
    }
  } catch (e) { warn('session bypass accounting skipped (' + e?.message + ')'); }
  return next();   // 永远 next()，不改任何决策
}), 'rtk-session-bypass-accounting');
```

- **会话 id**：`exec.agent.session.header.id`（取不到→空串→`unknown` 桶，不猜）；
- **命令文本**：`args.command` 优先，其次 `args.script_path` → 记作 `[script] <path>`（`ops_bash` 的两种执行形态都覆盖）；
- **外层 try/catch**：宿主没有 `ctx.on` 时只丢记账能力，不影响下面统计路由的挂载；
- **白名单反向判**（`Set(['ops_bash'])`，非白名单不计）：漏统计只会少算，**绝不会把走 ctx.shell 的官方 pwsh 重复计一遍**。文件里写了维护约定：将来 `ops_bash` 若改成走 ctx.shell，必须从这个集合删掉，否则双重计数。

#### 为什么是「分开计数」而不是「算进改写」

用户要的是「改写了多少条」。`ops_bash` 的命令**一条都没被改写**，算进 `rewritten` 就是造假。分开显示反而直接暴露 hidePwsh 这个真问题：

> `本次 12 次 (改写 0 · 未改写 12)`

比一个干瘪的 `0` 有用得多，也让「为什么是 0」在 UI 上自解释。

### B3. 一个必须说清的边界

【源码 + 推断】本会话是 PTC 模式（`agentPreset: ops-ptc`）。**模型直调的工具只有 `run_code`**；`ops_bash` 是 run_code 程序里通过 `await tools.ops_bash(...)` 的**嵌套/PTC 子调用**。管线文档（`dsh-ops/docs/工具执行管线分析.md:554`）明确「PTC 子调用通过 parent token 关联到外层 run_code 执行」，且 `ptc.js:327` 用 `exec.parent !== undefined` 区分根调用与子调用 —— 说明子调用**同样是 `ToolExecution` 对象、同样走管线**。

但**我没有端到端实测「run_code 内部调 ops_bash 时 pre-execute 是否会触发」**（需要真实宿主会话里跑一次 run_code，超出本任务可控范围）。这是 B 段唯一未闭环的点，已列进 §待验证项。

**如果 pre-execute 对 PTC 子调用不触发**，后果是 `bypassed` 也恒为 0 —— 读数条会退回「不显示本次会话段」（因为两边都空），**不会显示错误数字**。这比伪造统计安全。

### B4. 为什么没走 B1（让 ops_bash 也走 ctx.shell）

`ops_bash` 的执行器选择是 dsh-ops 内部实现（`lib/shells/execution.js` 直连 `ctx.subprocess`），**没有「改走 ctx.shell」的配置开关**。要走 B1 只能改第三方源码 —— 明确禁止。放弃。

---

## C 段：hidePwsh 一行配置改法

### C1. 结论：能放开，但位置不是任务描述里写的那行

任务描述猜的是「`dsh-ops-shell` 行加 `presets.ops-ptc.hidePwsh: false`」。**这个写法有两处不对**：

1. **`dsh-ops-shell` 是已退休的 legacy 组件行**。【源码】`dsh-ops/lib/settings/legacy.js` 的 `mergedBundle()` 检测 `cordis.patch.yml` 里有没有 `- id: dsh-ops\n  name: dsh-ops`（合并单行布局）；本机 dsh-ops 0.5.7 就是单行布局（`cordis.patch.yml:9-11`）。legacy 组件行命中 `retiredLegacyRow()` 后**直接 return，什么都不做**。改它等于改一个死行。
2. **`presets` 段是「显式自定义 consumer」映射，不是内置 preset 的覆盖表**。【源码】`lib/consumer/options.js:26-29` 的 `profile` 默认 `'native'`（不是 ptc），`lib/settings/presets.js` 的注释是「Explicit single-row consumers. Unknown presets remain untouched unless listed here.」—— 往里写 `ops-ptc` 会**新建一个同名自定义 consumer**，与内置 `ops-ptc` 行冲突/覆盖，风险远大于收益。

### C2. 正确改法：改单行 `dsh-ops` 的 `ops-ptc` 段

【源码】`dsh-ops/lib/settings/merged.js:108` 的 `'ops-ptc': modeState('ops-ptc', input['ops-ptc'])` → `lib/presets/config.js:64` 的 `hidePwsh: sw('hidePwsh', true)`：**`ops-ptc` 段本身接受 `hidePwsh`**（`MODE_CONFIG_KEYS` 里就有它，`config.js:19`）。

**注意**：`merged.js:187` 的 `effectiveMode()` 还有两道闸：

```js
hidePwsh: flag(raw, 'hidePwsh', state.config.hidePwsh) && global.hidePwsh && !pwsh7Link
```

- `global.hidePwsh` 必须为 true（默认就是 true，本机没改）；
- `!pwsh7Link`：装了 `dsh-win-pwsh7` 且联动开启时会被强制置 false（本机未装该插件）。

所以最小改法是在 profile `~/.dsh/profiles/desktop/cordis.patch.yml` 里给 `dsh-ops` 行加一段 config（**整行 config 是整体替换，必须把所有想保留的段一起写全**）：

```yaml
- id: dsh-ops
  name: dsh-ops
  config:
    global:
      bash: true
      hidePwsh: true          # 总闸保持 true（只是允许隐藏）
      hideOfficialTools: true
      dynamicTools: true
    ops-ptc:
      enabled: true
      residentTools: true
      batchingGuidance: true
      spillRetentionDays: 30
      spillTotalBudgetMiB: 256
      spillSweepEnabled: true
      hidePwsh: false         # ← 只改这一行
```

（其余段照抄 `node_modules/dsh-ops/cordis.patch.yml:9-53` 的打包默认值；漏写等于清空。）

### C3. 更省事的等价做法（推荐给用户）

【源码】`dsh-ops/lib/client/row-schema.js:14` 的插件设置页有 `ops-ptc.hidePwsh` 开关（label `swHidePwsh`，gatedBy `hidePwsh` 总闸）。**在 DSH 设置 → 插件 → dsh-ops → OPS (PTC) 分组里把「隐藏原版 PowerShell」关掉即可**，不需要手改 YAML，也不用担心整体替换丢段。

### C4. 放开后的数字会怎么变

| 配置 | 模型能拿到 | 命令走向 | 读数 |
|---|---|---|---|
| 现在 | 只有 `ops_bash` | ops_bash → subprocess（不改写） | `本次 N 次 (改写 0 · 未改写 N)` |
| `ops-ptc.hidePwsh: false` | `ops_bash` + 官方 `pwsh` | 用 pwsh → ctx.shell → **被改写** | 用 pwsh 的那些记进 `rewritten`；仍用 ops_bash 的继续记 `bypassed`，两类并列显示 |

**重要**：放开后**不是自动全变成改写**——模型仍可能优先选 `ops_bash`（它在 PTC SDK 里更顺手）。要让改写数真正涨起来，还得让模型改用 pwsh，或者按 B4 让 ops_bash 本身走 ctx.shell。

---

## 当前配置下的真实预期读数（回答任务要求的那个问题）

**本 profile（`ops-ptc` + `hidePwsh: true` + 唯一 shell 工具是 `ops_bash`）：**

- **`rewritten` 恒为 0** —— 没有任何命令经过 ctx.shell，`RtkShellExecutor.execute()` 一次都不会被调用；
- **`bypassed` = 本次对话里实际执行的 `ops_bash` 次数**（含所有子代理，按 `parentSession` 上溯并入）；
- UI 显示 `本次 N 次 (改写 0 · 未改写 N)`，hover 里逐条列出 `✗ 命令 [ops_bash]`；
- history.db 那一半（`N 次命令 · 省下 X tokens`）**照旧有数**，因为那是跨会话全量，与本次会话无关。

**换句话说：功能上线后，用户会看到「改写 0、未改写 N」这个诚实的组合。这正是 hidePwsh 这个真问题第一次在 UI 上显形。**

---

## 改了哪些文件、哪些位置

| 文件 | 位置 | 改动 |
|---|---|---|
| `index.js` | 头部设计注释 :12-19 | 新增 session accounting 段落，说明记账点、口径、与 history.db 的区别 |
| `index.js` | :62 import | `import { recordRewrite } from './lib/session-stats.js'` |
| `index.js` | :161-166 | 新增常量 `SESSION_ID_KEY = 'DSH_SESSION_ID'` + 出处注释 |
| `index.js` | :394-410 | 新增 `recordSessionRewrite(spec, rewritten)`（try/catch 包裹） |
| `index.js` | :435 | `execute()` 改写命中分支内调用 `recordSessionRewrite` |
| `lib/session-stats.js` | **新文件，约 220 行** | 内存台账：`recordRewrite` / `recordBypass` / `resolveRootSessionId` / `sessionSnapshot` |
| `lib/stats-plugin.js` | 头部注释 | 新增「第二件事：绕过 ctx.shell 的记账」说明 |
| `lib/stats-plugin.js` | :27 / :39-46 | `import { recordBypass }` + `BYPASS_SHELL_TOOLS`（含双重计数维护约定） |
| `lib/stats-plugin.js` | :58-81 | `executionSessionId()` / `executionCommand()` 两个取值助手 |
| `lib/stats-plugin.js` | :83-112 | `apply()` 里挂 `tools/pre-execute` 监听（外层 try + 内层 try，永远 `next()`） |
| `lib/http.js` | 头部注释 | 新增 `sessionId` 双用途与三份数字口径说明 |
| `lib/http.js` | :28 import | `import { sessionSnapshot } from './session-stats.js'` |
| `lib/http.js` | :95 | `summary` 返回 `{ ...summary, session: sessionSnapshot(ctx, sessionId) }` |
| `client/client.js` | 头部注释 | 三组数字口径 + 为什么分开显示 |
| `client/client.js` | :42-49 / :59-66 | zh/en 词典新增 `session`/`rewritten`/`bypassed`/`unattributed`/`subagents`/`sessionNoToken` |
| `client/client.js` | :111-121 | 显示条件注释更新 |
| `client/client.js` | :152-262 | 渲染逻辑重写 + 新增 `hoverTitle()`（:238） |

**未碰**：`test.js`、`package.json`、`cordis.patch.yml`、两份 README、任何第三方插件文件。未执行 git commit/push/npm publish。

---

## 验证

### 测试（独占跑，两次）

```
RTK_TEST_FAST=1 node test.js   →  总计 379 项：通过 379 / 失败 0 / 与契约不一致 0   RESULT: ALL PASS
node test.js                    →  总计 616 项：通过 616 / 失败 0 / 与契约不一致 0   RESULT: ALL PASS
```

基线 379/616 **一条没变红，也没改 test.js**。J 组（统计模块 22 项）与 K 组（客户端 12 项）全部照旧通过，说明旧契约未被破坏。

### 手工探针 1：`index.js` 改写记账 + 父子上溯（【自验】）

假 pwsh-sandbox + 假 rtk（`RTK_BIN` 指向 node + 同目录放 `rewrite` 脚本，exit 3），`DSH_INSTALL_PACKAGE_JSON` 注入假包：

```
输入：git status  @ dshEnv{DSH_SESSION_ID:'root-session-1'}
      git log -3  @ dshEnv{DSH_SESSION_ID:'child-uuid-2'}     ← 子代理
      ls -la      @ 无 dshEnv
      rtk git status @ root-session-1                          ← 递归防护早退

输出：snapRoot = { commands: 2, rewritten: 2, bypassed: 0, unattributed: 1, subagents: 1,
                  entries: [ rewritten/root-session-1/subagent:false,
                             rewritten/child-uuid-2/subagent:true ] }
      rootResolved(child-uuid-2) = { id: 'root-session-1', resolved: true }
      rootResolved('ghost')      = { id: 'ghost', resolved: false }
```

→ 改写记账正确、子代理正确并入根会话、无 dshEnv 落 `unattributed`、递归防护不记（这条本来就该不记）。

### 手工探针 2：`tools/pre-execute` 旁路记账 + HTTP（【自验】）

```
pre-execute registered: true    BYPASS_SHELL_TOOLS: [ 'ops_bash' ]

ops_bash(子代理, command)      → bypassed ✓
ops_bash(主会话, script_path)  → bypassed ✓（记作 "[script] C:/tmp/a.sh"）
pwsh(主会话)                   → 不计 ✓（走 ctx.shell，由 index.js 记 rewritten）
ops_bash(无 agent)             → unknown 桶 ✓
exec = undefined               → 不抛，next() 照调 ✓
next() 被调用 5 次 / 5 次执行  → 监听器从不拦截 ✓
```

### 手工探针 3：组合端到端（【自验】）

2 条 ctx.shell 改写（1 主 + 1 子）+ 3 条 ops_bash（2 子 + 1 主）+ 1 条官方 pwsh：

```json
{ "httpStatus": 200,
  "topKeys": ["ok","total","project","db","session"],
  "session": { "commands": 5, "rewritten": 2, "bypassed": 3,
               "unattributed": 0, "subagents": 1, "entryCount": 5 } }
```

→ 5 = 2 + 3；`subagents 1`；`total.commands` 仍是 history.db 的 20（两个口径互不污染）；pwsh 没被重复计。

### 手工探针 4：客户端渲染六场景（react stub 实跑组件函数，【自验】）

| 场景 | 渲染文本 | hover |
|---|---|---|
| A 改写 3 + 未改写 9 + history 可用 | `rtk 本次 12 次 (改写 3 · 未改写 9) · 7 次命令 · 省下 1.2K tokens (55.5%)` | 含子代理数、口径句、逐条 `✓/✗` 明细、history 行 |
| **B 当前 profile 真实预期** | `rtk 本次 12 次 (改写 0 · 未改写 12) · 7 次命令 · …` | 同上（无子代理行） |
| C history.db 不可用但本次有数 | `rtk 本次 2 次 (改写 2 · 未改写 0)` | 只本次段，不显示假 token |
| D 两边都空 | `null`（不占位） | — |
| E 只有未归因 | `rtk 4 条未归因` | 「会话已回收，无法并入本次对话，不计入次数」 |
| F 旧后端无 `session` 字段 | `rtk 7 次命令 · 省下 1.2K tokens (55.5%)` | 与改造前完全一致 |

### 未做成的验证（如实说明）

`curl http://127.0.0.1:57375/rtk-stats/api/summary` 在命令行下拿不到 200：宿主 `ctx.connection.requestRejection()` 要求浏览器鉴权，无凭据一律 401 `UNAUTHORIZED`（带 `Origin: http://localhost:57375` 则 403 `FORBIDDEN`）。这**不是本次改动引起的**，改造前同样如此（`lib/http.js` 的栅栏一行没改，J 组 401/403 六项照旧通过）。因此 HTTP 层改用探针 2/3 直接调用 `handleStatsRequest` 验证，等价覆盖返回结构。真实浏览器里的读数需重启桌面端后目视确认。

---

## 待验证项（交给审查员 / lead）

1. **B 段唯一未闭环点**：PTC 模式下 run_code 内部调 `tools.ops_bash` 时，`tools/pre-execute` 是否触发。若不触发，`bypassed` 也恒为 0（读数条退回不显示本次段，不会显示错误数字）。验证方法：真实会话里跑一次 `run_code` 调 `ops_bash`，看 `/rtk-stats/api/summary` 的 `session.bypassed` 是否 +1。
2. `ctx.get('sessions')` 在 `stats-plugin` 的 `ctx.inject(['webServer'])` 作用域里是否可读（T1 遗留项）。探针里用的是假 sessions 服务；真实宿主下若读不到，所有桶会落 `unattributed`，UI 显示「N 条未归因」——不会算错，但会少算。
3. 重启桌面端后，composer dock 里的读数在真实浏览器中目视确认（尤其 hover 多行 title 的显示效果）。

---

## 一句话总结

A 段（ctx.shell 改写统计）完整实现且 616 项测试全绿；B 段用内核 `tools/pre-execute` 把 `ops_bash` 记成**独立的 `bypassed` 计数**（不改第三方文件、不伪造数据）；**当前 profile 下的真实读数是「改写 0 · 未改写 N」**——这个诚实的组合本身就是 hidePwsh 问题最直接的证据。
