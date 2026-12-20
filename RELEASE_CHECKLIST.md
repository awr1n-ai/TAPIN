# TapIn — Release Checklist

Last updated against: `87c5cf8fb07a7ffd26e9f57bef83c26d024834c6`

## Deployment

- **Git commit:** `87c5cf8fb07a7ffd26e9f57bef83c26d024834c6` ("Remove accidentally-committed garbage files from a broken cp invocation")
- **Deployed Worker:** `tapin-test` (isolated test name, distinct from the `tapin` production name in `wrangler.jsonc`)
- **Deployed Version ID:** `56e6acf2-dda1-440f-8262-7efa8378e1d2`
- **Deployment URL:** https://tapin-test.choudharyaryan3691.workers.dev/
- **Parity confirmed:** redeployed directly from this exact commit (Task 5); confirmed the live `main.js` bundle contains the receipt-reference fix string by fetching it directly.
- Branch: `worktree-temporal-mixing-bumblebee`, draft PR #1 → `main`, open, `MERGEABLE`, **not merged**.

## Automated test results

```
npm test
18 tests, 18 pass, 0 fail
```

Covers: every valid/invalid state transition, duplicate hand-back (premature and post-DONE), human-checkpoint timeout, session ID persistence, recovery after a simulated Durable Object restart, `finishAfterResume`'s normal and already-submitted paths, the missing-receipt failure path, audit log ordering, browser creation/reconnect failures, and failure isolation between tasks. Verified non-vacuous by a mutation check (a real guard was temporarily broken, the relevant test failed, then reverted).

## Build and type-check results

```
npx tsc --noEmit                        -> clean
npx tsc --noEmit -p frontend/tsconfig.json -> clean
npm run build:frontend                  -> clean
```

## Verified real infrastructure behaviors

- Browser Rendering session acquisition, tab creation, and Live View URL minting — confirmed via direct REST calls against the real account.
- `live.browser.run`'s view UI permits iframe embedding — confirmed via a direct HTTP header check (`Content-Security-Policy: frame-ancestors *`), not assumed.
- Workers AI inference — confirmed via a direct call against the real account; the Workers AI *binding*'s response shape (`{ response?: string }`) was separately confirmed against the actual `@cloudflare/workers-types` definitions, since a raw REST probe showed a different (OpenAI-compatible) envelope that does not apply to the binding call the code actually uses.
- A full run through the real deployed UI: goal interpreted correctly, the snapshot→AI-decision→action loop executed with real per-step timing, the checkpoint was reached, a real Live View was requested and embedded, a premature "Hand Back" was correctly rejected with the exact UI-visible error, and a real Cloudflare 429 rate limit was caught and displayed correctly (`FAILED` state, Run button re-enabled).
- Independent evidence (outside this session's own clicks): this deployment's browser session is real and shared — at one point a human interacting with the same live demo drove a task through to a genuine "Expense submitted" receipt, which directly surfaced the "already submitted" resume gap that was then fixed and tested.

## Unverified behaviors (explicitly, not glossed over)

- **A fresh, controlled, end-to-end live run of this exact commit** (`87c5cf8`), by a single continuous test, has not been completed — Browser Rendering's free-tier quota (~10 minutes/day) was exhausted partway through development and has not reset. Cloudflare's own response specified a ~15.4-hour wait; at time of writing, that window has not elapsed.
- No automated UI/browser test coverage exists — the frontend has only been verified by direct manual testing against the live deployment.
- `wrangler dev`'s full local dev loop could not be exercised in the sandboxed environment used during development (an OS-level native-binary restriction, unrelated to the code); this does not affect the actual deployed Worker, which runs on Cloudflare's real infrastructure.

## Required screenshots and recording

**None exist in this repository yet.** No screenshots, GIFs, or video recordings have been captured or committed. Before final submission, capture:

- [ ] A short screen recording (or GIF) of one complete run: Run demo → NEEDS_HUMAN → Take Control → Live View interaction → Hand Back → DONE with a visible receipt reference.
- [ ] A screenshot of the activity timeline showing a full, correctly-ordered audit trail.
- [ ] A screenshot of the `FAILED` state with a real error message (optional but useful, since this was genuinely observed live).

## Final judge demonstration checklist

- [ ] Confirm Browser Rendering quota has actually reset before relying on a live demo (see `DEMO_SCRIPT.md`'s backup plan if not).
- [ ] Load https://tapin-test.choudharyaryan3691.workers.dev/ fresh; confirm status pill shows `IDLE` with no banners visible.
- [ ] Walk through `DEMO_SCRIPT.md` steps 1–6.
- [ ] Have `JUDGE_QA.md` open or reviewed beforehand for the question-and-answer portion.
- [ ] If quota blocks a fresh run, use the backup explanation in `DEMO_SCRIPT.md` rather than re-attempting (repeated attempts risk extending the rate-limit penalty).
- [ ] Do not merge PR #1 or deploy to the `tapin` production name until after judging, unless explicitly decided otherwise.
