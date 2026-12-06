# 更新、回退与配置恢复

器灵以 `.tgz` 安装包分发，未发布到 npm。安装、升级或移除前，先**完全退出对应 DSH Host**（含托盘），操作完成后重新启动。

## 升级到新版本

推荐用仓库自带脚本，它会先预检再安装，最后校验版本：

```powershell
# 只检查，不安装
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1 -Check

# 检查并安装（DSH 仍在运行会等待 20 秒后拒绝）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1
```

也可以手动执行同一 profile 的 `add`：

```powershell
# 官方桌面端：必须使用应用自带的 dsh（安装目录 resources/runtime/cli/bin/dsh.cmd）
& "<DSH 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "<新版本 tgz 路径>"

# WebUI
dsh plugin --profile web add "<新版本 tgz 路径>"
```

`add` 会替换同一 profile 里的旧版本；设置保存在 profile 的 `cordis.patch.yml`，升级后仍然有效。

## 设置页「安装与升级」

设置页会显示三条信息：**当前加载版本**（进程内）、**已安装版本**（profile 磁盘上）、**目标版本**（本包 `package.json`），并给出状态：

| 状态 | 含义 | 处理 |
| --- | --- | --- |
| 可以安装 | 没有相关进程，磁盘版本 ≠ 目标版本 | 可执行升级 |
| 需先退出 DSH | DSH 或 Helper 仍在运行 | 退出托盘后再装，否则 Windows 报 `EPERM` |
| 已是最新 | profile 已是目标版本 | 无需重复安装 |
| （蓝字提示）需要重启 | 磁盘上的版本比运行中的新 | 重启 DSH 即可生效 |

面板里的命令可直接复制。`scripts/upgrade.ps1` 与面板共用同一份判定逻辑（`src/install-guard.js`）。

## 回退

先把旧版 `.tgz` 准备好（例如 `~/.dsh/plugin-packages/` 里较早的文件或 GitHub Release 的 Assets），完全退出 DSH 后：

```powershell
& "<DSH 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "<旧版本 tgz 路径>"
```

插件本身没有数据库迁移，回退只需重装旧包；账本与历史文件留在 `~/.dsh/storages/dsh-qiling/`，旧版本读不懂新字段时会忽略，不会损坏。

## 移除

```powershell
# 官方桌面端
& "<DSH 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop remove dsh-qiling

# WebUI
dsh plugin --profile web remove dsh-qiling
```

数据目录（`~/.dsh/storages/dsh-qiling/`、`~/.dsh/dsh-qiling/`、`%LOCALAPPDATA%\dsh-qiling\`）不会自动删除，需要时手动清理。

## 从 dsh-dafeiyu 迁移

改名前的插件是 `dsh-dafeiyu`。两者是独立的插件：同时安装会各启动一个角色。迁移步骤：

1. 完全退出 DSH；
2. 从 profile 移除 `dsh-dafeiyu`（`plugin --profile desktop remove dsh-dafeiyu`）；
3. 安装 `dsh-qiling`；
4. 需要保留旧账本时，把 `~/.dsh/storages/dsh-dafeiyu/` 复制到 `~/.dsh/storages/dsh-qiling/`（`usage.json`、`history.json` 格式兼容）。

设置不会自动迁移：旧配置写在 `cordis.patch.yml` 的 `dsh-dafeiyu` 段，新插件读自己的 `dsh-qiling` 段，首次启动使用默认值，需要在新设置页重新调整（通常只需调角色大小）。

## Windows `EPERM`

`EPERM` 几乎总是因为 DSH 或 Helper 还在运行、占用了插件目录。处理顺序：托盘退出 → 任务管理器确认 `DeepSeek Harness.exe` 与 `dsh-qiling-helper` 都已结束 → 再执行安装。`scripts/upgrade.ps1` 会替你做这项检查。
