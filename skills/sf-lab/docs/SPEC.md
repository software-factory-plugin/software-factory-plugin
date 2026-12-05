# Spec: `lab`, a task queue that runs agent sessions in Herdr

Status: DRAFT 3 (2026-11-28). Draft 2 was approved and built. Draft 3 changes `lab` to depend only on `hc`, so that it can run entirely inside a VM; the user asked for this change. Built as `./lab`. Test results: `FINDINGS.md`, "Phase 3".
Section 11 after the build: assumptions 1, 2, 3 and 5 held. Assumption 4 held for Claude Code and is unanswered for Codex [P3.1–P3.4].

This describes behavior only: what you type, what you see, what is on disk.
Every claim about Herdr or a CLI rests on a test in `FINDINGS.md`; the test ID is in brackets.

Changes in draft 3: `lab` no longer uses `herdr-app` (the desktop app's command); the `--machine` option and `./lab open` are gone; tasks of one project share one Herdr space, one tab per task; the daemon works with the desktop app closed.

Changes since draft 1: agents can enqueue follow-on tasks; an `--effort` option; a parent link between tasks; sessions close by themselves when the agent says it is finished; no limit on active sessions; `./lab clean` removed; the acceptance test is now the five-state workflow.

## 1. What it does

You queue a task: a project folder, a prompt, and which agent CLI to use.
A daemon starts one agent session per task inside Herdr, unattended.
An agent can queue further tasks itself, so a chain of agents can pass work along.
When an agent says it is finished, its session closes.
When a session needs you, or stops without saying it is finished, it stays open, Herdr alerts you, and you deal with it in Herdr.

Terms:
- **Herdr**: the desktop app you work in. Its command-line tools are `herdr-app` (the window) and `hc` (the service that runs every terminal).
- **CLI**: one of four agent programs: `claude` (Claude Code), `codex`, `agy` (Antigravity), `omp`.
- **Where it runs**: `lab` runs on the same machine as the project folders, the agent CLIs and `hc`. That can be this Mac, or a VM. It needs `hc` and Python 3 there, and nothing else from Herdr. The Herdr desktop app can be on another computer and connect in with `hc machine add`; `lab` never talks to the app.
- **Task**: one JSON file in the queue.

## 2. Commands

Everything is one program, `lab`, in this folder. You run it as `./lab`. Agents run it by its full path.

### `lab enqueue --dir <path> --prompt "<text>" [options]`

Adds a task. Prints the new task ID and exits. You can run it, and so can an agent from inside its session.

| Option | Meaning | Default |
|---|---|---|
| `--dir <path>` | Project folder, absolute, on the target machine | required |
| `--prompt "<text>"` | The task | required |
| `--cli <name>` | `claude`, `codex`, `agy` or `omp` | `claude` |
| `--name <text>` | Label shown in Herdr and in `status` | first words of the prompt |
| `--model <text>` | Model name, passed to the CLI exactly as written | the CLI's own default |
| `--effort <level>` | `low`, `medium`, `high`, `xhigh` or `max` | the CLI's own default |
| `--mode <safe\|unrestricted>` | See section 7 | `safe` |

You see:
```
queued 20261128-091502-k3f  "Indiana capital"  claude  safe
```

When an agent runs it, the new task records which task created it (its parent). You do nothing for that.

### `lab finish`

Run by an agent as its last action, to say "my task is complete". Takes no options. It only works inside a session the daemon started.
You never run this yourself.

### `./lab init --dir <path> [--mode <safe|unrestricted>]`

One-time setup for a project folder on the machine `lab` runs on. See section 6.

### `./lab daemon`

Runs in the foreground until you press ctrl-c. Starts every queued task as soon as it sees it, with no limit on how many run at once, and tracks them.
Prints one line per state change:
```
09:15:04 20261128-091502-k3f  pending -> running      claude  Indiana capital
09:15:31 20261128-091502-k3f  running -> done         (session closed)
09:15:33 20261128-091531-p8q  pending -> running      codex   Indiana population   from k3f
09:16:40 20261128-091531-p8q  running -> needs-input  "Which census year? (2020 · latest estimate)"
```
Stopping the daemon does not stop any session. Sessions live in Herdr.

### `./lab status`

Prints every task:
```
ID                    NAME                 CLI     STATE        AGE   FROM   NOTE
20261128-091502-k3f   Indiana capital      claude  done         6m
20261128-091531-p8q   Indiana population   codex   needs-input  5m    k3f    Which census year? (2020 · latest estimate)
20261128-092001-z1m   new repo task        claude  needs-init   1m           run: ./lab init --dir /path/to/repo
```
`FROM` is the short ID of the task that created this one. A chain that stopped shows as a `done` task with nothing listed `FROM` it.

### `./lab selftest`

Checks the daemon's own decision rules against recorded examples, without launching anything. Prints `ok` or the failing case.

## 3. What is on disk

Moved into the Software Factory plugin as `sf-lab` (2026-12-04). The script and `codex-status-hook.sh` live in `skills/sf-lab/scripts/`. `queue/` and `state/` below now live in `~/.config/software-factory/lab/` (or `$LAB_HOME`), so plugin updates do not wipe them. Test IDs in brackets refer to `FINDINGS.md` in the original test-dispatch project; it is not shipped with the plugin.

```
queue/
  pending/       waiting to be started
  needs-init/    the project folder has not been through init on that machine
  running/       session is working
  needs-input/   session is open and waiting on you
  done/          the agent said it finished; session closed
  failed/        could not launch, or the session ended by itself
state/
  initialized.json   which folders are initialized, per machine and CLI
  finished/          one marker per task whose agent ran `lab finish`
tools/
  codex-status-hook.sh   small script that lets Codex report a waiting question
```

A task is always in exactly one folder. Moving between folders is a single rename, so a task is never in two states.
New task files are written to a temporary name first, then renamed into `pending/`.
When a session is closed, its last screen is saved next to the task file as `<id>.txt`, so you can still read what it said.
`lab` never deletes task files. Empty `done/` and `failed/` yourself when you want.

A task file:
```json
{
  "id": "20261128-091531-p8q",
  "project_dir": "/Users/me/Projects/test-dispatch",
  "prompt": "State: Indiana. Stage: population. Follow STAGES.md.",
  "name": "Indiana population",
  "cli": "codex",
  "mode": "safe",
  "model": "gpt-6-luna",
  "effort": "medium",
  "parent": "20261128-091502-k3f",
  "terminal": "t42",
  "note": "Which census year? (2020 · latest estimate)",
  "history": [["2026-11-28T09:15:31", "pending"], ["2026-11-28T09:15:33", "running"]]
}
```
The first nine fields come from `enqueue`. The daemon adds the rest.

## 4. Life of a task

| State | Meaning | What moves it on |
|---|---|---|
| `pending` | Queued | Folder is initialized → `running`. Not initialized → `needs-init`. |
| `needs-init` | Folder has not been through `./lab init` on that machine | You run `./lab init`. The task returns to `pending` by itself. |
| `running` | The agent is working | See the table below. |
| `needs-input` | The session is open and waiting on you | You answer or sort it out in Herdr → `running`. |
| `done` | The agent ran `lab finish`. Session closed. | Final. |
| `failed` | Launch failed, or the session ended by itself | Final. |

What ends `running`:

| What happened | New state | Session |
|---|---|---|
| Agent asks with its question tool, or hits a permission prompt | `needs-input`, note = the question | stays open |
| Agent's turn ends and it ran `lab finish` | `done` | closed |
| Agent's turn ends and it did NOT run `lab finish` | `needs-input`, note = `stopped without finishing` | stays open |
| No status at all for 60 seconds after launch | `needs-input`, note = `no status: probably a start-up screen, open it` | stays open |
| The session's program exits, or you close it in Herdr | `failed` | gone |

Why `lab finish` exists: Herdr reports the same thing for "finished", "asked a question in plain text" and "got confused and stopped" [H1.2]. Only the agent knows which it was. So the agent says so, and anything else is kept open for you. This is also how a broken chain becomes visible: an agent that stops without finishing shows up as `needs-input` instead of a silent `done`.

Rules you can rely on:
- **State changes show within 5 seconds.**
- **A task is never launched twice.** The daemon marks each Herdr session with the task ID. After a restart it finds running tasks again by that mark [H4.2]. If the daemon died in the middle of launching a task and cannot tell whether a session exists, the task goes to `failed` with the note `launch state unknown after restart`. It is not relaunched.
- **How it looks in Herdr.** All tasks of one project folder share one Herdr space, which Herdr names after the folder. Each task is one tab in it. The session itself is named after the task, in lower case with dashes plus the short task ID, for example `indiana-capital-k3f`. Opening a session never takes your focus [P4.16, P5.1].
- **The desktop app does not need to be running.** `lab` starts and tracks sessions through `hc` alone. Sessions started while the app was closed are there when you open it.

### Notifications

`lab` sends no notifications of its own. Herdr alerts you, and `lab` makes that alert readable by naming each session after its task.
(Changed 2026-11-28 at the user's request. `lab`'s own macOS notifications arrived as "script" notifications that did nothing useful when clicked, and the clickable alternative was blocked by macOS [P4.8–P4.11].)

What Herdr does when a session needs you [P4.11]:
- Plays its sound.
- Shows a toast inside the Herdr window: "<session name> needs you", for example "indiana-capital-k3f needs you", and under it the project folder and tab number. Clicking it goes to the session [P4.16].
- Lists the session under "Needs you" in the Agents panel, with a short title of what it is asking.

So give tasks names you will recognise. The full question is in `./lab status`, in the `NOTE` column. It comes from the agent's own status and is available for Claude Code, Antigravity and omp [H2]. For Codex it reads `Codex is waiting on a question` [H4.7].

Limit: Herdr's toast is inside the Herdr window. It is not a macOS notification. With Herdr hidden or behind other windows you get the sound only.

### What every prompt gets

These sentences are added to the end of every prompt, with the real path filled in:

> When your task is fully complete, run `/full/path/to/lab finish` as your very last action. If you need a decision or information from me, ask with your ask-the-user tool and wait for the answer. If you cannot complete the task, stop and say why, and do not run finish.

## 5. Workflows driven by agents

`lab` has no workflow engine. A chain exists because each agent queues the next task before it finishes.

To keep prompts short, the steps live in one plain file in the project folder, by convention `STAGES.md`. Each prompt only names the item and the stage:

```
State: Indiana. Stage: capital. Follow STAGES.md.
```

`STAGES.md` says, per stage, what to do and the exact `lab enqueue` command for the next stage. Example entry:

```
## Stage: capital
1. Write the capital of the state to states/<State>.txt as "Capital: <name>".
2. Queue the next stage:
   /full/path/to/lab enqueue --dir /full/path/to/project --cli codex --model gpt-6-luna --effort medium \
     --name "<State> population" --prompt "State: <State>. Stage: population. Follow STAGES.md."
3. Run: /full/path/to/lab finish
```

You write `STAGES.md`. `lab` does not read it.

All four CLIs ran an enqueue-style command from inside a session in `safe` mode without stopping to ask [H7.1]. That holds when the queue is inside the folder the agent works in. If the project folder is somewhere else, a CLI may ask permission to write outside it, which shows as `needs-input`.

## 6. Setup: `./lab init`

Some screens need a human once, and some of them are invisible to the daemon. `init` puts all of them in front of you in one place.

```
./lab init --dir /Users/me/Projects/app
```

What happens:
1. Two tabs open in the project's Herdr space, named `init-claude-…` and `init-codex-…`: one per CLI that has something to confirm. Each is started the same way the daemon will start it, in the mode you gave.
2. `lab` prints what to expect in each tab and waits:
   ```
   claude: accept "trust this folder". In unrestricted mode, also accept the bypass warning.
   codex:  accept "trust this folder". Review and trust the 2 hooks.
   Waiting until both tabs show an empty prompt (ctrl-c to give up)...
   ```
3. `lab` watches both CLIs and carries on by itself once both reach their prompt. You do not press anything in the terminal. (Changed after the first real use on 2026-11-28: the first version waited for Enter, and that step was missed.)
4. It closes the two tabs, records the folder as initialized in `state/initialized.json`, and moves that folder's `needs-init` tasks back to `pending`.

What is one-time, and how often:

| Screen | CLI | How often | Test |
|---|---|---|---|
| Trust this folder | Claude Code, Codex | Once per repository, per machine. Worktrees of that repository are covered. | H3.8, H6.2 |
| Bypass-mode warning | Claude Code | Once per machine, `unrestricted` mode only | H5.13, H5.14 |
| Hooks need review | Codex | Once per machine | H4.6, H6.6 |
| First-run prompts | any | Once per machine, right after install | H5.10 |

Not part of `init`, you do these yourself once per machine: install each CLI and sign in. If the desktop app is on another computer, add this machine there with `hc machine add`.

Antigravity and omp need no `init`: the daemon passes Antigravity a trust setting on every launch [H3.6], and omp never asks [H3.4].


## 7. Modes, models and effort

| Mode | What the session may do | Use it |
|---|---|---|
| `safe` (default) | Whatever the CLI allows by default. Anything else makes it stop and ask, which shows as `needs-input`. | On this Mac |
| `unrestricted` | Everything, with no prompts and no sandbox | Only on a machine that is itself the boundary |

`lab` does not check that the machine is isolated. That is your responsibility. The OrbStack machine used in testing shares the Mac's `/Users` folder and is not a boundary [H5.2].

How options reach each CLI:

| | Claude Code | Codex | Antigravity | omp |
|---|---|---|---|---|
| `--model X` | `--model X` | `--model X` | `--model X` | `--model X` |
| `--effort L` | `--effort L` | `-c model_reasoning_effort="L"` | `--effort L` | `--thinking L` |
| `--mode unrestricted` | `--permission-mode bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` | `--dangerously-skip-permissions` | `--auto-approve` |

Unrestricted flags were tested [1bp.2, H5.14, H6.7]. Model names are not checked by `lab`: a wrong name makes the CLI fail or ask, which shows as `failed` or `needs-input`.

## 8. Limits

- `done` means the agent said it finished. It does not mean the work is correct.
- An agent may forget to run `lab finish` after doing everything. That task shows as `needs-input` with `stopped without finishing`. You check it and close it by hand. Annoying, never silent.
- An agent may run `lab finish` and skip queuing the next stage. That chain stops with a `done` task. It is visible in `./lab status` as a missing `FROM` entry, and nothing alerts you.
- For Codex, `./lab status` has no question text.
- One `lab` serves one machine. To use a VM, put `lab`, the queue and the project folders inside the VM and run the daemon there. Dispatching from one machine to another is not supported.
- `./lab open` is gone. To get to a session, click Herdr's toast or the session in the Agents panel.
- `lab` does not create project folders, clone repositories or make worktrees. `--dir` must exist on the target machine.
- No limit on active sessions, no retries, priorities, schedules or time limits.
- No start at login. You start `./lab daemon` yourself.

## 9. How it is built

One Python 3 file, standard library only. Reason: every `hc` command answers in JSON, which Python reads without extra tools. It needs `hc` and Python 3 on the machine it runs on. It does not use `herdr-app`.
No changes to `~/.claude/settings.json`, `~/.claude.json`, `~/.codex/config.toml` or any other tool's config. The Codex hook is passed on each Codex launch, not installed.

## 10. Acceptance test

### Main test: the five-state workflow

All on this Mac, in this lab folder, `--mode safe`. You enqueue five tasks, one per state: Indiana, Ohio, Kentucky, Michigan, Illinois.

| Stage | CLI | Model | Effort | Does | Then |
|---|---|---|---|---|---|
| capital | Claude Code | `haiku` | `medium` | Writes the capital to `states/<State>.txt` | Queues `population` |
| population | Codex | a Luna model, exact name to be confirmed | `medium` | Appends the population | Queues `bird` |
| bird | Antigravity | default | default | Appends the state bird | Queues `motto` |
| motto | omp | default (DeepSeek) | default | Appends the motto | Nothing |

Facts come from each model's own knowledge. No web lookups.

Pass:
1. 20 tasks end in `queue/done/`: 5 states × 4 stages.
2. Each of the 5 files holds four lines: capital, population, bird, motto, in that order.
3. `./lab status` shows each state's chain through the `FROM` column: capital → population → bird → motto.
4. No sessions are left open in Herdr.
5. You typed five `enqueue` commands and nothing else. If a session did ask something, it shows as `needs-input`, and the run still passes once you answer it.

### Extra checks

| # | Check | Expected |
|---|---|---|
| A | A task whose agent asks red or blue with its question tool (Codex, to cover the hook) | → `needs-input`. It shows under "Needs you" in Herdr. You answer. → `done`, session closed. |
| B | A task whose prompt tells the agent to stop without running `lab finish` | → `needs-input`, note `stopped without finishing`. Session stays open. |
| C | A task in a brand-new git repository | → `needs-init`. You run `./lab init`, accept the screens. Task returns to `pending` by itself → `done`. |
| D | Draft 3: the main test repeated with `lab`, the queue, the project and the CLIs all inside a VM, and the Herdr desktop app on the Mac | Same pass criteria as the main test. The sessions show in the Mac's Herdr app under the VM. |
| E | Stop the daemon while task A is `needs-input`, start it again | Task A is still `needs-input`. No second session appears. |
| F | `./lab selftest` | `ok` |

You run one more check by hand, because the assistant's own safety check will not launch it: one task with `--mode unrestricted` inside the VM.

## 11. Assumptions not yet tested

These are small and will be checked first during the build. If one is wrong, I stop and tell you before working around it.

1. `init` step 3 assumes every CLI reports status `idle` when it sits at an empty prompt. Seen for Claude Code [H4.1] and omp [H1.7]. Not checked for Codex.
2. (Removed in draft 3 together with `./lab open`.)
3. `--effort` for Codex, Antigravity and omp, and `--model` for the three non-Claude CLIs, use flags read from each CLI's help. They have not been run here.
4. In `safe` mode, an ordinary tool permission prompt from any CLI shows as `needs-input`. Seen for trust screens [H3.1, H3.3], not for tool prompts.
5. Agents reliably run `lab finish` as their last action when told to. Check B and the main test will show how reliable this is per CLI.

## 12. Decisions I made that you may want to change

1. **`lab finish`.** This is my addition, to meet "close unless the agent is confused or has a question". Alternative: close every session as soon as its turn ends. Simpler, but a confused agent or a plain-text question would be closed unseen. Recommendation: keep `lab finish`.
2. **One Herdr space per task.** Alternative: one space per project with a tab per task. Recommendation: keep one per task. With auto-close, few are open at a time.
3. **Default mode is `safe`.** You pass `--mode unrestricted` on the VM. A typo then never runs unrestricted on the Mac.
4. **`init` covers Claude Code and Codex only**, both, in every folder.
5. **Task files are never deleted.** `done/` and `failed/` grow until you empty them.
