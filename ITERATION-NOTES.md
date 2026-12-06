# 器灵（dsh-qiling）· 版本与迭代说明

当前版本：**0.1.0**（2026-12-06）

本仓库源自 [QCYTSN/dsh-dafeiyu](https://github.com/QCYTSN/dsh-dafeiyu) 0.1.23，叠加本地九轮优化后改名为「器灵」，作为后续迭代的唯一基线。改名只换标识与文档，**角色素材与动画完全不变**（鲸尾女仆，16 组动作 / 3,444 帧 / 24fps）。

## 改名对照

| 项 | 旧（dsh-dafeiyu） | 新（dsh-qiling） |
| --- | --- | --- |
| 包名 / 插件 id | `dsh-dafeiyu` | `dsh-qiling` |
| 显示名 | 大肥鱼 | 器灵 |
| 设置命名空间 | `dsh-dafeiyu` | `dsh-qiling` |
| 回环接口 | `/plugins/dsh-dafeiyu/*` | `/plugins/dsh-qiling/*` |
| 环境变量 | `DSH_DAFEIYU_*` | `DSH_QILING_*` |
| 账本 / 历史 | `~/.dsh/storages/dsh-dafeiyu/` | `~/.dsh/storages/dsh-qiling/` |
| 布局 / 设置兜底 | `~/.dsh/dsh-dafeiyu/` | `~/.dsh/dsh-qiling/` |
| Helper 二进制 | `dsh-dafeiyu-helper` | `dsh-qiling-helper` |
| Helper 缓存 / 日志 | `%LOCALAPPDATA%\dsh-dafeiyu\` | `%LOCALAPPDATA%\dsh-qiling\` |
| 客户端模块 id | `dsh-dafeiyu` | `dsh-qiling` |
| macOS Bundle ID | `io.github.qcytsn.dsh-dafeiyu.helper` | `io.github.merlinho4399.dsh-qiling.helper` |

`legacy/dafeiyu/` 是上游历史素材归档，保持原名不动。

## 功能清单（全部继承并保留）

| 能力 | 实现位置 |
| --- | --- |
| 状态气泡 / 多任务卡片 / 待办进度 | `src/companion-reducer.js`、`runtime/helper.py` |
| 今日账本（消费 / 充值 / 平台调整，可补记改判） | `src/usage-ledger.js`、`/plugins/dsh-qiling/ledger` |
| 每轮消耗 + 峰谷定价 | `src/turn-cost.js` |
| 余额预警 / 今日预算提醒 | `src/alerts.js` |
| 插件自检 + 回环接口 | `src/diagnostics.js` |
| 用量历史 | `src/usage-history.js`、`/plugins/dsh-qiling/usage` |
| 自定义状态文案 | `src/status-copy.js`、`copyOverrides` |
| 吸附 / 左吸附翻转 | `runtime/pet_geometry.py`、`layout_store.py` |
| 页面内角色（气泡 / 余额条 / 点击互动） | `lib/client.js`、`createOverlayRuntime` |
| 性能模式（24fps / 12fps / 静态） | `runtime/animation_model.py`、`runtime/helper.py` |
| 安装预检（进程检测 + 版本对照 + 拒绝安装） | `src/install-guard.js`、`scripts/upgrade.ps1` |

## 构建与安装

```powershell
# 1) 测试
node --test --test-timeout=10000 "test/*.test.js"                        # 206 个
node scripts/run-python.mjs -m unittest discover -s runtime/tests -t .   # 60 个

# 2) 改了 runtime/*.py 必须重建 Helper（自带打包冒烟）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-helper.ps1 -Python "D:\python\python.exe"

# 3) 打包
pnpm pack --pack-destination "$HOME\.dsh\plugin-packages"

# 4) 安装（先完全退出 DSH；脚本会预检并校验版本）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1
```

无法退出当前会话时可以热替换：解包 tgz → `robocopy /E /IS` 覆盖 profile 的 `node_modules/dsh-qiling` → 逐文件哈希补拷 → 改 profile 依赖路径 → 重启生效。

## 注意事项

- **profile 的 `package.json` 必须是无 BOM 的 UTF-8**：带 BOM 会让 DSH 读设置文档失败（`Unexpected token '\ufeff'`），设置页保存返回 400。
- `scripts/upgrade.ps1` 用**带 BOM** 的 UTF-8（Windows PowerShell 5.1 才能正确显示中文）；其余 `.ps1` 是纯 ASCII。
- Helper 包体较大（约 47 MB）；首次启动会把它复制到 `%LOCALAPPDATA%\dsh-qiling\<版本>\`，需要一两秒。
- macOS Helper 未随仓库分发：用 `native/macos/build.sh` 或 GitHub Actions 在 macOS 上构建。
- Linux x64 Helper 可直接复用（本仓库已放入改名后的二进制）；Linux arm64 仍按上游逻辑回退 Python + PySide6。
- 与 `dsh-dafeiyu` 是**两个独立插件**，同时安装会各出现一个角色；迁移步骤见 `docs/UPDATING.md`。

## 下一步方向

1. ~行走~（0.2.0 已落地：四相位 `walk_left`/`walk_right` + 空闲漫游调度，见 `docs/walk-feasibility.md` 末尾的实施记录）；
2. 行走的收尾项：起停过渡帧（现在 idle ↔ walk 是硬切）、循环从 4 帧加密到 6—8 帧；约 1 天；
3. **Blender 路线（已评估，暂缓）**：纯 3D 完全一致约 12—25 个工作日且达不到逐像素一致；混合方案（3D 出姿势 + Flux 上色）约 2—3 天。触发条件与工时明细见 [docs/blender-roadmap.md](docs/blender-roadmap.md)；
4. AI 对话 / 本地小模型；
5. 长期记忆与生活系统（建议另立插件）。

## 画风锁（0.1.0 新增）

新增 `style/` + `scripts/style_*.py`：把「生成画风要和现有素材一致」做成可量化验收，详见
[docs/style-lock.md](docs/style-lock.md)。要点：

- `style/qiling-style.json`：从 36 张现有帧量出的指标区间 + 人工锚点 + 提示词素材；
- `scripts/style_prompt.py`：提示词唯一入口（带禁词 lint，Flux 下负面词无效所以约束写正向）；
- `scripts/style_check.py`：六维打分（线稿/平涂/调色板/色调/透明/剪影），`pass/marginal/fail` + 退出码；
- `scripts/style_postprocess.py`：白底键出 + 412×344 画布，验收前必经；
- 实测：现有帧 100 分，旧实验图 20 / 77 分，画风锁后重生成 100 分。

