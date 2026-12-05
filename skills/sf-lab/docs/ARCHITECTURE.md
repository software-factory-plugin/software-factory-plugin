# Architecture

Newest diagram first. Older diagrams are kept below so before/after is visible.
Solid line = observed on this machine. Dashed line = claimed by docs, not yet tested.

## After Phase 3 (2026-11-28): what is built

`lab` exists and passed the five-state workflow test. Everything in this diagram was observed.

```mermaid
flowchart TB
    me([Me])

    subgraph labdir["lab folder"]
        enq["lab enqueue"]
        q[("queue/<br/>pending · needs-init · running<br/>needs-input · done · failed")]
        daemon["lab daemon"]
        fin[("state/finished/<br/>one marker per finished task")]
        stages["STAGES.md<br/>what each stage does and<br/>which task to queue next"]
    end

    subgraph herdr[Herdr]
        space["one space per task"]
        agent["agent CLI<br/>claude · codex · agy · omp"]
    end

    me -->|"queues the first tasks"| enq
    enq --> q
    daemon -->|"starts each pending task"| space
    space --> agent
    agent -->|"reads"| stages
    agent -->|"lab enqueue: next stage, with parent link"| q
    agent -->|"lab finish"| fin
    daemon -->|"reads status every 2s"| agent
    daemon -->|"moves the task file"| q
    daemon -->|"finished: save screen, close space"| space
    daemon -.->|"needs you: notification"| me
    me -.->|"answers in Herdr"| agent
```

Before/after against the plan: the daemon has no workflow engine. A chain exists only because each agent queues the next task. The `lab finish` marker is what lets the daemon close a session safely.

## Herdr variant across machines (2026-11-27): where things run

Tested with an OrbStack Linux machine and Claude Code. The dispatch daemon is still not built.

```mermaid
flowchart LR
    me([Me])

    subgraph mac[Mac]
        daemon["dispatch daemon (to build)"]
        app["Herdr app"]
        core["herdr-core (hc)"]
        maccli["agent CLIs<br/>claude, codex, agy, omp"]
    end

    subgraph vm["VM, added with hc machine add"]
        vmcore["herdr-core (hc)<br/>installed by Herdr over SSH"]
        vmcli["agent CLIs<br/>own install, own login,<br/>own trust and settings"]
    end

    me --> app
    daemon -->|"space.new, with --machine for the VM"| app
    daemon -->|"hc get / hc events / hc ls --label"| core
    app <--> core
    core --> maccli
    core <-->|SSH| vmcore
    vmcore --> vmcli
    vmcli -->|status signal| vmcore
```

One-time setup, by hand, because these screens either need a human or send no status:

| Scope | What | Why |
|---|---|---|
| Per machine | Install and sign in to each CLI | Logins are per machine |
| Per machine | Clear each CLI's first-run prompts | They show as `blocked` |
| Per machine | Accept Claude Code's bypass-mode warning once | The screen sends no status |
| Per machine | Review and trust the Codex status hook | The screen sends no status |
| Per folder, per machine | Accept the trust screen in Claude Code and Codex | Codex's sends no status |

## Herdr variant with init step (2026-11-27): life of one task

Adds what the brand-new-folder tests showed: a one-time manual init per project folder, then unattended dispatch. All steps were tested by hand; the daemon that strings them together is not built.

```mermaid
sequenceDiagram
    actor Me
    participant D as dispatch daemon (to build)
    participant H as Herdr (app + hc)
    participant C as agent CLI (claude / codex / agy / omp)

    Note over Me,C: Once per project folder, per machine
    Me->>D: init <folder>
    D->>H: open Claude Code and Codex in <folder>
    H-->>Me: two "trust this folder" screens
    Me->>H: accept both, close
    D->>D: mark <folder> initialized

    Note over Me,C: Every task
    Me->>D: enqueue <folder> + prompt + cli
    D->>D: folder initialized? if not, task = needs init
    D->>H: space.new --argv <cli> --task <prompt> --focus false
    H->>C: start in a terminal
    C-->>H: status: working
    D->>H: hc get (poll) or hc events
    alt agent asks a question
        C-->>H: status: blocked + question text
        D-->>Me: notification with the question
        Me->>H: answer in the app
        C-->>H: status: working
    end
    C-->>H: status: done
    D->>D: task = done
```

Known gap: Codex stays `working` while it waits on a question, so the "blocked" branch never fires for Codex without a workaround.

## Herdr variant (2026-11-27): candidate replacement for the Desktop path

Tested on this Mac with Claude Code and Codex end to end. Antigravity and omp launch and report status but need one-time setup by the user. The dispatch daemon is still not built.

```mermaid
flowchart LR
    me([Me])
    daemon["dispatch daemon<br/>(to build: queue, cap, no double launch)"]

    subgraph herdr[Herdr]
        app["Herdr app<br/>spaces, tabs, needs-you alerts"]
        core["herdr-core (hc)<br/>owns every terminal<br/>stores each agent's status"]
    end

    subgraph agents[agent CLIs in terminals]
        cc[claude]
        cx[codex]
        ag[agy]
        om[omp]
    end

    vm["VM over SSH<br/>hc machine add"]
    lab[/"project folder"/]

    daemon -->|"herdr-app do space.new --argv --task --focus false"| app
    daemon -->|"hc get: working / blocked / done"| core
    daemon -.->|"hc send (optional scripted reply)"| core
    app <--> core
    core --> cc & cx & ag & om
    cc & cx & ag & om -->|status signal OSC 7501| core
    cc --> lab
    me -->|answers in the terminal| app
    core -.->|untested| vm
```

Solid = observed. Dashed = documented, not tested here.

## After Phase 1 (2026-11-27): how one session runs and reaches me

All solid lines below were observed on this Mac. The queue and `./lab` are still not built.

```mermaid
flowchart LR
    me([Me])

    subgraph desktop[Claude Desktop app]
        sidebar["Code tab sidebar<br/>'No folder' group, laptop icon"]
        resumepicker["/resume picker"]
    end

    subgraph cli[claude CLI 2.1.319]
        bg["claude --bg --remote-control NAME"]
        agents["claude agents --json --all"]
        stop["claude stop ID"]
        dresume["claude --desktop --resume FULL-ID<br/>needs a terminal"]
    end

    cdaemon["Claude daemon<br/>starts on --bg<br/>exits when no workers left"]
    worker["background session<br/>state: working / blocked / done"]
    rc(("Remote Control<br/>via claude.ai"))
    store[("~/.claude/projects/.../ID.jsonl<br/>transcript + claude.ai link")]
    lab[/"project folder"/]

    bg -->|starts| cdaemon
    cdaemon -->|runs| worker
    worker -->|edits files in| lab
    worker -->|writes| store
    agents -->|reads state from| cdaemon

    worker <-->|recommended path| rc
    rc <-->|shows session, carries my answers| sidebar
    me --> sidebar

    stop -.->|fallback: stop first| worker
    dresume -.->|fallback: then open| sidebar
    resumepicker -.->|fallback: or pick here| store
```

Recommended path (solid): the session is visible in Desktop while it runs, and I answer a blocked session in place.
Fallback path (dashed): stop the session, then open it in Desktop. Works, but a question-tool dialog is lost and the session stops being tracked by `claude agents`.

## After Phase 0 (2026-11-27): what exists, nothing built yet

```mermaid
flowchart LR
    me([Me])

    subgraph desktop[Claude Desktop app]
        sidebar[Code tab sidebar]
    end

    subgraph cli[claude CLI 2.1.319]
        bg["claude --bg"]
        agents["claude agents --json --all"]
        resume["claude --desktop --resume ID"]
    end

    cdaemon["Claude daemon<br/>on-demand, not running<br/>exits when idle"]
    store[("~/.claude/projects<br/>session transcripts")]
    lab[/"lab state<br/>~/.config/software-factory/lab"/]

    me --> sidebar
    sidebar -->|Desktop sessions are listed by| agents
    bg -.->|starts| cdaemon
    cdaemon -.->|runs background session in| lab
    cdaemon -.->|writes| store
    agents -.->|reads state: blocked / failed / ...| cdaemon
    resume -.->|opens a stopped session in| sidebar
```

Not built yet: the queue, `./lab`, the dispatch daemon. They arrive in Phase 3.
