import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CodexAppServer, type AppServerOptions } from "../codex/appServer";
import { appRequest, type AppRequest } from "./windowsAppCommands";

const instructions = `Classify one Windows app request. Never call tools. Return JSON containing only "command":
"open NAME", "switch to NAME", "put NAME and NAME side by side", or "unsupported".
Keep both the action and the exact named app(s), including new or classic Outlook when specified.
Bringing a window to the front means switch, not open. Reject extra steps and ambiguous requests.`;

// These settings must apply before initialize: a thread override is too late to
// prevent a background plugin checkout from locking the temporary profile.
const profile = `web_search = "disabled"
[agents]
enabled = false
[features]
shell_tool = false
unified_exec = false
apps = false
hooks = false
plugins = false
code_mode_host = false
`;

export function matchesProposal(text: string, expected: AppRequest): boolean {
  try {
    const proposal = JSON.parse(text);
    if (typeof proposal?.command !== "string" || Object.keys(proposal).length !== 1) return false;
    const action = appRequest(proposal.command);
    if (!action || action.kind !== expected.kind) return false;
    return action.kind === "pair" && expected.kind === "pair"
      ? action.left === expected.left && action.right === expected.right
      : action.kind !== "pair" && expected.kind !== "pair" && action.name === expected.name;
  } catch { return false; }
}

interface ProposalConfig extends Pick<AppServerOptions, "codexPath" | "clientVersion" | "env"> {
  baseUrl: string;
  envKey: string;
  model: string;
}

// A proposal never runs in the user's project, with its tools, or with its approvals.
// The helper executes only the locally parsed request, never text from Codex.
export async function confirmAppProposal(config: ProposalConfig, text: string, expected: AppRequest, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || !config.env[config.envKey]) return false;
  const home = await mkdtemp(path.join(os.tmpdir(), "alc-proposal-"));
  const cwd = path.join(home, "empty");
  const server = new CodexAppServer({
    codexPath: config.codexPath, clientVersion: config.clientVersion, maxRestarts: 0,
    env: { ...config.env, CODEX_HOME: home }, cwd,
  });
  const cancelled = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  let stopping: Promise<void> | undefined;
  const stop = () => { stopping ??= server.stop(); };
  cancelled.addEventListener("abort", stop, { once: true });
  try {
    await mkdir(cwd);
    await writeFile(path.join(home, "config.toml"), profile, { flag: "wx" });
    if (cancelled.aborted) return false;
    let resolve!: (matched: boolean) => void;
    const promise = new Promise<boolean>(done => { resolve = done; });
    server.on("status", status => { if (status === "error" || status === "stopped") resolve(false); });
    server.on("request", req => { server.respondError(req.id, "Proposals cannot use tools"); resolve(false); });
    await server.start();
    if (cancelled.aborted) return false;
    const { thread } = await server.request("thread/start", {
      cwd, ephemeral: true, sandbox: "read-only", approvalPolicy: "on-request",
      model: config.model, modelProvider: "proposal", baseInstructions: instructions,
      config: {
        model_providers: { proposal: { name: "Proposal", base_url: config.baseUrl, env_key: config.envKey, wire_api: "responses" } },
      },
    });
    if (cancelled.aborted || !thread?.id) return false;
    let answer: string | undefined;
    server.on("notification", (method, p) => {
      if (p?.threadId !== thread.id) return;
      if (method === "item/started" && !["userMessage", "agentMessage", "reasoning"].includes(p.item?.type)) resolve(false);
      if (method === "item/completed" && p.item?.type === "agentMessage" && p.item.phase !== "commentary") {
        if (answer !== undefined) resolve(false);
        answer = p.item.text;
      }
      if (method === "turn/completed") resolve(p.turn?.status === "completed" && !!answer && matchesProposal(answer, expected));
    });
    await server.request("turn/start", {
      threadId: thread.id, input: [{ type: "text", text }],
      sandboxPolicy: { type: "readOnly" }, approvalPolicy: "on-request",
      outputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false },
    });
    return await promise && !cancelled.aborted;
  } catch { return false; }
  finally {
    cancelled.removeEventListener("abort", stop);
    await (stopping ?? server.stop());
    // A delayed Windows file unlock must not turn a successful proposal into a control failure.
    void rm(home, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 })
      .catch(() => console.warn("Could not remove the temporary Codex proposal profile"));
  }
}
