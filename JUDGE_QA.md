# TapIn — Judge Q&A

## 1. What makes TapIn different from other browser agents?

Most agent demos either avoid the human-in-the-loop problem entirely or fake it with a scripted "pause button." TapIn's pause is backed by a persisted, validated state machine; the resume step reconnects to the *same* remote browser session by its real session ID and verifies the checkpoint from live page DOM before trusting it. The gap it targets — "how do I resume exactly where I left off, and how do I know the human actually did the thing" — is the part that's usually hand-waved.

## 2. Why human-in-the-loop automation at all? Why not just fully automate everything?

Because some steps genuinely can't be automated safely or at all — MFA, CAPTCHAs, consent screens, judgment calls. An agent that pretends otherwise either breaks silently or does something it shouldn't (like trying to defeat a CAPTCHA). TapIn's thesis is that recognizing "this needs a human" and handling that handoff well is itself the hard, valuable problem — not a fallback to apologize for.

## 3. How is the browser session preserved across the human handoff?

`puppeteer.launch()` returns a `sessionId`, persisted to Durable Object SQLite immediately after launch — before any navigation happens. When pausing, the code calls `browser.disconnect()` (releases only the Worker's own CDP connection) rather than `browser.close()` (which would end the whole session). On "Hand Back," `puppeteer.connect(env.BROWSER, sessionId)` reconnects to that same persisted ID. This is verified by an automated test that constructs two separate `TapInAgent` instances over the same underlying storage — simulating a Durable Object restart — and confirms the second instance can still reconnect using only what was persisted.

## 4. How does the AI select browser actions? Is it really AI-driven or just a script with an AI label?

It's a real loop: before each form-filling step, the code calls `page.accessibility.snapshot()` for a live accessibility tree of the actual page, sends that to Workers AI along with the list of actions already taken, and the model replies with exactly one label from a closed set of six (`type_payee`, `type_description`, `type_amount`, `select_category`, `submit`, `done`). The model never supplies a selector, a value, or code — only the label; each label maps to one hardcoded, pre-written Puppeteer call using separately-validated field values. If the model call fails or returns something unrecognized, a deterministic fallback picks the next unfinished step so one flaky inference never stalls the demo. The one deliberately-not-AI step is the final "click continue after the checkpoint" — that's fully deterministic by design, since there's no ambiguity left to resolve at that point, and we don't overclaim it as AI-selected.

## 5. Why Cloudflare Durable Objects specifically?

A Durable Object gives exactly one thing per task — a single, consistently-ordered execution context with strongly consistent SQLite storage — which maps cleanly onto "one task, one state machine, one browser session." The alternative (KV or a stateless Worker with an external database) would need to reinvent the serialization Durable Objects give for free, and WebSocket hibernation lets the live UI connection survive the object going idle between state changes.

## 6. How is task state actually persisted — is it really durable, or just in-memory?

Every state transition, the session ID, the Live View URL, and the full audit log are written to the Durable Object's SQLite storage (`ctx.storage.sql`) — not held in a JS object field. This was specifically chosen because in-memory DO fields don't survive eviction/hibernation, but SQLite storage does. An automated test proves this directly: it creates a task, pushes it to `NEEDS_HUMAN`, discards that `TapInAgent` instance entirely, constructs a brand-new instance pointed at the same underlying database, and confirms the state, session ID, and ability to resume are all still there.

## 7. How are security/verification checkpoints handled — could the agent just solve them itself?

The mock portal's checkpoint is a displayed code the agent is designed to recognize (by landing on `/portal/verify`) and deliberately not attempt — matching the product's actual purpose of handing off, not defeating, verification steps. Separately, task creation is locked to this deployment's own `/portal/*` origin, so the agent can't be redirected at an arbitrary real-world target.

## 8. How does TapIn avoid falsely reporting success?

Two places specifically guard against this. First, "Hand Back" re-reads the live page DOM (a `data-tapin-status` attribute set by the checkpoint page's own client-side JS) before accepting the handoff — if it's not actually verified, it returns an error and the state doesn't change. Second, before marking a task `DONE`, the code reads a real DOM marker on the completion page and extracts the actual reference number — if that marker isn't present (meaning the agent didn't really land on a real completion page), it fails the task with an explicit error instead of marking it done. Both are covered by automated tests that deliberately simulate the "not actually done" case.

## 9. What happens when the browser disconnects or a session expires?

Every Puppeteer call that can fail (`launch`, `connect`) is wrapped in error handling that persists a specific, human-readable error and transitions the task to `FAILED` — it does not retry silently or hang. This was both reproduced live (a real Cloudflare 429 during development was caught, displayed correctly in the UI, and the Run button re-enabled for a fresh attempt) and is covered by two automated tests (browser-creation failure, and a reconnect failure during hand-back).

## 10. What happens if the human never responds?

A Durable Object alarm is set the moment a task enters `NEEDS_HUMAN` (15-minute timeout). If it fires while the task is still `NEEDS_HUMAN` or `HUMAN_ACTIVE`, the task is failed with an explicit "Human checkpoint timed out" message, and the code attempts to reconnect and close the abandoned browser session so it doesn't keep consuming quota. This is covered by an automated test that invokes the real alarm handler directly.

## 11. Why not use Cloudflare's built-in `Cloudflare.handoff` / `Cloudflare.handoffComplete` CDP commands instead of a custom Hand Back button?

Those commands require trusting whatever "Done/Failed" UI Cloudflare's hosted Live View renders for a given viewing mode — that wasn't independently verified to behave predictably, so TapIn doesn't rely on it or claim to use it. Instead, it uses the simpler, fully self-controlled approach: `Cloudflare.getLiveView` for the real live view, and its own DOM-based verification on "Hand Back." This was a deliberate choice surfaced during an internal audit specifically to avoid overclaiming an unverified mechanism.

## 12. What's the actual tech stack?

Cloudflare Workers, one Durable Object with SQLite storage, Cloudflare Browser Rendering (`@cloudflare/puppeteer`), Cloudflare's hosted Live View, Workers AI (`@cf/meta/llama-3.2-3b-instruct`), hibernatable WebSockets for live UI updates, and a plain TypeScript frontend with no framework and no bundler.

## 13. What's actually tested, versus just claimed?

18 automated tests run Node's built-in test runner directly against the real, unmodified backend code (state machine, hand-back logic, timeout, session persistence, restart recovery, resume/finish logic, receipt verification, audit ordering, failure paths) — not a reimplementation. They mock only what can't run offline: Browser Rendering, Workers AI, and the Durable Object host runtime (persistence itself runs on real SQLite). Separately, live Cloudflare infrastructure (Browser Rendering sessions, Live View minting, Workers AI inference, and one complete run through the real deployed UI reaching a genuine receipt) was independently confirmed during development. What has *not* been independently re-confirmed is a fresh, live, end-to-end run of the exact latest deployed commit — Browser Rendering's free-tier quota was exhausted partway through finishing the work.

## 14. What are the current limitations?

Browser Rendering's free tier caps usage at roughly 10 minutes/day, which can rate-limit repeated demo attempts. There's no automated UI test coverage (manual testing only). The action-selection loop is scoped to one known mock form, not general web navigation. Task creation is locked to this deployment's own mock portal by design.

## 15. What would you build next?

Three things, in priority order: (1) get one more live, human-driven run of the latest commit once quota resets, to close the one remaining verification gap; (2) extend the accessibility-snapshot action loop beyond the fixed six-label set to a small number of real-world form shapes, to test how far the same pattern generalizes; (3) add session recording (Cloudflare Browser Rendering supports it natively) so every run leaves a replayable artifact, not just a text audit log.

## 16. Why is the frontend built without a bundler like Vite?

During development, Vite's production build needed a native Rollup binary that a local OS security policy blocked from loading. Since the frontend has zero npm dependencies (plain TypeScript using only browser APIs), a bundler wasn't actually required — switching to a plain `tsc` compile removed the dependency entirely rather than working around the block.

## 17. How do you know the "AI decision" loop isn't just always picking the same fixed sequence regardless of what the model says?

The loop's fallback path (when the model call fails or returns an unrecognized label) *does* pick a deterministic next step — that's intentional and disclosed, not hidden. But the normal path genuinely depends on the model's response: it's parsed, validated against the closed label set, and only used if it names an action not already completed. This was observed live during development with real per-step timestamps consistent with real inference round-trips (not an instant, scripted sequence).
