import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

// A real WinForms window and the release UIA code, compiled with a fixture-only target.
export async function checkWindowsInput() {
  execFileSync(process.execPath, [path.join("scripts", "build-windows.mjs"), "--fixture"], { stdio: "inherit" });
  const child = spawn(path.resolve("build", "native", "alc-fixture.exe"));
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
    const list = () => send({ op: "list" });
    const begin = () => send({ op: "busy", value: true, begin: true });
    assert.equal((await list()).refused, "not armed");
    assert.ok((await send({ op: "watch", owner: process.pid, x: -32000, y: -32000, width: 64000, height: 64000 })).ok);
    assert.ok((await begin()).ok);
    const first = await list();
    assert.equal(first.list?.app, "Fixture", first.error ?? "Test window not visible to UI Automation");
    const { pid, elements } = first.list;
    assert.ok(elements.some((e) => e.name === "Draft"));
    assert.doesNotMatch(JSON.stringify(first), /Private field|hidden-test-value/);
    const act = (steps, target = pid) => send({ op: "act", pid: target, activate: false, steps });
    const type = [{ press: "Draft" }, { type: "Quarterly review · 季度回顾", replace: true }];
    assert.equal((await act(type, pid + 1)).refused, "changed");
    assert.equal((await act([{ press: "Private field" }, type[1]])).refused, "changed");
    assert.ok((await act(type)).ok);
    assert.equal((await list()).list.elements.find((e) => e.name === "Draft")?.value, type[1].type);
    assert.ok((await act([{ press: "Preview" }])).ok);
    await sleep(150);
    assert.equal((await act([{ press: "Preview" }])).refused, "changed");
    assert.ok((await list()).list.elements.some((e) => e.name === "Submit"));
    child.stdin.write('{"op":"stopnow"}\n');
    assert.equal((await act(type)).refused, "stopped");
    assert.ok((await begin()).ok);
    assert.equal((await act(type)).refused, "changed");
    assert.ok((await list()).ok);
    assert.ok((await act(type)).ok);
    await sleep(70);
    assert.ok((await act([{ press: "Submit" }])).ok);
    const takeover = await Promise.race([lines.next(), sleep(2000).then(() => null)]);
    assert.equal(JSON.parse(takeover?.value ?? "{}").event, "user");
    assert.equal((await act(type)).refused, "stopped");
    console.log("PASS Native UIA: Unicode input, button invocation, password exclusion, changed target, stop/re-arm and simulated mouse takeover");
  } finally {
    child.stdin.end();
    const deadline = setTimeout(() => child.kill(), 3000);
    try { await closed; } finally { clearTimeout(deadline); }
  }
}

// Answer SDP locally in the other isolated test instance. No media tracks are received.
export async function localLivePeer(evaluate) {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/openai/v1/live/sessions") return res.writeHead(404).end();
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const offer = JSON.parse(body).transport.sdp;
      const sdp = await evaluate(`
        const peer = window.testPeer = new RTCPeerConnection();
        peer.ondatachannel = ({channel}) => {
          window.testChannel = channel;
          channel.onmessage = ({data}) => {
            if (JSON.parse(data).type === "session.close") channel.send(JSON.stringify({type: "session.closed", reason: "user"}));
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
      console.error("Local call fixture failed:", error.message);
      res.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}
