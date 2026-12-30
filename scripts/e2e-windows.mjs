// Exercise the actual ZIP, with no Azure session, real microphone or camera, or user profile.
// npm run test:win [-- --with-codex]   (optional: verify a native codex.exe on PATH)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deleteTestThreadsOnExit } from "./lib/codex-threads.mjs";
import { checkReleaseEdge, checkWindowsInput, localLivePeer } from "./lib/windows-fixture.mjs";

assert.equal(process.platform, "win32", "Run this smoke test on Windows");
const version = readFileSync("VERSION", "utf8").trim();
const name = "Azure Live for Codex";
const zip = path.resolve(process.env.ALC_WINDOWS_OUT || "out", "make", "zip", "win32", "x64", `${name}-win32-x64-${version}.zip`);
const root = mkdtempSync(path.join(tmpdir(), "alc-windows-"));
const temp = path.join(root, "app");
mkdirSync(temp);
const withCodex = process.argv.includes("--with-codex");
const windows = [];
process.once("exit", () => rmSync(root, { force: true, recursive: true, maxRetries: 10 }));
process.env.CODEX_HOME = path.join(root, "codex");
mkdirSync(process.env.CODEX_HOME);
if (withCodex) {
  process.env.CODEX_BIN = execFileSync("where.exe", ["codex.exe"], { encoding: "utf8" }).split(/\r?\n/)[0];
  // The final app-server can leave a plugin checkout locked briefly. Allow asynchronous
  // retries before process exit, keeping the synchronous exit hook for abnormal termination.
  await deleteTestThreadsOnExit(() => rm(root, { force: true, recursive: true, maxRetries: 12, retryDelay: 200 }));
}

async function connect(page, app) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  app.sockets.push(ws);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const command = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => reject(new Error("Renderer timed out")), 15000);
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      if (msg.error || msg.result.exceptionDetails) reject(new Error(msg.error?.message ?? msg.result.exceptionDetails.exception?.description));
      else resolve(msg.result.result?.value);
    };
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = expression => command("Runtime.evaluate", { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true, userGesture: true });
  evaluate.click = async selector => {
    const point = await evaluate(`const b = document.querySelector(${JSON.stringify(selector)});
      b.scrollIntoView({block:"nearest"}); const r = b.getBoundingClientRect();
      return {x:r.x + r.width/2, y:r.y + r.height/2};`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await command("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 });
    }
  };
  return evaluate;
}

async function launch(lang, nativeCodex, expectFileKey = false) {
  const profile = path.join(temp, lang);
  const env = {
    SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp, USERPROFILE: temp,
    APPDATA: temp, LOCALAPPDATA: temp, CODEX_HOME: expectFileKey ? path.join(temp, "local-peer") : process.env.CODEX_HOME,
    AZURE_SKYDIVE_COMPLEX_PLANNER: "fixture-strong",
    PATH: nativeCodex ? process.env.PATH : path.join(process.env.SystemRoot, "System32"),
  };
  const args = [`--user-data-dir=${profile}`, `--alc-lang=${lang}`, "--remote-debugging-port=0"];
  if (lang === "zh") args.push("--use-fake-device-for-media-stream=device-count=2");
  // A helper can outlive the main process briefly. Its inherited working directory must not pin the extraction.
  const child = spawn(path.join(temp, `${name}.exe`), args, { cwd: tmpdir(), env, stdio: "ignore" });
  const app = { child, lang, sockets: [] };
  windows.push(app);
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 150; i++) {
    await sleep(200);
    assert.equal(child.exitCode, null, "App quit during startup");
    if (!existsSync(portFile)) continue;
    if (!app.evaluate) {
      let port;
      try {
        port = Number(readFileSync(portFile, "utf8").split(/\r?\n/)[0]);
      } catch (error) {
        if (error.code === "EBUSY" || error.code === "ENOENT") continue;
        throw error;
      }
      if (!port) continue;
      app.pages = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const pages = await app.pages();
      const page = pages.find((p) => p.type === "page" && p.url.startsWith("file:"));
      if (!page) continue;
      app.evaluate = await connect(page, app);
    }
    const ready = await app.evaluate(`if (!document.querySelector(".composer")) return false;
      const s = await azureLive.getState();
      return s.lang === "${lang}" && s.env.hasAzureKey === ${expectFileKey} && s.env.azureKeyFromFile === ${expectFileKey}
        && ${nativeCodex ? 's.codex.status === "ready" && !!s.env.codexVersion' : '!s.env.codexPath && s.env.problems.length > 0'};`);
    if (ready) return app.evaluate;
  }
  throw new Error(`Packaged ${lang} app did not reach the expected startup state`);
}

async function waitFor(evaluate, expression, label, timeout = 15000) {
  for (let i = 0; i < timeout / 150; i++) {
    if (await evaluate(`const s = await azureLive.getState(); return !!(${expression});`)) return;
    await sleep(150);
  }
  const state = await evaluate(`const s = await azureLive.getState();
    return [s.live.status, s.share.kind, s.skydive.phase, s.skydive.paused, s.skydive.message, document.querySelector(".toast")?.innerText,
      (await navigator.mediaDevices.enumerateDevices()).map(d => d.kind)];`);
  assert.fail(`${label} timed out: ${JSON.stringify(state)}`);
}

let peer;
try {
  await checkWindowsInput();
  execFileSync("tar.exe", ["-xf", zip, "-C", temp]);
  assert.ok(existsSync(path.join(temp, "resources", "alc-input.exe")));
  await checkReleaseEdge(path.join(temp, "resources", "alc-input.exe"), temp);
  const run = await launch("en", withCodex);
  assert.equal(await run(`const entry = document.querySelector(".skydive-entry");
    const s = await azureLive.saveSettings({allowComputerUse:true, skydiveDirectClick:true, maskPasswordApps:true});
    entry.click();
    return entry.getBoundingClientRect().width > 0 && !!document.querySelector('button[title="Start voice"]')
      && s.settings.skydiveShortcut === "Control+Alt+Space" && !s.settings.allowComputerUse && s.settings.windowsControl === "ask"
      && !s.settings.skydiveDirectClick && !s.settings.maskPasswordApps;`), true);
  await waitFor(run, `document.querySelector(".dialog h3")?.innerText === "Skydive · Choose a display" && document.querySelector(".source")`, "Skydive picker");
  assert.equal(await run(`document.querySelector(".dialog-head button").click();
    await azureLive.skydive("activate","screen:0:0");
    const s = await azureLive.getState();
    return !s.skydive.active && s.live.status === "idle" && s.share.kind === "none";`), true);
  console.log(`PASS Windows ZIP ${version}: visible Skydive entry, cancel before sharing, unarmed control denied${withCodex ? ", native Codex ready" : ""}`);

  const marker = `fixture-${process.pid}-not-a-credential`;
  peer = await localLivePeer(run);
  mkdirSync(path.join(temp, "local-peer"));
  writeFileSync(path.join(temp, "local-peer", "config.toml"), `model_provider = "local"\n[features]\nplugins = false\napps = false\n[model_providers.local]\nname = "Local fixture"\nwire_api = "responses"\nbase_url = "http://127.0.0.1:${peer.address().port}/openai/v1"\nenv_key = "AZURE_OPENAI_API_KEY"\nrequest_max_retries = 0\nstream_max_retries = 0\n`, { flag: "wx" });
  writeFileSync(path.join(temp, ".env"), `AZURE_OPENAI_API_KEY="${marker}"\r\n`, { flag: "wx" });
  const target = await launch("zh", withCodex, true);
  assert.equal(await target(`return JSON.stringify(await azureLive.getState()).includes(${JSON.stringify(marker)});`), false);
  console.log("PASS External .env detected; key absent from renderer state");
  const title = `ALC capture fixture ${process.pid}`;
  assert.equal(await target(`document.title = ${JSON.stringify(title)};
    const media = await navigator.mediaDevices.getUserMedia({audio:true, video:true});
    const ok = !!document.querySelector('button[title="开始语音"]') && media.getTracks().length === 2;
    media.getTracks().forEach(t => t.stop());
    // Chromium can disconnect its virtual camera when monitor capture starts.
    // Use a separate synthetic camera for the in-call switch, never a physical device.
    const devices = navigator.mediaDevices;
    const original = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async options => {
      if (!options.video) return original(options);
      const canvas = window.cameraCanvas = document.createElement("canvas");
      const source = canvas.captureStream(15);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#226688";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      window.testCamera = source.getVideoTracks()[0];
      return source;
    };
    return ok;`), true);
  console.log("PASS Chinese UI and synthetic microphone/camera");

  const id = await run(`const sources = await azureLive.listCaptureSources("window");
    return sources.find(s => s.name === ${JSON.stringify(title)})?.id;`);
  assert.match(id, /^window:/, "Test window was not offered");
  const share = (source) => run(`await azureLive.selectCaptureSource(${JSON.stringify(source)});
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({video:true, audio:false});
      const track = stream.getVideoTracks()[0];
      const surface = track.getSettings().displaySurface;
      track.stop();
      return surface;
    } catch (e) { return e.name; }`);
  assert.equal(await share(id), "window");
  for (const invalid of [id, "system", "screen:0:0"]) {
    assert.match(await share(invalid), /^(AbortError|NotAllowedError|NotReadableError)$/);
  }
  const display = await run(`return (await azureLive.listCaptureSources("screen"))[0]?.id;`);
  assert.match(display, /^screen:/);
  assert.equal(await share(display), "monitor");
  assert.match(await share(display), /^(AbortError|NotAllowedError|NotReadableError)$/);
  await run(`await azureLive.listCaptureSources("screen");`);
  assert.match(await share(id), /^(AbortError|NotAllowedError|NotReadableError)$/);
  console.log("PASS Selected window and monitor; wrong kind, system picker and replay denied");

  const chooseDesktop = async () => {
    await waitFor(target, `document.querySelector(".dialog h3")?.innerText === "Skydive · 选择屏幕" && document.querySelector(".source")`, "Chinese display picker");
    await target(`document.querySelector(".source").click();`);
    await waitFor(target, `s.live.status === "connected" && s.share.kind === "screen" && s.skydive.active && !s.skydive.paused`, "Skydive activation");
  };
  await target(`document.querySelector(".skydive-entry").click();`);
  await chooseDesktop();
  const app = windows.at(-1);
  const page = (await app.pages()).find((p) => p.url.endsWith("#capsule"));
  assert.ok(page, "Missing Skydive capsule");
  const capsule = await connect(page, app);
  await waitFor(capsule, `document.querySelector(".cap-btn")?.innerText === "暂停"`, "Capsule ready");
  const switchOff = `document.querySelector('.desktop-switch[aria-checked="false"]:enabled') && !s.skydive.controlTarget && !s.skydive.controlPrompt`;
  const switchOn = `document.querySelector('.desktop-switch[aria-checked="true"]:enabled') && s.skydive.controlTarget && !s.skydive.controlPrompt`;
  await waitFor(capsule, switchOff, "Desktop control starts off");
  const initialEpoch = await capsule(`document.querySelector(".desktop-switch").click(); return (await azureLive.getState()).skydive.controlEpoch;`);
  await target(`await azureLive.skydive("enableDesktop", "${initialEpoch}"); await azureLive.submitText("打开记事本");`);
  assert.ok(await capsule(`const s = await azureLive.getState(); return !!(${switchOff}) && !s.task;`), "Neither a synthetic click, main window nor request grants access");
  await capsule.click(".desktop-switch");
  await waitFor(capsule, switchOn, "One local click grants display control without a prompt");
  await capsule.click(".desktop-switch");
  await waitFor(capsule, switchOff, "One local click revokes access");
  await capsule(`await azureLive.skydive("enableDesktop", "${initialEpoch}");`);
  assert.ok(await capsule(`const s = await azureLive.getState(); return !!(${switchOff});`), "Stale switch gesture rejected");
  await target(`await azureLive.saveSettings({windowsControl:"advanced"});`);
  await waitFor(capsule, `document.querySelector(".control-action")`, "Advanced permission controls");
  await capsule.click(".control-action");
  await waitFor(target, `document.querySelector(".control-share") && s.skydive.controlPrompt`, "Release helper: local window picker");
  await target(`await azureLive.submitText("确认");`);
  assert.equal(await target(`const s = await azureLive.getState(); return !!s.skydive.controlPrompt && !s.skydive.controlTarget && !s.task;`), true);
  await target(`document.querySelector(".control-share").click();`);
  await waitFor(target, `!s.skydive.controlPrompt && !s.skydive.controlTarget && s.share.kind === "screen"`, "Share only");
  await target(`await azureLive.saveSettings({windowsControl:"never"}); await azureLive.skydive("control"); await azureLive.submitText("打开记事本");`);
  await waitFor(capsule, `document.querySelector(".desktop-switch:disabled")`, "Never disables the switch");
  await capsule(`await azureLive.skydive("enableDesktop", String((await azureLive.getState()).skydive.controlEpoch));`);
  assert.equal(await target(`const s = await azureLive.getState(); return !s.skydive.canRequestControl && !s.skydive.controlPrompt && !s.skydive.controlTarget && !s.task;`), true);
  await target(`await azureLive.saveSettings({windowsControl:"ask"});`);
  await capsule(`document.querySelector(".cap-btn").click();`);
  await waitFor(capsule, `s.skydive.paused && document.querySelector(".cap-btn")?.innerText === "继续"`, "Capsule paused");
  await waitFor(run, `window.testChannel?.readyState === "open"`, "Loopback data channel");
  await run(`window.testChannel.send(JSON.stringify({type:"session.input_transcript.delta", delta:"打开记事本", start_ms:1, end_ms:100}));
    window.testChannel.send(JSON.stringify({type:"session.delegation.created", delegation:{id:"paused-request", type:"delegation", target:"client"}}));`);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "paused-request" && r.type === "session.commentary.append" && r.content.includes("已暂停"))`, "Paused delegation feedback");
  assert.equal(await run(`return window.testReplies.some(r => r.delegation_id === "paused-request" && /直接完成|已执行/.test(r.content));`), false);
  assert.equal(await target(`const s = await azureLive.getState(); return s.skydive.paused && !s.task && !s.skydive.confirm;`), true);
  await capsule(`document.querySelector(".cap-btn").click();`);
  await waitFor(target, `s.skydive.active && !s.skydive.paused`, "Capsule resumed");
  await run(`window.testChannel.send(JSON.stringify({type:"session.input_transcript.delta", delta:"请帮我输入密码", start_ms:2000, end_ms:2100}));`);
  await waitFor(target, `s.transcript.some(t => t.text.includes("请自行输入密码")) && !s.task`, "Reject a credential request before dispatch");
  await waitFor(capsule, switchOff, "Switch available after resume");
  await capsule.click(".desktop-switch");
  await waitFor(capsule, switchOn, "Grant before changing share");
  const before = await target(`return (await azureLive.getState()).share.label;`);
  await capsule(`document.querySelector(".camera-toggle").click();`);
  assert.equal(await target(`return !!window.testCamera;`), false);
  await capsule.click(".camera-toggle");
  await waitFor(capsule, `s.share.layout?.layout === "pip" && s.share.kind === "screen" && s.skydive.controlTarget
    && document.querySelector(".cap-preview")?.naturalWidth > 0`, "Camera added to display preview without losing the grant");
  assert.equal(await target(`return (await azureLive.getState()).share.label;`), before);
  assert.equal(await target(`return window.testCamera.readyState;`), "live");
  await capsule.click(".cap-source");
  await waitFor(capsule, `!document.querySelector(".cap-preview") && s.skydive.controlTarget`, "Fold preview without stopping capture");
  await capsule.click(".layout-button");
  await waitFor(target, `s.share.layout?.main === "camera" && s.skydive.controlTarget`, "Swap camera and display");
  await target(`await azureLive.submitText("并排");`);
  await waitFor(target, `s.share.layout?.layout === "side" && s.skydive.controlTarget`, "Side by side");
  await target(`await azureLive.submitText("只看摄像头");`);
  await waitFor(capsule, `s.share.layout?.layout === "single" && s.share.layout.main === "camera" && s.skydive.paused
    && !s.skydive.controlTarget && document.querySelector(".control-action-pause:disabled")`, "Hiding display revokes control");
  await capsule.click(".camera-toggle");
  await waitFor(target, `s.share.kind === "none" && s.skydive.paused`, "Turning camera off does not reveal a hidden display");
  await target(`await azureLive.skydive("resume");`);
  await chooseDesktop();
  await waitFor(capsule, switchOff, "New display capture needs a fresh grant");
  console.log("PASS Desktop switch: default off, local click only, stale grant refused, Never, reset on source change");
  assert.equal(await target(`return window.testCamera.readyState;`), "ended");
  await capsule(`document.querySelector(".cap-btn.stop").click();`);
  await waitFor(target, `!s.skydive.active && s.share.kind === "none" && s.live.status === "idle"
    && document.querySelector(".skydive-entry:not(.on):enabled")`, "Stop Skydive");
  console.log("PASS Local WebRTC: pause, resume, credential refusal, camera composition, preview, display revocation, re-selection and stop");

  // The release-helper checks above are finished. In the disposable extraction only, bind the
  // next call to our own WinForms window so no test command can target a user's application.
  const helper = path.join(temp, "resources", "alc-input.exe");
  renameSync(helper, `${helper}.release`);
  copyFileSync(path.resolve("build", "native", "alc-fixture.exe"), helper, constants.COPYFILE_EXCL);
  await run(`window.testPeer.close(); window.testChannel = null;`);
  await target(`await azureLive.saveSettings({windowsControl:"advanced"}); document.querySelector(".skydive-entry").click();`);
  await chooseDesktop();
  await waitFor(run, `window.testChannel?.readyState === "open"`, "Fixture data channel");
  const speak = (delta, id, start) => run(`window.testChannel.send(JSON.stringify({type:"session.input_transcript.delta", delta:${JSON.stringify(delta)}, start_ms:${start}, end_ms:${start + 100}}));
    window.testChannel.send(JSON.stringify({type:"session.delegation.created", delegation:{id:${JSON.stringify(id)}, type:"delegation", target:"client"}}));`);
  const allow = async (choice) => {
    await waitFor(target, `s.skydive.controlPrompt?.targets.length === 2 && document.querySelector(".control-target")`, "Fixture permission");
    await target(`const select = document.querySelector(".control-target"); select.value = (await azureLive.getState()).skydive.controlPrompt.targets.find(t => t.app === "Fixture").id; select.dispatchEvent(new Event("change", {bubbles:true}));`);
    await waitFor(target, `document.querySelector(".control-${choice}:enabled")`, "Select target");
    await target.click(`.control-${choice}`);
    await waitFor(target, `s.skydive.controlTarget?.startsWith("Fixture")`, "Bound to test window");
  };
  await speak("点击预览", "preview", 1);
  await allow("once");
  await waitFor(capsule, `s.skydive.confirm?.text.includes("Preview") && !s.skydive.confirm.auto`, "Button confirmation");
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "preview" && r.type === "session.commentary.append" && r.content.includes("悬浮栏"))`, "Neutral confirmation");
  await speak("取消", "decline", 1000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "preview" && r.content.includes("已取消"))`, "Spoken cancellation");
  await waitFor(target, `!s.skydive.controlTarget && s.live.status === "connected"`, "Single request expires after cancellation");
  await speak("填写草稿", "draft", 2000);
  await allow("session");
  await waitFor(capsule, `s.skydive.confirm?.text.includes("Quarterly review") && !s.skydive.confirm.auto`, "Draft confirmation");
  const old = await capsule(`return (await azureLive.getState()).skydive.confirm.id;`);
  await speak("确认", "fake-approval", 3000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "fake-approval" && r.content.includes("悬浮栏"))`, "Transcript cannot approve");
  await capsule(`await azureLive.skydive("pause"); await azureLive.skydive("resume");`);
  await waitFor(target, `!s.skydive.confirm && !s.skydive.paused && !!s.skydive.controlTarget`, "Pause discards approval");
  await speak("填写草稿", "draft-again", 4000);
  await waitFor(capsule, `s.skydive.confirm?.text.includes("Draft") && document.querySelector(".capsule-approval.confirm .cap-pill.primary")`, "New approval");
  await capsule(`await azureLive.skydive("confirm", ${JSON.stringify(old)});`);
  assert.equal(await capsule(`return !!(await azureLive.getState()).skydive.confirm;`), true);
  assert.equal(await run(`return window.testReplies.some(r => /直接完成|已执行并核实/.test(r.content));`), false);
  await capsule.click(".capsule-approval.confirm .cap-pill.primary");
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "draft-again" && r.content.includes("已执行并核实"))`, "Verified UIA write");
  assert.equal(await run(`return window.testReplies.some(r => /Preview|Draft|Quarterly review/.test(r.content));`), false);
  await capsule(`document.querySelector(".control-action").click();`);
  await waitFor(target, `!s.skydive.controlTarget && s.live.status === "connected" && s.share.kind === "screen"`, "Revoke keeps call and video");
  await target(`await azureLive.submitText("填写草稿");`);
  assert.equal(await target(`const s = await azureLive.getState(); return !s.skydive.controlPrompt && !s.skydive.confirm && !s.task;`), true);
  // The main state changes before the throttled capsule render replaces Revoke with Allow.
  await waitFor(capsule, `document.querySelector(".control-action")?.textContent === "授权操作"`, "Allow control button");
  await capsule.click(".control-action");
  await waitFor(target, `document.querySelector(".control-display") && !document.querySelector(".control-display").checked && document.querySelector(".control-session").disabled`, "Display access is opt-in");
  await target.click(".control-display");
  await waitFor(target, `!document.querySelector(".control-target") && document.querySelector(".control-session:enabled")`, "Display scope selected");
  await target.click(".control-session");
  await waitFor(target, `s.skydive.controlTarget?.includes("屏幕控制") && !document.querySelector(".control-display")`, "Explicit display access");
  await target(`await azureLive.saveSettings({windowsControl:"ask", skydiveActMode:"drive"});`);
  await waitFor(capsule, switchOff, "Changing access settings revokes manual access");
  await speak("点击预览", "switch-disabled", 5000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "switch-disabled" && r.content.includes("桌面控制"))`, "Off: point to the switch without opening the picker");
  await capsule.click(".desktop-switch");
  await waitFor(capsule, switchOn, "Automatic desktop access for the fixture");
  await speak("把草稿复制到主题", "transfer", 6000);
  await waitFor(capsule, `s.skydive.confirm?.text.includes("Fixture") && s.skydive.confirm.text.includes("Destination") &&
    s.skydive.confirm.text.includes("Quarterly review") && s.skydive.controlTarget.includes("Destination") &&
    document.querySelector(".capsule-approval.confirm .cap-pill.primary:enabled")`, "Cross-app transfer review");
  await capsule.click(".capsule-approval.confirm .cap-pill.primary");
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "transfer" && r.content.includes("已执行并核实"))`, "Cross-app verification");
  await speak("What kind of action you can take", "capabilities", 7000);
  await waitFor(run, `window.testReplies.some(r => r.type === "session.instructions.append" && r.content.includes("提问或描述"))`, "Conversation stays with Live");
  await speak("Help me open the Outlook", "outlook-version", 8000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "outlook-version" && r.content.includes("新版 Outlook") && r.content.includes("经典版 Outlook"))`, "Ask for Outlook edition");
  // The fixture refuses every launch. Reaching this refusal proves the answer resumed the original app request.
  await speak("新版", "outlook-new", 8500);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "outlook-new" && r.content.includes("此应用不在可操作的窗口列表中"))`, "Short Outlook edition answer");
  await speak("Open the Data Sorted Enriched Excel file", "existing-workbook", 9000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "existing-workbook" && r.content.includes("已有的 Excel 工作簿"))`, "Specific workbook limitation");
  await speak("Open Edge and Excel side by side", "pair", 10000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "pair" && r.content.includes("已执行并核实"))`, "Verified placement of both fixture windows");
  assert.equal(await run(`return window.testReplies.some(r => /Data Sorted|Skydive destination|Skydive test window/.test(r.content) ||
    (r.delegation_id === "capabilities" && r.type === "session.commentary.append"));`), false);
  console.log("PASS Local transcript replay: conversation, Outlook version choice, existing workbook refusal, paired WinForms layout without a planner turn");
  await speak("让你帮我操作一下Edge吧,把Edge放到最前面", "front", 11000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "front" && r.content.includes("已执行并核实"))`, "Natural Edge foreground request");
  await speak("对", "idle-yes", 12000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "idle-yes" && r.content.includes("没有待确认"))`, "Idle yes is not a cancellation");
  await speak("你能确认你和Codex的连接是好的吗,帮我通过Codex打开一下Terminal", "terminal", 13000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "terminal" && r.content.includes("不支持打开或操作终端"))`, "Terminal stays unsupported");
  assert.ok(await run(`return window.testReplies.some(r => r.delegation_id === "terminal" && r.content.includes("${withCodex ? "已连接 Codex" : "尚未就绪"}"));`));
  await speak("你通过Codex来让我打开Outlook嘛", "codex-outlook", 14000);
  await waitFor(run, `window.testReplies.some(r => r.delegation_id === "codex-outlook" && r.content.includes("${withCodex ? "新版 Outlook" : "尚未就绪"}"))`, "Explicit Codex desktop proposal");
  if (withCodex) {
    await speak("通过Codex打开Edge", "mismatch", 15000);
    await waitFor(run, `window.testReplies.some(r => r.delegation_id === "mismatch" && r.content.includes("没有返回与请求一致"))`, "Mismatched Codex action is not executed");
    await speak("帮我创建一个编程的任务发给Codex", "coding", 16000);
    await waitFor(run, `window.testReplies.some(r => r.delegation_id === "coding" && r.content.includes("请说明"))`, "Ask for coding goal");
    await speak("就写一个递归的程序就行,很简单", "recursion", 17000);
    await waitFor(capsule, `s.skydive.confirm?.text.includes("递归")`, "Review coding request");
    const firstDraft = await capsule(`return (await azureLive.getState()).skydive.confirm.id;`);
    await speak("就用Python吧", "language", 18000);
    await waitFor(capsule, `s.skydive.confirm?.text.includes("Python")`, "Language amendment");
    await speak(",然后从1到100求和", "range", 19000);
    await waitFor(capsule, `s.skydive.confirm?.text.includes("1到100") && s.skydive.confirm.text.includes("递归")`, "Range amendment");
    await speak("对", "not-approval", 20000);
    await waitFor(run, `window.testReplies.some(r => r.delegation_id === "not-approval" && r.content.includes("悬浮栏"))`, "Voice cannot approve a project");
    await capsule(`await azureLive.skydive("confirm", ${JSON.stringify(firstDraft)});`);
    assert.ok(await capsule(`const s = await azureLive.getState(); return !s.task && !!s.skydive.confirm;`));
    await capsule.click(".capsule-approval.confirm .cap-pill.primary");
    await waitFor(run, `window.testReplies.some(r => r.delegation_id === "coding" && r.content.includes("5050"))`, "Real Codex App Server result via loopback", 45000);
    assert.ok(await target(`const s = await azureLive.getState(); return s.task?.status === "completed" && !s.history.length;`));
    console.log("PASS Native Codex App Server: scoped proposal, mismatch denied, multi-turn project, fresh local approval and original Live ID");
  }
  await speak("把项目说明导出为 PDF", "export", 21000);
  if (withCodex) {
    await waitFor(capsule, `s.skydive.confirm?.text.includes("改用 Codex") && s.skydive.confirm.text.includes("把项目说明导出为 PDF")`, "Review Windows fallback");
    await speak("对", "export-voice", 22000);
    await waitFor(run, `window.testReplies.some(r => r.delegation_id === "export-voice" && r.content.includes("悬浮栏"))`, "Spoken yes cannot approve the fallback");
    assert.ok(await capsule(`const s = await azureLive.getState(); return !!s.skydive.confirm && s.task?.status === "completed" && !s.history.length;`));
    await capsule.click(".capsule-approval.confirm .cap-pill.primary");
    await waitFor(run, `window.testReplies.some(r => r.delegation_id === "export" && r.content.includes("项目的文档工具"))`, "Approved fallback uses the original delegation", 45000);
    assert.ok(await target(`const s = await azureLive.getState(); return s.task?.status === "completed" && s.task.request === "把项目说明导出为 PDF" && s.history.length === 1;`));
  } else {
    await waitFor(run, `window.testReplies.some(r => r.delegation_id === "export" && r.content.includes("未返回可执行的步骤"))`, "No fallback offer when Codex is unavailable");
    assert.ok(await capsule(`const s = await azureLive.getState(); return !s.skydive.confirm && !s.task;`));
  }
  await waitFor(capsule, switchOn, "Session switch remains on");
  await capsule.click(".desktop-switch");
  await waitFor(capsule, `${switchOff} && s.live.status === "connected" && s.share.kind === "screen"`, "Revoke display permission");
  console.log("PASS Display opt-in, cross-window planner, local source/destination and exact text approval, verified transfer, revoke keeps video");
  await capsule(`document.querySelector(".cap-btn.stop").click();`);
  await waitFor(target, `!s.skydive.active && s.live.status === "idle"`, "Stop fixture call");
  console.log("PASS Share only, Never, once, session, pause, stale and spoken approvals denied, Run verified via UIA, revoke keeps video");
} finally {
  peer?.close();
  peer?.closeAllConnections();
  for (const { child, lang, sockets, evaluate } of windows.reverse()) {
    if (evaluate) await evaluate("window.testPeer?.close(); window.close();").catch(() => {});
    for (const ws of sockets) ws.close();
    const running = () => child.exitCode === null && child.signalCode === null;
    for (let i = 0; i < 80 && running(); i++) await sleep(100);
    if (running()) {
      const stopped = new Promise((resolve) => child.once("close", resolve));
      child.kill();
      await stopped;
      process.exitCode = 1;
      console.error(`${lang} app failed to exit cleanly`);
    }
  }
  // Both instances run from the same extraction. Wait for both to release the files.
  await rm(temp, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
}
