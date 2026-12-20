# TapIn

### AI Browser Automation. Human When It Matters.

**TapIn** is a stateful, human-in-the-loop browser automation agent that pauses when it encounters a task requiring human intervention, hands control of the same browser session to the user, and resumes automation without restarting the task.

Instead of abandoning a workflow when automation reaches a verification checkpoint or unexpected situation, TapIn lets humans intervene exactly when needed.

> **AI handles the routine. Humans handle the exceptions. TapIn makes sure the work continues.**

---

## The Problem

Browser automation agents can perform repetitive tasks such as navigating websites, filling forms, and submitting information.

However, real-world websites introduce situations that automation cannot always handle independently:

- Human verification checkpoints.
- Login and authentication requirements.
- Two-factor authentication.
- Unexpected dialogs and page changes.
- Actions requiring human judgment or authorization.

Traditional automation often stops at these points. Users may have to restart the workflow, repeat completed actions, or manually finish the entire process.

This creates a gap between autonomous browser automation and real-world usability.

## Our Solution

TapIn introduces a persistent human-in-the-loop workflow.

When the agent reaches a point requiring human intervention:

1. It detects that human assistance is required.
2. It saves the current task state and browser session ID.
3. It pauses automation.
4. It provides the user with access to the same remote browser through Cloudflare Live View.
5. The human completes the required checkpoint.
6. TapIn reconnects to the existing browser session.
7. The agent verifies the checkpoint and continues the workflow.
8. The task completes with an activity history.

The human does not need to restart the task or open a separate browser session.

---

## Demo

**Live application (Cloudflare fallback):**

https://tapin-test.choudharyaryan3691.workers.dev/

**Vercel frontend:** Add the production URL once deployment is completed.

**Demo recording:** Add the recording URL when available.

---

## How It Works

The demonstration uses a mock expense submission portal.

**Example task:**

"Submit my travel expense for ₹4,500 under Meals."

### Workflow

1. **Task creation:** The user enters a goal in TapIn.
2. **AI reasoning:** Workers AI interprets the goal and helps determine the next browser action.
3. **Browser automation:** Puppeteer interacts with the remote browser and fills out the expense form.
4. **Human checkpoint:** TapIn detects the verification requirement and pauses.
5. **Human intervention:** The user opens Live View and completes the displayed verification.
6. **Session recovery:** TapIn reconnects using the persisted browser session ID.
7. **Task completion:** The agent verifies the final submission and receipt.
8. **Audit trail:** The user can inspect the recorded task activity.

### State Machine

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> RUNNING
    RUNNING --> NEEDS_HUMAN
    NEEDS_HUMAN --> HUMAN_ACTIVE
    HUMAN_ACTIVE --> RESUMED
    RESUMED --> RUNNING
    RUNNING --> DONE

    CREATED --> FAILED
    RUNNING --> FAILED
    NEEDS_HUMAN --> FAILED
    HUMAN_ACTIVE --> FAILED
    RESUMED --> FAILED

    DONE --> [*]
    FAILED --> [*]
```

Each task has an explicit state. Invalid state transitions are rejected rather than silently accepted.

---

## Architecture

TapIn uses a lightweight Cloudflare Worker architecture with a separately hosted static frontend.

```mermaid
flowchart TB
    U["User"]
    FE["TapIn Frontend<br/>Vanilla TypeScript"]
    V["Vercel<br/>Static Hosting"]
    CF["Cloudflare Worker<br/>API and Routing"]

    DO["TapInAgent<br/>Durable Object"]
    DB["SQLite<br/>Persistent Task State"]
    AI["Workers AI<br/>Action Selection"]
    BR["Browser Rendering"]
    PP["Puppeteer"]
    LV["Cloudflare Live View"]
    PORTAL["Mock Expense Portal"]

    U --> V
    V --> FE
    FE -->|"HTTP API / WebSocket"| CF
    CF --> DO
    DO <--> DB
    DO --> AI
    DO --> BR
    BR --> PP
    PP --> PORTAL
    U <-->|"Human intervention"| LV
    LV <--> BR
```

### Technology Stack

| Technology | Responsibility |
|---|---|
| Cloudflare Workers | Backend execution and routing |
| Cloudflare Durable Objects | Stateful task coordination |
| Durable Objects SQLite | Persistent task state and audit information |
| Cloudflare Browser Rendering | Remote browser infrastructure |
| Puppeteer | Browser interaction |
| Cloudflare Live View | Human access to the browser session |
| Workers AI | Goal interpretation and browser action selection |
| WebSockets | Live task status and activity updates
