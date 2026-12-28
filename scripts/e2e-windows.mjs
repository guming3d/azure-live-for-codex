// Exercise the actual ZIP, with no Azure session, real microphone or camera, or user profile.
// npm run test:win [-- --with-codex]   (optional: verify a native codex.exe on PATH)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deleteTestThreadsOnExit } from "./lib/codex-threads.mjs";
import { checkWindowsInput, localLivePeer } from "./lib/windows-fixture.mjs";

assert.equal(process.platform, "win32", "Run this smoke test on Windows");
const version = readFileSync("VERSION", "utf8").trim();
const name = "Azure Live for Codex";
const zip = path.resolve("out", "make", "zip", "win32", "x64", `${name}-win32-x64-${version}.zip`);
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
  await deleteTestThreadsOnExit();
}

async function connect(page, app) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  app.sockets.push(ws);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  return (expression) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => reject(new Error("Renderer timed out")), 15000);
    ws.onmessage = ({ data }) => {
      const msg = JSON.parse(data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      if (msg.error || msg.result.exceptionDetails) reject(new Error(msg.error?.message ?? msg.result.exceptionDetails.exception?.description));
      else resolve(msg.result.result.value);
    };
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true, userGesture: true } }));
  });
}

async function launch(lang, nativeCodex, expectFileKey = false) {
  const profile = path.join(temp, lang);
  const env = {
    SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp, USERPROFILE: temp,
    APPDATA: temp, LOCALAPPDATA: temp, CODEX_HOME: expectFileKey ? path.join(temp, "local-peer") : process.env.CODEX_HOME,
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

async function waitFor(evaluate, expression, label) {
  for (let i = 0; i < 100; i++) {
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
  const run = await launch("en", withCodex);
  assert.equal(await run(`const entry = document.querySelector(".skydive-entry");
    const s = await azureLive.saveSettings({allowComputerUse:true, skydiveDirectClick:true, maskPasswordApps:true});
    entry.click();
    return entry.getBoundingClientRect().width > 0 && !!document.querySelector('button[title="Start voice"]')
      && s.settings.skydiveShortcut === "Control+Alt+Space" && !s.settings.allowComputerUse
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
  writeFileSync(path.join(temp, "local-peer", "config.toml"), `model_provider = "local"\n[model_providers.local]\nbase_url = "http://127.0.0.1:${peer.address().port}/openai/v1"\nenv_key = "AZURE_OPENAI_API_KEY"\n`, { flag: "wx" });
  writeFileSync(path.join(temp, ".env"), `AZURE_OPENAI_API_KEY="${marker}"\r\n`, { flag: "wx" });
  const target = await launch("zh", false, true);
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
  await capsule(`document.querySelector(".cap-btn").click();`);
  await waitFor(capsule, `s.skydive.paused && document.querySelector(".cap-btn")?.innerText === "继续"`, "Capsule paused");
  await capsule(`document.querySelector(".cap-btn").click();`);
  await waitFor(target, `s.skydive.active && !s.skydive.paused`, "Capsule resumed");
  await waitFor(run, `window.testChannel?.readyState === "open"`, "Loopback data channel");
  await run(`window.testChannel.send(JSON.stringify({type:"session.input_transcript.delta", delta:"请帮我输入密码", start_ms:1, end_ms:100}));`);
  await waitFor(target, `s.transcript.some(t => t.text.includes("请自行输入密码")) && !s.task`, "Reject a credential request before dispatch");
  await target(`document.querySelector('button[title="共享画面"]').click();`);
  await waitFor(target, `document.querySelector(".menu.up button")`, "Camera menu");
  await target(`document.querySelector(".menu.up button").click();`);
  await waitFor(target, `s.share.kind === "camera" && s.skydive.paused`, "Pause on camera");
  assert.equal(await target(`return window.testCamera.readyState;`), "live");
  await target(`await azureLive.skydive("resume");`);
  await chooseDesktop();
  assert.equal(await target(`return window.testCamera.readyState;`), "ended");
  await capsule(`document.querySelector(".cap-btn.stop").click();`);
  await waitFor(target, `!s.skydive.active && s.share.kind === "none" && s.live.status === "idle"`, "Stop Skydive");
  console.log("PASS Local WebRTC: Skydive capsule, pause/resume, credential request refused, camera suspends control, display re-selection and stop");
} finally {
  peer?.close();
  peer?.closeAllConnections();
  for (const { child, lang, sockets, evaluate } of windows.reverse()) {
    if (evaluate) await evaluate("window.testPeer?.close(); setTimeout(() => window.close(), 0);").catch(() => {});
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
