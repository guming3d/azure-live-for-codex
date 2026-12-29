import { WINDOWS_LAUNCH } from "../../shared/types";

export const OUTLOOK = ["new Outlook", "classic Outlook"] as const;
type Outlook = typeof OUTLOOK[number];
type App = typeof WINDOWS_LAUNCH[number] | "Chrome" | "Firefox" | "PowerPoint";
type Name = App | Outlook | "Outlook";
export type AppRequest =
  | { kind: "open" | "switch"; name: Name }
  | { kind: "pair"; left: App; right: App };

const aliases = new Map<string, Name>([
  ["记事本", "Notepad"], ["计算器", "Calculator"], ["文件资源管理器", "File Explorer"], ["explorer", "File Explorer"],
  ["edge browser", "Edge"], ["edge浏览器", "Edge"], ["edge 浏览器", "Edge"],
  ["新版outlook", "new Outlook"], ["新outlook", "new Outlook"], ["outlook (new)", "new Outlook"],
  ["经典版outlook", "classic Outlook"], ["经典outlook", "classic Outlook"], ["outlook (classic)", "classic Outlook"],
]);
for (const name of [...WINDOWS_LAUNCH, "Chrome", "Firefox", "PowerPoint", "Outlook", ...OUTLOOK] as const)
  aliases.set(name.toLowerCase(), name);

export function appName(raw: string) {
  const name = raw.trim().toLowerCase().replace(/\s+/g, " ").replace(/^the /, "")
    .replace(/^(new |classic )?microsoft /, "$1").replace(/^(新|新版|经典|经典版) outlook$/, "$1outlook");
  return aliases.get(name);
}

export function isOutlook(name: string): name is Outlook | "Outlook" {
  return name === "Outlook" || OUTLOOK.some(edition => edition === name);
}

// Only a leading target clause names the app. Text to be typed is never a window selector.
export function inputApp(text: string) {
  const request = text.trim();
  const titled = /^in the window titled ["“]([^"”]+)["”],?\s+(?:please )?(?:press|click|type|enter|scroll)\b/i.exec(request);
  const match = titled ?? /^in (.+?),?\s+(?:please )?(?:press|click|type|enter|scroll)\b/i.exec(request)
    ?? /^(?:请)?在\s*(.+?)\s*(?:里|中)[，,]?\s*(?:按|点击|输入|滚动)/.exec(request);
  const name = match && appName(match[1]!);
  if (name && !isOutlook(name)) return { name, title: titled?.[1] };
}

// Match the whole utterance. A filename, extra instruction or negation must never become an app launch.
export function appRequest(text: string): AppRequest | undefined {
  const request = text.trim().replace(/[.?!。？！]+$/, "").trim()
    .replace(/^(?:can|could|would|will) you (?:please )?/i, "").replace(/^please[ ,]+/i, "")
    .replace(/^(?:help me |hop |how about )/i, "").replace(/(?: for me|,? please)$/i, "")
    .replace(/^(?:请|麻烦)?(?:帮我|给我)?\s*/, "");
  const front = /^(?:把|将)\s*(.+?)\s*(?:放到|放在|切到|切换到|移到|调到)(?:最前面|前面|前台)$/.exec(request)
    ?? /^(?:bring|move|put) (.+?) (?:to the front|in front|to the foreground)$/i.exec(request);
  if (front) {
    const name = appName(front[1]!);
    return name ? { kind: "switch", name } : undefined;
  }
  const restated = /^(?:让你)?(?:帮我)?操作一下\s*(.+?)\s*吧?[,，]\s*((?:把|将).+)$/.exec(request);
  if (restated) {
    const action = appRequest(restated[2]!);
    return action?.kind === "switch" && action.name === appName(restated[1]!) ? action : undefined;
  }
  const pair = /^(?:(?:open|launch|put|arrange|show|place) )?(.+?) and (.+?) side[ -]by[ -]side$/i.exec(request)
    ?? /^(?:put|place|arrange) (.+?) on the left[,]? and (.+?) on the right$/i.exec(request)
    ?? /^(?:把|将|打开)?\s*(.+?)\s*(?:和|与|、)\s*(.+?)\s*并排(?:打开|显示|排列|放置)?$/.exec(request)
    ?? /^(?:把|将)?\s*(.+?)\s*放在左边[，,]?\s*(.+?)\s*放在右边$/.exec(request);
  if (pair) {
    const left = appName(pair[1]!), right = appName(pair[2]!);
    if (left && right && left !== right && !isOutlook(left) && !isOutlook(right)) return { kind: "pair", left, right };
    return;
  }
  const match = /^(open |launch |start |switch(?:ing)? (?:to )?|打开|启动|切换到|切到)(?:一下)?\s*(.+)$/i.exec(request);
  const name = match && appName(match[2]!);
  if (name) return { kind: /^(switch|切)/i.test(match[1]!) ? "switch" : "open", name };
}

export function outlookChoice(text: string, kind: "open" | "switch"): AppRequest | undefined {
  const answer = text.trim().replace(/[.?!。？！]+$/, "").trim();
  const name = /^(?:新版?|new)(?:\s*outlook)?$/i.test(answer) ? OUTLOOK[0]
    : /^(?:经典版?|classic)(?:\s*outlook)?$/i.test(answer) ? OUTLOOK[1] : null;
  return name ? { kind, name } : undefined;
}

// After Decision selects "assisted", independently validate the entire app action for proposal matching.
export function proposalTarget(text: string): AppRequest | undefined {
  const original = text.trim().replace(/[.?!。？！]+$/, "").trim();
  const command = original
    .replace(/^(?:(?:can|could|would) you )?(?:please )?(?:use|ask|have|give|through|via) codex(?: to)?[,: ]+/i, "")
    .replace(/^(?:你|请|麻烦|帮我|给我|能不能|可以)*\s*(?:通过|用|让|请|交给|叫)\s*codex\s*(?:来|让我|帮我|给我|去|执行|处理)*[，,:：\s]*/i, "")
    .replace(/(?:\s+(?:via|through|using|with) codex|(?:发给|交给|委派给)\s*codex(?:\s*(?:执行|处理))?)$/i, "");
  return command !== original ? appRequest(command.replace(/[嘛吧]$/, "")) : undefined;
}

export function restrictedTarget(text: string) {
  const words = text.trim();
  const fragment = words.replace(/^[,，]\s*|[.。!?？！]+$/g, "");
  if (/(?:打开|启动|切换到|\bopen |\blaunch |\bswitch to )(?:一下)?\s*(?:windows\s*)?(?:terminal|终端)$/i.test(fragment)) return "terminal";
  if (/^(?:it['’]s |it is |the (?:app|application) is |(?:就是|是)\s*)?(?:azure live for codex|skydive)$/i.test(fragment) ||
      /\b(?:type|enter|paste|click|press|write|input|typing|entering)\b.*\b(?:in|into|on|inside) (?:the )?(?:azure live for codex|skydive)\b/i.test(words) ||
      /(?:在|到|操作|点击)\s*(?:azure live for codex|skydive)(?:\s*(?:中|里|的|输入|点击|窗口|界面)|$)/i.test(fragment)) return "selfTarget";
  if (/outlook/i.test(words)) return "outlookOnly";
  if (/(?:\bopen\b|打开).*(?:\b(?:excel (?:file|workbook|spreadsheet)|workbook|spreadsheet)\b|\.xlsx?\b|工作簿|Excel\s*(?:文件|表格))/i.test(words)) return "workbook";
}
