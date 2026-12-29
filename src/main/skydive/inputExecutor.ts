// Wrapper around the native alc-input helper (native/alc-input.swift). One JSON command per line.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import readline from "node:readline";

export class InputExecutor {
  private child: ChildProcessWithoutNullStreams | null = null;
  private queue: ((r: any) => void)[] = [];
  private listeners: ((ev: { event: string; scope?: string }) => void)[] = [];
  /** Bumped each time the helper is (re)started: a restarted helper has no watcher running. */
  spawns = 0;

  constructor(private readonly binary: string) {}

  get available(): boolean {
    return existsSync(this.binary);
  }

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null) return this.child;
    const child = spawn(this.binary, [], {
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      ...(process.platform === "win32" ? { env: {
        SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE,
        LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA, ProgramFiles: process.env.ProgramFiles,
        "ProgramFiles(x86)": process.env["ProgramFiles(x86)"], PATH: process.env.PATH,
      } } : {}),
    });
    this.spawns++;
    readline.createInterface({ input: child.stdout }).on("line", (l) => {
      if (this.child !== child) return;
      let j: any;
      try {
        j = JSON.parse(l);
      } catch {
        return void this.queue.shift()?.({ ok: false, error: "bad reply" });
      }
      // Unsolicited watcher events ({"event":"esc"|"user"}) are not replies.
      if (j && typeof j.event === "string") return void this.listeners.forEach((f) => f(j));
      this.queue.shift()?.(j);
    });
    const closed = () => {
      if (this.child !== child) return;
      for (const cb of this.queue.splice(0)) cb({ ok: false, error: "executor exited" });
      this.child = null;
      if (process.platform === "win32") this.listeners.forEach((f) => f({ event: "exit" }));
    };
    child.once("error", closed);
    child.once("exit", closed);
    child.stdin.on("error", () => child.kill());
    this.child = child;
    return child;
  }

  send(cmd: Record<string, unknown>, timeoutMs = 5000): Promise<any> {
    if (!this.available) return Promise.resolve({ ok: false, error: "executor missing" });
    const child = this.ensure();
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        resolve({ ok: false, error: "timeout" });
        if (process.platform === "win32" && this.child === child) child.kill();
      }, timeoutMs);
      this.queue.push((r) => {
        clearTimeout(t);
        resolve(r);
      });
      child.stdin.write(JSON.stringify(cmd) + "\n");
    });
  }

  /** A command with no reply ("stopnow"): the helper handles it at once, even during a running axact. */
  post(cmd: Record<string, unknown>): void {
    if (!this.available || !this.child || this.child.exitCode !== null) return;
    this.child.stdin.write(JSON.stringify(cmd) + "\n");
  }

  onEvent(f: (ev: { event: string; scope?: string }) => void): void {
    this.listeners.push(f);
  }

  async trusted(prompt = false): Promise<boolean> {
    return Boolean((await this.send({ op: "trusted", prompt })).trusted);
  }

  stop(): void {
    this.child?.kill();
    this.child = null;
    for (const cb of this.queue.splice(0)) cb({ ok: false, refused: "stopped" });
  }
}
