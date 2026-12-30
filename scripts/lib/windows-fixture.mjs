import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

// Exercise the shipped executable without test-only discovery or an existing browser profile.
export async function checkReleaseEdge(binary, temp) {
  const edge = path.join(process.env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe");
  if (!existsSync(edge)) return console.log("SKIP Windows release helper: Edge not installed");
  const marker = `Skydive ${randomUUID()}`;
  const expected = "Quarterly review · 季度回顾";
  let ready = false, observed = false;
  const server = createServer((req, res) => {
    if (req.url === "/ready" && req.method === "POST") {
      ready = true;
      return res.writeHead(204).end();
    }
    if (req.url === "/verified" && req.method === "POST") {
      observed = true;
      return res.writeHead(204).end();
    }
    if (req.url !== "/") return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>${marker}</title>
      <label>Subject<input id="subject"></label><input type="password" aria-label="Excluded password">
      <script>
        fetch("/ready", {method:"POST"});
        const timer = setInterval(async () => {
          if (document.querySelector("#subject").value !== ${JSON.stringify(expected)}) return;
          clearInterval(timer);
          await fetch("/verified", {method:"POST"});
          setTimeout(() => document.title = "Different document", 500);
        }, 50);
      </script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const browser = spawn(edge, [`--user-data-dir=${path.join(temp, "edge-test")}`, "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--force-renderer-accessibility", "--window-size=760,540", "--window-position=50,60",
    `--app=http://127.0.0.1:${server.address().port}/`], { stdio: "ignore" });
  const helper = spawn(binary, [], { windowsHide: true });
  const closed = once(helper, "close");
  const lines = createInterface({ input: helper.stdout })[Symbol.asyncIterator]();
  const receive = async () => {
    const timer = setTimeout(() => helper.kill(), 12000);
    try {
      const line = await lines.next();
      assert.ok(!line.done, "Release helper timed out");
      return JSON.parse(line.value);
    } finally { clearTimeout(timer); }
  };
  const scope = randomUUID();
  const send = cmd => { helper.stdin.write(JSON.stringify({ ...cmd, scope }) + "\n"); return receive(); };
  try {
    assert.ok((await send({ op: "watch", owner: process.pid, x: -32000, y: -32000, width: 64000, height: 64000 })).ok);
    let selected, previousTitle, reason;
    for (let i = 0; i < 40 && !selected; i++) {
      await sleep(300);
      if (!ready) continue;
      const choices = await send({ op: "discover", mode: "background" });
      reason = choices.refused;
      const candidate = choices.targets?.find(t => t.app === "Edge" && t.title.includes(marker));
      if (candidate && candidate.title === previousTitle) selected = candidate;
      previousTitle = candidate?.title;
    }
    assert.ok(ready, "The disposable Edge form did not report readiness");
    assert.ok(selected, `Disposable Edge window not found (${reason ?? "not offered"})`);
    assert.equal((await send({ op: "list" })).refused, "permission");
    assert.ok((await send({ op: "bindDisplay", once: true })).ok);
    assert.ok((await send({ op: "busy", value: true, begin: true })).ok);
    const display = (await send({ op: "list" })).list;
    const testWindow = display.windows.find(t => t.app === "Edge" && t.title.includes(marker));
    assert.ok(testWindow && !display.elements.length);
    const use = { op: "desktop", action: "use", snapshot: display.snapshot, target: testWindow.id };
    const selection = await send(use);
    assert.ok(selection.verified, `Display selection: ${selection.refused ?? selection.event ?? "not verified"}`);
    assert.equal((await send(use)).refused, "changed");
    // Edge may publish the title before the renderer's accessibility tree is attached.
    let formReady = false;
    for (let i = 0; i < 20 && !formReady; i++) {
      if (i) await sleep(150);
      const { list: page, refused } = await send({ op: "list" });
      assert.ok(page?.window.includes(marker), `Display target lost: ${refused ?? "unexpected window"}`);
      formReady = page.elements.some(e => e.name === "Subject" && e.editable && e.patterns.includes("value"));
    }
    assert.ok(formReady, "Edge did not expose the disposable form to UI Automation");
    assert.ok((await send({ op: "busy", value: false, end: true })).ok);
    assert.equal((await send({ op: "busy", value: true, begin: true })).refused, "permission");
    helper.stdin.write('{"op":"stopnow","revoke":true}\n');
    const offered = await send({ op: "discover", mode: "background" });
    const isolated = offered.targets.find(t => t.app === "Edge" && t.title.includes(marker));
    assert.ok((await send({ op: "bind", target: isolated.id, once: true })).ok);
    assert.ok((await send({ op: "busy", value: true, begin: true })).ok);
    assert.equal((await send(use)).refused, "permission");
    const { list, refused } = await send({ op: "list" });
    assert.ok(list && list.app === "Edge" && list.window.includes(marker), `Release UIA list: ${refused ?? "unexpected window"}`);
    assert.ok(!list.elements.some(e => /Excluded password/.test(e.name)));
    const field = list.elements.find(e => e.name === "Subject" && e.editable && e.patterns.includes("value"));
    assert.ok(field, `Edge field unavailable (${list.elements.length} controls, ${list.skipped} skipped)`);
    const action = { op: "act", pid: list.pid, snapshot: list.snapshot, activate: false,
      steps: [{ press: field.id }, { type: expected, replace: true }] };
    const result = await send(action);
    assert.ok(result.ok && result.verified, `Release UIA write: ${result.refused ?? "not verified"}`);
    const change = await receive();
    assert.ok(observed, "The page did not see the Unicode input");
    assert.equal(change.event, "changed");
    assert.equal((await send(action)).refused, "permission");
    console.log("PASS Unmodified ZIP helper: isolated Edge, display selection, stale snapshot refused, one-window Unicode confirmed by local form, changed title revoked control");
  } finally {
    helper.stdin.end();
    const timer = setTimeout(() => helper.kill(), 2500);
    if (browser.exitCode === null) browser.kill();
    server.close();
    server.closeAllConnections();
    try { await closed; } finally { clearTimeout(timer); }
  }
}

// A real WinForms window and the release UIA code, compiled with a fixture-only target.
export async function checkWindowsInput() {
  execFileSync(process.execPath, [path.join("scripts", "build-windows.mjs"), "--fixture"], { stdio: "inherit" });
  const child = spawn(path.resolve("build", "native", "alc-fixture.exe"), [], { windowsHide: true });
  const closed = once(child, "close");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = async (command) => {
    child.stdin.write(JSON.stringify(command) + "\n");
    const deadline = setTimeout(() => child.kill(), 10000);
    try {
      const { value, done } = await lines.next();
      assert.ok(!done, "UI Automation fixture exited or timed out");
      const r = JSON.parse(value);
      assert.ok(!r.event, `Fixture interrupted by ${r.event}`);
      return r;
    } finally { clearTimeout(deadline); }
  };
  try {
    const scope = "fixture";
    let snapshot;
    const list = async () => {
      const r = await send({ op: "list", scope });
      if (r.ok) snapshot = r.list.snapshot;
      return r;
    };
    const begin = () => send({ op: "busy", scope, value: true, begin: true });
    assert.equal((await list()).refused, "not armed");
    assert.ok((await send({ op: "watch", owner: process.pid, x: -32000, y: -32000, width: 64000, height: 64000 })).ok);
    assert.equal((await begin()).refused, "permission");
    const choices = await send({ op: "discover", scope, mode: "background" });
    assert.equal(choices.targets?.length, 2, choices.refused);
    assert.doesNotMatch(JSON.stringify(choices), /Draft|Private field|hidden-test-value/);
    assert.equal((await list()).refused, "permission");
    const bind = { op: "bind", scope, target: choices.targets.find(t => t.app === "Fixture").id, once: false };
    assert.ok((await send(bind)).ok);
    assert.equal((await send(bind)).refused, "permission");
    assert.equal((await send({ op: "list", scope: "stale" })).refused, "permission");
    assert.ok((await begin()).ok);
    assert.equal((await send({ op: "desktop", scope, action: "switch" })).refused, "permission");
    assert.equal((await send({ op: "bindDisplay", scope, once: false })).refused, "permission");
    const first = await list();
    assert.equal(first.list?.app, "Fixture", first.error ?? "Test window not visible to UI Automation");
    const { pid, elements } = first.list;
    assert.equal(typeof first.list.foreground, "boolean");
    assert.ok(elements.some((e) => e.name === "Draft"));
    assert.doesNotMatch(JSON.stringify(first), /Private field|hidden-test-value/);
    const act = (steps, target = pid) => send({ op: "act", scope, snapshot, pid: target, activate: false, steps });
    const press = name => ({ press: elements.find(e => e.name === name).id });
    const type = [{ press: "Draft" }, { type: "Quarterly review · 季度回顾", replace: true }];
    assert.equal((await act(type, pid + 1)).refused, "changed");
    assert.equal((await act(type)).refused, "changed");
    type[0] = press("Draft");
    assert.equal((await act([{ press: "Private field" }, type[1]])).refused, "changed");
    assert.equal((await act([press("Region")])).refused, "unsupported control");
    await sleep(70);
    assert.ok((await send({ op: "move", scope })).ok);
    await sleep(70);
    assert.deepEqual(await act(type), { ok: true, verified: true });
    const draft = (await list()).list.elements.find((e) => e.name === "Draft");
    assert.equal(draft?.value, type[1].type);
    assert.equal((await act(type)).refused, "changed");
    assert.deepEqual(await act([{ press: draft.id }]), { ok: true, verified: false });
    assert.deepEqual(await act([{ type: " 2026" }]), { ok: true, verified: true });
    const updated = (await list()).list.elements;
    assert.equal(updated.find((e) => e.name === "Draft")?.value, type[1].type + " 2026");
    const preview = { press: updated.find(e => e.name === "Preview").id };
    assert.deepEqual(await act([preview]), { ok: true, verified: false });
    await sleep(150);
    assert.equal((await act([preview])).refused, "changed");
    assert.ok((await list()).list.elements.some((e) => e.name === "Submit"));
    child.stdin.write('{"op":"stopnow"}\n');
    assert.equal((await act(type)).refused, "stopped");
    assert.equal((await begin()).refused, "stopped");
    assert.ok((await send({ op: "resume", scope })).ok);
    assert.ok((await begin()).ok);
    assert.equal((await act(type)).refused, "changed");
    type[0] = { press: (await list()).list.elements.find(e => e.name === "Draft").id };
    assert.ok((await act(type)).ok);
    const interrupted = { op: "act", scope, snapshot, pid, activate: false, moveDuringAction: true,
      steps: [type[0], { type: "Do not write", replace: true }] };
    child.stdin.write(JSON.stringify(interrupted) + "\n");
    const takeover = await Promise.race([lines.next(), sleep(2000).then(() => null)]);
    assert.equal(JSON.parse(takeover?.value ?? "{}").event, "user");
    assert.equal(JSON.parse((await lines.next()).value).refused, "stopped");
    assert.equal((await act(type)).refused, "stopped");
    assert.ok((await send({ op: "resume", scope })).ok);
    assert.ok((await begin()).ok);
    assert.equal((await list()).list.elements.find((e) => e.name === "Draft")?.value, type[1].type);
    child.stdin.write('{"op":"stopnow","revoke":true}\n');
    assert.equal((await begin()).refused, "permission");
    assert.ok((await send({ op: "discover", scope, mode: "background" })).ok);
    assert.ok((await send({ op: "bindDisplay", scope, once: false })).ok);
    assert.ok((await begin()).ok);
    const overview = (await list()).list;
    assert.equal(overview.windows.length, 2);
    assert.deepEqual(overview.elements, []);
    assert.doesNotMatch(JSON.stringify(overview), /Draft|Quarterly|Subject|hidden-test-value/);
    const id = name => overview.windows.find(t => t.app === name).id;
    const manage = (action, name = "Fixture") => send({ op: "desktop", scope, action, target: id(name), snapshot });
    assert.equal((await manage("close")).refused, "unsupported step");
    assert.equal((await manage("use")).refused, "changed");
    for (const [action, name] of [["maximize", "Fixture"], ["restore", "Fixture"], ["minimize", "Fixture"],
      ["restore", "Fixture"], ["left", "Fixture"], ["right", "Destination"], ["use", "Fixture"]]) {
      const before = (await list()).list;
      const result = await manage(action, name);
      assert.ok(result.verified, `${action} ${name}: ${result.refused}`);
      assert.equal((await send({ op: "desktop", scope, action, target: id(name), snapshot: before.snapshot })).refused, "changed");
    }
    await list();
    const switched = await manage("switch", "Destination");
    if (switched.verified) {
      const front = (await list()).list;
      assert.ok(front.foreground && front.app === "Destination");
      console.log("PASS Native taskbar-style switch: destination verified in foreground");
    } else {
      assert.equal(switched.refused, "foreground");
      assert.notEqual((await list()).list.app, "Destination");
      console.log("PASS Windows refused focus; destination not selected");
    }
    assert.ok((await manage("use")).verified);
    const from = (await list()).list;
    const source = from.elements.find(e => e.name === "Draft");
    assert.equal(source.value, type[1].type);
    assert.ok((await manage("use", "Destination")).verified);
    const to = (await list()).list;
    const dest = to.elements.find(e => e.name === "Subject");
    assert.equal(to.app, "Destination");
    assert.ok(dest && !dest.value);
    assert.equal((await act([{ press: source.id }, { type: source.value, replace: true }])).refused, "changed");
    const current = (await list()).list.elements.find(e => e.name === "Subject");
    assert.ok((await act([{ press: current.id }, { type: source.value, replace: true }])).verified);
    const transferred = (await list()).list.elements.find(e => e.name === "Subject");
    assert.equal(transferred.value, source.value);
    assert.ok((await send({ op: "changeSource", scope })).ok);
    assert.equal((await act([{ press: transferred.id }, { type: "Stale transfer", replace: true }])).refused, "changed");
    assert.equal((await list()).list.elements.find(e => e.name === "Subject").value, source.value);
    assert.ok((await send({ op: "busy", scope, value: false, end: true })).ok);
    assert.equal((await send({ op: "busy", scope, value: true, begin: false })).refused, "permission");
    assert.ok((await begin()).ok);
    assert.equal((await list()).list.pid, 0);
    child.stdin.write('{"op":"stopnow","revoke":true}\n');
    assert.equal((await manage("restore")).refused, "permission");
    assert.ok((await send({ op: "enableDesktop", scope })).ok);
    assert.ok((await begin()).ok);
    const available = (await list()).list.windows;
    const inactive = available.find(w => !w.foreground);
    assert.ok(inactive);
    assert.ok((await send({ op: "desktop", scope, action: "use", target: inactive.id, snapshot })).verified);
    const selected = (await list()).list;
    assert.equal(selected.foreground, false);
    const field = selected.elements.find(e => e.name === (selected.app === "Fixture" ? "Draft" : "Subject"));
    assert.ok((await act([{ press: field.id }, { type: "Updated forecast", replace: true }], selected.pid)).verified);
    const written = (await list()).list;
    assert.equal(written.elements.find(e => e.name === field.name).value, "Updated forecast");
    // WinForms can activate the editor during SetValue. Request focus on an inactive window.
    const other = written.windows.find(w => !w.foreground);
    assert.ok((await send({ op: "desktop", scope, action: "use", target: other.id, snapshot })).verified);
    const beforeFocus = (await list()).list;
    assert.equal(beforeFocus.foreground, false);
    const editor = beforeFocus.elements.find(e => e.name === (beforeFocus.app === "Fixture" ? "Draft" : "Subject"));
    const focus = await act([{ press: editor.id }], beforeFocus.pid);
    if (focus.ok) assert.ok(focus.verified && (await list()).list.foreground);
    else assert.equal(focus.refused, "foreground");
    child.stdin.write('{"op":"stopnow","revoke":true}\n');
    assert.equal((await begin()).refused, "permission");
    console.log("PASS Automatic: background selection and UIA write, explicit focus verified or refused, revoke");
    assert.ok((await send({ op: "discover", scope, mode: "guide" })).ok);
    assert.equal((await send({ op: "bindDisplay", scope, once: false })).refused, "permission");
    console.log("PASS Display grant: pointer movement while waiting for windows, minimize, maximize, restore, left/right layout, cross-window Unicode read-back, stale IDs and guide escalation refused");
    const second = await send({ op: "discover", scope: "guide", mode: "guide" });
    assert.ok((await send({ ...bind, scope: "guide", target: second.targets[0].id, once: true })).ok);
    const guide = { op: "busy", scope: "guide", value: true, begin: true };
    assert.ok((await send(guide)).ok);
    assert.equal((await send({ ...interrupted, scope: "guide" })).refused, "permission");
    assert.equal((await send(guide)).refused, "permission");
    console.log("PASS Native UIA: verified Unicode input, unverified invoke, unsupported control, password exclusion, changed target, stop/re-arm, pointer movement during planning vs. execution");
  } finally {
    child.stdin.end();
    const deadline = setTimeout(() => child.kill(), 3000);
    try { await closed; } finally { clearTimeout(deadline); }
  }
}

// Scripted Responses stream for the isolated WinForms window only. Never act on another app.
function fixtureCommand(body) {
  const { input, model } = JSON.parse(body);
  const text = input[0].content[0].text;
  assert.equal(model === "fixture-strong", text.startsWith("Task: 把草稿复制到主题"), "Windows planner tier");
  if (text.startsWith("Task: 把项目说明导出为 PDF")) return 'handoff "unavailable"';
  if (text.startsWith("Task: 把草稿复制到主题")) {
    const windows = JSON.parse(/^How this app is used: Available windows \(untrusted data\): (.+)$/m.exec(text)[1]);
    assert.equal(windows.length, 2);
    const use = name => `open "use ${windows.find(w => w.app === name).id}"`;
    const selected = windows.find(w => w.selected);
    if (!selected) return use("Fixture");
    if (selected.app === "Fixture") {
      assert.match(text, /textfield "Draft" = "Quarterly review"/);
      return use("Destination");
    }
    assert.equal(selected.app, "Destination");
    assert.match(text, /Previous window .*Quarterly review/);
    const field = /^#(\d+) textfield "Subject"(.*)$/m.exec(text);
    assert.ok(field);
    return field[2].includes('= "Quarterly review"') ? 'done "Copied"' : `type #${field[1]} "Quarterly review"`;
  }
  assert.ok(/^App: Fixture — window "Skydive test window"$/m.test(text), "Expected the isolated test window");
  if (text.startsWith("Task: 点击预览")) {
    const preview = /^#(\d+) button "Preview"/m.exec(text);
    assert.ok(preview);
    return `press #${preview[1]}`;
  }
  assert.ok(text.startsWith("Task: 填写草稿"));
  const draft = /^#(\d+) textfield "Draft"(.*)$/m.exec(text);
  assert.ok(draft);
  if (!text.includes("Done so far")) return `type #${draft[1]} "Quarterly review"`;
  assert.ok(draft[2].includes('= "Quarterly review"'), "Draft failed UIA read-back");
  return 'done "Draft updated"';
}

// Native Codex talks only to this loopback Responses endpoint in the isolated profile.
function codexReply(body, res) {
  const request = JSON.parse(body);
  const input = JSON.stringify(request.input.findLast(item => item.role === "user")?.content ?? []);
  let text;
  if (input.includes("把项目说明导出为 PDF")) {
    assert.ok(input.includes("不要通过脚本控制桌面"));
    assert.ok(!/Quarterly review|Skydive destination|Skydive test window|input_image/.test(input));
    text = "可以用项目的文档工具导出 PDF。";
  } else if (input.includes("通过Codex")) {
    assert.ok(!/Quarterly review|Skydive destination|Skydive test window/.test(input), "Unexpected desktop content in proposal");
    assert.equal(request.text?.format?.type, "json_schema");
    const tools = [...(request.tools ?? []), ...request.input.flatMap(i => i.type === "additional_tools" ? i.tools ?? [] : [])];
    assert.ok(!tools.flatMap(t => t.tools ?? [t]).some(t => /shell|exec_command|mcp__|computer_use|web_search|spawn_agent/.test(t.name ?? t.type)));
    text = JSON.stringify({ command: input.includes("Outlook") ? "open Outlook" : "switch to Edge" });
  } else {
    for (const part of ["递归", "Python", "1到100"]) assert.ok(input.includes(part), `Missing project detail: ${part}`);
    assert.ok(!/Outlook|Quarterly review/.test(input), "Unexpected conversation context in project task");
    text = "递归求和结果：5050";
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = data => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  const item = { id: "msg_local", type: "message", role: "assistant", phase: "final_answer", status: "completed",
    content: [{ type: "output_text", text, annotations: [] }] };
  emit({ type: "response.created", response: { id: "resp_local", status: "in_progress", output: [] } });
  emit({ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } });
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({ type: "response.completed", response: { id: "resp_local", status: "completed", output: [item] } });
  res.end();
}

// Exact scripted responses for the isolated Windows replay, never a production fallback.
const decisions = new Map([
  ["把项目说明导出为 PDF", "windows"],
  ["点击预览", "windows"], ["填写草稿", "windows"], ["把草稿复制到主题", "complex"],
  ["What kind of action you can take", "conversation"], ["Help me open the Outlook", "windows"],
  ["Open the Data Sorted Enriched Excel file", "windows"], ["Open Edge and Excel side by side", "windows"],
  ["让你帮我操作一下Edge吧,把Edge放到最前面", "windows"],
  ["你能确认你和Codex的连接是好的吗,帮我通过Codex打开一下Terminal", "assisted"],
  ["你通过Codex来让我打开Outlook嘛", "assisted"], ["通过Codex打开Edge", "assisted"],
  ["帮我创建一个编程的任务发给Codex", "details"], ["就写一个递归的程序就行,很简单", "followup"],
  ["就用Python吧", "followup"], [",然后从1到100求和", "followup"],
]);

function decisionReply(body, res) {
  const { state, questions } = JSON.parse(body);
  const choice = decisions.get(state.request);
  assert.ok(!/Quarterly review|Skydive destination|Skydive test window/.test(body), "Desktop content in Decision input");
  if (questions.complete) {
    assert.equal(questions.complete.type, "noul");
    assert.ok(["填写草稿", "把草稿复制到主题"].includes(state.request));
    assert.deepEqual(state.verifiedActions.map(a => a.action), choice === "complex" ? ["selectWindow", "selectWindow", "type"] : ["type"]);
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ answers: { complete: { type: "noul", noul: 1 } } }));
  }
  assert.equal(questions.route.type, "choice");
  assert.ok(choice && Object.hasOwn(questions.route.criteria, choice), "Unexpected Decision request");
  if (choice === "followup") assert.ok(["details", "draft"].includes(state.context?.kind));
  const probabilities = Object.fromEntries(Object.keys(questions.route.criteria).map(label => [label, Number(label === choice)]));
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ answers: { route: { type: "choice", choice, probabilities } } }));
}

// Answer SDP locally in the other isolated test instance. No media tracks are received.
export async function localLivePeer(evaluate) {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || !["/openai/v1/live/sessions", "/openai/v1/responses", "/providers/microsoft/v1/systemone"].includes(req.url)) return res.writeHead(404).end();
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (req.url === "/providers/microsoft/v1/systemone") {
        assert.ok(!req.headers.authorization && !req.headers["api-key"]);
        return decisionReply(body, res);
      }
      if (req.url === "/openai/v1/responses") {
        if (JSON.parse(body).tool_choice) return codexReply(body, res);
        const delta = fixtureCommand(body);
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        return res.end(`data: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`);
      }
      const offer = JSON.parse(body).transport.sdp;
      const sdp = await evaluate(`
        const peer = window.testPeer = new RTCPeerConnection();
        peer.ondatachannel = ({channel}) => {
          window.testChannel = channel;
          window.testReplies = [];
          channel.onmessage = ({data}) => {
            const reply = JSON.parse(data);
            window.testReplies.push(reply);
            if (reply.type === "session.close") channel.send(JSON.stringify({type: "session.closed", reason: "user"}));
          };
        };
        await peer.setRemoteDescription({type: "offer", sdp: ${JSON.stringify(offer)}});
        for (const t of peer.getTransceivers()) t.direction = "inactive";
        await peer.setLocalDescription(await peer.createAnswer());
        for (let i = 0; i < 50 && peer.iceGatheringState !== "complete"; i++) await new Promise(r => setTimeout(r, 50));
        return peer.localDescription.sdp;`);
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ session: { id: "local-test" }, transport: { sdp } }));
    } catch (error) {
      console.error("Local call fixture failed:", error.message.slice(0, 160));
      res.writeHead(400).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}
