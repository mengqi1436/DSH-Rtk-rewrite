# T2 本机 rtk 升级到 v1.3.0

- 执行时间：2026-11-30 20:46–20:48（Asia/Shanghai）
- 执行者：teammate `rtk-upgrader`（task-2）
- 结论：**升级成功，未回滚**。现役二进制 `/c/Users/Sjc/.local/bin/rtk.exe` 由 1.2.1 → 1.3.0，sha256 校验一致，9 条冒烟全部有真实记录。

## 1. 二进制与校验

| 项 | 值 |
| --- | --- |
| 现役路径 | `C:/Users/Sjc/.local/bin/rtk.exe` |
| 升级前 `--version` | `rtk 1.2.1`（exit 0） |
| 升级后 `--version` | `rtk 1.3.0`（exit 0） |
| 升级前 sha256 | `54a980783fc18816b51f2100d714fbe1c7ce1c3f9d88d65f38dd17ac849a0c25`（18560000 字节） |
| 升级后 sha256 | `fceb3207ac8c09f1a460d20fc3d8a1d80a6a5cf2c9d5c8b57abaff3d96435938`（18634752 字节） |
| zip 文件 | `rtk-x86_64-pc-windows-msvc.zip`，6992194 字节（与任务给定一致） |
| zip sha256（实测） | `350863b6a2ad31f6a359b4ce63a644e3fe859be6fd070dd0ea971b2bd4c0b971` |
| zip sha256（checksums.txt） | `350863b6a2ad31f6a359b4ce63a644e3fe859be6fd070dd0ea971b2bd4c0b971` |
| 校验结论 | **MATCH（一致）**，`SHA256_MATCH=YES`，放行替换 |

下载源（v1.3.0 release）：
- `https://github.com/rtk-ai/rtk/releases/download/v1.3.0/rtk-x86_64-pc-windows-msvc.zip`
- `https://github.com/rtk-ai/rtk/releases/download/v1.3.0/checksums.txt`

解压后目录内容：`rtk.exe`(18634752) / `LICENSE`(10946) / `LICENSE-ENGINE`(4368)。解压出的 rtk.exe 直接跑 `--version` 即 `rtk 1.3.0`，先在临时目录验证通过后才覆盖现役文件。

## 2. 备份与回滚路径

- 备份：`cp -p /c/Users/Sjc/.local/bin/rtk.exe /c/Users/Sjc/.local/bin/rtk.exe.bak-1.2.1`
- 备份校验：备份与升级前原件 sha256 完全相同（`54a98078…0c25`），18560000 字节，可执行（复制到 `/c/Users/Sjc/AppData/Local/Temp/rtk121.exe` 后 `--version` 回 `rtk 1.2.1`）。
- 回滚命令（本次未执行）：
  `cp -p /c/Users/Sjc/.local/bin/rtk.exe.bak-1.2.1 /c/Users/Sjc/.local/bin/rtk.exe`
- 注意：`rtk.exe.bak-1.2.1` 无 `.exe` 后缀，Git-Bash 直接执行会报 `cannot execute binary file`；回滚后若需立即验证，先 `cp` 成 `*.exe` 再跑。

## 3. 9 条冒烟：真实 exit code 与 stdout

冒烟脚本 `C:/Users/Sjc/AppData/Local/Temp/rtk-smoke.sh` 对每条命令都用**单引号整串作为单个 argv** 传给 `rtk rewrite`（`ARGC=3`，即 `rtk rewrite <整串>`），避免 bash 二次解析把管道/复合命令拆开。下表均为脚本实测值。

| # | 命令 | exit | stdout | stderr | 1.2.1 基线 |
| --- | --- | --- | --- | --- | --- |
| 1 | `rtk rewrite 'git status'` | **3** | `rtk git status` | 空 | 同（3） |
| 2 | `rtk rewrite 'ls \| wc -l'` | **1** | 空 | 空 | 同（1） |
| 3 | `rtk rewrite 'rtk git status'` | **3** | `rtk git status` | 空 | 同（3） |
| 4 | `rtk rewrite 'ls -la && rtk git status'` | **3** | `rtk ls -la && rtk git status` | 空 | 同（3） |
| 5 | `rtk rewrite 'sudo ls'` | **1** | 空 | 空 | 同（1） |
| 6 | `rtk rewrite -- '-h'` | **1** | 空 | 空 | 同（1） |
| 7 | `rtk gain -f json` | **0** | 见下 | 空 | 字段集合同 |
| 8 | `rtk gain --help` | **0** | 见下 | 空 | 仅 Usage 行二进制名不同 |
| 9 | 新增族 4 条 | 见下 | 见下 | 空 | 见下 |

### 3.1 第 7 条：`rtk gain -f json` 实际输出

```json
{
  "summary": {
    "total_commands": 20,
    "total_input": 8639,
    "total_output": 6582,
    "total_saved": 2057,
    "avg_savings_pct": 23.810626229887717,
    "total_time_ms": 362,
    "avg_time_ms": 21,
    "oversized_excluded": 0
  }
}
```

summary 字段全集 = `total_commands / total_input / total_output / total_saved / avg_savings_pct / total_time_ms / avg_time_ms / oversized_excluded`。与 1.2.1 逐字段一致（同一条统计记录，未新增字段）。

### 3.2 第 8 条：`rtk gain --help` 的 `--format` 可选值

```
-f, --format <FORMAT>  Output format: text, json, csv [default: text]
```

可选值 = **text / json / csv**。与 1.2.1 的 `gain --help` 做 `diff`，唯一差异是 `Usage: rtk.exe gain [OPTIONS]` 这一行的二进制名（1.2.1 副本叫 rtk121.exe），选项集合无变化。

### 3.3 第 9 条：新增族冒烟（4 条逐条实测）

| 子项 | 命令 | exit | stdout | 1.2.1 基线 |
| --- | --- | --- | --- | --- |
| 9a | `rtk rewrite 'terraform plan'` | **3** | `rtk terraform plan` | 同（3） |
| 9b | `rtk rewrite 'nix build'` | **1** | 空 | 同（1） |
| 9c | `rtk rewrite 'ansible-playbook site.yml'` | **3** | `rtk ansible-playbook site.yml` | 同（3） |
| 9d | `rtk rewrite 'tofu plan'` | **3** | `rtk tofu plan` | 同（3） |

**重要发现（与任务预设不同，如实记录）**：`nix build` 在 1.3.0 仍是 exit 1（不改写），1.2.1 也一样。1.3.0 的 nix 族只覆盖 `nix search`：

| 命令 | 1.3.0 | 1.2.1 |
| --- | --- | --- |
| `rtk rewrite 'nix search nixpkgs hello'` | **3**，输出 `rtk nix search nixpkgs hello` | **1**，无输出 |

也就是说 1.3.0 相对 1.2.1 在 rewrite 层面**唯一可观测的新增改写面**是 `nix search`。`nix build` 属于「passthrough」而非改写，插件对齐时不要把 `nix build` 当成改写族。

## 4. 版本间行为差异取证（1.2.1 vs 1.3.0）

用 1.2.1 备份副本（`/c/Users/Sjc/AppData/Local/Temp/rtk121.exe`）与 1.3.0 现役二进制做对照，命令族与帮助均实测。

### 4.1 顶层命令族

```
old_count=94  new_count=95
1.3.0 新增：nix
1.3.0 移除：（无）
```

### 4.2 `rewrite --help` 文本 diff（old → new）

```
7c7
< ... a construct RTK does not rewrite such as `$(...)` or a file redirect, or a deny rule matched inside a shell wrapper's script): ...
---
> ... a construct RTK does not rewrite such as `$(...)` or a file redirect, a deny rule matched inside a shell wrapper's script, or an ask seen only once a line continuation is joined): ...
15c15
< Exit 3 is still a rewrite, so `REWRITTEN=$(rtk rewrite "$CMD") || exit 0` drops it.
---
> Exit 3 is still a rewrite, so `REWRITTEN=$(rtk rewrite -- "$CMD") || exit 0` drops it.
```

两处都是契约文档变化，不是退出码变化：
1. exit 1 的成因清单新增「行续接合并后才出现的 ask 规则」。
2. 示例命令由 `rtk rewrite "$CMD"` 改为 **`rtk rewrite -- "$CMD"`**（带 `--` 分隔符）。这直接影响插件调用形式：命令串若以 `-` 开头，不带 `--` 会被当成选项解析。插件侧应统一用 `rtk rewrite -- "$CMD"`。

### 4.3 退出码语义（1.3.0 实测确认未变）

- **0**：打印改写结果，且 allow 规则覆盖链上每条命令。
- **1**：不打印、不改写（无等价、已无改写空间、配置排除、`$(...)`/文件重定向这类不处理的构造、wrapper 脚本内命中 deny、或行续接后才出现的 ask）。
- **2**：命中 deny，不打印；或打印一条消息（pipeline 规则拒绝/改道），按消息阻断。
- **3**：打印改写结果，但命中 ask 或 allow 未覆盖全部命令 → 采纳改写、审批交给宿主。

补充实测（1.3.0 单参数整串传入）：

| 命令 | exit | stdout |
| --- | --- | --- |
| `git status \| head -5` | 3 | `rtk git status \| head -5` |
| `git status && git diff` | 3 | `rtk git status && rtk git diff`（逐段改写） |
| `echo hi > out.txt` | 1 | 空（文件重定向不处理） |
| `cat $(ls)` | 1 | 空（`$(...)` 不处理） |
| `npm test` | 1 | 空（无改写） |
| `deno test` | 3 | `rtk deno test` |
| `go test ./...` | 3 | `rtk go test ./...` |
| `ls` / `ls -al` | 3 | `rtk ls` / `rtk ls -al` |
| `wc -l README.md` | 3 | `rtk wc -l README.md` |
| `docker ps` / `kubectl get pods` | 3 | `rtk docker ps` / `rtk kubectl get pods` |
| `terraform apply` | 1 | 空（1.2.1 同为 1） |
| `tofu plan -out=tfplan` | 3 | `rtk tofu plan -out=tfplan` |
| `ansible-playbook -i inv site.yml` | 3 | `rtk ansible-playbook -i inv site.yml` |

## 5. 对插件（T3/T4）的直接影响

1. `rewrite` 的调用形式应带 `--`：`rtk rewrite -- "$CMD"`（1.3.0 帮助已改为该写法）。
2. 退出码四值语义未变，插件现有「3 = 采纳改写」「1 = 原样执行」的映射仍然成立。
3. `nix` 是 1.3.0 新增的**顶层命令族**，但 rewrite 只对 `nix search` 生效；`nix build` 是 passthrough，不能写成改写断言。
4. `gain -f json` 的 summary 字段集与 1.2.1 完全一致，测试里可沿用现有断言；`--format` 仍是 text/json/csv。

## 6. 失败点与回滚

- 未发生需要回滚的失败。
- 过程内一处环境障碍（非契约问题）：本机 Git-Bash 无 `unzip`（`unzip: command not found`，exit 127），改用 `powershell.exe Expand-Archive` 解压成功（`expand_exit=0`）。解压在临时目录完成，未触及现役二进制。
- 覆盖现役二进制前，已在临时目录验证解压出的 rtk.exe 为 `rtk 1.3.0`；覆盖后 `rtk --version`（裸命令，走 PATH）同为 `rtk 1.3.0`，`which rtk` = `C:/Users/Sjc/.local/bin/rtk.exe`。

## 7. 产物清单

| 文件 | 说明 |
| --- | --- |
| `C:/Users/Sjc/.local/bin/rtk.exe` | 现役，1.3.0，18634752 字节 |
| `C:/Users/Sjc/.local/bin/rtk.exe.bak-1.2.1` | 回滚备份，1.2.1，18560000 字节 |
| `C:/Users/Sjc/AppData/Local/Temp/rtk130/rtk-x86_64-pc-windows-msvc.zip` | 下载的发布包，6992194 字节 |
| `C:/Users/Sjc/AppData/Local/Temp/rtk130/checksums.txt` | 官方校验清单 |
| `C:/Users/Sjc/AppData/Local/Temp/rtk130/unpack/rtk.exe` | 解压出的新二进制 |
| `C:/Users/Sjc/AppData/Local/Temp/rtk121.exe` | 1.2.1 副本，供对照 |
| `C:/Users/Sjc/AppData/Local/Temp/rtk-smoke.sh` | 单参数冒烟脚本 |

未触碰本仓库任何源码文件；仅写本报告。
