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

export function projectWords(text: string) {
  return /\b(code|coding|program|programming|function|script|python|javascript|typescript|project|repo|file|folder|tests?|directory)\b|编程|程序|函数|脚本|项目|代码|文件|仓库|测试/i.test(text);
}

const desktopVerb = /^(?:然后|再|请|帮我|then |and |please )*(?:打开|启动|切换|点击|操作|移动|输入|发送|open |launch |click |switch |type |move |send )/i;

// Only explicit delegation phrases may opt in. In particular, a mention of Codex in
// a question, a negation or a longer desktop command is not a project request.
function codexCommand(text: string) {
  const clean = text.trim().replace(/[.?!。？！]+$/, "").trim();
  const status = /^(?:你能)?(?:确认|检查)(?:一下)?(?:你和)?\s*codex\s*(?:的)?连接(?:是好的吗|正常吗|状态)?|^(?:is codex connected|check (?:the )?codex connection)/i;
  const check = status.exec(clean);
  const request = check ? clean.slice(check[0].length).replace(/^[,，?？\s]+/, "") : clean;
  if (check && !request) return { kind: "status" } as const;
  const prefix = /^(?:你|请|麻烦|帮我|给我|能不能|可以)*\s*(?:通过|用|让|请|交给|叫)\s*codex\s*(?:来|让我|帮我|给我|去|执行|处理)*[，,:：\s]*/i
    .exec(request) ?? /^(?:(?:can|could|would) you )?(?:please )?(?:use |ask |have |give |through |via )codex(?: to)?[,: ]+/i.exec(request);
  const suffix = /(?:\s+(?:via|through|using|with) codex|(?:发给|交给|委派给)\s*codex(?:\s*(?:执行|处理))?)$/i.exec(request);
  if (!prefix && !suffix && !/^(?:请|帮我)?把.+(?:交给|发给|委派给)\s*codex[：:,，]/i.test(request)) return;
  const body = (prefix ? request.slice(prefix[0].length) : suffix ? request.slice(0, suffix.index) : request).replace(/[嘛吧]$/, "").trim();
  if (/^(?:打开|启动|切换到|open |launch |switch to )(?:一下)?\s*(?:windows\s*)?(?:terminal|终端)$/i.test(body)) return { kind: "terminal" } as const;
  const app = appRequest(body);
  if (app) return { kind: "assisted", app } as const;
  if (/outlook/i.test(body)) return { kind: "outlookOnly" } as const;
  if (desktopVerb.test(body)) return { kind: "unsupportedCodex" } as const;
  if (!projectWords(body)) return { kind: "unsupportedCodex" } as const;
  const needsDetails = /^(?:请|帮我|给我|把|将|创建|新建|安排|一个|个|的|编程|代码|任务|\s)+$/.test(body)
    || /^(?:(?:create|start|send|give|assign) )?(?:a )?(?:coding|programming) task$/i.test(body);
  return { kind: "project", needsDetails } as const;
}

export function windowsRequest(text: string) {
  const intent = windowsIntent(text);
  if (!/^(?:不要|别|不用|别让|我看到|请不要|don't\b|do not\b|never\b)/i.test(text.trim())) {
    const explicit = codexCommand(text);
    if (explicit) return explicit;
  }
  return { kind: intent } as const;
}

export function projectDetail(text: string) {
  const t = text.trim().replace(/^[,，]\s*/, "");
  if (!t || windowsIntent(t) !== "other" || desktopVerb.test(t)) return false;
  return projectWords(t) || /^(?:然后|再|请用|就用|使用|补充|改成|改为|从|求和|计算|加上|输出|用|and |then |using |use |from |sum |add |change |also |\d)/i.test(t);
}

export function windowsIntent(text: string) {
  if (appRequest(text)) return "app";
  const words = text.trim();
  const question = /^(?:(?:what|why|when|where|who|which|explain)\b|how (?!about\b)|tell me about|你能做什么|你会什么|你是不是|为什么|怎么|如何)/i;
  const capability = /^(?:(?:can|could|are) you (?:able to|capable of|control (?:my |the )?(?:mouse|desktop|computer))\b|(?:你能|你可以|你会).*(?:吗|么|哪些|什么))/i;
  const comment = /^(?:i (?:do |can |don['’]t |can['’]t |see |saw )|(?:so[ ,]+)?you (?:can|cannot|can['’]t|did|didn['’]t)\b|(?:please )?(?:don['’]t|do not|never)\b|我看到|我没看到|不要|别打开)/i;
  const fragment = words.replace(/^[,，]\s*|[.。!?？！]+$/g, "");
  if (question.test(words) || capability.test(words) || comment.test(words) || appName(fragment) ||
      /^(?:thanks?|thank you|hello|hi|谢谢|你好)$/i.test(fragment)) return "conversation";
  if (/outlook/i.test(words)) return "outlookOnly";
  if (/(?:\bopen\b|打开).*(?:\b(?:excel (?:file|workbook|spreadsheet)|workbook|spreadsheet)\b|\.xlsx?\b|工作簿|Excel\s*(?:文件|表格))/i.test(words)) return "workbook";
  return "other";
}
