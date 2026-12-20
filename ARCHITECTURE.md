# TapIn — Architecture

This describes the actual source code (`src/index.ts`, `src/agent.ts`, `src/portal.ts`, `src/state.ts`, `frontend/`), not the originally proposed design where the two differ. Where a component is simpler than first planned (see the Human Handoff section), that's called out explicitly.

## 1. Worker routing (`src/index.ts`)

A single Worker is the only public entry point. It does three things: serves the mock portal, routes task API calls to the right Durable Object, and falls back to static assets for the frontend.

```mermaid
flowchart TD
    Req[Incoming request] --> IsPortal{"path starts with /portal/?"}
    IsPortal -- yes --> Portal[handlePortalRequest - src/portal.ts]
    IsPortal -- no --> IsCreate{"POST /api/tasks?"}
    IsCreate -- yes --> OriginCheck["validate goal/url + same-origin /portal/* lock"]
    OriginCheck --> NewDO["env.TAPIN_AGENT.newUniqueId() + get()"]
    NewDO --> Init["stub.fetch('/init')"]
    IsCreate -- no --> IsTask{"/api/tasks/:id/(ws|start|take-control|hand-back|status)?"}
    IsTask -- yes --> GetStub["env.TAPIN_AGENT.idFromString(id)"]
    GetStub --> Forward["stub.fetch(action)"]
    IsTask -- no --> Assets["env.ASSETS.fetch(request)"]
```

Every task is its own Durable Object instance — one task, one state machine, one browser session. The Worker itself holds no task state.

## 2. Durable Object responsibilities (`src/agent.ts`)

`TapInAgent` owns, for exactly one task:

- the persisted state machine (`task` table: id, goal, url, state, session_id, live_view_url, error, timestamps)
- the audit log (`event` table, append-only)
- the live browser session lifecycle (launch, disconnect, reconnect, close)
- the Workers AI calls for goal interpretation and action selection
- the WebSocket connections broadcasting state/log updates to connected UI clients
- a single alarm, used only for the human-checkpoint timeout

```mermaid
flowchart LR
    subgraph TapInAgent [TapInAgent Durable Object]
        direction TB
        Fetch["fetch(request) router\n/init /start /take-control /hand-back /status /ws"]
        Automation["runAutomation()"]
        Handoff["requestHumanHandoff()"]
        HandBack["handleHandBack()"]
        Finish["finishAfterResume()"]
        Alarm["alarm()"]
    end
    SQLite[("ctx.storage.sql\ntask + event tables")]
    Sockets["ctx.getWebSockets()\nhibernatable connections"]

    Fetch --> Automation
    Automation --> SQLite
    Automation --> Handoff
    Handoff --> SQLite
    HandBack --> SQLite
    HandBack --> Finish
    Finish --> SQLite
    Alarm --> SQLite
    Automation -.broadcast.-> Sockets
    Handoff -.broadcast.-> Sockets
    HandBack -.broadcast.-> Sockets
    Finish -.broadcast.-> Sockets
```

### SQLite persistence

Two tables, created with `CREATE TABLE IF NOT EXISTS` in the constructor (so a fresh Durable Object instance over existing storage — e.g. after eviction — just finds its data already there, rather than re-initializing):

- `task(id, goal, url, state, session_id, live_view_url, error, created_at, updated_at)` — a single row, `id = 'task'`.
- `event(seq AUTOINCREMENT, ts, type, message)` — the audit trail, read back in order for the activity timeline.

Nothing related to state, session ID, or the audit log is ever held only in a JS field — every mutation goes through `ctx.storage.sql.exec(...)` first.

## 3. Browser Rendering / Puppeteer lifecycle

```mermaid
sequenceDiagram
    participant DO as TapInAgent
    participant BR as Cloudflare Browser Rendering
    participant Portal as Mock Expense Portal

    DO->>BR: puppeteer.launch(env.BROWSER, keep_alive=20min)
    BR-->>DO: Browser (sessionId)
    DO->>DO: persist session_id to SQLite
    DO->>Portal: page.goto(start URL)
    loop snapshot/decide/act, up to 8 steps
        DO->>Portal: page.accessibility.snapshot()
        DO->>DO: ask Workers AI for next action label
        DO->>Portal: execute one hardcoded action for that label
    end
    DO->>Portal: click #submitBtn
    Portal-->>DO: navigates to /portal/verify
    DO->>BR: Cloudflare.getLiveView (mode: tab)
    BR-->>DO: Live View URL
    DO->>BR: browser.disconnect() (session stays alive)
    Note over DO: state = NEEDS_HUMAN, alarm set (15 min)
```

`disconnect()` (releases only this Worker's own CDP client) is used instead of `close()` (which would end the whole remote session) specifically so the session survives the pause.

## 4. Workers AI snapshot/action loop

The model is given a live accessibility snapshot and the target field values, and must reply with exactly one of a closed set of labels — never a selector, a value, or code:

```mermaid
flowchart LR
    Snapshot["page.accessibility.snapshot()"] --> Prompt["system+user prompt:\ntarget values + snapshot + actions already done"]
    Prompt --> AI["env.AI.run(llama-3.2-3b-instruct)"]
    AI --> Parse{"response matches one of:\ntype_payee / type_description /\ntype_amount / select_category /\nsubmit / done, not already used?"}
    Parse -- yes --> Execute["run the ONE hardcoded Puppeteer call\nfor that label, using OUR validated values"]
    Parse -- no / AI call failed --> Fallback["deterministic fallback:\nnext unfinished label in fixed order"]
    Execute --> Snapshot
    Fallback --> Execute
```

## 5. Live View / human intervention

```mermaid
sequenceDiagram
    participant Human as Judge/human
    participant UI as TapIn frontend
    participant DO as TapInAgent
    participant BR as Cloudflare Browser Rendering

    DO-->>UI: WebSocket: state=NEEDS_HUMAN, live_view_url
    Human->>UI: click "Take control"
    UI->>DO: POST /take-control
    DO-->>UI: state=HUMAN_ACTIVE
    UI->>Human: embed Live View iframe (+ "open in new tab" fallback)
    Human->>BR: types code, clicks Verify, directly in the live session
    Human->>UI: click "Hand Back"
    UI->>DO: POST /hand-back
    DO->>BR: puppeteer.connect(sessionId) - SAME session
    DO->>BR: read page DOM for the verified marker
    alt not actually verified
        DO-->>UI: 409, state unchanged
    else verified
        DO->>BR: click #continueBtn, confirm receipt marker
        DO-->>UI: state=RESUMED -> RUNNING -> DONE
    end
```

Note what this is **not**: TapIn does not use Cloudflare's structured `Cloudflare.handoff` / `Cloudflare.handoffComplete` CDP commands. It only uses `Cloudflare.getLiveView` to get a real, working Live View URL; everything else — take control, hand back, and checkpoint verification — is TapIn's own DOM-based logic. This was a deliberate scope decision (see `JUDGE_QA.md`, question 11), not an oversight.

## 6. State transitions and failure paths

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> RUNNING : POST /start
    note right of CREATED : a duplicate POST /start returns 409\nand does not change state
    RUNNING --> NEEDS_HUMAN : checkpoint detected
    RUNNING --> DONE : (no checkpoint reached)
    RUNNING --> FAILED : browser launch failed / AI+Puppeteer error / step limit exceeded
    NEEDS_HUMAN --> HUMAN_ACTIVE : POST /take-control
    NEEDS_HUMAN --> FAILED : alarm fires (15 min human timeout)
    HUMAN_ACTIVE --> RESUMED : POST /hand-back, checkpoint verified
    HUMAN_ACTIVE --> FAILED : alarm fires, or reconnect fails (session expired)
    RESUMED --> RUNNING : finishAfterResume begins
    RUNNING --> DONE : receipt marker confirmed
    RUNNING --> FAILED : continue-click fails / receipt marker missing
    DONE --> [*]
    FAILED --> [*]
```

`POST /hand-back` while `HUMAN_ACTIVE` but not yet verified does **not** transition state at all — it returns 409 and leaves the task in `HUMAN_ACTIVE`, so a premature or duplicate click is simply rejected, not silently accepted or double-processed.
