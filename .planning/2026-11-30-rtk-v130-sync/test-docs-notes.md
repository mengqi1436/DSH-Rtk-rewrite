# T4 测试与文档按 v1.3.0 对齐 —— 交付记录

依据：`.planning/2026-11-30-rtk-v130-sync/upstream-contract-matrix.md`（T1 契约矩阵）、
`.planning/2026-11-30-rtk-v130-sync/impl-notes.md`（T3 实施记录）、
`.planning/2026-11-30-rtk-v130-sync/review-baseline.md`（baseline 漂移观察 O1/O2/O3）。
本机 rtk：`rtk 1.3.0`（`C:\Users\Sjc\.local\bin\rtk.exe`），node v26.13.0。

只改了三个文件：`test.js`、`README.md`、`README_zh.md`。未动 `index.js`、`lib/`、`client/`、
`package.json`、`cordis.patch.yml`；未执行 git commit / push / npm publish。

---

## 一、test.js 改动（4 处，全部在允许范围内）

### 1. 假 rtk 注释补「插件现已恒传 --」（原 :72-75 → 现 :71-79）

原文只说明两种 argv 形态并存；补写后明确：`['rewrite', cmd]` 是 **v1.3.0 前的条件式形态**，
`['rewrite', '--', cmd]` 是 **现唯一形态**；「未隔离」分支不再是被测代码会走到的路径，
只作防回归取证保留（一旦有人把 argv 改回条件式，假 rtk 立刻复现 clap 把 `-h` 当 flag
→ HELP 到 stdout + exit 0 的 P1-1 原貌，E1a 守护断言随即变红）。

### 2. E1a「反向守护」反转为「正向守护」（原 :916-925 → 现 :920-931）

```diff
-      // 3) 反向守护：正常命令不得被加 `--`（否则 rtk 会把 -- 当命令的一部分）
+      // 3) 正向守护：正常命令也必须带 `--`（上游 delegate 契约，v1.3.0 起恒传）
       for (const cmd of ['git status --short', 'ls -la', 'git status && git diff', 'git log --oneline -5', 'cargo test --all']) {
         ...
-        check(G_E1, `正常命令「${cmd}」→ 未被加 -- 隔离符`,
-          calls.length === 1 && calls[0].isolated === false,
+        check(G_E1, `正常命令「${cmd}」→ 也带 -- 隔离符（上游 delegate 契约）`,
+          calls.length === 1 && calls[0].isolated === true,
           `实际 argv: ${JSON.stringify(calls[0]?.argv)}`);
       }
```

`'rtk ' + cmd` 的期望值（`:926` 的 `eq`）**一字未动**。这 5 条正是 T3 改动后变红的 5 条，
语义从「锁旧设计意图（只有 dash 命令才隔离）」改为「锁 v1.3.0 上游 delegate 契约」——
不是放宽，方向与原来相反（原来断言 false，现在断言 true）。

### 3. 新增全量守护断言（现 :947-953，E1a 组末尾、所有调用之后）

```js
const allCalls = rtkCalls();
check(G_E1, `全量守护：本组 ${allCalls.length} 次 rtk 调用无一例外都带 -- 隔离符`,
  allCalls.length > 0 && allCalls.every((c) => c.isolated === true),
  `未隔离的调用: ${JSON.stringify(allCalls.filter((c) => c.isolated !== true).map((c) => c.argv))}`);
```

比逐条断言更严：任何未来回退到「条件传 `--`」的改动，只要漏掉一条命令就变红，
不必依赖某个具体用例恰好踩到 dash 形态。位置在 `:941-946` 的前置空白用例之后、E1a 块闭合之前，
即本组所有 rtk 调用都已发生。

### 4. 修正失效行号交叉引用（baseline O3，注释级，原 :765 → 现 :765-766）

`test.js` 原写「RTK_DISABLED 开关在 `index.js:138`」，T3 改动后实际在 `index.js:377`
（`if (process.env.RTK_DISABLED === '1') return super.execute(spec);`，已用 grep 核实）。
改为 `index.js:377` 并注明「曾写 index.js:138，T3 改动后行号漂移到 377」。

### 按任务要求**保留未动**的两处

- **`:964-979` 的成因取证**（原 `:951-966`）：用 `execFile(real.bin, ['rewrite', cmd])` 与
  `['rewrite','--',cmd]` 直接问 rtk，测的是 rtk 自身行为、不是插件，与本次改动无关，原样保留。
- **`realRewrite`（`:321-331`）的无 `--` 形式**：作为独立 oracle，与插件侧的 `--` 形成交叉验证，
  一字未改。E1b 的 5 条正向断言因此仍在跑「oracle 无 `--` vs 插件有 `--`」的对照，全绿即证明
  `--` 对非 dash 命令惰性。

### 现有断言零删零放宽

改动前 378 / 615 项，改动后 379 / 616 项，净增 1 项（全量守护）；5 条断言从 `false` 改为 `true`
（收紧而非放宽）。无任何断言被删除。

---

## 二、README 改动（中英同步，共 12 处/份）

### A. 版本引用（baseline O1）—— 逐处判断

| 位置（改后行号） | 原文 | 处理 |
|---|---|---|
| README.md:82 / README_zh.md:74 | 「Measured on rtk 1.2.1」/「rtk 1.2.1 实测」 | **保留 1.2.1 作历史记录**，补一句「2026-11-30 在 rtk 1.3.0 上逐行复测，每一行结果完全相同」（前缀表 6 行已逐条实跑核实，见 §四） |
| README.md:224 / README_zh.md:186-187 | 环境要求里的「契约复核」链 | **追加**「and re-verified against 1.3.0 on 2026-11-30」/「2026-11-30 对照 1.3.0 复核」，历史链条保留 |
| README.md:242 / README_zh.md:203 | 版本表 `1.2.1（本机，当前）` | 改为 `1.2.1（本机，当时）`（历史叙述不改内容） |
| README.md:243 / README_zh.md:204 | — | **新增** `1.3.0（本机，当前）| 2026-11-30` 一行，写明三项实测结论：四值退出码语义未变（Allow 0 / Deny 2 / Ask 3 / Default 3 / Defer 1）、递归守卫文本与 1.2.1 逐字节相同（`src/discover/registry.rs:1050` 与 `:2224`）、`rtk gain -f json` 的 `summary` 仍是同一组 8 字段；并注明唯一新增路由是 `rtk nix`（只匹配 `nix [flags] search`） |
| README.md:250 / README_zh.md:210 | 恒等守卫表头「Measured on rtk 1.2.1」 | 改为「Measured on rtk 1.2.1, identical on 1.3.0」/「rtk 1.2.1 实测，1.3.0 完全相同」（5 行已逐条实跑核实） |
| README.md:552 / README_zh.md:461 | 已知局限·子调用覆盖 | 补「and still identical on 1.3.0」/「1.3.0 下仍完全一致」（4 条已实跑核实） |
| README.md:561 / README_zh.md:468 | 已知局限·管道分组 | 补「re-run on 1.3.0 with identical results」/「1.3.0 复测结果逐条相同」（8 条已实跑核实） |
| README.md:641-642 / README_zh.md:537-538 | 静态 PE 取证「rtk 1.2.1」 | **不改摘要数字**，只补明「这一路**未**对 1.3.0 二进制重跑，下面的摘要仍是 1.2.1 的产物」——避免读者误以为 sha256/18,560,000 字节是 1.3.0 的 |
| README.md:676-677 / README_zh.md:563-564 | 「Current measured output (rtk 1.2.1…)」 | 改为「2026-11-30 在 rtk 1.3.0 上复跑；最初于 1.2.1 的 v1.1.14 修复后测得，数字未变」（47 条 / 0 分歧已实跑核实） |

### B. lead-verify 的 43 → 41（baseline O2）

README.md:700 与 README_zh.md:584 由「43 harmless extra spawns」/「43 条」改为 **41**。
依据：本机实跑 `node .planning/2026-11-20-rtk-parity/lead-verify.mjs` →
`用例总数: 113 / 不变式违规: 0 / 多一次 spawn: 41 / RESULT: 不变式成立`。

### C. system 族清单补 `nix search`（T1 第 10 项）

README.md:64 与 README_zh.md:59 的 system 族行末追加：
`nix search`（只匹配 `nix [flags] search`；`nix build`/`nix eval`/`nix shell` 仍 exit 1 不改写，rtk 1.3.0 新增）。
**族数 12 一字未改**（README.md:37/44-46、README_zh.md:35/41-43），依据 T1 附 1：`src/cmds/` 目录两版完全相同，
1.3.0 只在 `system` 族内新增 `nix_cmd` 模块，不是新族。

### D. 统计读数章节补 `-f json` 限定（T1 第 9 项）

README.md:504-507 / README_zh.md:421-423：原写「`-f json` 也只有 `summary` 一块」，在 1.3.0 下不准确。
改为「裸 `-f json` 只有 `summary` 一块（8 个字段，1.3.0 未变）；`-f json --history` 会额外输出
`output_accounting`、`commands[]` 与 `recall_events[]`，后两者各限 100 行——插件刻意直读表，不受该截断影响」。

### E. 验证章节的 E1a 描述

README.md:585-586 / README_zh.md:488：原文把 E1a 写成「isRtkInvocation unit checks」（与实际不符，
E1a 一直是「以 - 开头的命令（假 rtk）」），改为「leading-dash commands (fake rtk, plus the
every-call-carries-`--` guard)」/「以 - 开头的命令（假 rtk，含「每次调用都带 --」全量守护）」。
组数仍写 16（A/B/C/C2/D/D2/E0/E1a/E1b/E/F/G/H/I/J/K），项数仍以末尾统计行为准，未硬编码数字。

---

## 三、README 标题对应核对

`grep -n '^## ' README.md README_zh.md` → **各 13 个 `##`**，顺序一一对应；
`grep -n '^### ' README.md README_zh.md` → **各 3 个 `###`**，顺序一一对应
（`###` 分别落在「支持的命令族」「工作原理」两个 `##` 之下，中英一致）。合计各 16 个标题。

| # | README.md | README_zh.md |
|---|---|---|
| 1 | :41 ## Supported command families | :38 ## 支持的命令族 |
| 2 | :76 ### Transparent prefixes rtk peels through | :69 ### rtk 会穿透的透明前缀 |
| 3 | :101 ## Compatibility | :91 ## 兼容性验证 |
| 4 | :215 ## Requirements | :179 ## 环境要求 |
| 5 | :231 ## rtk version compatibility | :193 ## rtk 版本兼容性 |
| 6 | :314 ## How It Works | :261 ## 工作原理 |
| 7 | :347 ### Failure safety | :292 ### 失败安全语义 |
| 8 | :371 ### Key Design Decisions | :313 ### 关键设计决策 |
| 9 | :435 ## Install / Uninstall | :362 ## 安装 / 卸载 |
| 10 | :492 ## Stats readout (below the composer) | :410 ## 统计读数（对话框下方） |
| 11 | :531 ## Disabling | :442 ## 禁用 |
| 12 | :544 ## Known limitations | :454 ## 已知局限 |
| 13 | :573 ## Verification | :479 ## 验证 |
| 14 | :636 ## Behavioural parity | :531 ## 行为对拍（parity） |
| 15 | :706 ## File Layout | :588 ## 文件结构 |
| 16 | :724 ## License | :606 ## License |

（`## License` 中英同名是既有状态，未动。）

---

## 四、自验：两次测试 + 三类实跑证据

### 测试（各自独占跑，无并发 rtk 进程）

```
$ RTK_TEST_FAST=1 node test.js
总计 379 项：通过 379 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS                      (exit 0)

$ node test.js
总计 616 项：通过 616 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS                      (exit 0)
```

基线 378 / 615 → 现 379 / 616，均 ≥ 基线；新增 1 项即全量守护断言。
T3 记录的 5 条 FAIL 已全部转绿。

### 对拍脚本（本机实跑，串行）

```
$ node .planning/2026-11-20-rtk-parity/probe-parity.mjs | grep 总用例
总用例: 47 | 分歧(漏改写): 0

$ node .planning/2026-11-20-rtk-parity/lead-verify.mjs | tail -3
用例总数: 113
不变式违规(插件跳过但 rtk 会改写): 0
多一次 spawn(插件不跳但 rtk 无改写,无害): 41
RESULT: 不变式成立
```

→ 证实 README 的 43 应为 41（baseline O2 成立），47/0 与 113/0 未退化。

### rtk 1.3.0 逐条复测（用于支撑「表行完全相同」的措辞）

前缀表 6 行（全部与 README 记载一致）：

```
"uv run pytest"        -> exit=3  uv run rtk pytest
"timeout 30 git status"-> exit=3  timeout 30 rtk git status
"time git status"      -> exit=3  time rtk git status
"nice git status"      -> exit=3  nice rtk git status
noglob/command/builtin/exec/nocorrect git status -> exit=3  各自保留前缀 + rtk
"direnv exec . git status" -> exit=1  无输出
```

恒等守卫表 5 行（全部一致）：

```
"RTK git status"    -> exit=1
"./rtk git status"  -> exit=1
"rtk.exe git status"-> exit=1
"  rtk git status"  -> exit=3  "rtk git status"（trim 后命中守卫）
```

已知局限各条（全部一致）：`npm test`/`pnpm test` exit 1；`dotnet build` exit 3 → `rtk dotnet build`、
`dotnet test` exit 1；`vitest run` exit 3 → `rtk vitest`；`ls | wc -l`、`git log | wc -l`、
`git status |& git log`、`{ git status; }`、`( git status )`、`cat -v f.txt` 全部 exit 1；
`cat -n f.txt` → `rtk read -n f.txt`；`git status | head -5` → `rtk git status | head -5`；
`git status 2>&1` → `rtk git status 2>&1`；`git status > out.txt`、`echo $(git status)`、
`sudo ls`、`Get-ChildItem`、`echo hi`、`gh pr list --json number` 全部 exit 1。

nix 路由（支撑 §C 的措辞）：

```
"nix search nixpkgs hello" -> exit=3  rtk nix search nixpkgs hello
"nix build"                -> exit=1  无输出
"nix eval nixpkgs#hello"   -> exit=1  无输出
```

---

## 五、判断不准 / 刻意保留原样的地方（待 lead 确认）

1. **静态 PE 取证（README.md:641、README_zh.md:537）的 sha256 与 18,560,000 字节**：只补了「未对 1.3.0
   重跑」的说明，**没有更新摘要与字节数**。要对 1.3.0 的 `rtk.exe` 重新取证需要重跑 REA，超出本任务范围，
   且 baseline 的 O1 只要求版本号口径，故保留原样并显式标注。
2. **`registry.rs:832/:2004` 两处旧行号（README.md:647-648、README_zh.md:542）**：这是「上游源码定点」
   一路的 1.2.1 行号。T1 已给出 1.3.0 的 `:1050`/`:2224`，但该段整体叙述是 2026-11-20 的
   `origin/develop` 快照（`dev-1.2.0-rc.620-147-g24ff2267`），改成 1.3.0 行号会与该快照自相矛盾。
   **保留 1.2.1 行号**；1.3.0 行号已写进上面新增的版本表行，两处并存不冲突。
3. **「`Cargo.toml` 仍写 0.49.0 / CHANGELOG 止于 0.49.0 / develop 领先 147 提交」整段**（README.md:293-303、
   README_zh.md:243-253）：属 2026-11-20 的时点叙述，v1.3.0 已发布为正式 tag，这段的「三套编号轨」
   论证在新时点可能不再成立。**未改**，因为改写需要重新核对上游 `Cargo.toml`/`CHANGELOG`/`git describe`，
   属新取证而非对齐，且原文已明确标注 2026-11-20 的时点。建议 T5 终审时按新快照复核或整段改为历史附录。
4. **README.md:296-300 / README_zh.md:249-253 的「local 1.2.1 已实现完整契约」**：本机现在是 1.3.0，
   这句在字面上已经过时，但它属于第 3 条的同一段时点叙述，故一并保留。
5. **`test.js` 的 E1b 成因取证与 `realRewrite` 的 oracle 形态**：按任务要求保留，未加 `--`。
   若将来把 `realRewrite` 也改成带 `--`，会失去「插件侧带 -- / oracle 侧不带 --」的交叉验证，
   建议长期保持现状。
6. **`README.md:585-586` / `README_zh.md:488` 的 E1a 描述**：原文与实际不符（写成纯函数单测），
   我按实际内容改了。这属于超出 O1/O2/O3 的顺手修正 —— 若 lead 认为应严格限定在漂移清单内，
   可回退这一处，不影响任何测试。
