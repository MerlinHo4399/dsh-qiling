# 仓库工作约定（给后续 Agent / 自己看）

本仓库是 `dsh-qiling`（器灵）的唯一基线，源自上游 `dsh-dafeiyu` 0.1.23 + 本地优化后的改名版本。后续迭代都在这里进行。

## 版本与发布

- 版本号写在 `package.json` 的 `version`，遵循 `主.次.修订`；本地构建可带 `-local.N` 后缀。
- **不发布到 npm**，也不要有 `npm publish` 动作。分发方式是 `pnpm pack` 产出的 `.tgz` 与 GitHub Release。
- 发版前：跑通 `node --test --test-timeout=10000 "test/*.test.js"` 与 Python 测试，更新 `CHANGELOG.md`，工作区保持干净。

## 改动流程

1. 改源码；
2. 跑 JS 与 Python 测试；
3. **改了 `runtime/*.py` 就必须重建 Helper**：`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-helper.ps1 -Python "D:\python\python.exe"`（脚本自带打包冒烟）；
4. `pnpm pack --pack-destination "$HOME\.dsh\plugin-packages"`；
5. 完全退出 DSH 后运行 `scripts/upgrade.ps1` 安装（它会先预检进程，装完校验版本）。

## 改名后的约定

- 所有对外标识统一用 `dsh-qiling` / `器灵` / `DSH_QILING_*`；不要再引入 `dafeiyu` 命名。
- 数据目录：`~/.dsh/storages/dsh-qiling/`（账本、历史）、`~/.dsh/dsh-qiling/`（布局、设置兜底）。
- 接口前缀：`/plugins/dsh-qiling/`。
- `legacy/dafeiyu/` 是上游历史素材归档，保持原样，不要改名。
- 手改 `~/.dsh/profiles/<profile>/package.json` 时必须写**无 BOM** 的 UTF-8；`scripts/upgrade.ps1` 用**带 BOM** 的 UTF-8（Windows PowerShell 5.1 显示中文需要）。

## 测试基线

- JS：206 个用例（`test/*.test.js`）。
- Python：72 个用例（`runtime/tests/`，含 `test_qiling_style.py` 的画风锁用例）。
- 任何改动都要保持两者全绿，并补充覆盖新行为的用例。

## 素材与画风

- 新动作素材必须过画风锁：`python scripts/style_extract.py`（素材变了才跑）→ `scripts/style_prompt.py` 出提示词 →
  生成 → `scripts/style_postprocess.py` → `scripts/style_check.py`，`fail` 不许进 `assets/pet/`。
- 规则与阈值见 `docs/style-lock.md`；阈值由参考帧自动推导，改素材后不要手改 `thresholds`。
