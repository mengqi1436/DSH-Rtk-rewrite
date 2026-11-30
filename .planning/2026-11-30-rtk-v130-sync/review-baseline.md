# DSH-Rtk-rewrite 终审基线清单（v1.3.0 同步前）

- 记录人：baseline-reviewer（teammate）
- 记录时间：2026-11-30 20:4x（Asia/Shanghai）
- 用途：T5 独立审查与集成验收（task-5）的唯一对照基线。**本文件只记录事实，不含改动。**
- 采集方式：全量读源码 + 实跑测试 + 实跑对拍脚本；所有数字均为本机实测。

---

## 一、仓库基线事实

### 1.1 git 基线

```
$ git rev-parse --abbrev-ref HEAD; git rev-parse --short HEAD
main
656012d
$ git log --oneline -5
656012d chore(release): 1.1.14 [skip ci]
43abffa 修复(rtk): 恒等守卫对齐 rtk 1.2.1 真实行为
9ba22eb chore(release): 1.1.13 [skip ci]
8fa8bbe 修复(依赖): 对齐 rtk 1.2.1 与 dsh 0.2.2-rc.5
dc3ec7f chore(release): 1.1.12 [skip ci]
```

工作区状态（**未提交**，v1.2.0 统计读数改动仍在工作区）：

```
$ git status --porcelain
 M README.md
 M README_zh.md
 M cordis.patch.yml
 M index.js
 M package.json
 M test.js
?? .v130-body.md
?? client/
?? lib/
```

> 关键事实：`lib/`（stats.js / http.js / stats-plugin.js）与 `client/client.js` 仍是**未跟踪**目录；
> `package.json` 的 version 已是 `1.2.0`（package.json:3），但 HEAD 停在 1.1.14 的 release 提交。
> 任何「改动量统计」必须以工作区为基准，不能以 HEAD 为基准。

### 1.2 文件与行数

| 文件 | 行数 | 说明 |
|---|---|---|
| index.js | 390 | shell executor（class 形态 cordis 插件） |
| lib/stats.js | 124 | 读 rtk history.db（node:sqlite，只读，fail-open） |
| lib/http.js | 83 | `/rtk-stats/api` 路由处理 |
| lib/stats-plugin.js | 52 | 统计路由的 `{inject, apply}` 插件 |
| client/client.js | 202 | composer dock 读数（`__ModuleLoader__` 单文件模块） |
| test.js | 1671 | 零依赖验证套件 |
| cordis.patch.yml | 30 | bundle patch |
| package.json | 68 | |
| README.md | 717 | 英文 |
| README_zh.md | 603 | 中文 |

### 1.3 index.js 结构坐标（终审定位用）

| 符号 | 行号 |
|---|---|
| 顶部设计注释块 | index.js:1-50 |
| `export function resolveCorePackage` | index.js:59 |
| `export function dshPackageJsonCandidates` | index.js:89 |
| `const REWRITE_TIMEOUT_MS = 5000` | index.js:148 |
| `const RTK_BIN = process.env.RTK_BIN \|\| 'rtk'` | index.js:149 |
| `export function isRtkInvocation` | index.js:272 |
| `export default class RtkShellExecutor` | index.js:361 |
| `async execute(spec)` | index.js:362 |
| `if (process.env.RTK_DISABLED === '1')` | index.js:365 |
| `if (isRtkInvocation(spec.command))` | index.js:367 |
| `return super.execute({ ...spec, command: rewritten })` | index.js:386 |
| `return super.execute(spec)`（兜底） | index.js:388 |

### 1.4 环境

```
$ rtk --version        → rtk 1.3.0
$ node --version       → v26.13.0
$ where rtk            → C:\Users\Sjc\.local\bin\rtk.exe
```

> **注意**：rtk 已被 task-2（rtk-upgrader）升级到 **1.3.0**，而 README 与 index.js 注释里
> 的实测版本号仍写 **1.2.1**（见 §四 观察项 O1）。

---

## 二、测试基线（实跑，两遍）

### 2.1 FAST 模式（CI 门禁模式）

```
$ RTK_TEST_FAST=1 node test.js
── A. rewrite 退出码契约  [32/32]
── B. rtk 缺失（ENOENT）  [5/5]
── C. 递归防护  [54/54]
── C2. 恒等守卫对拍（真 rtk）  [1/1]
── D. 失败安全  [35/35]
── D2. 同步异常（catch 分支）  [4/4]
── E0. 执行失败必须上抛（P0-1）  [13/13]
── E1a. 以 - 开头的命令（假 rtk，任何环境都跑）  [44/44]
── E1b. 以 - 开头的命令（真 rtk）  [1/1]
── E. 纯函数单测  [90/90]
── F. 复合命令与管道（真 rtk）  [1/1]
── G. 命令族冒烟（真 rtk）  [1/1]
── H. 模块契约  [23/23]
── I. 多端 bash 执行器  [22/22]
── J. 统计模块  [40/40]
── K. 客户端读数模块  [12/12]
总计 378 项：通过 378 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS
```

**FAST 基线：16 组 / 378 项 / 全通过。**

### 2.2 全量模式（含真 rtk）

```
$ node test.js
── A. rewrite 退出码契约  [32/32]
── B. rtk 缺失（ENOENT）  [5/5]
── C. 递归防护  [54/54]
── C2. 恒等守卫对拍（真 rtk）  [97/97]
── D. 失败安全  [35/35]
── D2. 同步异常（catch 分支）  [4/4]
── E0. 执行失败必须上抛（P0-1）  [13/13]
── E1a. 以 - 开头的命令（假 rtk，任何环境都跑）  [44/44]
── E1b. 以 - 开头的命令（真 rtk）  [33/33]
── E. 纯函数单测  [90/90]
── F. 复合命令与管道（真 rtk）  [42/42]
── G. 命令族冒烟（真 rtk）  [69/69]
── H. 模块契约  [23/23]
── I. 多端 bash 执行器  [22/22]
── J. 统计模块  [40/40]
── K. 客户端读数模块  [12/12]
总计 615 项：通过 615 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS
```

**全量基线：16 组 / 615 项 / 全通过。**

> 采集陷阱（已踩过一次，记下来）：全量与其它 rtk 进程并发时会 `spawn EBUSY`
> （`test.js:321` 的 `execFile`），进程以 exit 1 崩掉、无统计行。**全量必须独占跑**。

### 2.3 分组定义坐标（test.js）

| 组 | 常量 | 行号 |
|---|---|---|
| A | `G_A` | test.js:357 |
| B | `G_B` | test.js:510 |
| C | `G_C` | test.js:525 |
| C2 | `G_C2` | test.js:608 |
| D | `G_D` | test.js:729 |
| D2 | `G_D2` | test.js:801 |
| E0 | `G_E0` | test.js:826 |
| E1a | `G_E1` | test.js:895 |
| E1b | `G_E1B` | test.js:936 |
| E | `G_E` | test.js:978 |
| F | `G_F` | test.js:1102 |
| G | `G_G` | test.js:1180 |
| H | `G_H` | test.js:1225 |
| I | `G_I` | test.js:1291 |
| J | `G_J` | test.js:1367 |
| K | `G_K` | test.js:1510 |

断言调用点计数：`grep -c '^\s*\(check\|eq\|checkDivergence\)(' test.js` = **228**；
含非行首调用 `grep -c '\bcheck(\|\bcheckDivergence(\|\beq('` = **235**。
（循环内一条调用点会展开成多项，所以调用点数 ≠ 项数；项数只以末尾统计行为准。）

### 2.4 FAST 语义（不可破坏的约定）

test.js:19-21 的注释即约定：`RTK_TEST_FAST=1` 跳过需要真 rtk 的组（C2 / F / G / E1b），
CI runner 没有 rtk，**CI 必须跑 FAST**；新增真 rtk 用例一律归入 C2/F/G/E1b 并先判 FAST。
实测表现：FAST 下 C2/E1b/F/G 各只留 **1 项占位**（test.js:610、938、1104、1197）。

---

## 三、README 基线

### 3.1 标题数量

| 文件 | `#` | `##` | `###` |
|---|---|---|---|
| README.md | 2（README.md:1 标题 + README.md:16 代码块内注释行） | **13** | **3** |
| README_zh.md | 2（README_zh.md:1 + README_zh.md:15） | **13** | **3** |

> 说明：`grep '^# '` 会命中代码块里的 `# Even compound commands...`（README.md:16）
> 与 `# 连复合命令也能逐段改写：`（README_zh.md:15），它们**不是**标题。真正的一级标题各 1 个。

### 3.2 `##` 标题一一对应（13 对）

| # | README.md | README_zh.md |
|---|---|---|
| 1 | :41 Supported command families | :38 支持的命令族 |
| 2 | :100 Compatibility | :91 兼容性验证 |
| 3 | :214 Requirements | :179 环境要求 |
| 4 | :229 rtk version compatibility | :193 rtk 版本兼容性 |
| 5 | :311 How It Works | :260 工作原理 |
| 6 | :432 Install / Uninstall | :361 安装 / 卸载 |
| 7 | :489 Stats readout (below the composer) | :409 统计读数（对话框下方） |
| 8 | :525 Disabling | :439 禁用 |
| 9 | :538 Known limitations | :451 已知局限 |
| 10 | :567 Verification | :476 验证 |
| 11 | :629 Behavioural parity | :528 行为对拍（parity） |
| 12 | :697 File Layout | :583 文件结构 |
| 13 | :715 License | :601 License |

### 3.3 `###` 标题一一对应（3 对）

| # | README.md | README_zh.md |
|---|---|---|
| 1 | :76 Transparent prefixes rtk peels through | :69 rtk 会穿透的透明前缀 |
| 2 | :344 Failure safety | :291 失败安全语义 |
| 3 | :368 Key Design Decisions | :312 关键设计决策 |

### 3.4 README 里的「硬数字」（改动后必须同步）

| 断言 | 位置 |
|---|---|
| 测试 16 组 | README.md:570、README.md:710、README_zh.md:479、README_zh.md:596 |
| I 组 22 项 | README.md:32、README_zh.md:30 |
| 12 个命令族 | README.md:37、README_zh.md:42、README_zh.md:491 |
| 62 个 TOML 过滤器 | README.md:306、README_zh.md:61、README_zh.md:256 |
| parity 47 条 / 0 分歧 | README.md:666、README.md:679、README_zh.md:557、README_zh.md:568 |
| lead-verify 113 条 / 0 违规 / 43 次多余 spawn | README.md:693-695、README_zh.md:579-581 |
| rtk 实测版本 1.2.1 | README.md:82/240/247/549/558/638/672、README_zh.md:74/209/460/467/536/561 |

> **lead-verify 的 43 与实测 41 已经不一致**（见 §四 O2）。

### 3.5 README 引用的可复现脚本

- `.planning/2026-11-20-rtk-parity/probe-parity.mjs`（README.md:663、README_zh.md:554）
- `.planning/2026-11-20-rtk-parity/lead-verify.mjs`（README.md:693、README_zh.md:579）
- `.planning/2026-11-20-rtk-parity/rtk-rewrite-behavior-spec.md`（README.md:656、README_zh.md:548）

### 3.6 对拍脚本基线读数（本机实跑）

```
$ node .planning/2026-11-20-rtk-parity/probe-parity.mjs
总用例: 47 | 分歧(漏改写): 0

$ node .planning/2026-11-20-rtk-parity/lead-verify.mjs
用例总数: 113
不变式违规(插件跳过但 rtk 会改写): 0
多一次 spawn(插件不跳但 rtk 无改写,无害): 41
RESULT: 不变式成立
```

---

## 四、package.json 基线

### 4.1 `dsh` 段全文（package.json:53-63）

```json
"dsh": {
  "bundle": {
    "patch": "./cordis.patch.yml"
  },
  "client": {
    "inject": [
      "@deepseek-ai/dsh-client-locale"
    ],
    "platform": "web"
  }
}
```

### 4.2 其他关键字段

| 字段 | 值 | 行号 |
|---|---|---|
| name | `dsh-pwsh-rtk-rewrite` | package.json:2 |
| version | `1.2.0` | package.json:3 |
| type | `module` | package.json:5 |
| exports | `.`→./index.js、`./client`→./client/client.js、`./lib/stats-plugin.js`→./lib/stats-plugin.js、`./package.json` | package.json:6-11 |
| files | index.js, lib, client, cordis.patch.yml, README.md, README_zh.md | package.json:12-19 |
| engines.node | `>=20` | package.json:44-46 |
| peerDependencies | bash-sandbox `>=0.2.0-rc.1 <0.3.0-0`；pwsh-sandbox `>=0.0.1-rc.1 <0.1.0 \|\| >=0.1.0-rc.1 <0.2.0-0 \|\| 0.1.7-rc.2 \|\| >=0.2.0-rc.1 <0.3.0-0` | package.json:47-50 |
| peerDependenciesMeta | 两者 optional: true | package.json:51-58 |
| devDependencies | cordis 4.1.0、dsh-pwsh-sandbox 0.2.2-rc.5 | package.json:64-67 |

### 4.3 cordis.patch.yml 结构基线

```
:1-7   头部注释（说明「平台自己那一行必须 disable，不能并存」）
:8-9   - id: pwsh-sandbox / disabled: true
:11-12 - id: bash-sandbox / disabled: true
:14     - insert:
:16-19    rtk-pwsh-shell  (name: dsh-pwsh-rtk-rewrite, disabled: !!js process.platform !== 'win32')
:21-24    rtk-bash-shell  (name: dsh-pwsh-rtk-rewrite, disabled: !!js process.platform === 'win32')
:27-30    rtk-stats       (name: dsh-pwsh-rtk-rewrite/lib/stats-plugin.js)
```

**insert 三行齐全**：`rtk-pwsh-shell`、`rtk-bash-shell`、`rtk-stats`。

---

## 五、终审不变量清单（16 条）

每条格式：**不变量 → 判据 → 一条验证命令**。全部以本文件 §一~§四 的数字为基线。

### I1 既有断言不得删（项数只增不减）

- 判据：全量 ≥ **615** 项、FAST ≥ **378** 项；失败数与「与契约不一致」数必须为 0。
- 验证：
  ```bash
  node test.js 2>&1 | grep '总计'          # 期望：总计 N 项：通过 N / 失败 0 / 与契约不一致 0，N >= 615
  RTK_TEST_FAST=1 node test.js 2>&1 | grep '总计'   # 期望 N >= 378
  ```

### I2 分组数不得减少，组名与顺序不得改动

- 判据：16 组，顺序 A→B→C→C2→D→D2→E0→E1a→E1b→E→F→G→H→I→J→K。
- 验证：
  ```bash
  grep -c "const G_[A-Z0-9]* = '" test.js                    # 期望 16
  RTK_TEST_FAST=1 node test.js 2>&1 | grep '^── ' | sed 's/ .*//' | tr '\n' ' '   # 期望顺序同上
  ```

### I3 FAST 与全量两条路径都必须 ALL PASS

- 判据：两条命令末尾都是 `RESULT: ALL PASS`，且全量必须**独占跑**（并发会 spawn EBUSY）。
- 验证：
  ```bash
  RTK_TEST_FAST=1 node test.js 2>&1 | tail -3
  node test.js 2>&1 | tail -3      # 单独跑，不要和其它 rtk 进程并行
  ```

### I4 README 中英标题一一对应且数量不变

- 判据：两文件 `##` 各 13、`###` 各 3，且逐条语义对应（顺序一致）。
- 验证：
  ```bash
  for f in README.md README_zh.md; do echo -n "$f "; grep -c '^## ' $f; grep -c '^### ' $f; done
  # 期望：README.md 13 3 / README_zh.md 13 3
  ```
  对应关系以 §3.2 / §3.3 的表为准逐行核对。

### I5 cordis.patch.yml 三行 insert 齐全 + 平台 guard 互斥

- 判据：`rtk-pwsh-shell`/`rtk-bash-shell`/`rtk-stats` 都在；两条 guard 严格互补
  （`!== 'win32'` 与 `=== 'win32'`）；原有 `pwsh-sandbox`/`bash-sandbox` 仍 disabled。
- 验证：
  ```bash
  grep -c 'id: rtk-' cordis.patch.yml        # 期望 3
  grep -n "disabled: !!js process.platform" cordis.patch.yml   # 期望 2 行，符号相反
  grep -n -A1 'id: \(pwsh\|bash\)-sandbox' cordis.patch.yml   # 期望各自紧跟 disabled: true
  ```

### I6 客户端 API 前缀与后端路由常量一致

- 判据：`/rtk-stats/api` 三处字面量必须一致（client 常量、stats-plugin 的 ROUTE_PREFIX、http.js 注释/端点）。
- 验证：
  ```bash
  grep -n "rtk-stats/api" client/client.js lib/stats-plugin.js lib/http.js
  # client/client.js:24  const API = "/rtk-stats/api";
  # lib/stats-plugin.js:18  export const ROUTE_PREFIX = '/rtk-stats/api';
  ```

### I7 package.json 的 dsh 段与 exports/files 不得变形

- 判据：`dsh.bundle.patch === './cordis.patch.yml'`；`dsh.client.platform === 'web'`；
  `dsh.client.inject` 只含 `@deepseek-ai/dsh-client-locale`（长度 1）；exports 暴露
  `./client` 与 `./lib/stats-plugin.js`；files 含 `index.js`/`lib`/`client`。
- 验证：
  ```bash
  node -e "const p=require('./package.json');console.log(JSON.stringify(p.dsh),Object.keys(p.exports),p.files)"
  ```

### I8 index.js 顶部设计注释必须与 execute() 实际行为一致

- 判据：注释声称「只有 rewrite 失败 fail-open；super.execute 的异常原样上抛」
  （index.js:33-37）↔ 代码 index.js:362-389 的 try 只包 `rtkRewrite`；E0 组 13 项全绿。
- 验证：
  ```bash
  sed -n '30,40p;361,390p' index.js      # 注释与实现逐句对照
  RTK_TEST_FAST=1 node test.js 2>&1 | grep -A2 'E0\.'
  ```

### I9 注释/文档里引用的行号与版本必须与当前文件一致

- 判据：`index.js:NNN` 这类交叉引用指向的行号内容必须仍是它声称的东西；rtk 版本号引用必须
  与 `rtk --version` 一致或明确标注为「历史实测版本」。
- 验证：
  ```bash
  grep -rn 'index\.js:[0-9]\+' test.js README.md README_zh.md | head
  grep -rn 'rtk 1\.[0-9]\.[0-9]' README.md README_zh.md index.js | wc -l
  rtk --version
  ```

### I10 行为对拍结果不得退化

- 判据：probe-parity **47 条 / 0 分歧**；lead-verify **113 条 / 0 违规**。
- 验证：
  ```bash
  node .planning/2026-11-20-rtk-parity/probe-parity.mjs 2>&1 | grep '总用例'
  node .planning/2026-11-20-rtk-parity/lead-verify.mjs 2>&1 | tail -3
  ```

### I11 FAST 语义不得破坏：真 rtk 组必须有 FAST 占位

- 判据：FAST 下 C2/E1b/F/G 各恰好 1 项（占位断言），不能变成 0 项（0 项意味着该组在 CI 里消失）。
- 验证：
  ```bash
  RTK_TEST_FAST=1 node test.js 2>&1 | grep -E '── (C2|E1b|F|G)\.'   # 期望各 [1/1]
  ```

### I12 单命令不得双重提交（无重复执行）

- 判据：恒等输出、失败路径、沙箱异常三种情况下 `super.execute` 只被调用 1 次；
  取消场景原命令执行 0 次。
- 验证：
  ```bash
  RTK_TEST_FAST=1 node test.js 2>&1 | grep -E '只调用一次 super\.execute|执行 1 次|执行次数为 0|命令只执行 1 次'
  ```

### I13 改写后 spec 字段必须原样透传

- 判据：`workdir`/`timeoutMs`/`env`/`stdin`/`signal`/`sandboxPolicy`（+ pwsh 侧 `extra`）逐字段相等。
- 验证：
  ```bash
  RTK_TEST_FAST=1 node test.js 2>&1 | grep -c '原样透传'   # 期望 >= 12（D 组 7 + I 组 5）
  ```

### I14 递归防护红线：绝不产生 `rtk rtk`，且含 rtk 子句的复合命令仍要交给 rtk

- 判据：C 组 54 项全绿；`ls -la && rtk git status` 必须 spawn 一次 rtk 且首段被改写。
- 验证：
  ```bash
  RTK_TEST_FAST=1 node test.js 2>&1 | grep -A60 '── C\. 递归防护' | grep -E 'FAIL|反例'
  ```

### I15 统计读数链路的三处契约不得单边改动

- 判据：`lib/http.js` 的端点集合（health / summary）、405 + `Allow: GET, HEAD`、
  `Cache-Control: no-store`、连接栅栏 401/403 透出；`client` 的席位 id `rtk-stats`、`order: 5`、
  `inject: ['slots','locale']`；三者与 README §3.4 的描述一致。
- 验证：
  ```bash
  RTK_TEST_FAST=1 node test.js 2>&1 | grep -E '── (J|K)\.'
  grep -n "order: 5\|id: \"rtk-stats\"\|Allow'\|no-store" client/client.js lib/http.js
  ```

### I16 改动范围不得越界（只读基线的执行方式）

- 判据：终审时 `git status --porcelain` 相对 §1.1 只应多出任务允许的文件；
  `.planning/` 下的历史报告不得被改写。
- 验证：
  ```bash
  git status --porcelain
  git diff --stat
  ```

---

## 六、采集时已观察到的可疑漂移（预置观察，不作结论）

这些是**基线记录当时就已存在**的现象，终审时若仍未处理应作为发现上报；若 T3/T4 已顺带修掉，
则需在报告中说明「已修」。

| # | 现象 | 证据 | 影响 |
|---|---|---|---|
| O1 | 本机 rtk 已是 **1.3.0**，但 README 与 index.js 注释里的实测版本号仍写 **1.2.1** | `rtk --version` → rtk 1.3.0；README.md:82/240/247/549/558/638/672、README_zh.md:74/209/460/467/536/561、index.js:215/294 | README 的「当前实测」表述与运行环境不符 |
| O2 | README 写 lead-verify「43 次多余 spawn」，实测 **41** | README.md:695「43 harmless extra spawns」、README_zh.md:581「43 条」；实跑 `lead-verify.mjs` → 41 | 数字漂移（无害，但属于 README 硬数字） |
| O3 | test.js:761 注释引用 `index.js:138` 作为 RTK_DISABLED 开关位置，实际在 **index.js:365** | test.js:761 vs index.js:365 | 交叉引用失效（行号漂移） |
| O4 | `lib/` 与 `client/` 仍未纳入 git 跟踪，但 package.json 的 files/exports 已引用它们 | `git status` 显示 `?? lib/`、`?? client/` | 若以 HEAD 为基准打 tarball 会缺文件；发布前必须提交 |
| O5 | package.json version `1.2.0` 与 HEAD 的 1.1.14 release 提交不一致 | package.json:3 vs `git log` | 版本推进的提交时机需在 T5 收尾确认 |

---

## 七、基线汇总（回复 lead 用的数字）

| 项目 | 数值 |
|---|---|
| 基线事实条目 | 5 组（git / 文件行数 / index.js 坐标 / 环境 / 依赖清单） |
| 测试组数 | **16** |
| FAST 项数 | **378**（全通过） |
| 全量项数 | **615**（全通过） |
| README `##` 标题 | 英 **13** / 中 **13**（一一对应） |
| README `###` 标题 | 英 **3** / 中 **3**（一一对应） |
| 终审不变量 | **16 条**（每条带验证命令） |
| 预置漂移观察 | 5 条（O1~O5） |
