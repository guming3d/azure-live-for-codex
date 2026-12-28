// Exercise the actual ZIP, with no Azure session, real microphone or camera, or user profile.
// npm run test:win [-- --with-codex]   (optional: verify a native codex.exe on PATH)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deleteTestThreadsOnExit } from "./lib/codex-threads.mjs";

assert.equal(process.platform, "win32", "Run this smoke test on Windows");
const version = readFileSync("VERSION", "utf8").trim();
const name = "Azure Live for Codex";
const zip = path.resolve("out", "make", "zip", "win32", "x64", `${name}-win32-x64-${version}.zip`);
const temp = mkdtempSync(path.join(tmpdir(), "alc-windows-"));
const withCodex = process.argv.includes("--with-codex");
const windows = [];
process.once("exit", () => rmSync(temp, { force: true, recursive: true, maxRetries: 5 }));
process.env.CODEX_HOME = path.join(temp, "codex");
mkdirSync(process.env.CODEX_HOME);
if (withCodex) {
  process.env.CODEX_BIN = execFileSync("where.exe", ["codex.exe"], { encoding: "utf8" }).split(/\r?\n/)[0];
  await deleteTestThreadsOnExit();
}

async function launch(lang, nativeCodex, expectFileKey = false) {
  const profile = path.join(temp, lang);
  const env = {
    SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp, USERPROFILE: temp,
    APPDATA: temp, LOCALAPPDATA: temp, CODEX_HOME: process.env.CODEX_HOME,
    PATH: nativeCodex ? process.env.PATH : path.join(process.env.SystemRoot, "System32"),
  };
  const args = [`--user-data-dir=${profile}`, `--alc-lang=${lang}`, "--remote-debugging-port=0"];
  if (lang === "zh") args.push("--use-fake-device-for-media-stream");
  const child = spawn(path.join(temp, `${name}.exe`), args, { cwd: temp, env, stdio: "ignore" });
  const app = { child };
  windows.push(app);
  const portFile = path.join(profile, "DevToolsActivePort");
  let seq = 0;
  for (let i = 0; i < 150; i++) {
    await sleep(200);
    assert.equal(child.exitCode, null, "App quit during startup");
    if (!existsSync(portFile)) continue;
    if (!app.ws) {
      const port = Number(readFileSync(portFile, "utf8").split(/\r?\n/)[0]);
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = pages.find((p) => p.type === "page" && p.url.startsWith("file:"));
      if (!page) continue;
      const ws = app.ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      app.evaluate = (expression) => new Promise((resolve, reject) => {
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
    const ready = await app.evaluate(`if (!document.querySelector(".composer")) return false;
      const s = await azureLive.getState();
      return s.lang === "${lang}" && s.env.hasAzureKey === ${expectFileKey} && s.env.azureKeyFromFile === ${expectFileKey}
        && ${nativeCodex ? 's.codex.status === "ready" && !!s.env.codexVersion' : '!s.env.codexPath && s.env.problems.length > 0'};`);
    if (ready) return app.evaluate;
  }
  throw new Error(`Packaged ${lang} app did not reach the expected startup state`);
}

try {
  execFileSync("tar.exe", ["-xf", zip, "-C", temp]);
  const run = await launch("en", withCodex);
  assert.equal(await run(`return !document.querySelector(".skydive-entry") && !!document.querySelector('button[title="Start voice"]');`), true);
  assert.equal(await run(`await azureLive.skydive("start");
    const s = await azureLive.saveSettings({allowComputerUse:true, skydiveDirectClick:true, maskPasswordApps:true});
    return !s.skydive.active && !s.settings.allowComputerUse && !s.settings.skydiveDirectClick && !s.settings.maskPasswordApps
      && (await azureLive.listCaptureSources("screen")).length === 0;`), true);
  console.log(`PASS Windows ZIP ${version}: startup, unsupported actions blocked${withCodex ? ", native Codex ready" : ""}`);

  const marker = `fixture-${process.pid}-not-a-credential`;
  writeFileSync(path.join(temp, ".env"), `AZURE_OPENAI_API_KEY="${marker}"\r\n`, { flag: "wx" });
  const target = await launch("zh", false, true);
  assert.equal(await target(`return JSON.stringify(await azureLive.getState()).includes(${JSON.stringify(marker)});`), false);
  console.log("PASS External .env detected; key absent from renderer state");
  const title = `ALC capture fixture ${process.pid}`;
  assert.equal(await target(`document.title = ${JSON.stringify(title)};
    const media = await navigator.mediaDevices.getUserMedia({audio:true, video:true});
    const ok = !!document.querySelector('button[title="开始语音"]') && media.getTracks().length === 2;
    media.getTracks().forEach(t => t.stop());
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
  console.log("PASS Selected-window capture; replay, system picker and whole screen denied");
} finally {
  for (const { child, ws, evaluate } of windows.reverse()) {
    if (evaluate) await evaluate("setTimeout(() => window.close(), 0);").catch(() => {});
    ws?.close();
    for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(100);
    if (child.exitCode === null) {
      const stopped = new Promise((resolve) => child.once("close", resolve));
      child.kill();
      await stopped;
      process.exitCode = 1;
      console.error("App failed to exit cleanly");
    }
  }
}
