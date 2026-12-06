# 安全审计记录（2026-12-06）

对象：`dsh-qiling`（器灵）本地仓库 → 打包 → 安装前的核查。
方法：与上游发布版本做树级比对（git blob sha），再对第一方代码做网络/执行/凭据面扫描。

## 1. 与上游的关系

- 上游：[QCYTSN/dsh-dafeiyu](https://github.com/QCYTSN/dsh-dafeiyu)，MIT，v0.1.23 = commit `0843238`。
- 本地仓库 HEAD：`0c3977d`（器灵 = 改名 + 本地优化）。

| 项 | 数量 |
|---|---|
| 本地文件 | 3,637 |
| 上游文件 | 3,616 |
| **逐字节相同** | **3,542** |
| 改动 | 65 |
| 新增 | 30 |
| 删除 | 9 |

- **素材零改动**：`assets/` 下 3,453 个文件全部与上游同 sha（所有角色帧、音效、光标）。
- 删除的 9 个都是上游发布流水线：`publish.yml`、`push-release.ps1/sh`、`release-notes.mjs`、`ACCEPTANCE.md`、`GITHUB_TRIAGE.md`、`RELEASING.md` 及两张改名截图。本地分发改为 `pnpm pack` + `scripts/upgrade.ps1`。
- 改动的 65 个里，大部分是改名与文档；实质代码改动集中在 `src/*.js`、`lib/client.js`、`runtime/helper.py`。
- 新增的 30 个是本地功能：账本、用量历史、余额预警、插件自检、安装预检、画风锁。

## 2. 网络面

运行时只出现三类网络目标：

| 目标 | 用途 | 约束 |
|---|---|---|
| `127.0.0.1` / `[::1]` | 插件回环接口（9 条路由） | 仅本机；Host 必须是本机名；有 Origin 时必须同源 |
| `api.deepseek.com`（或用户自配 baseURL） | 余额查询 | 仅 https（本机例外）、禁 URL 内嵌凭据、`redirect: error`、固定 `/user/balance`、响应上限 32KB |
| `dsh.local` | 仅用于 `new URL()` 解析相对路径 | 不发请求 |

- 余额查询的 API key 只来自 DSH 凭据服务或环境变量，只发给用户自己配置的 provider。
- 无遥测、无远程配置、无 CDN、无自动更新下载。

## 3. 执行面

全部进程调用都是 `execFileSync`/`spawn` + 固定参数，**没有 `shell: true`**：

| 调用 | 参数 | 场景 |
|---|---|---|
| `tasklist` / `ps` | 固定 | 安装前进程自检 |
| `cmd.exe` | `/d /c echo %LOCALAPPDATA%` | 仅 WSL 下映射路径 |
| `wslpath` | 固定 | 同上 |
| helper 二进制 | 本地路径 + 固定开关 | 启动桌宠 |

- 无 `eval` / `new Function` / `innerHTML` / `document.write`（扫描 0 命中）。
- `runtime/helper.py` 无网络、无子进程；只通过 `QDesktopServices` 打开本机 WebUI 地址。
- 静态资源路由用 manifest 白名单校验 `frame` 参数，无路径穿越。
- 无 npm 生命周期钩子（`postinstall` 等）；依赖仅 3 个包，lockfile 带 sha512，且随包 vendor。

## 4. 二进制

| 文件 | 大小 | sha256 前缀 | 结论 |
|---|---|---|---|
| `runtime/bin/linux-x64/dsh-qiling-helper` | 77.8 MB | `3DB597CC` | 与 profile 内上游 `dsh-dafeiyu` 包中的同名二进制**完全一致**（仅改名） |
| `runtime/bin/win32-x64/dsh-qiling-helper.exe` | 46.99 MB | `D50BD0B8` | 本地重新构建（上游为 `E7118A33` / 46.99 MB） |

Windows Helper 的构建核查：

- 由 `scripts/build-helper.ps1` 用本机 Python + PyInstaller 构建，**脚本内无任何下载**；
- `runtime/*.py` 最后修改 10:50:15，exe 生成于 10:51:20 → 二进制晚于全部源码；
- 二进制内出现的唯一 URL 是 `schemas.microsoft.com`（Qt/Windows 清单），无 webhook / telegram / ngrok / pastebin 等关键字，无 `os.system` / `eval(` 字样。

**未闭环**：PyInstaller 非可复现构建，且本机当前没有 PySide6 + PyInstaller，无法当场重建比对。若要"源码↔二进制"完全闭环，需装齐依赖后重建一次并比对行为/哈希。

## 5. 打包内容

现有 `dsh-qiling-0.1.0.tgz` 3,559 条，结构：`assets/`（3,444）、`node_modules/`（3 个 vendored 包）、`native/macos/`（源码）、`docs/`、`runtime/bin/`（2 个二进制）、`scripts/`。无 `.build/`、无测试、无多余文件。

## 6. 结论与安装前清单

结论：**代码层面未发现后门或可疑外联；差异可核对、可回滚。** 残余风险只有一条：Windows Helper 是本地构建的未签名 PyInstaller 二进制，无法做密码学层面对应。

安装前建议：

1. 先 push（当时 `origin/main` 落后 1 个提交），保证 GitHub 上的就是你装的；
2. `tar -tzf <pkg>.tgz` 核对清单，确认无多余文件；
3. 想彻底闭环就重建 Helper 后比对；
4. 回滚：`dsh plugin --profile desktop add dsh-dafeiyu@0.1.23`。
