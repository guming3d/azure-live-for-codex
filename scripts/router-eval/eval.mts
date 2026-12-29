// Router evaluation, model only (no screen): which handler takes a request — instant / answer / realtime / planner /
// codex — measured on scripts/router-eval/cases.json. Three routers: rules only; rules then the decision model
// (TypeSafe jev-latest, a choice question, ~0.3 s); rules then gpt-6.1-terra (for comparison).
//   npx tsx scripts/router-eval/eval.mts [jev|terra|rules] [repeats]
// Keys from the environment (TYPESAFE_API_KEY, AZURE_OPENAI_API_KEY); nothing is printed of them.
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseInstant } from "../../src/main/skydive/instant";
import { azureStream } from "../../src/main/planner/model";

type Label = "instant" | "answer" | "realtime" | "planner" | "codex";
const data = JSON.parse(readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), process.env.CASES ?? "cases.json"), "utf8")) as { cases: { id: string; app: string; text: string; label: Label }[] };
const mode = process.argv[2] ?? "jev";
const repeats = Number(process.argv[3] ?? 1);

/** Heavy work Codex should take at once (code, commands, the web, batch). */
export const HEAVY = /项目|仓库|代码库|单元测试|跑.*测试|脚本|git\b|依赖|dev server|重构|refactor|批量|全部转|所有的?\s*\S*(都)?(转|改)|上网|网上|天气|最新的?.*文档|\brepo\b|run (the )?tests|\bscript\b|\binstall\b|codebase|\bnpm\b|\bpython\b.*run/i;

function rules(text: string, app: string): Label | null {
  if (parseInstant(text, null, Date.now(), app)) return "instant";
  if (HEAVY.test(text)) return "codex";
  return null;
}

const OPTIONS: Record<Exclude<Label, "instant">, string> = {
  answer: "Only talk: chat, general knowledge, or a question about what is visible on the screen right now (a page, an error, a chart, a document shown). Nothing is changed and no app data has to be looked up.",
  realtime: "Exactly one action on something already visible in the app in front: press one button or link, type into one field, press one key or shortcut, toggle one switch. If the request names a second action (then, and, name it, go to) or something that is not on screen yet, it is not this.",
  planner: "Several steps in apps on this Mac; looking up an app's own data (calendar events, emails, notes, files, settings panes); opening a page, folder or file and then doing something; editing one file (change, add or remove a line, create a small file); work across two apps; anything that sends, deletes, pays or logs in.",
  codex: "A coding agent's work: understanding or changing a whole project or codebase, running commands, scripts or tests, searching the web for current facts, batch work on many files, or long work. Editing one known file is not this.",
};
const INSTR = "Which handler should take this request from the user of a Mac? Choose by what has to be done, not by the words alone.";

async function jev(text: string, app: string): Promise<{ label: Label | null; p: number; ms: number }> {
  const t0 = Date.now();
  const r = await fetch("https://api.typesafe.ai/v1/systemone", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.TYPESAFE_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "jev-latest", state: { text: `Request: ${text}\nApp in front: ${app}`, context: {} }, questions: { route: { type: "choice", instructions: INSTR, criteria: OPTIONS } } }),
  });
  const j = (await r.json().catch(() => null)) as { answers?: { route?: { choice?: string; confidence?: number } } } | null;
  const c = j?.answers?.route?.choice as Label | undefined;
  return { label: c ?? null, p: j?.answers?.route?.confidence ?? 0, ms: Date.now() - t0 };
}

const cfg = readFileSync(path.join(os.homedir(), ".codex/config.toml"), "utf8");
const stream = azureStream(/base_url\s*=\s*"([^"]+)"/.exec(cfg)![1]!, process.env.AZURE_OPENAI_API_KEY!, () => "gpt-6.1-terra", 20);
async function terra(text: string, app: string): Promise<{ label: Label | null; p: number; ms: number }> {
  const t0 = Date.now();
  let out = "";
  const system = `${INSTR}\nAnswer with one word: answer, realtime, planner or codex.\n` + Object.entries(OPTIONS).map(([k, v]) => `- ${k}: ${v}`).join("\n");
  await stream({ system, text: `Request: ${text}\nApp in front: ${app}`, image: null }, (d) => { out += d; }, new AbortController().signal);
  const m = /\b(answer|realtime|planner|codex)\b/i.exec(out);
  return { label: (m?.[1]?.toLowerCase() as Label) ?? null, p: 1, ms: Date.now() - t0 };
}

const labels: Label[] = ["instant", "answer", "realtime", "planner", "codex"];
const per: Record<string, { right: number; all: number }> = Object.fromEntries(labels.map((l) => [l, { right: 0, all: 0 }]));
const confusion: Record<string, number> = {};
const misses: string[] = [];
const ms: number[] = [];
for (let k = 0; k < repeats; k++) {
  for (const c of data.cases) {
    let got = rules(c.text, c.app);
    if (!got && mode !== "rules") {
      const r = mode === "terra" ? await terra(c.text, c.app) : await jev(c.text, c.app);
      ms.push(r.ms);
      got = r.label;
    }
    got ??= "planner"; // rules only: everything else goes to the planner, as now
    per[c.label]!.all++;
    if (got === c.label) per[c.label]!.right++;
    else { misses.push(`${c.id} [${c.label} → ${got}] ${c.text.slice(0, 70)}`); confusion[`${c.label}→${got}`] = (confusion[`${c.label}→${got}`] ?? 0) + 1; }
  }
}
const right = Object.values(per).reduce((a, b) => a + b.right, 0), all = Object.values(per).reduce((a, b) => a + b.all, 0);
ms.sort((a, b) => a - b);
console.log(`router: rules${mode === "rules" ? " only" : ` + ${mode}`} — ${right}/${all} (${((100 * right) / all).toFixed(1)} %)${ms.length ? `, model median ${ms[Math.floor(ms.length / 2)]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms` : ""}`);
for (const l of labels) console.log(`  ${l.padEnd(8)} ${per[l]!.right}/${per[l]!.all}`);
console.log("  confusions:", JSON.stringify(confusion));
console.log(misses.slice(0, 40).map((m) => "  - " + m).join("\n"));
