export type TaskState =
  | "CREATED"
  | "RUNNING"
  | "NEEDS_HUMAN"
  | "HUMAN_ACTIVE"
  | "RESUMED"
  | "DONE"
  | "FAILED";

const TRANSITIONS: Record<TaskState, TaskState[]> = {
  CREATED: ["RUNNING", "FAILED"],
  RUNNING: ["NEEDS_HUMAN", "DONE", "FAILED"],
  NEEDS_HUMAN: ["HUMAN_ACTIVE", "FAILED"],
  HUMAN_ACTIVE: ["RESUMED", "FAILED"],
  RESUMED: ["RUNNING", "DONE", "FAILED"],
  DONE: [],
  FAILED: [],
};

export function canTransition(from: TaskState, to: TaskState): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export class InvalidTransitionError extends Error {
  constructor(
    public from: TaskState,
    public to: TaskState,
  ) {
    super(`Invalid state transition: ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export interface TaskRow {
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

export interface EventRow {
  seq: number;
  ts: number;
  type: "info" | "warn" | "error";
  message: string;
}
