# DSH ModelOps · 插件索引

[English](#english) · [项目说明](../README.md) · [npm 0.2.0](https://www.npmjs.com/package/dsh-modelops/v/0.2.0) · [离线报告示例包](https://github.com/lishibin/dsh-modelops/releases/download/v0.2.0/dsh-modelops-0.2.0-reports.zip)

这是由项目维护者发布的非官方单插件索引。ModelOps 0.2.0 的 DSH 宿主版本锁定为 `0.2.2-rc.5`。独立 CLI 需要 Node.js 22.19 或更高版本。

| 目标 | 入口 | 安装后的变化 |
| --- | --- | --- |
| 先看报告，比较两种选模结果 | npm 命令行工具 | 只在指定位置写入示例和报告 |
| 在 DSH 命令行运行评测或主动选模 | `dsh-modelops profile` | 新建独立配置，启动时显式指定 `DSH_HOME` |
| 给自己的 DSH 插件接入会话用量 | 「发现」索引或 `dsh plugin` | 在选定配置提供 `ctx.modelOps` 服务，需要集成方绑定新会话 |

## 从「发现」安装

1. 运行 `dsh --version` 确认版本。进入目标配置的「插件 → 实验性插件」，打开「自定义插件索引」。
2. 进入「发现 → 添加索引源」，粘贴下方地址。

```text
https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/index.json
```

3. 搜索 `dsh-modelops`，点击「安装」。在[确认窗口](confirm.png)核对作者 `lishibin`、软件包 `dsh-modelops@0.2.0` 和注册表 `https://registry.npmjs.org/`。插件以你的本机权限运行，确认信任来源后再安装。
4. 看到「已安装」后，点击[「立即启用」](enable.png)，让当前配置加载 `ctx.modelOps` 服务。普通聊天不会自动切换模型。如果想先看评测报告，可直接运行[离线示例](#用同一份任务复现选模)。

本项目独立维护这个索引。管理索引源的方法见 [DSH 插件索引说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)。

也可以直接安装到 Web 配置。以下命令会改变该配置的依赖。

```sh
dsh plugin --profile web add dsh-modelops@0.2.0
```

插件沿用宿主进程权限，仅为[显式绑定的会话](../docs/validation.md#给集成开发者)汇总观测数据。它不会上传会话、替换聊天模型或新增界面。要卸载，先停止依赖该服务的集成，执行 `dsh plugin --profile web remove dsh-modelops`。索引可在「管理索引源」单独移除。移除索引会保留已安装的插件。

## 用同一份任务复现选模

在空目录执行下面的命令。安装后可离线运行，无需 DSH 或模型密钥。

```sh
npm install --ignore-scripts dsh-modelops@0.2.0 --registry=https://registry.npmjs.org/
CLI=./node_modules/.bin/dsh-modelops
TASK=node_modules/dsh-modelops/examples/task.json
"$CLI" demo study
"$CLI" simulate study "$TASK" --strategy fixed-by-task
"$CLI" simulate study "$TASK"
"$CLI" demo retain --scenario retain
```

若已安装兼容的 DSH，可以在同一目录用独立配置复核，配置目录必须是新目录。命令示例适用于 Bash 和 Zsh。

```sh
./node_modules/.bin/dsh-modelops profile .modelops/demo-home
DSH_HOME="$PWD/.modelops/demo-home" dsh modelops report study
DSH_HOME="$PWD/.modelops/demo-home" dsh modelops simulate study node_modules/dsh-modelops/examples/task.json
```

**模型输出、价格和耗时都是模拟值。** 下表来自实际运行 0.2.0 的预览结果。输入是同一个发票项目的局部修复，涉及 1 个文件和 12 行代码。两次预览均返回 `executable: false`。

| 策略 | 判断依据 | `requested` | 单项预估费用 |
| --- | --- | --- | --- |
| 按任务固定分流 | 按类别选定模型 | `strong` | 0.10 美元 |
| 双模型阈值 | 预先登记的规模评分为 5，恰好达到轻档上限 | `light` | 0.01 美元 |

### 案例一 · 所有留出任务都通过时

单项预估只代表一个输入。按整组留出任务复算，固定分流和动态阈值都通过 72 项，平均每成功任务成本分别为 0.070 和 0.055 美元。报告显示的 21.4% 以满足约束的最低成本静态策略为参照。示例保持草案状态，不能启用 Auto。

![固定分流和动态阈值在同一批留出任务上的模拟结果](compare.png)

### 案例二 · 轻档单模型已经达标时

这组模拟中，轻档单模型通过 72 项，平均每成功任务成本为 0.010 美元。动态策略没有额外节省，报告建议保留单模型。两张截图都来自 `dsh modelops demo` 输出的 HTML 文件。

![轻档单模型与动态阈值成本相同，保留基线](retain.png)

真实项目需要[配对试验与独立验收](../docs/evidence.md)。[主动路由](../docs/auto.md)需要另行审批并显式执行 `run`，可能产生模型费用和工具副作用。

## English

This unofficial index lists one bundle, `dsh-modelops@0.2.0`, for **DSH 0.2.2-rc.5**. Enable the experimental custom plugin index in the target profile, open **Discover**, and add the [raw index URL](https://raw.githubusercontent.com/lishibin/dsh-modelops/main/market/index.json).

Search for `dsh-modelops` and select **Install**. Check [the author, pinned version and npm registry](confirm.png) before confirming. Plugins run with your local permissions. When the download finishes, [enable the bundle](enable.png) to load the service into the current profile.

Alternatively, use `dsh plugin --profile web add dsh-modelops@0.2.0`. This provides a passive Cordis service, `ctx.modelOps`, to integrations that explicitly bind a fresh session. It leaves ordinary chats alone and adds no Web panel. To uninstall, stop dependent integrations and run `dsh plugin --profile web remove dsh-modelops`. Remove the index separately in the source manager.

For reports, use the [CLI quick start](../docs/english.md). The first screenshot compares two policies that both pass 72 held-out tasks. The second keeps a single model that already meets all constraints at the same cost. Both use simulated outcomes, prices and timings. Real runs require independent evidence and explicit confirmation and may incur model and tool charges.
