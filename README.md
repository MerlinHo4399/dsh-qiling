<div align="center">

# DSH 器灵 🐋

**在桌面上陪你工作的 DeepSeek Harness 伴侣。**

[English](README_EN.md) · [更新日志](CHANGELOG.md) · [迭代说明](ITERATION-NOTES.md)

</div>

器灵由 DSH 插件启动，随 DSH 一起退出。透明、无边框、始终置顶的原生窗口，让你在编辑器、浏览器或其他应用中也能看到 Agent 的工作状态。

> **当前版本：0.1.0。** 本仓库源自 [QCYTSN/dsh-dafeiyu](https://github.com/QCYTSN/dsh-dafeiyu) 0.1.23，在本地叠加了今日账本、每轮消耗与峰谷定价、余额/预算提醒、插件自检、用量历史、自定义文案、吸附翻转、页面内角色、性能模式与安装预检后改名而来，作为后续迭代的基线。**尚未发布到 npm**，请用本地 `.tgz` 安装（见[安装](#安装)）。

<img src="docs/images/balance-preview.png" width="460" alt="器灵在任务状态卡底部显示 API 余额">

*原生 Windows 窗口实拍；余额为演示数据。当前角色素材来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)。*

## 能做什么

- 显示真实任务状态：思考、查找、修改、执行、验证、等待确认、完成和错误。
- 展示项目、步骤、多任务和 DSH 提供的待办进度；没有真实进度时显示阶段。
- 在状态气泡和设置页显示 DeepSeek 余额，区分 API Key 与已登录账户。
- 在余额行附带**今日已用**：按相邻余额快照的差额自动记账，跨天归零；**每笔差额都进「今日账本」**，分「消费 / 充值 / 平台调整」三类，可手动补记或改判。
- 每轮完成时在气泡显示**本轮消耗**（token 数 + 按 DeepSeek 峰谷价估算的费用），可在设置中关闭。
- **余额预警 / 今日预算提醒**：余额低于阈值或今日已用超过预算时，气泡弹出提醒并播放提示音；阈值和预算可在设置中调整。
- 设置页内置**插件自检**：版本、Helper、日志尾部、数据路径、设置写入与余额状态，可一键复制诊断信息；升级前会提示先完全退出 DSH。
- 设置页**用量历史**：今日 / 近 7 天 / 全部，模型占比、逐日汇总、最近逐轮明细；数据保存在 `storages/dsh-qiling/history.json`。
- 支持**自定义状态文案**：在设置页用 JSON 覆盖各状态组的提示语（如 `{"thinking":"让我想想","success":["搞定啦","完成咯"]}`），留空恢复默认。
- 桌面角色支持**边缘吸附**：拖到屏幕边缘附近松手会贴边；贴左边缘时角色水平翻转（状态卡保持正向），翻转状态会记住。
- 设置页**安装与升级**：对照「当前加载 / 已安装 / 目标」版本，检测 DSH 与 Helper 是否仍在运行，给出可复制的升级与回滚命令；`scripts/upgrade.ps1` 在检测到进程时会拒绝安装，避免 EPERM。
- 兼容 WebUI 与官方桌面端的共享客户端；两个客户端使用各自的插件配置。
- 支持拖动、摸头、戳身体、碰尾巴，以及大小、气泡、声音、减少动态和**性能模式**（标准 24fps / 省电 12fps / 静态）设置。
- 可选在 DSH 页面右下角显示轻量角色（默认关闭）：带状态气泡与余额条，点击角色会摸头／戳／碰尾巴并回话。

状态来自 DSH 会话事件。器灵不会读取屏幕；推理强度与进度只显示上游实际提供的信息。

## 先选你的 DSH 客户端

| 使用方式 | 安装位置 | 设置入口（DSH 0.2） | 角色右键菜单的打开目标 |
| --- | --- | --- | --- |
| 浏览器 WebUI | `web` profile | 左侧插件 → dsh-qiling | WebUI，默认 `http://127.0.0.1:3080/` |
| 官方桌面端 | `desktop` profile | 左侧插件 → dsh-qiling | 通过 `dsh://open` 唤起桌面应用 |

**WebUI 中安装的插件不会自动出现在桌面端。** 两边都启用会各自启动原生角色，可以在其中一个 profile 关闭“器灵”。第三方桌面包装器可能仍使用 `web` profile，请以它的实际启动方式为准。

客户端包中的 `platform: web` 也适用于官方桌面端：官方 Electron 应用使用同一套 Web 客户端。原生角色由对应 Host 启动。

## 安装

器灵目前以 `.tgz` 安装包分发，**尚未发布到 npm**。安装、升级或移除前，先**完全退出对应 DSH Host**，否则 Windows 上 Helper 占用会让安装报 `EPERM`。

### 从源码打包

```powershell
pnpm install --frozen-lockfile
pnpm pack --pack-destination "$HOME\.dsh\plugin-packages"
```

产出 `~/.dsh/plugin-packages/dsh-qiling-0.1.0.tgz`。官方桌面端用户也可以直接用仓库里的升级脚本，它会先预检再安装：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/upgrade.ps1
```

### 官方桌面端（desktop profile）

使用桌面应用自带的 `dsh`（位于 DSH 安装目录的 `resources/runtime/cli/bin/`，Windows 为 `dsh.cmd`）：

```powershell
& "<DSH 安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add "$HOME\.dsh\plugin-packages\dsh-qiling-0.1.0.tgz"
```

独立安装的 npm / `npx @deepseek-ai/dsh` CLI 不能修改官方桌面端的 profile。参考 [DSH 官方桌面端说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.zh.md#bundled-command-runtime)。

### 浏览器 WebUI（web profile）

```powershell
dsh plugin --profile web add "<安装包路径>\dsh-qiling-0.1.0.tgz"
```

**WebUI 中安装的插件不会自动出现在桌面端。** 两个 profile 各自启动自己的角色，可以只在其中一个启用。

## 余额显示

余额默认出现在**器灵状态气泡底部和设置页**，查询逻辑由两个客户端共用。设置页可查看总余额、赠送和充值，并手动刷新。

| 来源 | 凭据来自哪里 | 查询内容 |
| --- | --- | --- |
| 自动（默认） | 优先使用 DSH 模型设置中的 DeepSeek API Key；未配置时尝试已登录账户 | 对应来源的余额 |
| API Key | DSH 的凭据服务；旧 Host 无该服务时读取启动环境 | DeepSeek `/user/balance` |
| 已登录账户 | DSH 的 DeepSeek 账户服务 | 账户充值与赠送钱包 |

- 在 **DSH 模型／账户设置**中配置凭据；器灵设置页不需要再填写 API Key。
- API 余额与账户余额分别标明来源；CNY / USD 分别显示。
- 每分钟自动刷新，同一 Host 内共享缓存；手动刷新最快每 5 秒一次。
- 服务失败时保留上次成功结果，并标明“上次查询”；未配置、授权失败和网络失败分别提示。
- 自定义网关需要实现相同的 `/user/balance` 接口；不支持时显示查询失败。
- API Key、登录凭据和上游原始错误不会进入余额页面、角色消息或事件流。
- 没有余额凭据也能正常显示任务状态；可关闭“显示 DeepSeek 余额”。

账户余额和 API 余额的查询方式参考了 [keshing/balance-display](https://github.com/keshing/balance-display) 与 DSH 的公开账户服务。插件不会发起模型调用。

## 常用设置

| 设置 | 作用 |
| --- | --- |
| 启用器灵 | 开关当前 profile 的原生角色 |
| 角色大小 / 气泡大小 | 独立调整；小气泡保留基本字号 |
| 安静 / 标准 / 活泼 | 每次待机动作结束后，分别休息 45～90 / 25～45 / 12～22 秒 |
| 减少动态 | 固定角色姿势，停止待机与点击动画；状态和提示仍实时更新 |
| 性能模式 | 标准 24fps；省电 12fps（隔帧播放，动作时长不变，单核占用约减半）；静态只保留当前帧 |
| 提示音 | 所有提示的总开关（只影响声音） |
| 提示音与通知场景 | 分别开启“对话完成”“工具出错”“等待审批”提示。取消后该场景不再播放声音；macOS 同时不再弹系统通知横幅，Windows / Linux 只播放声音 |
| 气泡显示 | 常驻、隐藏，或仅在指定状态显示 |
| 子 Agent | 允许子 Agent 状态参与显示 |
| 页面内角色 | 在 DSH 页面右下角显示轻量角色：状态气泡、余额条与点击互动 |
| 今日账本 | 查看每笔自动记账（消费 / 充值 / 平台调整），可补记一笔或把某条改判 |
| 安装与升级 | 版本对照、进程检测、可复制的升级命令与回滚命令 |
| 打开目标 | 自动、WebUI 或官方桌面端 |
| 显示余额 / 余额来源 | 开关与选择余额查询来源 |

设置页修改实时生效。右键菜单可调整大小、减少动态、打开对应 DSH 客户端，或仅在本次运行隐藏／关闭角色。

点击动作会完整播完，再回到当前任务状态；新任务可立即打断装饰动作。拖拽期间只播放悬空姿势，松手后完整落地。具体触发、频率和衔接规则见 [动作说明](docs/animation-behavior.md)。

若 WebUI 使用自定义地址，可在启动 Host 时设置 `DSH_QILING_WEBUI_URL`；它优先于自动推断的默认地址。

## 平台与运行环境

| 平台 | 原生角色 |
| --- | --- |
| Windows 10 / 11 x64 | 随包提供 Helper；WSL2 可通过 Windows 互操作启动 |
| Linux x64 | 随包提供 Qt Helper，需要图形桌面；glibc 2.35+，Ubuntu 24.04 有验收记录 |
| Linux arm64 | 包里**没有**随架构 Helper，会自动回退到 Python Helper，需要 `python3` 与 `PySide6>=6.7,<7`；缺失时会写明确日志 |
| macOS 12+ | 原生 Swift / AppKit Helper，Universal 构建；实验性支持 |

标准安装包已包含 Helper，**不需要自己安装 Python 或运行 Helper**。从源码使用时需自行构建。macOS 小字号与拖动边缘已修复并通过 CI，仍需真实机器验证视觉效果与多屏操作。

原生角色显示在 **Host 所在的桌面**：远程服务器、无图形环境和浏览器客户端不在同一台机器时，请先确认 Host 的运行位置。页面内角色可在浏览器中显示。

## 更新与排错

升级只需两步：**完全退出 DSH**，然后在终端运行 `scripts/upgrade.ps1`；或按[安装](#安装)用 `plugin add` 装新的 `.tgz`。脚本会先做预检——DSH 或 Helper 仍在运行就拒绝安装，装完读回 profile 版本校验。

- 设置页「安装与升级」：对照当前加载 / 已安装 / 目标版本，检测进程，一键复制升级与回滚命令。
- 回退、移除与 DSH 迁移后恢复大小见 [更新与回退](docs/UPDATING.md)。
- 桌面端安装只显示 `[exit 1]`：该信息不足以确定原因，请附上安装详细日志与 DSH 版本。
- 余额查询失败：检查 DSH 中的凭据及所用网关是否支持余额接口。
- 角色不出现：检查 profile、插件是否启用，以及 Host 是否有可用图形桌面。Helper 的启动原因会写入日志：
  - Windows：`%LOCALAPPDATA%\dsh-qiling\logs\helper.log`
  - macOS：`~/Library/Logs/dsh-qiling/helper.log`
  - Linux：`${XDG_STATE_HOME:-~/.local/state}/dsh-qiling/helper.log`

  首次启动需要把约 100 MB 的 Qt 运行库解压到临时目录，杀毒软件实时扫描可能让冷启动明显变慢；首次就绪等待上限为 180 秒（已就绪过则 60 秒）。解压临时目录在 Windows 位于 `%LOCALAPPDATA%\dsh-qiling\tmp`、Linux 位于 `~/.cache/dsh-qiling/tmp`，其中超过一天的陈旧 `_MEI*` 目录会在下次启动时清理。需要更详细输出时可用 `DSH_QILING_LOG_FILE=<路径>` 改日志位置，或设为 `off` 关闭。

## 源码开发

```powershell
pnpm install --frozen-lockfile
npm test
npm run test:python
npm run build:helper
npm run test:helper:packaged
```

开发 Python Helper 需要 `requirements.txt` 中的依赖；macOS Helper 需要 Xcode Command Line Tools。纯 Swift 核心测试运行 `swift test`。修改原生代码后应重新构建 Helper，再安装本地打包产物。

`scripts/test-dsh-settings.mjs` 会隔离安装 DSH 并验证设置接口，不读取用户 profile 或凭据。

仓库内的 `.github/workflows/ci.yml` 只跑 JS 与 Python 测试；Helper 需要在对应平台上用 `scripts/build-helper.*` 构建。

## 素材与授权

当前动态素材来自 [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet)，以来源的 **24 fps** 转成透明 WebP 帧。当前清单含 16 组动作、3,444 帧，帧画布为 412 × 344；清单记录了上游版本、视频校验值和取帧范围。

软件代码与角色素材适用不同授权，请完整阅读 [ASSET_LICENSE.md](ASSET_LICENSE.md)、[素材来源许可证](assets/dsh-pet-LICENSE.txt)和 [LICENSE](LICENSE)。旧版素材及社区拖拽图片保留于 `legacy/`，不随安装包分发。

感谢上游作者与社区在动画、macOS、WSL 和兼容性方面的贡献。想接收更新通知，请订阅仓库 **Watch → Custom → Releases**。
