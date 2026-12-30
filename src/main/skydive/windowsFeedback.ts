import { tr } from "../../shared/i18n";

// Only these app-authored notices may cross the Live boundary. Never relay a native error or planner text.
const notices = {
  controlOff: ["当前仅共享画面。请在悬浮栏开启“桌面控制”，再重复指令。", "Sharing only. Turn on Desktop control on the floating bar, then repeat your request."],
  clarify: ["请说清楚要完成的任务，或指定要操作的 Windows 应用。尚未执行任何操作。", "Describe the task or name the Windows app and action. Nothing has run."],
  decisionUnavailable: ["无法使用 Microsoft Decision，请检查部署和登录状态。尚未执行任何操作。", "Microsoft Decision is unavailable. Check the deployment and sign-in. Nothing has run."],
  decisionTimeout: ["Microsoft Decision 响应超时，未执行操作。请重新发出指令。", "Microsoft Decision timed out. Nothing has run. Repeat your request."],
  controlUnclear: ["未找到唯一匹配的控件。请说出当前窗口中控件的完整名称。", "No unique control matched. Use its full name in the current window."],
  realtimeUnavailable: ["GPT-Realtime 未能选择控件，未点击。请检查部署和连接。", "GPT-Realtime could not select a control. Nothing was clicked. Check the deployment and connection."],
  completionUnknown: ["已核实部分操作，但无法确认整个任务是否完成。请检查目标窗口。", "Windows verified individual steps, but not the whole task. Check the target window."],
  missingData: ["无法确认数据是否已全部复制。请核对目标中的内容和行数。", "The full transfer could not be verified. Check the data and row count at the destination."],
  missingCalculation: ["无法确认计算是否完成。请检查计算器中的结果。", "The calculation could not be verified. Check the result in Calculator."],
  missingChart: ["无法确认图表是否已创建。请检查工作簿。", "Chart creation could not be verified. Check the workbook."],
  missingSave: ["无法确认文件是否已保存。请在应用中检查。", "Saving could not be verified. Check the file in the app."],
  missingInput: ["无法确认文字是否已全部输入。请检查目标输入框。", "Text entry could not be fully verified. Check the target field."],
  ambiguous: ["有多个匹配的窗口。请在指令中说出完整窗口标题，或改为只授权一个窗口。", "Several windows match. Repeat the request with the exact window title or grant access to one window instead."],
  data: ["无法从来源窗口核对表格内容，未写入。", "The table could not be matched to the source window. Nothing was written."],
  display: ["请将目标窗口完整移到共享屏幕内，再重复指令。", "Move the entire target window onto the shared display, then repeat the request."],
  empty: ["此窗口未提供可用控件。请手动完成，或重新选择窗口。", "This window exposes no usable controls. Complete the step manually or select another window."],
  provider: ["无法读取此应用的控件。请检查应用是否响应。", "Windows could not read this app’s controls. Check that the app is responding."],
  timeout: ["桌面助手未及时响应，请检查目标窗口。", "The desktop helper timed out. Check the target window."],
  protected: ["此窗口受保护或尚未授权。", "The window is protected or access was not granted."],
  select: ["请通过悬浮栏撤销当前授权，再选择目标应用。", "Revoke control on the floating bar, then select the intended app."],
  foreground: ["请将目标窗口切到共享屏幕的前台，再重复指令。", "Bring the target window to the front on the shared display, then repeat the request."],
  changed: ["目标窗口或控件已变化。请检查后重试。", "The target window or control changed. Check it and try again."],
  secure: ["请自行输入密码或其他凭据。", "Enter passwords and other credentials yourself."],
  unsupported: ["此控件不支持该操作。请手动完成这一步。", "This control does not support the requested action. Complete this step manually."],
  application: ["此应用不在可操作的窗口列表中。请在共享屏幕上打开受支持的应用，例如记事本，再说出应用名称和操作。", "That app isn’t available for control. Open a supported app such as Notepad on the shared display, then name the app and the action."],
  selfTarget: ["Skydive 不能操作 Azure Live for Codex 自己的窗口，包括输入框和确认按钮。请手动操作，或指定其他应用，例如“在记事本中输入你好”。", "Skydive can’t control Azure Live for Codex itself, including its input and approval buttons. Use these controls yourself or name another app, for example “Type hello in Notepad.”"],
  unavailable: ["未找到应用或无法启动。请检查是否已安装。", "The app was not found or could not start. Check that it is installed."],
  launchTimeout: ["未能及时确认应用窗口是否已打开。请检查共享屏幕。", "The app window did not appear in time to verify it. Check the shared display."],
  noWindow: ["共享屏幕上没有匹配的可用窗口。请先打开应用，或把窗口移到共享屏幕上。", "No eligible window matched on the shared display. Open the app or move its window onto this display."],
  displayOnly: ["启动、切换或并排显示应用需要在本机选择“控制此屏幕”。", "To open, switch or arrange apps, choose Control this display in the app."],
  chooseOutlook: ["检测到新版 Outlook 和经典版 Outlook。请说“新版”或“经典版”。", "Both new Outlook and classic Outlook are available. Say “new” or “classic”."],
  projectDetails: ["请说明要交给 Codex 的任务。可以分几句说，最后在悬浮栏确认。", "Describe the task for Codex. You can add details before confirming on the floating bar."],
  projectReview: ["请在悬浮栏核对 Codex 任务。可以继续补充，点击“执行”后才会提交。", "Review the Codex task on the floating bar. Add details or select Run to submit it."],
  fallbackReview: ["Windows 未执行操作。如需改用 Codex，请在悬浮栏核对任务并点击“执行”。", "Windows took no action. To try Codex instead, review the request on the floating bar and select Run."],
  additionFailed: ["未能把补充要求交给原任务，没有创建新任务。", "The addition could not be delivered to the original task. No new task was started."],
  codexReady: ["已连接 Codex App Server，尚未测试模型响应。", "Codex App Server is connected. The model response hasn't been tested."],
  codexUnavailable: ["Codex App Server 尚未就绪，未提交任务。", "Codex App Server isn't ready. No task was submitted."],
  codexDeclined: ["Codex 没有返回与请求一致的操作，未操作桌面。", "Codex did not return a matching action. No desktop action was taken."],
  unsupportedCodex: ["请明确要交给 Codex 的编程任务，或指定要打开、切换或并排显示的受支持应用。", "Specify a coding task for Codex, or name supported apps to open, switch to or arrange side by side."],
  terminal: ["Windows 版 Skydive 不支持打开或操作终端。", "Skydive on Windows cannot open or control Terminal."],
  noPending: ["当前没有待确认的操作。", "There is no action awaiting confirmation."],
  ambiguousOutlook: ["此版本的 Outlook 有多个窗口。请手动切换到所需窗口。", "This Outlook version has multiple windows. Switch to the one you want manually."],
  outlookOnly: ["Outlook 仅支持打开和切换窗口，不能读取或发送邮件。", "Outlook supports opening and switching windows only. Skydive cannot read or send mail through Outlook."],
  workbook: ["Skydive 不能按文件名打开已有的 Excel 工作簿。请在 Excel 中手动打开。", "Skydive cannot open an existing workbook by name. Open it in Excel manually."],
  mousePaused: ["操作时检测到鼠标移动，已暂停。请在悬浮栏点“继续”，再重复指令。", "Mouse movement during an action paused control. Select Resume on the floating bar, then repeat the request."],
  cursorPaused: ["无法确认鼠标位置，操作已暂停。请检查桌面，点“继续”后重试。", "Windows could not check the pointer position. Control is paused. Check the desktop and select Resume."],
  timeoutPaused: ["指令超时，操作已暂停。请检查窗口，点“继续”后重试。", "The request timed out and control paused. Check the window, then select Resume."],
  focusPaused: ["无法切换到目标窗口，操作已暂停。请将它切到前台，点“继续”后重新发出指令。", "Windows did not bring the target forward. Control is paused. Bring it forward, select Resume and repeat the request."],
  noCommand: ["规划模型未返回可执行的步骤。请说明要操作的应用和具体步骤。", "The planner returned no usable step. Specify the app and what to do."],
} as const;

export type WindowsNotice = keyof typeof notices;

export function windowsMessage(code: WindowsNotice) {
  const [zh, en] = notices[code];
  return tr(zh, en);
}

const fallbackReasons = {
  empty: ["窗口没有可用控件", "No usable controls"],
  noWindow: ["未找到目标窗口", "No matching window"],
  provider: ["无法读取窗口控件", "Windows couldn't read the controls"],
  noStep: ["Windows 没有可执行的步骤", "Windows found no supported step"],
  limit: ["Windows 已达到规划上限", "Windows reached the planning limit"],
} as const;

export type WindowsFallback = keyof typeof fallbackReasons;

export function fallbackDescription(reason: WindowsFallback, request: string) {
  const [zh, en] = fallbackReasons[reason];
  return tr(`${zh}。改用 Codex：${request}`, `${en}. Try Codex instead: ${request}`);
}

export function refusalCode(reason: string): WindowsNotice | "failed" | "unverified" {
  switch (reason) {
    case "bring the app to the shared display": case "move Word onto the shared display": case "move Excel onto the shared display": return "display";
    case "permission": return "protected";
    case "needs foreground": case "bring the target to the foreground": return "foreground";
    case "unsupported control": case "unsupported step": case "not editable": case "not scrollable": case "key unavailable": return "unsupported";
    case "unsupported application": return "application";
    case "application unavailable": return "unavailable";
    case "unverified": return reason;
    default: return Object.hasOwn(notices, reason) ? reason as WindowsNotice : "failed";
  }
}
