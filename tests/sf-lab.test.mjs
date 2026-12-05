import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lab = path.join(repoRoot, "skills", "sf-lab", "scripts", "lab");
const python = process.platform === "win32" ? "python" : "python3";
const hasPython = (() => {
  try {
    execFileSync(python, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const runLab = (home, ...args) =>
  execFileSync(python, [lab, ...args], { env: { ...process.env, LAB_HOME: home }, encoding: "utf8" });

test("sf-lab: decision-rule selftest passes", { skip: !hasPython && "python3 not installed" }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sf-lab-"));
  assert.equal(runLab(home, "selftest").trim(), "ok");
});

test("sf-lab: enqueue writes queue state under LAB_HOME, not the plugin", { skip: !hasPython && "python3 not installed" }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sf-lab-"));
  const out = runLab(home, "enqueue", "--dir", os.tmpdir(), "--prompt", "say hi", "--cli", "codex", "--effort", "low");
  const id = out.match(/^queued (\S+)/)[1];
  const task = JSON.parse(fs.readFileSync(path.join(home, "queue", "pending", `${id}.json`), "utf8"));
  assert.equal(task.cli, "codex");
  assert.equal(task.effort, "low");
  assert.equal(fs.existsSync(path.join(path.dirname(lab), "queue")), false);
});
