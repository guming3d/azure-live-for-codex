import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

if (process.platform !== "win32") throw new Error("Build the desktop helper on Windows.");
const framework = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319");
const output = path.resolve("build", "native");
mkdirSync(output, { recursive: true });
const fixture = process.argv.includes("--fixture");
const name = fixture ? "alc-fixture" : "alc-input";
execFileSync(path.join(framework, "csc.exe"), [
  "/nologo", "/platform:x64", "/optimize+", "/utf8output", "/codepage:65001",
  ...["WindowsBase", "UIAutomationClient", "UIAutomationTypes"].map(lib => `/reference:${path.join(framework, "WPF", lib + ".dll")}`),
  "/reference:System.Web.Extensions.dll",
  ...(fixture ? ["/define:FIXTURE", "/main:Fixture", "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll"] : []),
  `/out:${path.join(output, name + ".exe")}`,
  path.join("native", "alc-input.cs"), path.join("native", "alc-desktop.cs"),
  ...(fixture ? [path.join("native", "alc-fixture.cs")] : []),
], { stdio: "inherit" });
