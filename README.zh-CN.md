# Azure Live for Codex

[![CI](https://github.com/huqianghui/azure-live-for-codex/actions/workflows/ci.yml/badge.svg)](https://github.com/huqianghui/azure-live-for-codex/actions/workflows/ci.yml)
![macOS 14+](https://img.shields.io/badge/macOS-14%2B-black)
![Electron](https://img.shields.io/badge/Electron-TypeScript-2f6fdf)

[English](README.md) | **中文**

**[Windows 11 x64 预览版](#windows-11-x64)**：可以打字给 Codex 派任务，和 GPT-Live 语音对话，也可以用 Skydive 操作所选屏幕上的应用。下文的操作示例和桌面自动化测试成绩来自 macOS。

**对着 Mac 说一句话，它就替你在应用里做完。**

一个 macOS 桌面应用，用**你自己的 Azure 部署**：GPT-Live 负责实时听、看、说；Skydive 在 Excel、日历、邮件、访达、代码编辑器里直接动手；读代码、跑命令这类重活交给**本机的 Codex**。撤不回的操作每一步都先问你，密码从不代填。

![Skydive 在 Excel 里填表：胶囊显示正在做什么，对话里记下结果、耗时和费用](docs/images/skydive-excel.png)

## 四种用法

**先打开 Skydive**：点左下角的 **Skydive**，或按你设的快捷键。它会接通 GPT-Live、共享整个桌面，屏幕顶部出现一个胶囊，显示它正在做什么；再按一次就关掉。之后用下面任意一种方式交代任务。

| | 怎么做 | 适合 |
|---|---|---|
| 🎙️ **说话** | 直接说 | 手不离键盘、边做边说，随时可以打断 |
| ⌨️ **打字** | 在底部输入框里打字，回车 | 安静的环境、长一点的指令、分步骤的清单 |
| 🖥️ **共享窗口 / 桌面** | Skydive 开着时已共享桌面；只想给它看一个窗口：输入框左边的 **+** → 共享窗口 | 让它看着你的屏幕回答、检查、动手 |
| 📷 **开摄像头** | 通话中点 **+** → 摄像头 | 拿手边的东西给它看 |

### 🎙️ 说话：像和同事说一样

![说话：在文本编辑里写下会议通知](docs/images/demo-voice.gif)

1. 打开要写的文档（这里是文本编辑里的一个空文档），打开 Skydive。
2. 说：“在这个文档里写：明天上午十点，在三楼会议室开周会，请带上本周进度。”
3. 你说的话出现在对话里，胶囊显示“在做”，文字写进文档，做完用语音告诉你（15 秒，规划模型约 $0.014）。

> 录屏里的语音是用 macOS 合成的中文语音当作麦克风输入的；GIF 没有声音。

更多可以说的：“在 A1 输入客户，B1 输入金额”“在 B4 求和”（上面的 Excel 截图）、“把明天的站会改到 10:00”“我的牙医预约是几点？”。说话途中可以随时打断；说“停”或连按两次 Esc，正在做的事马上停下。

### ⌨️ 打字：安静地交代任务

![打字：在访达里把照片整理进新文件夹](docs/images/demo-typing.gif)

1. 打开要整理的文件夹（这里是桌面上的一个演示文件夹），打开 Skydive。
2. 在底部输入框里输入：“把这个文件夹里的照片放进新建的‘照片’文件夹”，回车。
3. 胶囊马上显示“在做”；它新建“照片”文件夹，把 3 张照片移进去，其他文件不动（8.6 秒，约 $0.013）。

更多可以打的：“回复 Alice 的午饭邮件，说周五可以”（写成草稿，发送前问你）、“1. 在文稿里新建 Taxes 文件夹　2. 把下载里的 budget.csv 复制进去”（按顺序做，哪一步失败就停下并告诉你）。需要确认时，直接打“确认”或“取消”。

### 🖥️ 共享窗口 / 桌面：让它看着屏幕

![共享桌面：问这张发票的合计和最贵的一项](docs/images/demo-share.gif)

1. 把要问的内容放在屏幕上（这里是浏览器里的一张发票），打开 Skydive（桌面已共享）。
2. 问：“这张发票的合计是多少？哪一项最贵？”
3. 它看着屏幕回答：“合计是三千八百四十五元，最贵的是显示器。”（4.7 秒，约 $0.0065）

更多可以问的：共享编辑器窗口后说“看看这里的报错，先别改代码”——Codex 带着一张高清截图在后台只读检查，GPT-Live 用语音说结论；“在 config.json 里把 debug 改成 true 并保存”——改的就是你眼前这个文件。

### 📷 开摄像头：拿给它看

1. 通话中点输入框左边的 **+** → **摄像头**。
2. 把东西拿到镜头前，问：“这是什么植物？”“帮我读一下这张名片上的电话。”
3. GPT-Live 边看边说；转个角度、凑近一点，接着问。

### 撤不回的事，一定先问你

| 购买、发送、删除、登录前，胶囊上出现“执行 / 取消” | 每一步都写进对话：谁确认的、用了多久、花了多少 |
|---|---|
| ![确认购买](docs/images/skydive-confirm-buy.png) | ![对话记录](docs/images/conversation-outcomes.png) |

点“执行”或说 / 打字“确认”才会做；说“取消”或 30 秒不回答，就什么都不做。密码从不代填：要登录时，它只填用户名，密码请你自己输入。

> 截图和录屏都来自真实运行（真实 Azure，测试数据），用演示模式 `--alc-demo` 隐去了资源名和项目列表；录屏脚本是 `scripts/readme-demos.mjs`。

## Skydive 能在哪里做事

| 应用 | 例子 |
|---|---|
| Excel / PowerPoint | 填单元格、求和、排序、筛选；放映时“下一页” |
| 日历 | 新建、改时间、改名字、查“下周三有什么安排” |
| 邮件 | 回复（存成草稿，发送前问你）、加旗标、标为已读、移到某个邮箱 |
| 备忘录 | 新建、改标题、追加一行、找“提到茶的那条” |
| 访达 | 新建文件夹、复制、移动、改名、按类型整理、显示路径栏 |
| 代码编辑器 | 打开文件、改一行、替换并保存 |
| Safari 等浏览器 | 打开网页、点链接、填表、返回上一页 |
| 系统设置 | 深色 / 浅色模式、截图保存位置等 |
| 跨应用、要读代码或跑命令 | 自动交给本机 Codex，附上截图和当前打开的文件 |

界面和语音回答可以用中文或英文（设置 → 通用 → 应用语言；“跟随系统”按 macOS 的首选语言）。“停”“确认”“取消”这类语音指令中英文都能听懂。

四种操作方式（设置 → Skydive）：**后台**（默认，不切换前台、不动你的鼠标）、**前台**、**演练**（只说会做什么）、**引导**（在屏幕上标出该点哪里，从不替你点）。

## 一句话的去向

![一句话的去向：GPT-Live 直接回答，Skydive 在应用里做完，Codex 做重活](docs/images/how-it-works.svg)

Skydive 的核心是一个**规划循环**（`src/main/planner`）：

- **看**：每一轮把窗口截图、带编号的界面元素（`#3 button "New Note"`）、屏幕上的文字和菜单命令交给规划模型（默认 `gpt-6.1-terra`）。
- **边写边做**：模型一行写一条命令，写完一行就执行一行；等界面稳定后看结果，直到完成。说“做完了”之前，要在截图或返回结果里看到证据。
- **快捷动作**：日历、备忘录、邮件、访达的常用操作用审过的 AppleScript 一步完成，只在主目录里操作，从不删除、从不发送。
- **安全关**：每一行执行前都要过检查；危险的按钮和快捷键先问你，密码框一律不输入。

## 实测

在一套 100 题的 macOS 日常任务测试集上（邮件、浏览器、访达、备忘录、系统设置、日历、代码编辑器，每题有起始状态和由脚本判定的通过条件），在真实账户里跑。当前版本 **0.2.6.0**，每题取最新一次的结果：

| | 结果 |
|---|---|
| 通过（计分的 96 题） | **84 / 96（88 %）** |
| 通过题的耗时 | 中位 **13.3 秒**，p90 60 秒 |
| 需要先问你的题（发送、删除、购买、填密码） | 13 / 14 |
| 交给 Codex 的题 | 13 / 96 |
| 按应用 | 邮件 15/15、跨应用 10/10、系统设置 9/9、Safari 15/16、备忘录 12/13、访达 11/13、日历 8/9、代码编辑器 3/10 |

没通过的 12 题：代码编辑器 7 题是因为测试重置后终端窗口在最前面，任务直接交给了 Codex，而系统不允许 Codex 操作终端（已改成先打开任务要用的应用，只测了模型这一层，整题还没重跑）；另外 5 题是访达窗口没拿到、访达没切到前台、日历排队的第二件事没加上、清单在失败的那一步停下后回答被截断、登录前要先问你。

逐轮记录和每题原因见 [测试记录](docs/TEST-RESULTS.md)。

## 安装

### Windows 11 x64

1. 安装 Node.js 24 和原生 [Codex CLI](https://developers.openai.com/codex/windows/)。把 `codex.exe` 所在目录加入 `PATH`，或在应用设置中填写完整路径。在 `%USERPROFILE%\.codex\config.toml`（或 `CODEX_HOME` 下的 `config.toml`）中配置 Azure provider，确保同一资源上有可用的 GPT-Live 部署。按 `env_key` 指定的名称设置 Windows 用户环境变量。如果未设置 `AZURE_OPENAI_API_KEY`，应用也会读取解压后与 `.exe` 同目录的 `.env` 文件；本地构建可直接使用仓库根目录的 `.env`。请勿分享此文件。
2. 在仓库根目录用 PowerShell 或 Git Bash 依次运行 `npm ci` 和 `npm run make:win`。完整解压 `out\make\zip\win32\x64` 下的 ZIP，再打开 `Azure Live for Codex.exe`。预览版尚未签名。
3. 选择项目后，直接输入任务交给 Codex，或开始语音通话，点 **+** 共享窗口、摄像头或整个屏幕。仅共享画面不会开启桌面操作。
4. 使用 **Skydive** 前，先配置 `gpt-realtime-2.1`、`gpt-6.1-terra`、`gpt-6.3-astra` 和 [Microsoft Decision](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/how-to/use-foundry-models-microsoft-decision)（默认部署名 `Decision-1.1`）。Decision 和 Realtime 默认使用 Microsoft Entra ID，可通过 `az login` 在本机登录。点击 **Skydive** 或按 **Ctrl+Alt+Space**，选择屏幕后会接通语音并共享整个屏幕。Windows 版不会自动遮挡敏感信息，请先隐藏不想共享的内容。
5. **桌面控制**默认关闭。在悬浮栏打开开关，再说出指令。Skydive 就能在本次通话中跨应用操作所选屏幕。若只想授权一个窗口或一条指令，请在**设置 → Skydive → 高级 → 桌面控制**中选**手动选择授权范围**。选**从不允许**可禁用桌面控制。

点击**摄像头**按钮，即可在共享屏幕上叠加摄像头画面。点布局按钮，或说“对调”“并排”“只看屏幕”“只看摄像头”来切换布局。语音只能调整已开启的画面，不能打开摄像头。点击共享来源可收起预览，不会停止共享。拖动悬浮栏不会切换共享屏幕。**只看摄像头**会撤销桌面控制权限。重新显示屏幕后，需点**继续**并重新授权。屏幕隐藏时关闭摄像头，两路画面都会停止共享。

Skydive 调用一次 Decision，根据你的指令和追问时附带的简短上下文分配任务。一般问题由 GPT-Live 回答，项目任务经你确认后交给 Codex。**GPT-Realtime** 负责选择你点名的单个控件，**Terra** 规划常规操作，**Astra** 规划跨应用复制数据等复杂任务。置信度低于 70% 时，Skydive 会请你补充说明。判断失败时，不执行操作。

例如，说“点击‘预览’按钮”时，Realtime 只会收到指令和控件的编号、名称、类型，不会收到截图或输入框里的内容。只有一个控件符合要求，且你在本机点击**执行**后，Skydive 才会操作。如果 Windows 无法核实结果，请查看目标应用。Skydive 不会重复点击。

Windows 逐步核实操作后，Decision 会根据原始指令和已核实的操作摘要（如涉及的应用、复制的行数），判断整个任务是否完成。Skydive 不会向 Decision 发送截图、窗口内容或控件中的值。完成概率低于 85% 时，原规划模型会再做一次只读检查，指出哪些要求尚未得到确认。结果不明确时，不会重复写入或转交 Codex。能直接识别的应用启动、切换和窗口排列指令只在本机核实结果。

常规任务的规划模型可在设置中修改。在 `.env` 或 Windows 用户环境变量中，用 `AZURE_SKYDIVE_COMPLEX_PLANNER` 指定复杂任务的规划模型部署名，用 `AZURE_SKYDIVE_REALTIME_DEPLOYMENT` 指定 Realtime 部署名。Realtime 使用 Codex provider 的主机（`AZURE_SKYDIVE_REALTIME_TIMEOUT_MS=10000`）。Decision 默认使用同一 Foundry 主机，可用 `AZURE_DECISION_ENDPOINT`（如 `https://your-resource.services.ai.azure.com/providers/microsoft`）和 `AZURE_DECISION_DEPLOYMENT` 更改，也可用 `AZURE_DECISION_AUTH=api-key` 复用同一主机的密钥。任务分配的默认设置为 `AZURE_DECISION_MIN_CONFIDENCE=0.7`、`AZURE_DECISION_TIMEOUT_MS=15000`；完成检查的默认设置为 `AZURE_DECISION_MIN_COMPLETION=0.85`、`AZURE_DECISION_COMPLETION_TIMEOUT_MS=8000`。

可以试试“把 Edge 放在左边，Excel 放在右边”。Skydive 可以启动受支持的应用，切换、最小化、最大化和还原窗口，打开“开始”菜单，也可以跨应用操作。打开“显示”“声音”或“蓝牙和设备”设置页面前需要点**执行**，不会修改设置。跨应用复制时，请先核对来源、目标和内容，再点**执行**。输入文字、使用快捷键和敏感操作也需要点击确认，不能用语音授权。

说“打开 Outlook”后，如果 Skydive 提示选择版本，直接回答“新版”或“经典版”即可。桌面助手只能打开或切换到 Outlook，不会读取窗口标题、查看邮件或发送邮件。共享屏幕上显示的内容，GPT-Live 仍然可以看到。

直接说“分析一下会话日志”或“用 Rust 写个保存截图的程序”，不用特意提 Codex。可以分几句补充要求，核对悬浮栏中的完整任务后，点击**执行**。口头说“对”不会提交任务。授权控制屏幕后，说“通过 Codex 切换到 Edge”，Codex 会以只读方式给出操作建议。只有建议与原始要求一致时，Windows 桌面助手才会执行。不支持操作终端或自由移动鼠标。

如果 Windows **还没尝试任何操作**就找不到可用窗口、控件或执行步骤，悬浮栏会提示是否改用 Codex。核对原因和原始请求后，点击**执行**。Codex 只能在现有项目权限内处理任务，或给出手动操作步骤，不会收到截图或窗口内容。如果 Windows 已经选择过窗口或尝试过操作，或者你拒绝授权或取消了任务，就不会再提示改用 Codex。

**暂停**会取消当前指令。助手输入时移动鼠标会暂停操作，等待窗口出现时移动鼠标则不会。暂停后，请点**继续**，再重复指令。关闭**桌面控制**不会中断通话或共享。切换共享来源后，原授权失效。点**停止**或在一秒内**连按两次 Esc**，即可停止 Skydive、共享和语音。

Skydive 优先通过 Windows UI Automation 操作控件，切换窗口或需要键盘输入时才请求将窗口切到前台。应用本身也可能切到前台。规划模型会收到目标窗口的控件、可见文字和应用备注；控制整个屏幕时，还会收到可操作窗口的标题。规划模型不接收桌面截图，不能按任意坐标点击，也不能操作管理员窗口或密码框。Office 专用操作需要桌面版 Excel 或 Word，只新建文档，不自动保存。

运行 `npm run test:win` 可在本机验证 ZIP、WebRTC 通话和测试窗口，不调用 Azure。加上 `-- --with-codex` 可使用本地模拟的模型响应验证原生 Codex App Server。

### macOS

1. **准备**：macOS 14 或更新；装好 Codex CLI 并配置 Azure provider；登录 shell 里 export 它的密钥变量（如 `AZURE_OPENAI_API_KEY`）。在同一个 Azure 资源上部署 `gpt-live-1.2` 和规划模型（默认 `gpt-6.1-terra`）。
2. **构建**：

   ```bash
   npm install && npm run make
   ```

   把 `out/` 下的 `Azure Live for Codex.app` 拖进“应用程序”。建议先运行一次 `scripts/setup-signing.sh`，重新构建后系统授权不会丢。
3. **授权**：第一次使用时允许麦克风、摄像头、屏幕与系统录音、辅助功能；第一次操作日历 / 备忘录 / 邮件 / 访达时允许“自动化”。
4. **开始**：左侧“项目”里选工作目录，右下角开始通话；Skydive 用快捷键开关（建议设成 `Control+Option+Command+Space`，避开切换输入法的 `Control+Space`）。

## 开发

```bash
npm run check                              # 类型检查 + 单元测试
npm run dev                                # 开发模式
npm run make                               # 打包 .app / .dmg（含 Swift 小助手）
npx tsx scripts/e2e-planner-fixture.mts    # 规划循环 + 真实模型，在后台操作测试应用
node scripts/macos-suite/run.mjs setup|run|teardown --in-my-account   # 100 题测试集（会改测试数据，先看脚本说明）
```

测试只动测试自己的数据：新建的文件移到 `~/E2E/quarantine`（不删除），结束时关掉测试打开的应用、恢复改过的设置，并删除测试新建的 Codex 线程。

## 已知限制

- 交给 Codex 的任务慢：每步约 5–14 秒，整题常要 1–3 分钟。
- 台前调度下，后台应用的窗口只是缩略图，截不到画面；这时只靠界面元素和屏幕上的文字。
- 界面元素特别多的窗口（如访达的“最近使用”），读取在 2.5 秒处截断，列表可能不全。
- 连按两次 Esc 在任何应用里都会停下 Skydive（在计算器里连按 Esc 清屏也会）。
- 费用大头是 GPT-Live：按时长计费，带视频约每分钟 $0.07，远高于规划模型。

## 文档

| 文档 | 内容 |
|---|---|
| [`SPEC.md`](SPEC.md) | 需求与决定 |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 架构、路由、组件和端到端脚本 |
| [测试记录](docs/TEST-RESULTS.md) | 逐轮成绩和每题原因 |
| [`docs/MODEL-CHOICE.md`](docs/MODEL-CHOICE.md) | 模型选择 |
| [`docs/IMPLEMENTATION-STATUS.md`](docs/IMPLEMENTATION-STATUS.md) | 每项功能的验证状态 |
| [`CHANGELOG.md`](CHANGELOG.md) | 版本记录 |

实验过程写成了文章：[Computer Use 与 Browser Use 系列 11：自己做一个 Skydive](https://huqianghui.github.io/mindforge/wiki/#/doc/Notes%2FAI%2Fcomputer-use%2FComputer-Use%E4%B8%8EBrowser-Use%E7%B3%BB%E5%88%9711%EF%BC%9A%E8%87%AA%E5%B7%B1%E5%81%9A%E4%B8%80%E4%B8%AASkydive.md)。
