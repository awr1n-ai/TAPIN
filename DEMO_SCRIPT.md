# TapIn — Judge Demo Script (2–3 minutes)

Live URL: https://tapin-test.choudharyaryan3691.workers.dev/

## Before you start

Say this, briefly, before touching the keyboard:

> "TapIn is a browser agent that doesn't fake its way through the moments where automation genuinely can't proceed — logins, 2FA, verification codes. It pauses, hands a live view of the exact same browser session to a human, and only resumes once it's actually confirmed the checkpoint is done. I'm going to run the real thing against a real Cloudflare browser session — not a recording."

Check, before clicking anything: is the "Run demo" button enabled and the status pill showing `IDLE`? If the last run didn't finish cleanly, refresh the page first.

## Step 1 — Start the task

Leave the pre-filled goal as-is, or say it out loud as you click:

**Goal:** `Submit a $184.50 client dinner expense for Acme Corp, categorized as Meals`
**Starting URL:** pre-filled to this deployment's own `/portal/expense` (this is intentional — see Q&A if asked why it's not an arbitrary URL).

Click **Run demo**.

## Step 2 — While the agent works (~5–10 seconds)

Point at the activity timeline as entries appear and narrate:

> "Watch the timeline: it acquires a real browser session on Cloudflare's network — that ID you see is a real, live Chrome instance. It interprets the goal with Workers AI into structured fields, then — this is the part that matters — for *each* form field it takes a real accessibility snapshot of the page, asks the model which single action to take next, and only then executes that one hardcoded action. It's not replaying a script; it's observing and deciding one step at a time, with a deterministic fallback if the model call ever fails."

## Step 3 — The human checkpoint

When the status pill turns to `NEEDS_HUMAN` and the amber banner appears:

> "It just hit a verification step it's deliberately designed not to attempt itself — this mirrors a real MFA or CAPTCHA wall. It's paused, persisted that state to SQLite, and requested a live view of this exact browser session from Cloudflare."

Click **Take control**.

## Step 4 — Live View

Once the iframe loads the real checkpoint page:

> "This is the actual remote browser, live, not a screenshot — I can click and type directly into it."

Read the on-screen code, type it into the input, click **Verify** inside the live view. Point out the "Verified" message appearing in the live view itself.

**Do not click "Continue to submit" yourself.** That's the agent's job to do when it resumes — leave it for the next step.

## Step 5 — Hand back and explain session continuity

Click TapIn's own **Hand Back** button (not anything inside the live view) and say:

> "This reconnects to the *same* browser session by its persisted ID — same cookies, same tab, same everything — and checks the real page DOM to confirm the checkpoint was actually completed before trusting it. If I'd clicked Hand Back before finishing the code, it would reject that and tell me so — it doesn't just assume success."

## Step 6 — Final receipt and audit trail

Once the status reaches `DONE`:

> "It clicked the final submit step itself, confirmed the real receipt reference on the page, and only then marked the task done."

Point at:
- The completion card showing the **reference number**, goal, and timestamps.
- The full activity timeline as the audit trail — every state transition and action is there, in order.

## Backup: if Browser Rendering quota blocks a fresh run

Cloudflare's Browser Rendering free tier is capped at ~10 minutes/day; if a fresh run 429s, say:

> "This is Cloudflare's own rate limit, not a bug — the real failure path for that is actually worth showing too."

Then show the `FAILED` status and the exact error in the UI (if one occurs live), and explain:

> "Every piece of this has been exercised: the full happy path was run live and reached a real receipt during development, and the complete state machine, including this exact failure path, is covered by an 18-test automated suite that exercises the real backend code directly. What hasn't been re-confirmed live is this *exact* latest commit's happy path end-to-end, purely because of this same quota — not because anything changed in the logic."

Be precise about that distinction if asked — don't claim the fresh run succeeded if it didn't happen.
