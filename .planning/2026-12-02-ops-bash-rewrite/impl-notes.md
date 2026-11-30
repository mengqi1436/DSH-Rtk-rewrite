# T2 实施记录 —— ops_bash 改写桥（spawn-rewrite）

> ⚠️ 本任务原派给 teammate spawn-impl，其在中途失败且未留下任何实现；lead 接管后亲自实现（task-11 已 reassign 给 lead）。

## 一、改动清单

| 文件 | 改动 |
|---|---|
| `lib/spawn-rewrite.js`（新，~180 行） | 包装 `ctx.subprocess.spawn`：判据、同步改写、回填、归因、幂等、还原 |
| `lib/stats-plugin.js` | pre-execute 监听器改为兜底：包装生效（`SPAWN_PATCHED` 标记）时跳过 bypassed 记账，避免双重计数；头部注释同步 |
| `cordis.patch.yml` | insert 新增 `rtk-spawn-rewrite` 行（在 rtk-stats 之后，保证兜底判定能看到标记） |
| `package.json` | `exports` 新增 `./lib/spawn-rewrite.js` |

**未动**：`index.js`、`lib/session-stats.js`、`lib/stats.js`、`client/client.js`、`test.js`、README。

## 二、三条硬契约的实现与验证

1. **同步返回 handle**：`patched` 是普通函数，改写用 `execFileSync`。探针场景 1：`handle.then !== function`、`handle.done instanceof Promise`。✅
2. **原实现同步 throw 原样透传**：`try/catch` 只包判据+改写，`original.call(this, spec)` 在 catch 外。探针场景 4：原实现 throw 的 message 原样到达调用方。✅
3. **包装层异常降级原样 spawn**：改写失败（含 ENOENT/超时/exit 1/2）返回 null → 走 `original.call(this, spec)`。✅

## 三、判据（照抄 T1 probe14，探针场景 1/3 验证）

```js
a.length >= 3 && a.at(-2) === '-c' && a.at(-1) !== ''
  && spec.env?.DSH_SHELL === '1'
  && spec.stdio?.stdout?.spill !== undefined
  && spec.stdio?.stdin?.data === ''
```

- 尾部判据：confinement 前置 argv 后 `argv[1]` 不再是 `-c`，`at(-2)` 仍成立。
- 基础设施 spawn（wsl-worker/result-storage/runtime-host/files/jobs）至少缺一项，探针场景 3 实测 argv 不变。
- `script_path` 模式（argv 长度 2）天然不满足 `length >= 3`。

## 四、递归防护

双层：(1) `startsWith('rtk ')` 快路径省一次 spawn；(2) 恒等比对（`out === command` 不采纳）——即使快路径漏了（`'RTK x'`、`'./rtk x'` 等大小写/路径变体），rtk 自己 exit 3 恒等回吐，比对后仍维持原命令。探针场景 2 验证。

## 五、会话归因

`spec.env.DSH_SESSION_ID`（`session-execution.js:24/38` 把 `dshEnv` 合并进 env）。缺失 → `unknown` 桶，**改写照做**（探针场景 7）。注意与 `ctx.shell` 侧的 `spec.dshEnv` 是不同字段。

## 六、与 bypassed 协调

- `bypassed` 语义收窄为「经 ops_bash 执行但未被改写」（兜底）。
- 判据：`ctx.get('subprocess')?.[SPAWN_PATCHED] === true` 时 pre-execute 直接 `next()`。
- 协调探针（coord-probe.mjs）4/4：包装缺席记 bypassed ✅、标记可读 ✅、改写记 rewritten ✅、不重复记 ✅。

## 七、测试

- `RTK_TEST_FAST=1 node test.js` → **498/498 ALL PASS**（基线 498，无回归）
- `node test.js` → **735/735 ALL PASS**（基线 735，无回归）
- **test.js 零改动零变红**——L/J 组直接测 lib 模块与 patch 内容，新增行不破坏任何既有断言。

## 八、探针

- `impl-probes/patch-probe.mjs`：**13/13**（同步返回/argv 改写/透传/基础设施不动/throw 透传/幂等/还原/unknown 桶）
- `impl-probes/coord-probe.mjs`：**4/4**（兜底协调）

## 九、重启桌面端后预期

- `ops_bash` 的命令真正走 `rtk rewrite`：日志出现 `[rtk-rewrite] "git status" -> "rtk git status" [ops_bash]`。
- 读数：`本次 N 次（改写 X · 未改写 Y）`——改写数随 rtk 覆盖真实增长，不再恒为 0。
- `rtk gain` 的 history.db 开始记录 ops_bash 命令的节省量（此前为 0）。
- **残余**：`run_in_background: true` 的命令走 dsh-ops 自己的 job 通道，是否经过同一个 spawn 调用点未端到端验证（源码看是同一 `startBashExecution`，理论覆盖）。