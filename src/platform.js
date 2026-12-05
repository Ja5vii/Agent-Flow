import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, exec } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(exec);

export function getDataDir() {
  const dir = process.env.AGENTFLOW_HOME || path.join(process.cwd(), ".agentflow");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getDefaultCwd() {
  return process.cwd() || os.homedir();
}

export function runShellCommand(command, { cwd = getDefaultCwd(), timeoutMs = 30000 } = {}) {
  const isWin = process.platform === "win32";
  const opts = isWin
    ? { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 * 5, shell: true }
    : { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 * 5, executable: "/bin/sh" };

  return execAsync(command, opts);
}

function findChromiumBinary() {
  const candidates =
    process.platform === "win32"
      ? [
          path.join(process.env["PROGRAMFILES"] || "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
          path.join(process.env["PROGRAMFILES"] || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
          path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe")
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
            "/usr/bin/brave-browser"
          ];

  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

export function openAppInterface(url) {
  if (process.env.NO_OPEN === "1") return;
  const bin = findChromiumBinary();
  if (bin) {
    try {
      const child = spawn(bin, [`--app=${url}`, "--window-size=1420,880"], {
        detached: true,
        stdio: "ignore"
      });
      child.unref();
      return;
    } catch {}
  }

  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  }
}