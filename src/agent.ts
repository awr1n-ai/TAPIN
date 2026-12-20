import { DurableObject } from "cloudflare:workers";
import puppeteer, { type Browser, type Page } from "@cloudflare/puppeteer";
import type { Env } from "./types";
import { describeError } from "./types";
import { canTransition, InvalidTransitionError, type TaskRow, type TaskState } from "./state";

const BROWSER_KEEP_ALIVE_MS = 1_200_000; // 20 minutes - the maximum Browser Run allows
const HANDOFF_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes to complete a human checkpoint

const CATEGORIES = ["Travel", "Meals", "Office", "Other"] as const;

interface ExpenseFields {
  payee: string;
  description: string;
  amount: number;
  category: (typeof CATEGORIES)[number];
}

/**
 * TapInAgent is the control-plane Durable Object for a single demo run.
 * One instance == one task. State machine, audit trail and the browser
 * session id all live in this object's SQLite storage, so the task
 * survives hibernation and the browser session can be resumed later.
 */
export class TapInAgent extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS task (
        id TEXT PRIMARY KEY,
        goal TEXT NOT NULL,
        url TEXT NOT NULL,
        state TEXT NOT NULL,
        session_id TEXT,
        live_view_url TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS event (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL
      )
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      return this.handleWebSocketUpgrade();
    }

    try {
      switch (`${request.method} ${url.pathname}`) {
        case "POST /init":
          return await this.handleInit(request);
        case "POST /start":
          return await this.handleStart();
        case "POST /take-control":
          return await this.handleTakeControl();
        case "POST /hand-back":
          return await this.handleHandBack();
        case "GET /status": {
          const task = this.getTaskSafe();
          if (!task) return Response.json({ ok: false, error: "Task not found" }, { status: 404 });
          return Response.json({ ok: true, task, events: this.getEvents() });
        }
        default:
          return new Response("Not found", { status: 404 });
      }
    } catch (err) {
      return this.errorResponse(err);
    }
  }

  // ---------- HTTP handlers ----------

  private async handleInit(request: Request): Promise<Response> {
    let body: { goal?: unknown; url?: unknown };
    try {
      body = await request.json();
    } catch {
      return Response.json({ ok: false, error: "Request body must be JSON" }, { status: 400 });
    }

    const goal = typeof body.goal === "string" ? body.goal.trim() : "";
    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";

    if (!goal) return Response.json({ ok: false, error: "Goal cannot be empty" }, { status: 400 });
    if (!rawUrl) return Response.json({ ok: false, error: "URL cannot be empty" }, { status: 400 });

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return Response.json({ ok: false, error: "That is not a valid URL" }, { status: 400 });
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return Response.json({ ok: false, error: "URL must start with http:// or https://" }, { status: 400 });
    }

    if (this.getTaskSafe()) {
      return Response.json({ ok: false, error: "This task was already initialized" }, { status: 409 });
    }

    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO task (id, goal, url, state, session_id, live_view_url, error, created_at, updated_at)
       VALUES ('task', ?, ?, 'CREATED', NULL, NULL, NULL, ?, ?)`,
      goal,
      parsedUrl.toString(),
      now,
      now,
    );
    this.log("info", `Task created for goal: "${goal}"`);
    return Response.json({ ok: true, task: this.getTaskSafe() });
  }

  private async handleStart(): Promise<Response> {
    const task = this.getTaskOrThrow();
    if (task.state !== "CREATED") {
      return Response.json(
        { ok: false, error: task.state === "DONE" ? "This task already finished" : "This task was already started" },
        { status: 409 },
      );
    }
    this.transition("RUNNING");
    this.log("info", "Agent run started");
    this.broadcast({ type: "state", task: this.getTaskSafe() });

    this.ctx.waitUntil(this.runAutomation().catch((err) => this.fail(describeError(err))));
    return Response.json({ ok: true });
  }

  private async handleTakeControl(): Promise<Response> {
    const task = this.getTaskOrThrow();
    if (!canTransition(task.state, "HUMAN_ACTIVE")) {
      return Response.json({ ok: false, error: `Cannot take control while task is ${task.state}` }, { status: 409 });
    }
    this.transition("HUMAN_ACTIVE");
    this.log("info", "Human took control of the live browser session");
    this.broadcast({ type: "state", task: this.getTaskSafe() });
    return Response.json({ ok: true, task: this.getTaskSafe() });
  }

  private async handleHandBack(): Promise<Response> {
    const task = this.getTaskOrThrow();
    if (task.state !== "HUMAN_ACTIVE") {
      return Response.json({ ok: false, error: `Cannot hand back while task is ${task.state}` }, { status: 409 });
    }
    if (!task.session_id) {
      return Response.json({ ok: false, error: "No active browser session to resume" }, { status: 500 });
    }

    let browser: Browser;
    try {
      browser = await puppeteer.connect(this.env.BROWSER, task.session_id);
    } catch (err) {
      await this.fail(`Could not reconnect to the browser session - it may have expired: ${describeError(err)}`);
      return Response.json({ ok: false, error: this.getTaskOrThrow().error }, { status: 502 });
    }

    const pages = await browser.pages();
    const page = pages.find((p) => p.url().includes("/portal/verify")) ?? pages[0];
    const verified = page ? await this.isCheckpointVerified(page) : false;

    if (!verified || !page) {
      await browser.disconnect();
      this.log("warn", "Hand back requested before the checkpoint was completed");
      return Response.json(
        { ok: false, error: "The verification checkpoint isn't complete yet. Finish it in the live view, then hand back." },
        { status: 409 },
      );
    }

    this.transition("RESUMED");
    this.log("info", "Resumed the same browser session - checkpoint verified");
    this.broadcast({ type: "state", task: this.getTaskSafe() });

    this.ctx.waitUntil(this.finishAfterResume(browser, page).catch((err) => this.fail(describeError(err))));
    return Response.json({ ok: true });
  }

  private handleWebSocketUpgrade(): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const task = this.getTaskSafe();
    server.send(JSON.stringify({ type: "snapshot", task, events: this.getEvents() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // already closed
    }
  }

  async webSocketError(): Promise<void> {
    // Hibernatable sockets are cleaned up by the runtime; nothing to do.
  }

  // ---------- Automation ----------

  private async runAutomation(): Promise<void> {
    const task = this.getTaskOrThrow();
    let browser: Browser;
    try {
      browser = await puppeteer.launch(this.env.BROWSER, { keep_alive: BROWSER_KEEP_ALIVE_MS });
    } catch (err) {
      await this.fail(`Could not create a browser session: ${describeError(err)}`);
      return;
    }

    const sessionId = browser.sessionId();
    this.setSessionId(sessionId);
    this.log("info", `Browser session acquired (${sessionId})`);

    try {
      const page = await browser.newPage();
      await page.goto(task.url, { waitUntil: "domcontentloaded", timeout: 30000 });
      this.log("info", `Navigated to ${task.url}`);

      const fields = await this.interpretGoal(task.goal);
      this.log(
        "info",
        `Interpreted goal -> payee="${fields.payee}", amount=$${fields.amount}, category=${fields.category}`,
      );

      await this.fillExpenseForm(page, fields);

      if (!page.url().includes("/portal/verify")) {
        throw new Error(`Expected to reach the verification checkpoint, landed on ${page.url()} instead`);
      }
      this.log("info", "Reached the verification checkpoint");

      await this.requestHumanHandoff(browser, page);
    } catch (err) {
      await this.fail(describeError(err));
      try {
        await browser.disconnect();
      } catch {
        // best effort
      }
    }
  }

  private async requestHumanHandoff(browser: Browser, page: Page): Promise<void> {
    const client = await page.createCDPSession();
    let liveViewUrl: string;
    try {
      const result = (await client.send("Cloudflare.getLiveView" as never, {
        mode: "tab",
        expiresInMs: 300000,
      } as never)) as unknown as { devtoolsFrontendUrl: string };
      liveViewUrl = result.devtoolsFrontendUrl;
    } catch (err) {
      await browser.disconnect();
      await this.fail(`Could not open Live View for human handoff: ${describeError(err)}`);
      return;
    }

    this.transition("NEEDS_HUMAN");
    this.setLiveViewUrl(liveViewUrl);
    this.log("info", "Verification checkpoint detected - requesting human handoff");
    this.broadcast({ type: "state", task: this.getTaskSafe() });

    await browser.disconnect(); // release our client only; the session (and Live View) stay alive
    await this.ctx.storage.setAlarm(Date.now() + HANDOFF_TIMEOUT_MS);
  }

  private async finishAfterResume(browser: Browser, page: Page): Promise<void> {
    try {
      this.transition("RUNNING");
      this.broadcast({ type: "state", task: this.getTaskSafe() });

      await Promise.all([
        page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15000 }),
        page.click("#continueBtn"),
      ]);

      const onCompletePage = await page
        .$eval("[data-tapin-page='complete']", (el) => el.getAttribute("data-ref"))
        .catch(() => null);

      if (!onCompletePage) {
        throw new Error("Did not land on the completion page after the checkpoint");
      }

      this.log("info", `Expense submission completed (reference ${onCompletePage})`);
      this.transition("DONE");
      this.broadcast({ type: "state", task: this.getTaskSafe() });
      await this.ctx.storage.deleteAlarm();
    } finally {
      try {
        await browser.close();
      } catch {
        // best effort cleanup
      }
    }
  }

  async alarm(): Promise<void> {
    const task = this.getTaskSafe();
    if (!task) return;
    if (task.state === "NEEDS_HUMAN" || task.state === "HUMAN_ACTIVE") {
      await this.fail("Human checkpoint timed out - no response within the time limit");
      if (task.session_id) {
        try {
          const browser = await puppeteer.connect(this.env.BROWSER, task.session_id);
          await browser.close();
        } catch {
          // session likely already expired on its own
        }
      }
    }
  }

  private async isCheckpointVerified(page: Page): Promise<boolean> {
    const status = await page
      .$eval("body", (el) => el.getAttribute("data-tapin-status"))
      .catch(() => null);
    return status === "verified";
  }

  private async fillExpenseForm(page: Page, fields: ExpenseFields): Promise<void> {
    await page.waitForSelector("#expense-form", { timeout: 15000 });
    await page.type("#payee", fields.payee);
    await page.type("#description", fields.description);
    await page.evaluate((amount: number) => {
      const input = document.querySelector<HTMLInputElement>("#amount");
      if (input) input.value = String(amount);
    }, fields.amount);
    await page.select("#category", fields.category);

    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15000 }),
      page.click("#submitBtn"),
    ]);
  }

  private async interpretGoal(goal: string): Promise<ExpenseFields> {
    const fallback = this.fallbackExpenseFields(goal);
    try {
      const response = (await this.env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
        messages: [
          {
            role: "system",
            content:
              'Extract expense report fields from the user\'s goal. Reply with ONLY compact JSON, no prose: {"payee":string,"description":string,"amount":number,"category":"Travel"|"Meals"|"Office"|"Other"}',
          },
          { role: "user", content: goal },
        ],
      })) as { response?: string };

      const text = response.response ?? "";
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) return fallback;
      const parsed = JSON.parse(match[0]) as Partial<ExpenseFields>;

      return {
        payee: typeof parsed.payee === "string" && parsed.payee.trim() ? parsed.payee.trim() : fallback.payee,
        description:
          typeof parsed.description === "string" && parsed.description.trim()
            ? parsed.description.trim()
            : fallback.description,
        amount: typeof parsed.amount === "number" && parsed.amount > 0 ? parsed.amount : fallback.amount,
        category: CATEGORIES.includes(parsed.category as (typeof CATEGORIES)[number])
          ? (parsed.category as (typeof CATEGORIES)[number])
          : fallback.category,
      };
    } catch {
      return fallback;
    }
  }

  private fallbackExpenseFields(goal: string): ExpenseFields {
    const amountMatch = goal.match(/\$?(\d+(?:\.\d{1,2})?)/);
    const lower = goal.toLowerCase();
    const category: ExpenseFields["category"] =
      lower.includes("travel") || lower.includes("flight") || lower.includes("hotel")
        ? "Travel"
        : lower.includes("meal") || lower.includes("lunch") || lower.includes("dinner")
          ? "Meals"
          : lower.includes("office") || lower.includes("supplies")
            ? "Office"
            : "Other";
    return {
      payee: "TapIn Agent",
      description: goal.slice(0, 120),
      amount: amountMatch ? parseFloat(amountMatch[1]) : 100,
      category,
    };
  }

  // ---------- State + persistence helpers ----------

  private transition(to: TaskState): void {
    const task = this.getTaskOrThrow();
    if (!canTransition(task.state, to)) {
      throw new InvalidTransitionError(task.state, to);
    }
    this.ctx.storage.sql.exec(`UPDATE task SET state = ?, updated_at = ? WHERE id = 'task'`, to, Date.now());
  }

  private async fail(message: string): Promise<void> {
    const task = this.getTaskSafe();
    if (!task || task.state === "FAILED" || task.state === "DONE") return;
    this.ctx.storage.sql.exec(
      `UPDATE task SET state = 'FAILED', error = ?, updated_at = ? WHERE id = 'task'`,
      message,
      Date.now(),
    );
    this.log("error", message);
    this.broadcast({ type: "state", task: this.getTaskSafe() });
    try {
      await this.ctx.storage.deleteAlarm();
    } catch {
      // best effort
    }
  }

  private setSessionId(sessionId: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE task SET session_id = ?, updated_at = ? WHERE id = 'task'`,
      sessionId,
      Date.now(),
    );
  }

  private setLiveViewUrl(liveViewUrl: string): void {
    this.ctx.storage.sql.exec(
      `UPDATE task SET live_view_url = ?, updated_at = ? WHERE id = 'task'`,
      liveViewUrl,
      Date.now(),
    );
  }

  private getTaskSafe(): TaskRow | null {
    const rows = [...this.ctx.storage.sql.exec(`SELECT * FROM task WHERE id = 'task'`)] as unknown as TaskRow[];
    return rows[0] ?? null;
  }

  private getTaskOrThrow(): TaskRow {
    const task = this.getTaskSafe();
    if (!task) throw new Error("Task not found - call /init first");
    return task;
  }

  private getEvents(): { ts: number; type: string; message: string }[] {
    return [
      ...this.ctx.storage.sql.exec(`SELECT ts, type, message FROM event ORDER BY seq ASC LIMIT 200`),
    ] as unknown as { ts: number; type: string; message: string }[];
  }

  private log(level: "info" | "warn" | "error", message: string): void {
    const ts = Date.now();
    this.ctx.storage.sql.exec(`INSERT INTO event (ts, type, message) VALUES (?, ?, ?)`, ts, level, message);
    this.broadcast({ type: "log", ts, level, message });
  }

  private broadcast(event: object): void {
    const payload = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        // socket likely closed; ignore
      }
    }
  }

  private errorResponse(err: unknown): Response {
    const status = err instanceof InvalidTransitionError ? 409 : 400;
    return Response.json({ ok: false, error: describeError(err) }, { status });
  }
}
