# T3 测试记录 —— ops_bash 改写桥（task-12）

- 测试工程师：spawn-test
- 时间：2026-11-30
- 对象：T2 交付的 `lib/spawn-rewrite.js`（包装 ctx.subprocess.spawn 改写 ops_bash 命令）与 `lib/stats-plugin.js` 的兜底协调
- 改动范围：仅 `test.js`（新增 M 组）；未动任何实现文件；未 commit / push / publish
- 依据：`.planning/2026-12-02-ops-bash-rewrite/recon.md`（T1）、`impl-notes.md`（T2）、`impl-probes/patch-probe.mjs`（13 项）、`impl-probes/coord-probe.mjs`（4 项）

## 一、结论

新增 **M 组「ops_bash 改写桥」，47 项断言**，把 lead 的 13+4 项探针全部固化为可回归的 test.js 断言，并按 task-12 的 10 条覆盖点逐条落位。两次独占自验全绿：

| 模式 | 基线 | 本次 | 组数 |
|---|---|---|---|
| `RTK_TEST_FAST=1 node test.js` | 498/498 | **545/545** | 17 → **18** |
| `node test.js`（全量） | 735/735 | **782/782** | 17 → **18** |

M 组全部使用假 rtk（`FAKE_RTK_BIN` = node + cwd 里的 rewrite 脚本，`FAKE_SCENARIO` 控制退出码）与 `RTK_BIN` 指向不存在路径的实例，因此 FAST 与全量模式结果一致、CI 可跑。因 spawn-rewrite 在模块加载时固化 `RTK_BIN`，用带 cache-busting query 的动态 import 拿两份实例（SR_FAKE / SR_MISSING），与其它组共享同一 session-stats 单例，逐子块 `resetSessionStats()` + 独立 sessionId 隔离。

## 二、断言落位（task-12 十条覆盖点 → M1–M9）

| # | 覆盖点 | 子块 | 断言数 | 关键断言 |
|---|---|---|---|---|
| 1 | 判据三段式（用户命令 vs 五基础设施） | M1 | 12 | 用户命令尾部改写 `rtk git status`；cwd/graceMs/argv 头部透传；wsl-worker / result-storage / runtime-host / files(exchange) / jobs(exchange) 五形状 argv 原样（其中 jobs 形状最接近、仅缺 `DSH_SHELL`，files 有空 stdin 但无 spill）；script_path 模式不改写；`DSH_SHELL:'0'` 不改写 |
| 2 | confinement 前置 argv | M2 | 2 | `[bwrap, --ro-bind, /usr, --, /msys/bash.exe, -c, cmd]` → 尾部改写、runner 头部与 `-c` 保留 |
| 3 | 同步返回 handle | M1 | 2 | `handle.then !== 'function'`；`handle.done instanceof Promise` |
| 4 | 同步 throw 透传 | M3 | 1 | 原实现 throw 的 message 原样到达调用方 |
| 5 | 改写失败兜底 | M5 | 12 | rtk 缺失（ENOENT）/ exit 1 / 恒等回吐 / exit 0 空 stdout / 异常退出码 70 / 超时（唯一一次 5s 真实等待）→ 六种形态全部原样 spawn 且不记账 |
| 6 | 递归防护 | M4 | 3 | `rtk \` 前缀不改写；FAKE_LOG 行数不变（快路径根本没发起 rtk 调用）；不产生记账 |
| 7 | 会话归因 | M6(+M1) | 5 | 带 `DSH_SESSION_ID` 记进该会话（M1）；缺失 → 改写照做 + `unknown` 桶 + 不串进具名会话；非字符串键 → `unknown` 桶 |
| 8 | 幂等 | M7 | 5 | `SPAWN_PATCHED` 标记可读；二次 patch 返回 disposer；二次 disposer 是 no-op（标记未清）；包装仍生效；只记一次 rewritten |
| 9 | 卸载还原 | M8 | 3 | 首个 disposer 后 argv 不再改写；标记清零；还原后可重新 patch 且再次生效 |
| 10 | 兜底协调 | M9 | 4 | 真实 stats-plugin 监听器 + `ctx.get('subprocess')`：包装生效时 ops_bash 放行且 bypassed=0、同一条命令 rewritten=1/bypassed=0（只计一次）；包装缺席（标记缺位）时兜底接管 bypassed=1 |

比探针更强的三处：

1. M4 用 FAKE_LOG 行数不变证明递归防护走的是**快路径**（没发起任何 rtk 进程），探针只验证了结果不变；
2. M7 加了「二次 disposer 调用后标记仍为 true」——若将来有人把幂等改成「重复包装」，这个断言与 M8 的「首个 disposer 完全还原」会同时变红，双重锁定；
3. M9 用真实 `stats-plugin.apply()` + 假 cordis ctx（带 `get`）驱动**真实监听器逻辑**，coord-probe 只模拟了记账调用。

## 三、发现的实现问题（如实上报，未改实现，均不阻断测试）

1. **cordis.patch.yml 的 `rtk-spawn-rewrite` 块重复**（T2 遗留）：第 35 与 41 行各有一个 `- id: rtk-spawn-rewrite`，连同注释块整段重复。insert 列表同一 id 出现两次；插件幂等标记能防住双重包装（M7 已锁），但宿主对重复 insert 的行为未验证，建议 lead 去掉一段。
2. **ops_bash 改写条目的 tool 字段口径**（轻微）：`lib/spawn-rewrite.js` 调 `recordRewrite(sessionId, { ..., tool: 'ops_bash' })`，但 `session-stats.js` 的 `recordRewrite` 不接收 tool 参数，条目 `tool` 固定写 'ctx.shell'。读数数字不受影响，仅明细里 ops_bash 改写条目的工具名会显示成 ctx.shell；与 L 组「改写条目 tool 是 ctx.shell」的既有断言一致，未改。

## 四、自验命令与原始输出（各独占跑一次）

```
$ RTK_TEST_FAST=1 node test.js
── A. rewrite 退出码契约  [32/32]
...(A–L 共 17 组全绿，同基线)...
── M. ops_bash 改写桥  [47/47]
总计 545 项：通过 545 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS

$ node test.js
── C2. 恒等守卫对拍（真 rtk）  [97/97]
── E1b. 以 - 开头的命令（真 rtk）  [33/33]
── F. 复合命令与管道（真 rtk）  [42/42]
── G. 命令族冒烟（真 rtk）  [69/69]
...(其余组同 FAST)...
── M. ops_bash 改写桥  [47/47]
总计 782 项：通过 782 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS
```

既有断言零删除、零放宽；M 组插入于 L 组之后、finally 之前，不影响 FAST 判定（全程假 rtk）。
