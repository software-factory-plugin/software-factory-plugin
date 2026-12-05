---
name: sf-lab
description: >-
  Task queue that runs agent sessions in Herdr. Queue work tagged with an agent CLI (claude, codex, agy, omp), model and effort level; a daemon starts each task in its own Herdr tab, flags tasks that need the user, and lets agents queue follow-on tasks. Use to fan work out to other agents or models. Do NOT use for authoring stages, tech-trees (sf-tree) or telemetry (sf-telemetry).
---

# Agent Task Queue (`sf-lab`)

**Persona:** Dispatcher

`lab` queues tasks and runs each one as an unattended agent session inside Herdr, a terminal workspace for running many coding agents. Herdr shows which sessions are working, blocked or done. Full behavior: `docs/SPEC.md`. How it works inside: `docs/ARCHITECTURE.md`.

Resolve `<skill_dir>` to the directory containing this `SKILL.md`. The command is `<skill_dir>/scripts/lab`. Always call it by its full path.

## Requirements

- Python 3 and Herdr's `hc` command on the machine that holds the project folders. The Herdr desktop app is optional.
- The agent CLIs you queue work for: `claude`, `codex`, `agy` (Antigravity) or `omp`.
- Queue state lives in `~/.config/software-factory/lab/` (override with `LAB_HOME`), never in the consumer repo.

## Guardrails (Non-Negotiable)

- **Safe mode by default:** Use `--mode unrestricted` only when the user explicitly asks for it in this conversation. It skips every permission prompt in the launched session.
- **Absolute paths:** `--dir` must be an absolute path to an existing project folder.
- **Never edit or delete queue files by hand.** Use `lab` commands. The user empties `done/` and `failed/` themselves.
- **`lab finish` only from inside a session `lab` started.** Never run it on the user's behalf from a normal session.
- **Prompt Quality Gate (Context-Aware):** Evaluate before running `lab enqueue` or `lab init` (exempt follow-on tasks an agent queues as part of a written stage file):
  - *High-Signal Check:* Pass silently when the project folder, the task, and the CLI (plus model and effort, if the user cares) are clear from the prompt or conversation. Pause on vague prompts (e.g., *"Farm this out"*) missing the folder or the task.
  - *Anti-Patterns:* Queuing unrestricted tasks without an explicit request, or pointing `--dir` at a folder the user did not name (both non-overridable).
  - *When Weak/Ambiguous:* Pause in 1 turn and show: (1) 1–3 brief gap bullets, (2) a suggested High-Signal Prompt with known context and explicit `[placeholders]`, (3) 2–4 targeted follow-up questions, and (4) three options: answer to tailor & run, edit/accept the prompt, or reply `"proceed anyway"`.
  - *Override & Upfront Bypass:* Soft gaps (name, model, effort) are overridable via `"proceed anyway"`, `"use defaults"`, or `"skip prompt check"`; list the defaults used under **Assumptions Used** in chat. Safe-mode default and the absolute-folder rule are never overridable.

## Commands

| Command | What it does |
|---|---|
| `lab enqueue --dir <abs path> --prompt "<task>" [--cli claude\|codex\|agy\|omp] [--model <name>] [--effort low\|medium\|high\|xhigh\|max] [--name <label>] [--mode safe\|unrestricted]` | Queue one task. Prints its ID. |
| `lab daemon` | Start and track queued tasks. Runs in the foreground; the user usually runs it in its own Herdr tab. Sessions keep running if it stops. |
| `lab status` | Every task, its state and any question it is waiting on. |
| `lab init --dir <abs path> [--mode ...]` | One-time setup per project folder: opens Claude and Codex once so the user can accept folder trust and hooks. |
| `lab finish` | Run by an agent inside a `lab` session as its last action. |
| `lab selftest` | Checks the daemon's decision rules. Prints `ok`. |

Task states: `pending` → `running` → `done`, or `needs-input` (waiting on the user in Herdr), `needs-init` (run `lab init`), `failed`.

## Chaining work

A task can queue the next one. Keep each prompt short and put the steps in a stage file in the project, by convention `STAGES.md`. Each stage tells the agent to do its work, run `lab enqueue` for the next stage (with whatever CLI, model and effort that stage needs), then run `lab finish`. The new task records its parent automatically.

## Next step

After queuing, tell the user the task ID and remind them to run `lab daemon` if it is not already running. Do not wait on the task yourself.
