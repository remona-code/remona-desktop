import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
const ROOT = process.cwd();
const PKG = JSON.parse(fs.readFileSync(ROOT + "/package.json", "utf8"));
const DEFAULT = ["check:workspace-flow", "check:keyboard", "check:esc", "check:account", "check:palette", "check:arrows", "check:homeend", "check:pagekeys", "check:project-arrows", "check:ws-arrows", "check:motion", "check:contrast", "check:onboarding-flow", "check:providers", "check:boot", "check:i18n", "check:md", "check:wiring"];
const argv = process.argv.slice(2);
const gates = argv.length ? argv : DEFAULT;
const TIMEOUT = Number(process.env.GATE_TIMEOUT_MS || 180000);
function killTree(pid) { try { spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5000 }); } catch (e) {} }
const NPM_CLI = process.env.npm_execpath;
function cleanProjectElectron() {
  const pat = "*" + ROOT + "*";
  const script = "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '" + pat.replace(/'/g, "''") + "' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  try { spawnSync("powershell", ["-NoProfile", "-Command", script], { stdio: "ignore", windowsHide: true, timeout: 5000 }); } catch (e) {}
}
function runGate(name) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const cmd = String((PKG.scripts || {})[name] || "");
    const parts = cmd.match(/(?:[^\s\"]+|"[^\"]*")+/g) || [];
    const file = parts[0] === "node" ? parts[1] : "";
    const extra = file ? parts.slice(2) : [];
    const child = file
      ? spawn(process.execPath, [file, ...extra], { cwd: ROOT, env, windowsHide: true })
      : spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmd || ("npm run " + name + " --silent")], { cwd: ROOT, env, windowsHide: true });
    let out = "";
    let timed = false;
    let settled = false;
    let force = null;
    const done = (code, isTimed) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (force) clearTimeout(force);
      resolve({ name, code, timed: !!isTimed, out });
    };
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { out += d.toString(); });
    const timer = setTimeout(() => {
      timed = true;
      killTree(child.pid);
      force = setTimeout(() => done(-1, true), 5000);
    }, TIMEOUT);
    child.on("close", (code) => done(code, timed));
  });
}
(async () => {
  let bad = 0;
  for (const g of gates) {
    const r = await runGate(g);
    spawnSync("taskkill", ["/im", "reMona.exe", "/T", "/F"], { stdio: "ignore", windowsHide: true });
    cleanProjectElectron();
    const last = String(r.out || "").trim().split("\n").filter(Boolean).pop() || "";
    const state = r.timed ? "TIMEOUT" : (r.code === 0 ? "PASS" : "FAIL");
    if (r.timed || r.code !== 0) bad += 1;
    console.log(state + "  " + g + " â€” " + last.slice(0, 160));
    if (r.code !== 0 || r.timed) {
      for (const line of String(r.out || "").split("\\n").filter((l) => /FAIL|✗/.test(l)).slice(0, 5)) console.log("   " + line.trim().slice(0, 180)); // FAIL detail
    }
  }
  console.log("\n" + (gates.length - bad) + "/" + gates.length + " kapÄ± geÃ§ti");
  process.exit(bad ? 1 : 0);
})();
