# T3 测试报告：会话统计与子代理改写的断言（task-8）

> 测试工程师：session-test　时间：2026-11-30　工作区：D:/Code/DSH-Rtk-rewrite
> 依据：`.planning/2026-12-01-rtk-session-stats/recon.md`（T1）+ `impl-notes.md`（T2）+ task-8 描述末尾「lead 已闭环的关键事实」6 条
> 标注约定：**【自验】** = 我亲自跑命令/写探针实测；**【源码】** = 读本仓库原文；**【变异】** = 注入缺陷后实测测试是否变红。

---

## 结论速览

| 问题 | 答案 |
|---|---|
| 改了哪些文件 | **只改 `test.js`**（新增 L 组 114 项 + 6 行注释）。其他文件一行未碰，未 commit/push/publish |
| L 组项数 | **114 项**，全通过 |
| `RTK_TEST_FAST=1 node test.js` | **总计 493 项：通过 493 / 失败 0 / 与契约不一致 0 → RESULT: ALL PASS**（基线 379） |
| `node test.js`（全量） | **总计 730 项：通过 730 / 失败 0 / 与契约不一致 0 → RESULT: ALL PASS**（基线 616） |
| 组数 | **16 → 17**（新增 `L. 会话统计`，排在 K 之后；FAST 与全量两种模式都显示 17 个组） |
| 既有断言 | **一条没删、一条没放宽**（见 §6 的 diff 取证：既有组通过数逐组未变） |
| 实现缺陷 | **发现 1 个真缺陷（D1，含两处表现）**，已在测试里如实标注、未替实现方遮掩。详见 §5 |

---

## 1. L 组结构（10 段，114 项）

`test.js:1601-1960`，组名 `const G_L = 'L. 会话统计'`。沿用既有零依赖风格（`check()` / `eq()`），不引测试框架。
台账是**模块级单例**（`lib/session-stats.js` 的 `Map`），所以每段开头都 `resetSessionStats()` 并用互不相同的 sessionId 隔离 —— 不改实现、不依赖段间顺序。

| 段 | 行号 | 项数 | 覆盖什么 |
|---|---|---|---|
| L1 导出契约与两类计数 | 1612-1641 | 16 | 导出函数、`UNKNOWN_SESSION`、两类计数不混算、entries 内容 |
| L2 会话键兜底 | 1643-1669 | 8 | 空串/undefined/null → `unknown`；**并如实记录缺陷 D1** |
| L3 父子上溯与 unattributed | 1672-1716 | 19 | 一跳/两跳上溯、裸 uuid 与带前缀根、`subagent` 标记、不猜父会话 |
| L4 深度防环 | 1718-1771 | 8 | A→B→A 环、自环、`origin` 判定、`delegationDepth === 0` |
| L5 明细环形上限 | 1773-1783 | 5 | 501 条 → 留 500 条、淘汰最旧、计数是累计值 |
| L6 会话桶上限 | 1785-1790 | 3 | 70 个会话 → 64 个桶、最早被淘汰 |
| L7 记账失败自吞 | 1792-1798 | 3 | `recordRewrite`/`recordBypass` 遇到抛异常入参返回 `false` 而不抛 |
| L8 改写链路 | 1800-1858 | 22 | 假 rtk 注入：只有真改写才记账；exit 1 / 恒等 / 递归早退都不记 |
| L9 旁路记账 | 1860-1930 | 24 | `tools/pre-execute` 监听、白名单反向判、嵌套 dispatch、缺 agent |
| L10 HTTP 契约 | 1932-1960 | 6 | `session` 新字段 + `ok`/`total`/`project`/`db` 旧字段全在 |

---

## 2. task-8 的 10 条覆盖点 → 断言对应

### ① `recordRewrite` / `recordBypass` 基本行为（分别计数、entries 内容正确）
- `eq(G_L, '两类计数分别累计（rewritten/bypassed）', '1/1')`
- `eq(G_L, 'commands = rewritten + bypassed', 2)`
- `eq(G_L, 'entries 保留 kind', 'rewritten,bypassed')`
- `eq(G_L, 'rewritten 条目 from/to 原样保存', 'git status|rtk git status')`
- `eq(G_L, 'rewritten 条目 tool 固定为 ctx.shell', 'ctx.shell')`
- `eq(G_L, 'bypassed 条目 to 为空（从未被改写）', '')`
- `eq(G_L, 'bypassed 条目记录工具名', 'ops_bash')`
- `eq(G_L, '会话条目不含 saved 字段（会话口径只给次数）', false)` ← 锁住 T2 §A4「会话口径只给次数，不给 token」

### ② 改写成功才记 rewritten（exit 1 / 恒等回吐都不记）
用假 rtk（`FAKE_RTK_BIN` = node + cwd 里的 `rewrite` 脚本，`FAKE_SCENARIO` 控制退出码）+ 假 pwsh-sandbox（`loadExecutor` 注入），走**真实 `execute()` 路径**：
- `eq(G_L, '改写成功（exit 3）→ 命令被改写', 'rtk git status')` + `eq(..., '改写成功记 1 条 rewritten', 1)`
- `eq(G_L, 'exit 1（无等价）→ 原样执行', 'git status')` + `eq(..., 'exit 1 不记账', 0)`
- `eq(G_L, '恒等回吐（rewritten 等于 command）→ 命令文本不变', 'git status')` + `eq(..., '恒等回吐不记账', 0)`
- `eq(G_L, 'rtk 自身调用早退且不记账（递归防护）', 0)`

### ③ 白名单反向判（关键性质：不重复计数）
- `eq(G_L, 'BYPASS_SHELL_TOOLS 只含 ops_bash', '["ops_bash"]')`
- `eq(G_L, '官方 pwsh / pwsh_persistent / Bash 都不进 bypassed', 1)` ← 喂三个官方工具名，bypassed 计数停在 1 不变

### ④ 嵌套 dispatch（带 `parent` 的 exec 也记账）
- `eq(G_L, '嵌套 dispatch（exec.parent 存在）也记账', 1)`
- `eq(G_L, '嵌套 dispatch 仍放行', 'allow')`
→ 对应 lead 从 `dsh-tools/lib/pipeline.js:375-386` 闭环的「`prepare()` 是所有 dispatch 必经入口，`exec.parent` 只标识来源不改流程」。**这是单测锁，不是端到端实测**（真宿主里跑 `run_code` 调 `ops_bash` 仍待人工验证，见 §7）。

### ⑤ 会话键兜底（两处 `unknown`）
- 写侧：`eq(G_L, '空串会话键落 unknown 桶', 2)` / `'undefined 会话键落 unknown 桶', 1`
- 改写侧（真实 `execute`）：`'dshEnv 缺失 → 落 unknown 桶'` / `'dshEnv 里没有 DSH_SESSION_ID → 落 unknown 桶'` / `'会话键不是字符串 → 落 unknown 桶'`（数字 42 也算缺失）
- 旁路侧：`eq(G_L, 'exec.agent 缺失 → 落 unknown 桶', 1)`
- 反向：`eq(G_L, '具体会话不会把 unknown 桶算进自己', 0)`

### ⑥ 父子上溯（子会话并入根会话，条目带 `subagent: true`；上溯失败计 `unattributed`）
- `eq(G_L, '子会话一跳上溯到根会话', ROOT_SID)` / `'孙会话两跳上溯到根会话', ROOT_SID)`
- `eq(G_L, '子/孙会话记录并入根会话（commands）', 3)`
- `eq(G_L, 'subagents 统计并入的子会话个数', 2)`
- `eq(G_L, '子会话条目带 subagent:true', 2)` / `'根会话自身条目 subagent:false', 1`
- `eq(G_L, '子会话条目保留原始子会话 id（不就地改写）', true)`
- `eq(G_L, '裸 uuid 子会话能并入带前缀的根会话（不做前缀假设）', 2)` ← 锁住 lead 事实 5 的「不做前缀假设」
- `eq(G_L, '会话不存在时不猜父会话', {id:'ghost-L',resolved:false})`
- `eq(G_L, '上溯失败的桶只计 unattributed', 1)` / `'unattributed 不计入 commands', 3)`

### ⑦ 深度防环（A→B→A 在 10 层内终止）
- `eq(G_L, 'A→B→A 环在上溯深度上限内终止', false)`
- `check(G_L, '环上溯最多查询 10 次（MAX_ROOT_DEPTH）', cycCalls <= 10)` 【自验】探针实测 `cyclicCalls=10`
- `check(G_L, '环上溯不挂死（耗时 < 1000ms）')`
- `eq(G_L, '自环（parentSession 等于自己）立即终止', {id:'SELF',resolved:false})`
- `eq(G_L, '自环只查询 1 次（靠 parent === current 短路，不靠深度上限兜底）', 1)` ← 变异测试 M10 证明这条必要
- `eq(G_L, 'origin 不是 subagent 的会话不上溯（fork 当根）', {id:'FORK',resolved:true})` ← 变异测试 M9 证明这条必要
- `eq(G_L, 'delegationDepth 0 视为根（即便 origin 是 subagent）', {id:'D0',resolved:true})`

### ⑧ 环形上限（501 条只留 500 条，计数与明细一致）
- `eq(G_L, '明细上限 500 条（超出淘汰最旧）', 500)`
- `eq(G_L, '计数是累计值，不受明细窗口裁剪', 501)`
- `eq(G_L, '淘汰的是最旧一条（首条变成 c1）', 'c1')`
- `eq(G_L, '保留的是最新一条（末条是 c500）', 'c500')`
- `eq(G_L, '明细按时间升序排列', true)`
- 附：会话桶上限 —— `'会话桶上限 64'` / `'最早创建的桶被淘汰'` / `'最新的桶仍在'`

### ⑨ 记录不影响执行（记账抛异常时命令仍执行）
三层验证：
- 纯函数层：`eq(G_L, 'recordRewrite 遇到会抛异常的 facts 返回 false 而不抛', false)` / `'recordBypass 遇到会抛异常的 command 返回 false', false)`（用 `toString` 抛异常的入参）
- 真实改写链路：给 `spec.dshEnv` 装一个会抛的 `DSH_SESSION_ID` getter → `eq(G_L, '记账抛异常时命令仍被改写执行', 'rtk git status')` + `'记账抛异常不向上抛', null` + `check(..., '记账抛异常被 warn 吞掉并留痕')` + `'记账抛异常时不产生条目', 0`
- 旁路层：`eq(G_L, '监听永远调用 next()', 1)` / `'exec 为 undefined 时不抛且照常 next', 1)` / `'arguments 为 null 时不抛', 1)`

### ⑩ HTTP 契约（`session` 新字段 + 旧字段不破坏）
- `eq(G_L, 'summary 仍返回 200', 200)` / `'summary 保留 ok 字段'` / `'summary 保留 db 字段'`
- `check(G_L, 'ok:true 时 total 与 project 字段都在')`
- `eq(G_L, 'summary 新增 session 字段', 'object')` / `'session.commands = rewritten + bypassed', 2)`
- `eq(G_L, 'session 明细带 sessionId', HTTP_SID)` / `'session 明细带 subagent 标记', false)`
- `eq(G_L, 'session 不带 token 口径（无 saved 字段）', false)`
- `eq(G_L, 'sessionId 缺失时 session.id 为空串', '')` / `'commands 为 0'` / `'entries 为空数组'`
- `eq(G_L, 'health 仍只回 ok（未掺 session）', false)` ← 保证新字段只加在 summary，没污染 health

---

## 3. 两次测试（独占跑，无并发 rtk）

```
RTK_TEST_FAST=1 node test.js
── L. 会话统计  [114/114]
总计 493 项：通过 493 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS

node test.js
── L. 会话统计  [114/114]
总计 730 项：通过 730 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS
```

组数：FAST 与全量都显示 **17 个 `── ` 组**（原 16 + L）。逐组通过数与基线（T2 报告的 379 / 616）对比：既有 16 组**每组项数与通过数一字未变**（A 32、B 5、C 54、C2 97、D 35、D2 4、E0 13、E1a 45、E1b 33、E 90、F 42、G 69、H 23、I 22、J 40、K 12），新增的只有 L 组。

---

## 4. 变异测试（15 个变异体，全部被抓）【变异】

在仓库外副本（`%TEMP%/rtk-mut`）逐个注入缺陷，`RTK_TEST_FAST=1 node test.js` 看 L 组是否变红。**副本跑完已恢复，主工作区未受影响**。

| # | 注入的缺陷 | L 组结果 | 抓到？ |
|---|---|---|---|
| M1 | 恒等守卫失效（`if (rewritten)`） | [111/112]，总失败 3 | ✅ |
| M2 | 改写不记账（删掉 `recordSessionRewrite` 调用） | [105/112]，总失败 7 | ✅ |
| M3 | 会话键加 `process.env` 兜底（多会话串号） | [110/112]，总失败 2 | ✅ |
| M4 | 白名单混入 `pwsh`（双重计数） | [109/112]，总失败 3 | ✅ |
| M5 | 监听不 `next()`（拦执行） | [107/112]，总失败 5 | ✅ |
| M6 | 明细上限改 600 | [110/112]，总失败 2 | ✅ |
| M7 | 会话桶上限改 128 | [110/112]，总失败 2 | ✅ |
| M8 | 上溯深度改 1 | [103/112]，总失败 9 | ✅ |
| M9 | 去掉 `origin !== 'subagent'` 判定 | [111/112]，总失败 1 | ✅（靠 L4 新增的 fork 断言） |
| M10 | 去掉 `parent === current` 自环保护 | [111/112]，总失败 1 | ✅（靠 L4 新增的「自环只查询 1 次」） |
| M11 | `unattributed` 混进 `bypassed` | [107/112]，总失败 5 | ✅ |
| M12 | http 去掉 `session` 字段 | [106/112]，总失败 6 | ✅ |
| M13 | `unknown` 兜底失效 | [105/112]，总失败 7 | ✅ |
| M14 | 子会话不标 `subagent` | [108/112]，总失败 4 | ✅ |
| M15 | bypass 也记 rewritten | [103/112]，总失败 9 | ✅ |

**15/15 全部被 L 组抓到，0 个存活变异体。**

顺带修掉一处测试自身的健壮性问题：M2 / M12 首轮跑时测试**崩在 `undefined.entries[0].from` / `undefined.commands`**（`TypeError`），整套测试中断、后面的组根本没跑，回归报告看不出真正原因。已改成 `?? {}` 兜底 —— 缺陷仍在但**断言变红并打印实际值**，而不是让套件崩掉。加固后重跑 M2/M12，两者都变成正常 FAIL 计数。

---

## 5. ⚠️ 发现的实现缺陷（如实报告，未改实现）

### D1：`unattributed` 统计的是「全进程所有解析不了的桶」，不是「本会话相关的解析不了」

**位置**：`lib/session-stats.js:196-210`（`sessionSnapshot` 的循环体）

```js
for (const [rawId, bucket] of buckets) {
  if (rawId === wanted) { merge(bucket, rawId, false); continue; }
  const root = resolveRootSessionId(ctx, rawId);
  if (!root.resolved) {
    out.unattributed += bucket.entries.length;   // ← 这里
    continue;
  }
  if (root.id !== wanted) continue;
  merge(bucket, rawId, true);
}
```

**问题**：任何**解析不了**的桶（`resolved: false`）都被无条件加进**每一个**会话快照的 `unattributed`，不管它跟当前会话有没有关系。函数自己的注释（:204）写的是「解析不了就不猜父会话，只报告条数，**避免把别的会话算进本次对话**」—— 实现与注释正好相反。

**【自验】探针实测（三条独立证据）**：

```
D1  R1 真实 2 条 -> {"commands":2,"unattributed":4}
    # R1/R2/R3 各 2 条，sessions 完全不可读 → R1 背了全部 6 条中的 4 条（自己的 2 条 + 别人的 4 条）

D2  GHOST 计数 600 -> {"unattributed":500}
    # 一个 600 条的桶（明细被裁到 500）→ 报 500，既不是累计计数 600，也不是「别人的条数」

D3  unknown 桶 2 条 -> {"unattributed":2}
    # unknown 桶（会话键缺失）同样被算进任意会话的 unattributed
```

**触发条件很现实**，不是理论边角：
1. T2 报告 §待验证项 2 自己列的「`ctx.get('sessions')` 在 `stats-plugin` 的 `ctx.inject(['webServer'])` 作用域里是否可读」——**若不可读，本会话自己的 2 条命令会显示成「N 条未归因」以外的数字**，且每个会话都背全进程的未归因总量。
2. 会话被回收（子代理跑完被清掉）后，父会话的快照会把它的条目数当「未归因」。
3. `unknown` 桶（无会话键的记账）永远参与，永远算进每个会话。

**UI 后果**：`client/client.js:171` 的 `if (!hasHistory && sessionCommands === 0 && unattributed === 0) return null;` 与 :191 的 `if (sessionCommands === 0 && unattributed > 0)` —— 一旦有人写过一个无会话键的桶，**所有会话的读数条都会渲染成「N 条未归因」**，即使本次对话一条命令都没跑。这是「显示错误数字」，比 T2 §B3 说的「退回不显示」更糟。

**D2 附带表现**：`unattributed` 用的是 `bucket.entries.length`（受 500 明细窗口裁剪）而不是累计计数（`bucket.rewritten + bucket.bypassed`），所以未归因数会**少算**且与同类计数口径不一致。

**修法建议（不改，留给实现方/审查员定）**：`resolved: false` 时不要无条件累加，至少应当只统计「本会话 id 自身解析失败」与「`unknown` 桶」，或者干脆只报 `unresolvedSessions` 的**个数**不报条数。改哪一条要 lead 拍板 —— 我按纪律没有动实现。

**测试里的处置**：L2 有一条断言**明确标了缺陷**，它锁的是当前实现行为、不是契约：
```js
eq(G_L, '【缺陷 D1】unknown 桶被算进任意会话的 unattributed（应为 0）', snapOf('L-nobody').unattributed, 3);
```
另加一条正向对照锁住「能解析成别的根就不串」这一半是对的：
`eq(G_L, '已解析成别的根的会话不串进本会话', snapOf('L-nobody', twoRoots).unattributed, 0);`
→ D1 修好后，第一条必须改成 `0`（断言名里的【缺陷 D1】就是给修的人留的锚点）。

### 无其它缺陷

- 两类计数、白名单反向判、嵌套 dispatch、会话键兜底、父子上溯、深度防环、明细/会话桶上限、记账自吞、HTTP 契约 —— **全部与 T2 报告一致**，15 个变异体全被抓。
- `recordRewrite` / `recordBypass` 的 `try/catch` 是真的：抛异常返回 `false`、不抛、不产生条目，真实改写链路照常执行。
- `index.js` 侧 `recordSessionRewrite` 的外层 try/catch 也确实必要（L8 用会抛的 `dshEnv` getter 实测：命令照常改写、`warn` 留痕 `session stats skipped`）。

---

## 6. 纪律取证

- **只改 `test.js`**：我的写范围是 `test.js` 一个文件（+ 本报告与 `impl-notes.md` 之外的新增文档）。`git status --porcelain` 里其余 `M`/`AM` 条目（`index.js`、`lib/http.js`、`lib/stats-plugin.js`、`lib/session-stats.js`、`client/client.js`、`package.json`、`cordis.patch.yml`、两份 README）**全部是 T2 实现方与更早的 v1.3.0 同步留下的**，我一行未碰。
- **既有断言一条没删/没放宽**：`git diff --numstat -- test.js` 为 `628 新增 / 6 删除`。这 6 行删除**全部来自更早的未提交工作**（v1.3.0 同步：`--` 隔离符从「条件传」改为「恒传」时改写的 2 行注释、1 行 `RTK_DISABLED` 行号注释、1 行反向守护注释、2 行 `isolated === false` 断言），**我的编辑一行既有内容都没动**，只是把 `// ─────────── L.` 之前的 `}\n    }\n  } finally {` 收尾结构保留并在其后插入整段 L 组。既有 16 组逐组项数与通过数一字未变（§3 逐组数字可对账）。
- 未执行 `git commit` / `git push` / `npm publish`。
- 变异测试在 `%TEMP%/rtk-mut` 副本上做，跑完已恢复；主工作区文件未受影响。

---

## 7. 遗留（交给 lead / 审查员）

1. **D1 待修**（§5）—— 这是本次唯一发现的实现缺陷，会显示错误数字。
2. **嵌套 dispatch 是单测锁，不是端到端实测**：L9 构造带 `parent` 的 exec 喂给监听器，证明「监听器逻辑对嵌套调用一样生效」；但「真宿主里 `run_code` 调 `ops_bash` 时 `tools/pre-execute` 确实触发」仍需要真实会话跑一次确认（与 T2 §待验证项 1 同一条）。
3. **`ctx.get('sessions')` 在 webServer 注入作用域的可读性**（T2 §待验证项 2）—— 若不可读，D1 会立刻在 UI 上显形。建议修 D1 时一并验证。
4. 真实浏览器里的读数渲染需重启桌面端后目视确认（属 K 组范围，本次未动）。
