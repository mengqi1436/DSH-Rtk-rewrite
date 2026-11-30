# T1 执行链路侦察（task-6）

> 侦察员：link-scout　时间：2026-11-30　工作区：D:/Code/DSH-Rtk-rewrite
> 标注约定：**【lead 已取证】** = lead 给出、我复核过原文；**【自验】** = 我亲自跑命令/读原文得到的证据。

---

## 结论速览（先看这张表）

| 问题 | 确定答案 |
|---|---|
| Q1 谁走 ctx.shell | 只有内核官方 shell 工具：`tool-pwsh`（win32）/ `tool-bash`（非 win32），以及 `dsh-experimental-forge-session`。**`ops_bash` 绕过** |
| Q2 子代理是否改写 | **走同一条链路（同一个 ctx.shell 单例）→ 会改写**；但本机当前配置下子代理只能用 `ops_bash`，所以实测到的仍是绕过。见 §2 的证据与限制 |
| Q3 会话键 | `spec.dshEnv['DSH_SESSION_ID']` = 发起该次执行的 agent 的 `session.header.id`（子代理拿到的是**子会话 id**）。父会话靠 `session.header.parentSession` 上溯 |
| Q4 dshEnv 可用性 | **可用**：`resolve()` 原样保留，`RtkShellExecutor` 改写后 `{...spec, command}` 仍带着它。探针实测透传成功 |
| ⚠️ 致命前提 | **本机当前配置下，本会话（含子代理）唯一可用的 shell 工具是 `ops_bash`，它绕过 ctx.shell → 一条命令都不会被 rtk 改写**。见 §1.3 |

---

## Q1 哪些工具走 ctx.shell、哪些绕过

### 1.1 走 ctx.shell（会被 RtkShellExecutor 改写）

**证据链（自验，读 app.asar 原文）**

1. `ctx.shell` 是 cordis 服务单例，声明在
   `dsh/node_modules/@deepseek-ai/dsh-shell/src/index.ts`：
   ```ts
   declare module '@deepseek-ai/cordis' { interface Context { shell: ShellExecutor } }
   export abstract class ShellExecutor extends Service {
     constructor(ctx: Context) { super(ctx, 'shell') }
   }
   ```
   注释原文：`one implementation per context; loading a second throws`。

2. 官方工具确实调 `ctx.shell`（全 asar grep `ctx\.shell\.(execute|resolve|start)`，自验）：
   - `dsh-tool-bash/src/index.ts:534/543/552` → `ctx.shell.resolve(...)`，`:555` → `await (await ctx.shell.execute(spec)).result()`
   - `dsh-tool-pwsh/src/index.ts:556/565/574` → `ctx.shell.resolve(...)`，`:577` → `ctx.shell.execute(spec)`
   - 后台/提升路径：`dsh-tool-bash/src/index.ts:300`、`dsh-tool-pwsh/src/index.ts:314` → `ctx.shell.execute({ ...spec, signal })`
   - `dsh-experimental-forge-session/lib/index.js:542` → `dshEnv: scope.shellEnv.collect(exec)`（同样走 ctx.shell）

3. 平台开关（自验，读 `dsh-base/cordis.patch.yml`）：
   ```yaml
   - id: tool-bash
     name: '@deepseek-ai/dsh-tool-bash'
     disabled: !!js process.platform === 'win32'      # :282-284
   - id: tool-pwsh
     name: '@deepseek-ai/dsh-tool-pwsh'
     disabled: !!js process.platform !== 'win32'      # :286-288
   ```
   → **Windows 上启用的是 `tool-pwsh`**（lead 的判断正确，我复核一致）。

4. 本仓库的补丁把基类换成了自己的子类（自验，`cordis.patch.yml:7-24`）：
   禁用 `pwsh-sandbox` / `bash-sandbox`，插入 `rtk-pwsh-shell`（win32）与 `rtk-bash-shell`（非 win32），
   两者都指向 `dsh-pwsh-rtk-rewrite` 的默认导出 `RtkShellExecutor`（`index.js:373`）。
   → ctx.shell 的唯一实现就是我们的类，**谁走 ctx.shell 谁被改写**。

### 1.2 绕过 ctx.shell（不会被改写）

**证据（自验，读 dsh-ops 0.5.7 原文）**

`C:/Users/Sjc/.dsh/profiles/desktop/node_modules/dsh-ops/lib/shells/execution.js`：

```js
// :140
const childEnv = shellEnvOverrides(globalThis.process.env, env);
// :142-155
handle = subprocess.spawn({
    argv: preparedArgv,          // :120  argv = [file, '-c', spec.command]
    cwd: spec.workdir,
    stdio: { stdin: { data: '' }, stdout: {...}, stderr: {...} },
    graceMs: spec.graceMs,
    signal: controller.signal,
    env: prepareArgv ? adaptElectronRunner(preparedArgv, childEnv) : childEnv,
});
```

- 直接调 `ctx.subprocess.spawn`，**完全没碰 `ctx.shell`**（全包 grep `ctx\.shell` 结果为空数组，自验）。
- 也没有 `dshEnv` 概念：只把 `process.env` 与调用方 `env` 合并（`shellEnvOverrides`，`shells/constants.js:100-108`），
  不做 `DSH_*` 命名空间重建。

### 1.3 ⚠️ 本机当前配置：唯一可用 shell 工具就是 ops_bash

**这是本次侦察最重要的发现，直接决定用户诉求能否达成。**

证据 1（自验，读本会话 session header，zstd 解压 `~/.dsh/sessions/--D-Code-DSH-Rtk-rewrite--/ee71968a-.../session.v4.jsonl.zstd`）：
```json
{"type":"session","version":4,"id":"ee71968a-7a92-4514-a663-f5dbf127728e",
 "cwd":"D:\\Code\\DSH-Rtk-rewrite",
 "parentSession":"session-3131bf1d-4d47-4d31-8ea5-a93f2c38eadc",
 "origin":"subagent","delegationDepth":1,"agentPreset":"ops-ptc"}
```
→ 本会话（以及 lead 的主会话）跑的是 **`ops-ptc` preset**。

证据 2（自验，读 dsh-ops 原文）：
- `lib/presets/defaults.js:14`：`'ops-ptc': { nativeFiles:false, replacements:[], shell:true, ptc:true, discovery:'none', section:'ops-ptc' }`
- `lib/presets/config.js:64`：`hidePwsh: sw('hidePwsh', true)` ← **默认 true**
- `lib/presets/builtin.js:51`：`replacementTargets: consumerTargets(config.hideOfficialTools && ..., config.hidePwsh && config.bash && plan.shell)`
- `lib/consumer/replacements.js:11-13`：
  ```js
  if (hidePwsh && platform === 'win32')
      for (const name of SHELL_OFFICIAL_NAMES)   // ['pwsh','pwsh_persistent']  profiles.js:2
          targets.set(name, BASH_TOOL);           // BASH_TOOL = 'ops_bash'      policy.js:21
  ```
- `C:/Users/Sjc/.dsh/profiles/desktop/cordis.patch.yml:78-85` 的 `dsh-ops-shell` 行只写了
  `promptPolicy/publishBashTool/shellPolicy/allowSystemShellFallback`，**没有覆盖 `hidePwsh` → 取默认 true**。

证据 3（自验，运行期观测）：本会话 run_code 的 SDK 里 shell 类工具只有 `ops_bash` 一个
（`Object.keys(tools)` 共 356 项，正则 `/bash|pwsh|Bash|Pwsh|shell/i` 只命中 `["ops_bash"]`）。

**推论**：本会话内（含所有子代理）执行任何命令，走的都是 `ops_bash` → `subprocess.spawn`，
**rtk 改写一次都不会发生**。

**实测佐证（自验）**：以子代理身份跑 `git status --short`（走 ops_bash），
rtk 历史库前后完全一致：
```
before count= { c: 20, m: 20 }
after  count= { c: 20, m: 20 }
```
（`C:/Users/Sjc/AppData/Local/rtk/history.db`，`select count(*),max(id) from commands`）

### 1.4 工具表

| 工具 | 入口 | 是否经 ctx.shell | 是否被 rtk 改写 | 本机当前可用 |
|---|---|---|---|---|
| `pwsh` / `pwsh_persistent`（官方） | `dsh-tool-pwsh/src/index.ts:577` | ✅ | ✅ 会 | ❌ 被 dsh-ops `hidePwsh` 隐藏 |
| `Bash`（官方，非 win32） | `dsh-tool-bash/src/index.ts:555` | ✅ | ✅ 会 | ❌ win32 上 disabled |
| forge session 的 shell | `dsh-experimental-forge-session:542` | ✅ | ✅ 会 | ❌ 未装 |
| `ops_bash`（dsh-ops） | `dsh-ops/lib/shells/execution.js:142` | ❌ 直连 subprocess | ❌ **不会** | ✅ **唯一可用** |
| `run_code` 内 `tools.ops_bash` | 同上 | ❌ | ❌ 不会 | ✅ |
| `ops_bash` 的后台/提升 job | 同一条 `execute()` | ❌ | ❌ 不会 | ✅ |

---

## Q2 子代理的命令走同一条链路吗

### 2.1 源码结论：同一个执行器

- `ctx.shell` 是 **进程级 cordis 服务单例**（`dsh-shell/src/index.ts`：`super(ctx, 'shell')`，
  注释明确 `one implementation per context; loading a second throws`）。
- 子代理不是新进程，而是在同一 cordis 根下用 `agentCtx` 创建的子 scope
  （`dsh-agent/src/index.ts` `CreateAgentOptions`：`setup` 在 `agentCtx` 上注册 scoped tools）。
- 因此子代理若调 `pwsh`/`Bash`，命中的仍是同一个 `RtkShellExecutor` 实例 → **改写一定发生**。

### 2.2 实测：本次无法端到端证明（如实标注）

我以子代理身份（本会话 `ee71968a-…`，`origin:subagent`）跑了两条会被改写的命令形态
（`git status --short`、`git log --oneline -3`），rtk 历史库 **20 → 20，无新增**。
原因不是「子代理链路不同」，而是 **§1.3**：子代理同样只被授予 `ops_bash`，而 ops_bash 绕过 ctx.shell。

→ 这项只能证明「子代理跑 ops_bash 不被改写」（预期内的绕过），
**不能**证明「子代理跑官方 shell 工具时的行为」——因为本机配置下子代理根本拿不到那个工具。

**替代论证（可交给 T4 审查员实证）**：
1. 单例论证（上面 2.1）足以确定「同一执行器」；
2. 若要端到端复现，需先制造前提：把 dsh-ops 的 `hidePwsh` 置 false（或换 non-ops preset），
   使官方 `pwsh` 工具对子代理可见，再让子代理跑 `git status`，观察 history.db 新增行的
   `original_cmd`/`rtk_cmd`。**这是配置改动，超出本任务写范围，留给实现者/审查员。**

---

## Q3 会话归因靠什么

### 3.1 会话键：`spec.dshEnv['DSH_SESSION_ID']`

**证据（自验，读 `dsh-shell-env/src/index.ts` 原文）**

```ts
// :79
const DSH_SESSION_ID_KEY = `${DSH_ENV_PREFIX}SESSION_ID` as const   // = 'DSH_SESSION_ID'
// :166-177  collect(execution)
const values: Record<DshEnvironmentKey, string> = {
  [DSH_HOME_ENV]: this.dshHome,
  [DSH_SHELL_KEY]: '1',
}
if (sea === undefined || !sea.isSea()) values[DSH_NODE_EXECUTABLE_KEY] = process.execPath
if (execution.agent !== undefined) {
  values[DSH_SESSION_ID_KEY] = execution.agent.session.header.id    // :176
}
```
→ **值是 `execution.agent.session.header.id`**，即「发起这一次 shell 执行的 agent 所属会话」。

**填充点（自验）**：
- `dsh-tool-bash/src/index.ts:521-528`：`const dshEnv = ctx.shellEnv.collect(exec)` → `request.dshEnv`
- `dsh-tool-pwsh/src/index.ts`：`dshEnv: ctx.shellEnv.collect(exec)`
- `dsh-pwsh-local/src/index.ts` `resolve()`：`...(request.dshEnv !== undefined ? { dshEnv: request.dshEnv } : {})`
  → **spec 上保留**
- `dsh-pwsh-local/src/index.ts` `spawnSpec()`：`env: { ...ENV_OVERRIDES, ...spec.env, ...spec.dshEnv }`
  → 最终作为子进程环境变量生效

### 3.2 子代理拿到的是父 id 还是子 id

**子会话 id**。因为 `execution.agent` 是「发起这次执行的 agent」，子代理有独立 agent 与独立 session。

**实测（自验，解压本会话 header）**：
```
id              = ee71968a-7a92-4514-a663-f5dbf127728e
parentSession   = session-3131bf1d-4d47-4d31-8ea5-a93f2c38eadc
origin          = subagent
delegationDepth = 1
```
注意格式差异：**子会话 id 是裸 uuid，父会话 id 带 `session-` 前缀**。做字符串比较/存储时不要假设同格式。

另：我通过 ops_bash 观测到子进程环境里 `DSH_SESSION_ID=ee71968a-…`（正是本子会话），
说明该值在**某些路径**上确实下传到了子进程；但它的注入点在 asar 里未定位到
（全 asar grep `DSH_SESSION_ID` 只有 shell-env 的 `collect` 与 `dsh-api-terminal-controller` 的
`env: { DSH_SESSION_ID: agent.id }`）。列为待查项，不影响 §3.1 结论。

### 3.3 子代理并入父会话：沿 `parentSession` 上溯

`dsh-session/src/types.ts` `interface SessionHeader`：
```ts
readonly id: SessionId
readonly cwd?: string
readonly parentSession?: SessionId      // 直接创建者
readonly origin?: 'subagent'            // 是否子代理会话
readonly delegationDepth?: number       // 顶层为 0（或缺省），子代理为 parent+1
```
访问：`ctx.get('sessions')?.get(sessionId)?.header`（本仓库 `lib/http.js:23-24` 已有同样用法）。

**上溯规则**：从 `DSH_SESSION_ID` 出发，while `header.origin === 'subagent'` 且 `header.parentSession` 存在，
`id = header.parentSession`；终止条件 = `origin !== 'subagent'` 或 `parentSession === undefined` 或
`delegationDepth === 0`。到顶的那个 id 就是「本次对话的根会话」。

### 3.4 rtk 自己的库没有会话列（复核 lead 结论）

**自验**：`PRAGMA table_info(commands)` 已知列为
`id, timestamp, original_cmd, rtk_cmd, input_tokens, output_tokens, saved_tokens, savings_pct, exec_time_ms, project_path, invocation_id`。
**无 session 列**。实际记录样本：
```
{"id":20,"original_cmd":"git status","rtk_cmd":"rtk git status",
 "project_path":"\\\\?\\D:\\Code\\DSH-Postapi","invocation_id":null}
```
→ 按会话统计**必须由插件自己记录**；`project_path` 只能回答「哪个目录」，
且带 `\\?\` 长路径前缀（`lib/stats.js:60-67` 已做归一化）。

---

## Q4 插件 execute(spec) 里能拿到什么

### 4.1 结论

`RtkShellExecutor.execute(spec)` 拿到的 spec 是 `resolve()` 的产物，字段为
`command / workdir / timeoutMs / onExpiry / stdoutMaxBytes / signal? / stdin? / env? / dshEnv? / sandboxPolicy`。
其中 **`dshEnv` 在真实执行时确实被填充**（当调用方是官方 shell 工具且 `execution.agent` 存在时）。

### 4.2 探针实测（自验）

探针：`C:/Users/Sjc/AppData/Local/Temp/rtk-probe3/probe.mjs`
（假 `@deepseek-ai/dsh-pwsh-sandbox` 记录收到的 spec + 假 rtk 恒回 `rtk <cmd>` exit 3）。

输入 spec：`{ command:'git status', workdir:'D:/Code/DSH-Rtk-rewrite', timeoutMs:5000,
dshEnv: Object.freeze({ DSH_SESSION_ID:'sub-session-abc', DSH_SHELL:'1', DSH_PROFILE:'desktop' }) }`

实际输出：
```
LOGS=[["log","[rtk-rewrite] \"git status\" -> \"rtk git status\""]]
SPECS=[{"command":"rtk git status",
        "dshEnv":{"DSH_SESSION_ID":"sub-session-abc","DSH_SHELL":"1","DSH_PROFILE":"desktop"},
        "workdir":"D:/Code/DSH-Rtk-rewrite"}]
```
两条结论：
1. 改写确实发生（`git status` → `rtk git status`）；
2. **改写后 `super.execute({ ...spec, command })` 仍完整保留 `dshEnv`**（`index.js:396-398` 的 spread 语义验证通过）。

### 4.3 边界

- `dshEnv` 为 `undefined` 的唯一情形：`execution.agent === undefined`（无 agent 的内部调用），
  或调用方根本是 ops_bash（不给 dshEnv）。
- `dshEnv` 是 `Object.freeze` 过的只读对象，键名必须是 `DSH_${string}`。
- **本仓库现有代码完全没读 `spec.dshEnv`**（全仓 grep `dshEnv|DSH_SESSION_ID` 命中 0），
  即当前改写逻辑与会话无关——这正是本次改造要加的东西。

---

## 给实现者的建议方案

### 数据源：**内存缓冲 + history.db 只读旁路，两者结合**

理由：
- **history.db 无法回答「本会话」**——没有 session 列（§3.4），且 rtk 只在**它自己**执行时写库，
  插件改写前后各写一行也做不到（rtk 不暴露 invocation 关联）。
- **内存缓冲是唯一能精确归因的数据源**：`execute(spec)` 里同时握有
  `spec.command`（原文）、`rewritten`（改写后）、`spec.dshEnv['DSH_SESSION_ID']`（会话）、
  `spec.workdir`（项目），四项齐全，写一条内存记录零成本。
- **history.db 继续承担「全量/跨会话」视角**（现有 `lib/stats.js` 已在用，别动），
  新面板的「本会话」口径必须来自内存缓冲，两者不要混算，否则会出现「会话数字 > 全局数字」的矛盾。

内存记录建议字段（每条一行）：
```
{ at: number, sessionId: string, projectPath: string,
  original: string, rewritten: string, changed: boolean }
```
`changed === false` 也要记（用于分母「本会话执行了几条命令」），但 UI 上要能分开显示。

### 记录点：`index.js` `RtkShellExecutor.execute()`，第 394-398 行分支内

```js
// index.js:394-399 现文
if (rewritten && rewritten !== spec.command) {
  log(JSON.stringify(spec.command), '->', JSON.stringify(rewritten));
  return super.execute({ ...spec, command: rewritten });
}
return super.execute(spec);
```
- **命中改写**：在 `log(...)` 之后、`return super.execute(...)` 之前记一条 `changed:true`。
- **未改写**：在最后 `return super.execute(spec)` 之前记一条 `changed:false`。
- 不要放进 `rtkRewrite()`（那里拿不到 `spec.dshEnv`）；也不要放进 `stats-plugin`（它是读侧）。
- 注意 `RTK_DISABLED==='1'`（:377）与 `isRtkInvocation`（:379）两个早退分支：
  它们**不产生改写**，若想统计分母就也在那里记 `changed:false`，否则明确「这两类不计入」。

### 会话键：`spec.dshEnv?.['DSH_SESSION_ID']`，取不到就兜底为「未归因」

- 主键：`spec.dshEnv['DSH_SESSION_ID']`（§3.1/§4.2 已证可用）。
- 兜底顺序：`spec.dshEnv?.['DSH_SESSION_ID']` → `process.env.DSH_SESSION_ID`（进程级，可能是别的会话，**只在日志里标注来源**）→ `'unknown'`。
- **绝不要**用 `process.env.DSH_SESSION_ID` 直接当主键：它是进程级环境，服务多个会话时会串会话。

### 子代理并入父会话：上溯 `parentSession`，映射不了就单列

1. 记录时只存**原始** `DSH_SESSION_ID`（子会话 id），不要就地改写——保留事实。
2. 读侧（`lib/stats-plugin.js` 或 `lib/http.js` 的 handler 里）做映射：
   ```js
   function rootSessionId(ctx, id) {
     let cur = id, guard = 0;
     while (cur && guard++ < 32) {
       const h = ctx.get?.('sessions')?.get?.(cur)?.header;
       if (!h) return { id: cur, resolved: false };
       if (h.origin !== 'subagent' || h.parentSession === undefined) return { id: cur, resolved: true };
       cur = h.parentSession;
     }
     return { id: cur, resolved: false };
   }
   ```
3. **映射不了怎么办**（会话已归档/已回收、`ctx.sessions` 不可用）：把该条计入父会话名下的
   `unattributed` 分桶并在 UI 明示「N 条未能归因」，**不要静默丢弃，也不要猜父会话**。
4. 已在内存里的映射结果建议做一层 `Map<childId, rootId>` 缓存，避免每条记录都走一次 `sessions.get`。

### UI 口径：显示什么、怎么写清楚

建议三个数字 + 一句口径说明：

| 指标 | 含义 | 口径写法 |
|---|---|---|
| 本会话改写条数 | 根会话（含所有子代理）内 `changed:true` 的条数 | 「本会话（含 N 个子代理会话）」 |
| 本会话命令总数 | `changed:true + changed:false` | 用于算命中率，避免「只显示分子」 |
| 改写命中率 | 改写条数 / 命令总数 | 百分比，一位小数 |

口径说明必须写清三条，否则数字一定会被误读：
1. **只统计经 ctx.shell 的命令**——`ops_bash` 不计入（§1.3：本机当前配置下它甚至是唯一可用的 shell 工具，
   因此**当前配置下这两个数字恒为 0**，UI 应能显示「本会话暂无经 ctx.shell 执行的命令」而不是干瘪的 0）；
2. **子代理计入父会话**，未归因的单列；
3. **与 rtk 自带的全量节省数字不是同一口径**（那个来自 history.db，含其它会话/其它工具/历史数据），
   两个数字不要放在同一个「节省 X%」标签下。

### ⚠️ 给 lead 的前置提醒

按 §1.3，**当前配置下本诉求的功能上线后读数会一直是 0**，因为唯一可用的 `ops_bash` 绕过 ctx.shell。
若要真正生效，二选一（都超出本任务写范围）：
- 让官方 `pwsh` 工具对本会话可见：`cordis.patch.yml` 的 `dsh-ops-shell` 行加 `hidePwsh: false`（或在设置里关「隐藏原版工具」）；
- 或改造 dsh-ops 的 `lib/shells/execution.js` 让它走 `ctx.shell`（上游改动，成本高）。

---

## 待验证项（交给 T4 / 审查员）

1. **端到端**：在 `hidePwsh: false` 的配置下，子代理跑官方 `pwsh` 工具 → history.db 是否新增、`original_cmd` 是什么。
2. `DSH_SESSION_ID` 注入到 ops_bash / run_code 子进程的确切位置（asar 内未定位）。
3. `ctx.get('sessions')` 在 `stats-plugin` 的 `ctx.inject(['webServer'])` 作用域里是否可读（本仓库 `lib/http.js:23` 已按可选方式写，需实测确认返回非 undefined）。

---

## 复现命令清单

```bash
# Q1.3 本会话 preset 与父会话
node -e "const zlib=require('zlib'),fs=require('fs');const p='C:/Users/Sjc/.dsh/sessions/--D-Code-DSH-Rtk-rewrite--/ee71968a-7a92-4514-a663-f5dbf127728e/session.v4.jsonl.zstd';console.log(zlib.zstdDecompressSync(fs.readFileSync(p)).toString('utf8').split('\n')[0])"

# Q1.2 ops_bash 绕过 + 实测无新增
node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('C:/Users/Sjc/AppData/Local/rtk/history.db',{readOnly:true});console.log(d.prepare('select count(*) c,max(id) m from commands').get());d.close();"
cd /d/Code/DSH-Rtk-rewrite && git status --short
node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('C:/Users/Sjc/AppData/Local/rtk/history.db',{readOnly:true});console.log(d.prepare('select count(*) c,max(id) m from commands').get());d.close();"

# Q4 dshEnv 透传探针
cd /c/Users/Sjc/AppData/Local/Temp/rtk-probe3 && node probe.mjs
```
