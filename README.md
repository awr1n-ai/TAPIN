# TapIn

**A stateful, human-in-the-loop edge browser agent that pauses and hands you the wheel when it hits a login, 2FA, or edge case.**

**Live demo:** https://tapin-test.choudharyaryan3691.workers.dev/

> This is a test deployment, intentionally kept separate from the `tapin` production name in `wrangler.jsonc` while the project is under active development and review.

---

## What this is

Browser automation agents routinely fail at the exact moment a real workflow needs a human: a login wall, an MFA code, a CAPTCHA, a judgment call. Most agents either hang, retry blindly, or quietly fake success. TapIn is a small, deliberately narrow demonstration of a different pattern: an agent that runs a real, persistent browser session on Cloudflare's infrastructure, recognizes a checkpoint it genuinely cannot complete itself, pauses and persists its exact state, hands a live view of that *same* browser session to a human, and — only after verifying the checkpoint was actually completed — resumes the *same* session to finish the job.

## The problem

Autonomous browser agents are brittle at the human/machine boundary. Two common failure modes dominate: the agent either can't recover from an interruption at all (it has to restart the whole workflow, losing session state, cookies, and progress), or it has no reliable way to tell the difference between "a human really did complete this step" and "the agent should just carry on and hope." TapIn's whole design is built around making that handoff explicit, observable, and verifiable — never assumed.

## How TapIn works

1. A judge enters a goal in plain English and a starting URL (locked to this deployment's own mock portal — see **Known limitations**).
2. A Cloudflare Durable Object (`TapInAgent`) launches a real, remote Chrome session via Cloudflare Browser Rendering and persists its session ID to SQLite immediately.
3. The agent interprets the goal with Workers AI, then drives the form one step at a time: it takes a real accessibility-tree snapshot of the live page, asks the model to choose exactly one next action from a fixed, closed set of labels (it never supplies a selector, a value, or code — only a label), executes that one hardcoded, pre-written action, and re-snapshots.
4. The agent submits the form and lands on a verification checkpoint it is deliberately designed not to attempt itself. It persists `NEEDS_HUMAN`, requests a Cloudflare Live View URL for that exact session, and surfaces it in the UI.
5. A human takes control, completes the checkpoint in the embedded Live View, and clicks "Hand Back."
6. The Durable Object reconnects to the **same** browser session by its persisted ID, inspects the real page DOM to confirm the checkpoint actually was completed (it never trusts the click alone), and only then resumes — clicking the final "Continue to submit" step itself and confirming the real receipt before declaring the task done.

## Key features

- A persisted, explicit 7-state machine (`CREATED → RUNNING → NEEDS_HUMAN → HUMAN_ACTIVE → RESUMED → RUNNING → DONE`, with `FAILED` reachable from every non-terminal state), stored in Durable Object SQLite — not just an in-memory flag.
- Real browser session continuity: the same Browser Rendering session ID is used before and after the human handoff, verified by direct code review, automated tests, and a live run.
- A genuine snapshot → AI decision → validated action → next-snapshot loop, not a hardcoded script dressed up as "AI-driven."
- Checkpoint completion is verified from live page DOM state before resuming — a premature "Hand Back" is rejected with a clear error, not silently accepted.
- A human-only checkpoint timeout (Durable Object alarm) that fails the task cleanly if nobody responds.
- A full audit trail (state changes and log lines) persisted alongside the task and shown live in the UI.
- An 18-test automated suite covering the state machine and the Durable Object's control-flow logic without touching live Cloudflare infrastructure.

## Architecture and technology stack

- **Control plane:** Cloudflare Workers + a single Durable Object (`TapInAgent`), SQLite-backed storage, hibernatable WebSockets for live UI updates, a DO alarm for the human-checkpoint timeout.
- **Execution plane:** Cloudflare Browser Rendering via `@cloudflare/puppeteer`, Cloudflare's hosted Live View (`live.browser.run`) for the human handoff.
- **Reasoning plane:** Workers AI (`@cf/meta/llama-3.2-3b-instruct`) for goal interpretation and per-step action selection from a real accessibility snapshot.
- **Frontend:** plain TypeScript, no framework, compiled with `tsc` (no bundler — see Known limitations for why).
- **Mock target:** a small, self-contained "Acme Expense Portal" (`src/portal.ts`) served from the same Worker, with a genuine human-only verification step.

```mermaid
flowchart TD
    Judge["Judge's browser"] -->|HTTPS + WebSocket| Worker["Cloudflare Worker (src/index.ts)"]
    Worker -->|static assets| Frontend["Dark-mode UI (frontend/)"]
    Worker -->|"/portal/*"| Portal["Mock Expense Portal (src/portal.ts)"]
    Worker -->|"/api/tasks/*"| DO["TapInAgent Durable Object (src/agent.ts)"]
    DO -->|storage.sql| Storage[("SQLite: task + event tables")]
    DO -->|"puppeteer.launch / connect"| BrowserRun["Cloudflare Browser Rendering (real remote Chrome)"]
    DO -->|"env.AI.run"| AI["Workers AI (llama-3.2-3b-instruct)"]
    BrowserRun -->|navigates| Portal
    BrowserRun -->|"Cloudflare.getLiveView"| LiveView["live.browser.run (hosted Live View)"]
    Judge -->|iframe / open-in-new-tab| LiveView
```

### State machine

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> RUNNING
    CREATED --> FAILED
    RUNNING --> NEEDS_HUMAN
    RUNNING --> DONE
    RUNNING --> FAILED
    NEEDS_HUMAN --> HUMAN_ACTIVE
    NEEDS_HUMAN --> FAILED : alarm timeout
    HUMAN_ACTIVE --> RESUMED
    HUMAN_ACTIVE --> FAILED : alarm timeout
    RESUMED --> RUNNING
    RESUMED --> DONE
    RESUMED --> FAILED
    DONE --> [*]
    FAILED --> [*]
```

See `ARCHITECTURE.md` for a deeper breakdown of each component.

## Setup and local development

```bash
npm install
npx wrangler login        # interactive, opens a browser - see note below
npm run build:frontend
npm run dev                # wrangler dev; Browser/AI bindings are remote:true
```

Workers AI and Browser Rendering have no local emulation — `npm run dev` always talks to your real Cloudflare account for those two bindings, even in local development (the Durable Object and static assets run locally). You must be logged in via `wrangler login` first.

Run the automated test suite (fully offline, consumes no Cloudflare quota):

```bash
npm test
npm run typecheck
```

## Deployment

```bash
npm run build:frontend
npx wrangler deploy                      # deploys as "tapin" (wrangler.jsonc)
npx wrangler deploy --name tapin-test    # or: an isolated name, as used for this demo
```

## Testing results

- **18/18 automated tests passing** (`npm test`, Node's built-in test runner). These exercise the real, unmodified `TapInAgent` class and state machine directly — every valid and invalid state transition, duplicate hand-back requests, the human-checkpoint timeout, session ID persistence, recovery after a simulated Durable Object restart, the resume/finish logic (including the "human already finished it themselves" fallback), the missing-receipt failure path, audit log ordering, and browser creation/reconnect failures.
- These tests mock Browser Rendering, Workers AI, and the Durable Object host runtime (clearly labeled in the test files) — persistence itself runs against real SQLite (Node's built-in `node:sqlite`), the same engine Durable Object storage uses.
- Backend and frontend `tsc --noEmit` both pass clean; the frontend production build completes clean.
- **Real infrastructure was independently verified live**, separately from the mocked suite: Browser Rendering session acquisition, Live View URL minting, and a Workers AI inference call were each confirmed directly against the Cloudflare account; a full run through the actual deployed UI (goal → AI-driven form fill → checkpoint → human handoff → completion) was observed reaching a real, correct receipt.
- **Not yet independently re-confirmed:** a complete live run of this *exact* deployed commit, end to end, by a single controlled test — Browser Rendering's free-tier quota was exhausted partway through development and has not reset at time of writing. See `RELEASE_CHECKLIST.md` for the precise state of this.

## Known limitations

- Browser Rendering's free tier is capped at ~10 minutes of browser usage per day; repeated demo runs in a short window can hit a rate limit. A Workers Paid plan upgrade (10 hours/month) removes this constraint.
- The frontend is built with plain `tsc`, not a bundler — Vite/Rollup's native binary was blocked by an unrelated OS security policy during development, and since the frontend has no npm dependencies, a bundler wasn't actually needed.
- There is no automated UI/browser test coverage; the frontend has been verified through direct manual testing against the live deployment, not an automated harness.
- The agent's reasoning loop is intentionally narrow (a closed set of six action labels against one known mock form) — it demonstrates the snapshot-decide-act pattern, not general-purpose web navigation.
- The task-creation API is locked to this deployment's own `/portal/*` origin by design, not a general-purpose browsing tool.

## Credits

Built solo, using Claude Code (Anthropic) as an AI pair-engineer, entirely on Cloudflare's developer platform (Workers, Durable Objects, Browser Rendering, Workers AI).
