import { spawn } from "node:child_process";

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const children = [];

function run(name, args) {
  const child = spawn(npmCommand, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  children.push(child);
  child.on("exit", (code, signal) => {
    if (signal) return;
    if (code) {
      console.error(`[dev] ${name} stopped with exit code ${code}`);
      stopAll(code);
    }
  });
}

function stopAll(code = 0) {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exit(code);
}

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

run("backend", ["run", "dev:backend"]);
run("bot", ["run", "dev:bot"]);
run("frontend", ["run", "dev:frontend", "--", "--host", "0.0.0.0"]);
