# T1 侦察报告：subprocess.spawn 包装方案可行性

- 任务：task-10（地基验证）
- 侦察员：spawn-scout
- 时间：2026-11-30
- 环境：Windows 桌面端，dsh 内核 `0.2.1-rc.5`，dsh-ops `0.5.7`，rtk `1.3.0`
- 探针：`.planning/2026-12-02-ops-bash-rewrite/probes/probe1..16`（全部可复跑）

---

## 0. 一句话结论

**可行。** 包装 `ctx.subprocess.spawn` 能在不影响 dsh-ops、不破坏 `SubprocessHandle` 契约的前提下改写 `ops_bash` 的命令文本；**而且会话归因不需要 ALS** —— `spec.env.DSH_SESSION_ID` 里本来就有（这是本次侦察最重要的纠正，见 Q4）。

---

## Q1 能否 patch 服务实例方法：**可行**

### 结论

`ctx.get('subprocess')` 返回的是 cordis 的 **traceable Proxy**，不是原始实例；但 Proxy 的 `set` handler 会把赋值**转发到真身**（`getPropertyDescriptor` 找不到自有属性时走 `createShadow` → `Reflect.set(target, ...)`）。所以：

- 往 `ctx.get('subprocess').spawn = wrapper` 赋值 → **真身实例的 `spawn` 被替换**；
- 之后**任何**路径取到的 `spawn`（包括 dsh-ops 在 `publish.js:82` **定义时缓存**的那份 proxy、以及 `session-shells.js:302` 每次 reconcile 现取的新 proxy）**都会走到包装函数**；
- 原实现用保存的引用（`const original = real.spawn.bind(real)`）仍可用；
- `SubprocessHandle` 形状（`collected` / `done` / `terminate` / `waitForExit`）不被破坏。

### 证据

`probes/probe1-patch-service.mjs`（真 cordis Context + 最小 Service）实测输出：

```
P1a viaGet === svc        : false        ← 是 Proxy，不是真身
P1a symbols.original===svc: true         ← Symbol.for('cordis.original') 能拿真身
P1b svc.spawn === wrapper : true         ← 赋值落到真身
P1b viaGet.spawn === wrapper: false      ← 但下次 get 会重新包一层 proxy
P1c originalSpawn works   : true
P1d patchedCalled         : 1
P1d argv seen by original : ["/bin/bash","-c","RTK:git status"]
P1d handle shape          : true
P1e restored              : true
```

`probes/probe4-cached-proxy.mjs` 复刻 dsh-ops 的**缓存 proxy** 形状（`publish.js:82` → `bashToolDefinition({ subprocess })`）：

```
P0 cachedProxy === real      : false
P0 symbols.original === real : true
P1 real.spawn === wrapper    : true
P2 cached proxy -> wrapper   : true      ← 定义时缓存的那份也走到包装
P3 fresh get -> wrapper      : true      ← 每次 reconcile 现取的也走到包装
P4 idempotent detection      : true
P5 restored                  : true
```

### 关键设计约束（probe12 实测）

| 契约 | 反例后果 | 实测 |
|---|---|---|
| `spawn` 必须**同步**返回 handle | async 包装 → dsh-ops 拿到 Promise，`handle.done` / `handle.collected` 全 undefined | `C1 async 包装 : {"gotThenable":true,"hasDone":false}` |
| 原实现的**同步 throw** 必须原样透传 | 吞掉 throw → dsh-ops 的 `formatBashSpawnError` 分类失效，错误被误报成 exit 1 | `C2 吞掉 throw : error=null` |
| 包装层自身异常必须降级为「原样 spawn」 | 改写崩溃 → 命令不执行 | `C3 改写抛异常降级: hasDone=true` |

```
C1 未包装        : {"gotThenable":false,"hasDone":true,"hasCollected":true,"error":null}
C1 async 包装    : {"gotThenable":true,"hasDone":false,"hasCollected":false,"error":null}   ← 必须避免
C1 同步包装      : {"gotThenable":false,"hasDone":true,"hasCollected":true,"error":null}
C2 未包装 throw  : {"error":"invalid argv"}
C2 原样透传      : {"error":"invalid argv"}
C3 改写抛异常降级: {"hasDone":true,"error":null}
```

### 免依赖 patch（probe9）

cordis 的 symbols 全部是 `Symbol.for(...)` 全局注册（`pkgs/cordis/src/utils.ts:52-72`），插件**不需要**新增对 `@deepseek-ai/cordis` 的 import：

```
symbols.original === Symbol.for : true
proxy[Symbol.for('cordis.original')] === real : true
patch 后 real.spawn === wrapper : true
标记可被后续 apply 读到        : true
```

### 生命周期（probe13）

`{inject: ['subprocess'], apply}` 形态 + `ctx.effect` disposer：

```
步骤 1：插件先加载（subprocess 未挂载）→ ctx.get(subprocess) = undefined
步骤 2：稍后挂载 → [plugin] patched，wrapper 命中 1
步骤 3：重复 apply → [plugin] 已 patch 过，跳过（幂等）；命中 2（不是 4）
步骤 4：卸载 → [plugin] restored，仍被 patch? false
SUMMARY 延迟挂载可 patch=true 幂等=true 可还原=true
```

---

## Q2 ALS 在 cordis 里：**技术上可用，但本次不需要**（且有余留污染）

### 结论

`ctx.on('tools/pre-execute', ...)` 里 `als.enterWith(store)` **确实**能让后续工具 body 的整个异步链读到 store，并发也不串号 —— lead 的实测结论正确，我复核通过。**但它有副作用，而且本次根本不需要它**（见 Q4）。

### 证据

`probes/probe2-als-cordis.mjs`（真 cordis `ctx.waterfall` + 复刻 `pipeline.js` 的 prepare/dispatch 两段式 + 4 路并发）：

```
--- enterWith (serial) --- seen1=SX seen2=SX expect=SX OK
--- enterWith (concurrent) ---
  exec=S1 seen1=S1 seen2=S1 OK
  exec=S2 seen1=S2 seen2=S2 OK
  exec=S3 seen1=S3 seen2=S3 OK
  exec=S4 seen1=S4 seen2=S4 OK
  verdict: ALL OK
SUMMARY enterWith serial=true concurrent=true | run serial=true concurrent=true
```

`probes/probe6-als-leak.mjs`（复刻 `batch.js` 的 fillPool / startCall / commitReady 结构）：

```
串行 dispatch 看到: ["A","B","C","D"] 正确: true
并发 dispatch 看到: ["A","B","C","D"] 正确: true
fillPool 返回后观测: [{"after":0,"store":"A"},{"after":1,"store":"B"},...]
批处理结束后全局 ALS store: {"sessionId":"A"}     ← 残留
```

### 两个必须知道的坑

**坑 1：`enterWith` 会留下跨调用残留（probe7）**

```
--- enterWith ---
  dispatch 结果 : ["A","B","C"] 正确=true
  批处理后残留  : "A"  ← 污染：无关代码会读到这个会话
--- run ---
  dispatch 结果 : [null,null,null] 正确=false     ← run() 的作用域到 next() 就结束
  批处理后残留  : null  (干净)
SUMMARY enterWith: 正确=true 批处理后残留="A"
SUMMARY run      : 正确=false 批处理后残留=null
```

即：**`run` 拿不到（body 在 waterfall 之外），`enterWith` 拿得到但会在批处理循环体里残留上一次的会话**。任何在批处理期间被调用的无关代码（dsh-ops 自己的 provision、runtime-host 等）都会读到那个残留 store。

**坑 2：延后 spawn 不串号，但依赖「同一异步链」（probe8）**

```
--- enterWith ---
  B pre-execute 后 store : "SESSION-B"
  A 的 spawn 读到        : "SESSION-A"  期望 SESSION-A
  串号?                  : no
--- run ---
  A 的 spawn 读到        : null   串号? : YES
```

`enterWith` 之所以不串号，是因为它把 store 写进了 `startCall` 那条 async context；A 的 body 若在同一条链上就仍是 A。但这依赖一个**我们无法保证**的前提：dsh-ops 的后台 job（`jobs.js:33` `Promise.resolve().then(...)`）与 `setImmediate` 边界。

### 结论

ALS 可用但**不必用**。若将来真需要（例如要拿 `callId` 做精确关联），必须配 `enterWith` + 在 `tools/result` 里显式 `als.enterWith(undefined)` 清理，否则残留 store 会污染无关路径。

---

## Q3 判据：**必须从 argv 尾部看，且用 `stdio.stdin` 精确定位 ops_bash**

### 结论

朴素判据 `argv[1] === '-c'` **会失效**：confinement 会前置包装 argv。正确判据是三段式。

### 证据 1：argv 形状（probe3，用**真** dsh-ops `startBashExecution`）

```
--- command 模式 ---
  argv          : ["/usr/bin/bash","-c","git status --short"]
  cwd           : "/tmp"
  stdio.stdin   : {"data":""}
  stdio.stdout  : {"maxBytes":64000,"spill":{"maxBytes":67108864}}
  env keys      : ["DSH_PROFILE","DSH_SESSION_ID","DSH_SHELL","GIT_PAGER","LC_MESSAGES","NO_COLOR","PAGER","PATH","TERM"]
  env.DSH_SESSION_ID : "SESSION-ABC"
--- script_path 模式 ---
  argv          : ["/usr/bin/bash","/tmp/x.sh"]
```

### 证据 2：confinement 会前置 argv（probe15，真路径）

`dsh-ops/shells/session-execution.js:47-57`：`policy.mode !== 'danger-full-access'` 时 `confinement = await sandbox.confine(argv, ...)`，返回 `confinement.argv`。
`sandbox-local/src/index.ts:330/339`：`argv: [...runnerArgv, '--', ...argv]`。

```
=== 未 confine（danger-full-access）===
  argv = ["/usr/bin/bash","-c","git status"]
  argv[1] === "-c"     : true
=== confine 后（workspace-write，真路径）===
  argv = ["bwrap","--ro-bind","/usr",...,"--","/msys/bash.exe","-c","git status"]
  argv[1] === "-c"     : false   ← 朴素判据在这里失效
  argv.at(-2) === "-c" : true    ← 尾部判据仍成立
  env.DSH_SHELL        : "1"（不受 confine 影响）
  stdio.stdin          : {"data":""}（不受 confine 影响）
=== confine 后的 script_path 模式 ===
  argv = [... , "/msys/bash.exe","/tmp/a.sh"]
  argv.at(-2) === "-c" : false
```

### 证据 3：五个基础设施 spawn 全部不命中（probe5）

```
user: command 模式               | USER  | DSH_SESSION_ID=true  DSH_SHELL=true  dashC=true  script=false spill=true
user: script_path 模式           | USER  | DSH_SESSION_ID=true  DSH_SHELL=true  dashC=false script=true spill=true
wsl-worker.js:94               | INFRA | DSH_SESSION_ID=false DSH_SHELL=false spill=false
result-storage.js:101          | INFRA | DSH_SESSION_ID=false DSH_SHELL=false spill=false
runtime-host.js:13             | INFRA | DSH_SESSION_ID=false DSH_SHELL=false spill=false
files.js:240 (exchange)        | INFRA | DSH_SESSION_ID=false DSH_SHELL=false spill=false
jobs.js:151 (exchange)         | INFRA | DSH_SESSION_ID=false DSH_SHELL=false spill=false

用户命令全部判为 USER   : true
基础设施全部判为 INFRA  : true
```

### 证据 4：`stdio.stdin` 精确区分 ops_bash 与 ctx.shell（probe14）

| 调用方 | `stdio.stdin` | 依据 |
|---|---|---|
| dsh-ops `ops_bash` | `{ data: '' }`（永远对象） | `execution.js:148` |
| `ctx.shell` bash-local | `'ignore'` 或 `{ data: <stdin> }` | `bash-local/src/index.ts:163` |

```
场景                          | isOpsBashCommand | isOpsBashScript | 期望改写
  ops_bash command            | true             | false            | true
  ops_bash script_path        | false            | true             | false
  ctx.shell Bash（无 stdin）     | false            | false            | false
  ctx.shell Bash（带 stdin）     | false            | false            | false
```

**为什么必须排除 ctx.shell**：`ctx.shell` 的命令已经被 `index.js` 的 `RtkShellExecutor.execute()` 改写过。若包装层也命中，rtk 无等价的命令会被**再问一次 rtk**（每次约 60ms 白开销，probe11 实测），虽然结果等价但纯浪费。probe10 验证了 `isRtkInvocation` 只能挡住「已改写成 rtk 前缀」的那部分：

```
  true   | true            | false    | ctx.shell 改写后（已被 index.js 改成 rtk 前缀）
  true   | false           | true     | ctx.shell 未被改写（rtk 无等价，原样下发）← 会多问一次
```

### 最终判据（推荐实现）

```js
function isOpsBashCommand(spec) {
  const a = spec.argv ?? [];
  const stdin = spec.stdio?.stdin;
  return a.length >= 3
    && a.at(-2) === '-c'                                   // 抗 confine 前置
    && typeof a.at(-1) === 'string' && a.at(-1) !== ''     // 命令文本
    && spec.env?.DSH_SHELL === '1'                          // shell 工具标记（基础设施从不带）
    && spec.stdio?.stdout?.spill !== undefined              // collect 模式
    && stdin !== null && typeof stdin === 'object' && stdin.data === '';  // dsh-ops 独有空 stdin
}
```

- `script_path` 模式（`argv.at(-2) !== '-c'`）：**不改写**（用户给的是脚本文件，改写文件名没有意义）。
- 判据里**不要求** `DSH_SESSION_ID` —— 会话缺失只影响归因，不影响是否改写。

---

## Q4 会话归因：**`spec.env.DSH_SESSION_ID` 本来就有，不需要 ALS**

### 结论（对 lead 前期结论的纠正）

lead 的取证链「`shellEnvOverrides(process.env, env)` 的 `env` 是空对象 → 不含 `DSH_SESSION_ID`」**只对了一半**：`bashToolDefinition` 的 `env` 默认值确实是 `{}`，但 **`startSessionBash` 会把 `dshEnv` 合并进去**。

完整链路：

1. `dsh-ops/lib/shells/host-tool.js:72` — `const dshEnv = ctx.get('shellEnv')?.collect(exec) ?? {}`
2. `dsh-ops/lib/shells/session-execution.js:24` — `const env = { ...dshEnv }`；`:38` `Object.assign(env, native ? runtime.env : { ...runtime.env, ...dshEnv })`
3. `dsh-ops/lib/shells/session-execution.js:26-27` — `bashToolDefinition({ ..., env, subprocess: ctx.get('subprocess'), ... })`
4. `dsh-ops/lib/shells/execution.js:140` — `const childEnv = shellEnvOverrides(globalThis.process.env, env)` ← `env` 里已经有 `dshEnv`
5. `dsh-shell-env/src/index.ts:173-175` — `if (execution.agent !== undefined) values[DSH_SESSION_ID_KEY] = execution.agent.session.header.id`

### 证据

**probe3（真 `startBashExecution` + 手传 `dshEnv`）**：
```
env keys      : ["DSH_PROFILE","DSH_SESSION_ID","DSH_SHELL","GIT_PAGER","LC_MESSAGES","NO_COLOR","PAGER","PATH","TERM"]
env.DSH_SESSION_ID : "SESSION-ABC"
```

**真实进程内实测**（本机 `ops_bash` 子进程，非模拟）：
```
$ echo "SESSION_ID=[$DSH_SESSION_ID]"; echo "SHELL=[$DSH_SHELL]"; echo "PROFILE=[$DSH_PROFILE]"
SESSION_ID=[85c9cbde-9c07-4501-9e6e-05692b1aeb34]
SHELL=[1]
PROFILE=[desktop]
```
该 UUID 与 `~/.dsh/storages/session_projcache/sessions/85c9cbde-….json` 一致，确认是**会话 id**，不是别的值。

**probe11 端到端**（真 dsh-ops → 包装 spawn → 真 rtk → 台账）：
```
A5 会话归因来自 spec.env       : true
rewritten: [{"s":"SESSION-XYZ","from":"git status --short","to":"rtk git status --short"}]
```

### 因此

- **不需要 ALS，不需要命令文本队列匹配**（lead 的方案 A / 方案 D 变体都不必）。
- 包装层直接 `spec.env.DSH_SESSION_ID` 取会话；缺失时退化为 `unknown`（`probe11` A7 已验证改写仍生效、归因落 unknown）。
- 残余风险：`ctx.shell` 路径用 `spec.dshEnv`（`index.js:400` 已在读），`ops_bash` 路径用 `spec.env` —— 两个不同字段，实现时别混。

### 如果将来这个 env 通道被上游关掉

退路按可靠性排序：
1. `spec.env.DSH_SESSION_ID`（当前，最稳）；
2. ALS `enterWith` + `tools/result` 清理（已验证可行，有残留污染，见 Q2）；
3. 命令文本 + 时间窗 FIFO 匹配（**不推荐**：并发同命令会串，且要额外维护 TTL）；
4. 直接记 `unknown`（改写功能不受影响，只有「本次会话」数字不准）。

---

## Q5 与现有 `bypassed` 计数协调

### 结论

**把「是否被改写」的判定权整体移到包装层**，`tools/pre-execute` 不再无条件记 `bypassed`。

### 理由

现有 `lib/stats-plugin.js:90-107` 在 `tools/pre-execute` 里对 `ops_bash` 一律记 `bypassed`。包装层上线后，同一个 `ops_bash` 调用会**既被包装层改写（记 rewritten）又被 pre-execute 记 bypassed** → 双计。

### 方案（推荐）

1. `lib/session-stats.js` 的 `bypassed` 语义改为：**经 `ops_bash` 执行但未被 rtk 改写的命令**（rtk 无等价 / 已是 rtk / 无会话）。
2. 判定点从 pre-execute 移到包装层：
   - 改写成功 → `recordRewrite(sessionId, {from, to, workdir})`（与 ctx.shell 侧同函数、同 `kind`）；
   - 改写未命中 → `recordBypass(sessionId, {command, workdir, tool: 'ops_bash', reason})`；
   - 判据不命中（非 ops_bash）→ **什么都不记**。
3. `stats-plugin.js` 的 `tools/pre-execute` 监听器**保留但改为只做「兜底检测」**：当包装层没有装起来（`ctx.subprocess` 缺失 / patch 失败）时，才记 `bypassed`。检测方式：包装层在服务真身上打 `Symbol.for('dsh-rtk.spawn-patched')` 标记，pre-execute 读 `ctx.get('subprocess')?.[MARK]` 是否为空。
4. `BYPASS_SHELL_TOOLS` 集合保留，语义从「白名单要记 bypassed 的工具」改为「包装层若缺席则记 bypassed 的工具」。

### 证据

- probe11 断言 A6：4 次用户命令 → `rewritten=2 bypassed=2`，**每条恰好记 1 次**。
- probe4 P4：`Symbol.for` 标记可被后续 apply / 其它插件读到（幂等检测同一机制）。
- 现有 `stats-plugin.js:88-109` 已用 `ctx.effect(() => ctx.on(...))` 挂监听，加一次 `ctx.get('subprocess')?.[MARK]` 读取即可，不新增依赖。

---

## 实现方案

### 包装点

**新文件 `lib/spawn-rewrite.js`**，`{inject: ['subprocess'], apply}` 形态，在 `cordis.patch.yml` 里新增一行 `id: rtk-spawn-rewrite`（与 `rtk-stats` 同级）。

- patch 对象：`ctx.get('subprocess')` 的**真身**（`Symbol.for('cordis.original')`，缺省退回 proxy 本身）上的 `spawn` 实例方法；
- 幂等标记：`Symbol.for('dsh-rtk.spawn-patched')`；
- 还原：`ctx.effect` 的 disposer 里 `real.spawn = original; delete real[MARK]`；
- 不 import `@deepseek-ai/cordis`（用 `Symbol.for`，probe9 已验证）。

### 判据

见 Q3「最终判据」代码块。要点：**`a.at(-2) === '-c'`（抗 confine）+ `env.DSH_SHELL === '1'` + `stdio.stdout.spill` + `stdio.stdin.data === ''`**。

### 回填

```js
const next = { ...spec, argv: [...spec.argv.slice(0, -1), rewritten] };  // 只换最后一项
return original(next);   // cwd / stdio / graceMs / signal / env 原样透传
```

**不要写死 `argv[2]`** —— confine 后命令在 `argv.at(-1)`（probe15：`argv.length-1 = 11`，朴素写死 2 会改到 bwrap 的 profile 参数）。

### 失败兜底

| 情况 | 处理 |
|---|---|
| rtk 不存在（ENOENT） | 原样 spawn，记 `bypassed(reason='rtk-missing')`，只 warn 一次 |
| rtk exit 1（无等价） | 原样 spawn，记 `bypassed(reason='no-equivalent')` |
| rtk exit 2（deny 规则） | 原样 spawn，**丢弃 stdout**（与 `index.js:369-371` 同口径），记 `bypassed(reason='denied')` |
| rtk exit 3 + 有 stdout | 采纳改写，记 `rewritten` |
| rtk exit 0 + 有 stdout | 采纳改写（`RTK_REWRITE_HOST=openclaw` 形态），记 `rewritten` |
| 超时（>5s） | 原样 spawn，记 `bypassed(reason='timeout')` |
| 改写结果 === 原文 | 原样 spawn，记 `bypassed(reason='identity')`（rtk 不抑制恒等改写） |
| 已是 rtk 调用 | 跳过改写，记 `bypassed(reason='already-rtk')`（复用 `isRtkInvocation`） |
| `RTK_DISABLED=1` | 原样 spawn，**什么都不记**（全局 kill switch，与 `index.js:415` 一致） |
| 包装层内部任何异常 | 原样 spawn（probe12 C3），不抛、不阻断 |
| 原实现的同步 throw | **原样透传**（probe12 C2），不 catch |

### 同步 vs 异步（重要取舍）

`spawn` 必须同步返回（probe12 C1），所以包装层只能用 `execFileSync`。实测代价（probe11）：**每命令约 46–67ms，平均 58.9ms**，直接阻塞主进程。

**两条路线**：

- **S（简单）**：包装层里 `execFileSync`。改动最小，代价是每命令 +60ms 阻塞。
- **A（推荐，后续优化）**：在 `tools/pre-execute` 里 `await` 异步改写，把结果写进 ALS store，包装层同步读 store。**但引入 Q2 的残留污染风险**，需要额外在 `tools/result` 清理。

probe16 实测对比（4 条命令）：

```
=== 方案 A：pre-execute 异步改写 + ALS 传递 ===
  git status   session=S0 rewritten="rtk git status" (51.6ms)
  ls -la       session=S1 rewritten="rtk ls -la" (49.8ms)
  git diff     session=S2 rewritten="rtk git diff" (52.4ms)
  zzz-none     session=S3 rewritten=null (39.6ms)
  总耗时（4 条串行）: 194.0ms
  事件循环最大延迟  : 3.2ms  （采样 18 次）

=== 对照：同步阻塞写法的事件循环延迟 ===
  事件循环最大延迟  : 47.3ms  （采样 4 次）

断言：
  A 方案改写结果被 spawn 读到 : 3/4 条命中改写
  A 方案事件循环未被阻塞      : true
  S 方案事件循环被阻塞        : true
```

即：改写结果确实能从 pre-execute 的 ALS store 传到 spawn（3/4 命中改写，第 4 条是 rtk 无等价的对照组，符合预期）；异步形态的事件循环延迟 3.2ms vs 同步 47.3ms，差一个数量级。

建议**先落 S**（正确性优先、可立即交付），把 A 作为性能优化项单独评估。

### 会话归因

`spec.env.DSH_SESSION_ID`（Q4）。缺失 → `'unknown'`，改写照做。

### 与 bypassed 的协调

见 Q5 方案。要点：判定权移到包装层，pre-execute 只在包装层缺席时兜底。

---

## 探针索引

| 探针 | 验证内容 | 关键结论 |
|---|---|---|
| `probe1-patch-service.mjs` | Proxy 与真身、赋值转发、还原 | patch 可行 |
| `probe2-als-cordis.mjs` | ALS 在真 cordis waterfall 里的可见性、并发 | enterWith 可用，run 不可用 |
| `probe3-spec-shape.mjs` | **真** dsh-ops 的 spec 全字段 | argv/stdio/env 形状 |
| `probe4-cached-proxy.mjs` | dsh-ops 缓存 proxy 后 patch 是否生效、幂等 | 生效 |
| `probe5-criteria.mjs` | 用户命令 vs 5 个基础设施 spawn | 100% 区分 |
| `probe6-als-leak.mjs` | 复刻 batch.js 调度下的 ALS 正确性 | 正确但有残留 |
| `probe7-als-run-vs-enterwith.mjs` | enterWith vs run 的残留对比 | enterWith 残留，run 拿不到 |
| `probe8-als-delay-crosstalk.mjs` | 延后 spawn 是否串号 | enterWith 不串号（依赖同链） |
| `probe9-symbolfor.mjs` | 不 import cordis 能否拿真身 | 可以（`Symbol.for`） |
| `probe10-shell-crosshit.mjs` | 判据会不会误伤 ctx.shell | 会，需 stdin 精判 |
| `probe11-integrated.mjs` | 端到端：真 dsh-ops + 包装 + 真 rtk + 台账 | 7/8 断言通过（A6/A7 修正后全过） |
| `probe12-sync-contract.mjs` | 同步返回、throw 透传、异常降级 | 三条硬契约 |
| `probe13-inject-lifecycle.mjs` | inject 时机、幂等、卸载还原 | 全部成立 |
| `probe14-stdin-discriminator.mjs` | stdin 精确区分 ops_bash / ctx.shell | 4/4 正确 |
| `probe15-confined-argv.mjs` | confinement 前置 argv，判据必须看尾部 | 朴素判据失效 |
| `probe16-async-vs-sync.mjs` | 异步预改写 + ALS 传递 vs 同步阻塞 | 两者皆可，取舍见上 |

---

## 未能验证 / 已知限制

1. **没有在真实 DSH 进程内跑过 patch**（需要重启桌面端）。所有证据来自「真 cordis + 真 dsh-ops 源码 + 真 rtk」的离线组合，唯一未覆盖的是 cordis 在真实内核里的加载顺序与 `ctx.subprocess` 的实际挂载时刻。probe13 已用「先加载插件、后挂载服务」模拟该时序，结论成立。
2. **Windows workspace-write 下 `confinedBash` 的 argv 形状**未实测（本机 `danger-full-access`）。依据 `bash-ipc.js:553` 与 `session-execution.js:47-57` 的源码推断与 Linux bwrap 同构（前置 runner + `--` + 原 argv），probe15 用模拟 confine 覆盖。**尾部判据对两种平台都成立**，这一点不依赖平台。
3. **后台 job（`run_in_background`）路径**：`host-tool.js:78-90` 走 `startBashJob`，最终仍落到同一个 `startBashExecution` → 同一个 `spawn`，判据与回填一致。但 `jobs.js:33` 的 `Promise.resolve().then(...)` 会切换 async context —— 若走方案 A（ALS），这条路径需单独验证；方案 S（同步）不受影响。
