type TaskState = "CREATED" | "RUNNING" | "NEEDS_HUMAN" | "HUMAN_ACTIVE" | "RESUMED" | "DONE" | "FAILED";

interface TaskRow {
  id: string;
  goal: string;
  url: string;
  state: TaskState;
  session_id: string | null;
  live_view_url: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

interface EventRow {
  ts: number;
  type: "info" | "warn" | "error";
  message: string;
}

type ServerMessage =
  | { type: "snapshot"; task: TaskRow | null; events: EventRow[] }
  | { type: "state"; task: TaskRow }
  | { type: "log"; ts: number; level: EventRow["type"]; message: string };

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
};

const goalInput = $<HTMLTextAreaElement>("goalInput");
const urlInput = $<HTMLInputElement>("urlInput");
const runBtn = $<HTMLButtonElement>("runBtn");
const statusPill = $<HTMLDivElement>("statusPill");
const errorBanner = $<HTMLDivElement>("errorBanner");
const timeline = $<HTMLOListElement>("timeline");
const humanBanner = $<HTMLDivElement>("humanBanner");
const takeControlBtn = $<HTMLButtonElement>("takeControlBtn");
const handBackBtn = $<HTMLButtonElement>("handBackBtn");
const liveViewFrame = $<HTMLIFrameElement>("liveViewFrame");
const liveViewPlaceholder = $<HTMLDivElement>("liveViewPlaceholder");
const liveViewExternalLink = $<HTMLAnchorElement>("liveViewExternalLink");
const liveViewFallbackHint = $<HTMLParagraphElement>("liveViewFallbackHint");
const completionCard = $<HTMLDivElement>("completionCard");

// Single source of truth for where the Cloudflare Worker backend lives.
// Empty meta content (the default, same-origin deployment) falls back to
// this page's own origin - identical to the previous hardcoded behavior.
const BACKEND_ORIGIN = (() => {
  const configured = document
    .querySelector<HTMLMetaElement>('meta[name="tapin-backend-origin"]')
    ?.content?.trim();
  return configured && !configured.startsWith("%") ? configured.replace(/\/$/, "") : location.origin;
})();

urlInput.value = `${BACKEND_ORIGIN}/portal/expense`;

let taskId: string | null = null;
let socket: WebSocket | null = null;
let reconnectAttempts = 0;
let reconnectTimer: number | null = null;

// Matches the Browser Rendering error text this app actually produces
// ("Could not create a browser session: Unable to create new browser:
// code: 429: message: Rate limit exceeded") as well as its other phrasings,
// so a Cloudflare capacity limit reads as exactly that - not an app bug.
const QUOTA_ERROR_PATTERN = /\b429\b|rate limit|too many requests|capacity/i;
const QUOTA_COOLDOWN_SECONDS = 60;
let quotaCooldownUntil: number | null = null;
let quotaCooldownTimer: number | null = null;

function setStatus(state: TaskState | "IDLE"): void {
  statusPill.dataset.state = state;
  statusPill.textContent = state.replace("_", " ").toLowerCase();
}

function updateQuotaCooldownLabel(): void {
  if (!quotaCooldownUntil) return;
  const remaining = Math.max(0, Math.ceil((quotaCooldownUntil - Date.now()) / 1000));
  runBtn.textContent = `Cloudflare capacity limited (${remaining}s)`;
}

// Once we know a run just failed on Cloudflare's own capacity limit,
// don't let "Run demo" be clicked again immediately - that would only
// produce the same 429 and, per Cloudflare's own guidance, risks counting
// against the limit further. This is a short, visible cooldown, not a
// claim about exactly when the real quota resets (that can be minutes to
// a full day, and this app has no way to know which from the client).
function applyQuotaCooldown(): void {
  quotaCooldownUntil = Date.now() + QUOTA_COOLDOWN_SECONDS * 1000;
  runBtn.disabled = true;
  updateQuotaCooldownLabel();
  if (quotaCooldownTimer) window.clearInterval(quotaCooldownTimer);
  quotaCooldownTimer = window.setInterval(() => {
    if (!quotaCooldownUntil || Date.now() >= quotaCooldownUntil) {
      if (quotaCooldownTimer) window.clearInterval(quotaCooldownTimer);
      quotaCooldownTimer = null;
      quotaCooldownUntil = null;
      runBtn.disabled = false;
      runBtn.textContent = "Run demo";
      return;
    }
    updateQuotaCooldownLabel();
  }, 1000);
}

function showError(message: string | null): void {
  if (!message) {
    errorBanner.hidden = true;
    errorBanner.textContent = "";
    errorBanner.classList.remove("banner-quota");
    return;
  }
  const isQuotaError = QUOTA_ERROR_PATTERN.test(message);
  errorBanner.classList.toggle("banner-quota", isQuotaError);
  errorBanner.hidden = false;
  errorBanner.textContent = isQuotaError
    ? `Cloudflare capacity limit reached - this is not a TapIn bug. ${message}`
    : message;
  if (isQuotaError) applyQuotaCooldown();
}

function addTimelineEntry(ts: number, level: EventRow["type"], message: string): void {
  const li = document.createElement("li");
  li.className = `log-${level}`;
  const time = document.createElement("time");
  time.textContent = new Date(ts).toLocaleTimeString();
  li.appendChild(time);
  li.appendChild(document.createTextNode(message));
  timeline.appendChild(li);
  timeline.scrollTop = timeline.scrollHeight;
}

function resetUiForNewRun(): void {
  timeline.innerHTML = "";
  showError(null);
  completionCard.hidden = true;
  humanBanner.hidden = true;
  takeControlBtn.hidden = false;
  takeControlBtn.disabled = false;
  handBackBtn.hidden = true;
  handBackBtn.disabled = false;
  liveViewFrame.hidden = true;
  liveViewFrame.removeAttribute("src");
  liveViewExternalLink.hidden = true;
  liveViewFallbackHint.hidden = true;
  liveViewPlaceholder.hidden = false;
  liveViewPlaceholder.textContent = "Browser live view will appear here once a run starts.";
}

function renderTask(task: TaskRow): void {
  setStatus(task.state);

  if (task.state === "FAILED") {
    showError(task.error ?? "The run failed.");
    // showError() itself applies a cooldown when the message looks like a
    // Cloudflare capacity limit - don't immediately re-enable over that.
    if (!quotaCooldownUntil) {
      runBtn.disabled = false;
      runBtn.textContent = "Run demo";
    }
  } else if (task.state !== "DONE") {
    showError(null);
  }

  if (task.state === "NEEDS_HUMAN" || task.state === "HUMAN_ACTIVE") {
    if (task.live_view_url) {
      liveViewExternalLink.href = task.live_view_url;
      liveViewExternalLink.hidden = false;
      liveViewFallbackHint.hidden = false;
    }
  } else {
    liveViewExternalLink.hidden = true;
    liveViewFallbackHint.hidden = true;
  }

  if (task.state === "NEEDS_HUMAN") {
    humanBanner.hidden = false;
    takeControlBtn.hidden = false;
    takeControlBtn.disabled = false;
    handBackBtn.hidden = true;
    liveViewPlaceholder.hidden = !task.live_view_url;
    if (task.live_view_url) {
      liveViewPlaceholder.textContent = 'Click "Take control" to open the live browser session.';
    }
  } else if (task.state === "HUMAN_ACTIVE") {
    humanBanner.hidden = false;
    takeControlBtn.hidden = true;
    handBackBtn.hidden = false;
    handBackBtn.disabled = false;
    if (task.live_view_url && liveViewFrame.getAttribute("src") !== task.live_view_url) {
      liveViewFrame.src = task.live_view_url;
      liveViewFrame.hidden = false;
      liveViewPlaceholder.hidden = true;
    }
  } else if (task.state === "RESUMED" || task.state === "RUNNING") {
    humanBanner.hidden = true;
  }

  if (task.state === "DONE") {
    humanBanner.hidden = true;
    liveViewFrame.hidden = true;
    liveViewPlaceholder.hidden = false;
    liveViewPlaceholder.textContent = "Run complete. Start another run to watch it again.";
    completionCard.hidden = false;
    const receiptLine = Array.from(timeline.querySelectorAll("li"))
      .map((li) => li.textContent ?? "")
      .find((text) => text.includes("Expense submission completed"));
    const reference = receiptLine?.match(/\(reference ([^)]+)\)/)?.[1];
    completionCard.textContent =
      `Done.\nGoal: ${task.goal}\n` +
      (reference ? `Reference: ${reference}\n` : "") +
      `Started: ${new Date(task.created_at).toLocaleTimeString()}\n` +
      `Finished: ${new Date(task.updated_at).toLocaleTimeString()}`;
    runBtn.disabled = false;
    runBtn.textContent = "Run demo";
  }

  if (task.state === "FAILED") {
    humanBanner.hidden = true;
  }
}

function connectSocket(id: string): void {
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
  const backendUrl = new URL(BACKEND_ORIGIN);
  const protocol = backendUrl.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${protocol}//${backendUrl.host}/api/tasks/${id}/ws`);

  socket.onopen = () => {
    reconnectAttempts = 0;
  };

  socket.onmessage = (event) => {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === "snapshot") {
      timeline.innerHTML = "";
      for (const e of msg.events) addTimelineEntry(e.ts, e.type, e.message);
      if (msg.task) renderTask(msg.task);
    } else if (msg.type === "state") {
      renderTask(msg.task);
    } else if (msg.type === "log") {
      addTimelineEntry(msg.ts, msg.level, msg.message);
    }
  };

  socket.onclose = () => {
    if (taskId !== id) return; // superseded by a newer run
    reconnectAttempts += 1;
    if (reconnectAttempts > 8) {
      showError("Lost connection to the agent and could not reconnect. Start a new run.");
      return;
    }
    const delay = Math.min(1000 * reconnectAttempts, 5000);
    reconnectTimer = window.setTimeout(() => connectSocket(id), delay);
  };
}

async function postJson<T>(path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(`${BACKEND_ORIGIN}${path}`, {
    method: "POST",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({ ok: false, error: "Invalid server response" }))) as T;
  return { ok: res.ok, status: res.status, data };
}

runBtn.addEventListener("click", async () => {
  const goal = goalInput.value.trim();
  const url = urlInput.value.trim();

  if (!goal) {
    showError("Enter a goal before running the demo.");
    return;
  }
  if (!url) {
    showError("Enter a starting URL before running the demo.");
    return;
  }

  runBtn.disabled = true;
  runBtn.textContent = "Starting...";
  resetUiForNewRun();

  if (reconnectTimer) window.clearTimeout(reconnectTimer);

  const created = await postJson<{ ok: boolean; error?: string; taskId?: string; task?: TaskRow }>("/api/tasks", {
    goal,
    url,
  });

  if (!created.ok || !created.data.taskId) {
    showError(created.data.error ?? "Could not create the task.");
    runBtn.disabled = false;
    runBtn.textContent = "Run demo";
    return;
  }

  taskId = created.data.taskId;
  reconnectAttempts = 0;
  connectSocket(taskId);
  setStatus("CREATED");

  const started = await postJson<{ ok: boolean; error?: string }>(`/api/tasks/${taskId}/start`);
  if (!started.ok) {
    showError(started.data.error ?? "Could not start the agent.");
    runBtn.disabled = false;
    runBtn.textContent = "Run demo";
    return;
  }

  runBtn.textContent = "Running...";
});

takeControlBtn.addEventListener("click", async () => {
  if (!taskId) return;
  takeControlBtn.disabled = true;
  const res = await postJson<{ ok: boolean; error?: string; task?: TaskRow }>(`/api/tasks/${taskId}/take-control`);
  if (!res.ok) {
    showError(res.data.error ?? "Could not take control.");
    takeControlBtn.disabled = false;
    return;
  }
  if (res.data.task) renderTask(res.data.task);
});

handBackBtn.addEventListener("click", async () => {
  if (!taskId) return;
  handBackBtn.disabled = true;
  const res = await postJson<{ ok: boolean; error?: string }>(`/api/tasks/${taskId}/hand-back`);
  if (!res.ok) {
    showError(res.data.error ?? "Could not hand back control yet.");
    handBackBtn.disabled = false;
    return;
  }
  showError(null);
});
