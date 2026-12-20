// REAL, unmocked tests - this exercises the actual state.ts transition
// table directly with no fakes of any kind.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canTransition, InvalidTransitionError, type TaskState } from "../src/state.ts";

const ALL_STATES: TaskState[] = ["CREATED", "RUNNING", "NEEDS_HUMAN", "HUMAN_ACTIVE", "RESUMED", "DONE", "FAILED"];

const VALID_TRANSITIONS: Array<[TaskState, TaskState]> = [
  ["CREATED", "RUNNING"],
  ["CREATED", "FAILED"],
  ["RUNNING", "NEEDS_HUMAN"],
  ["RUNNING", "DONE"],
  ["RUNNING", "FAILED"],
  ["NEEDS_HUMAN", "HUMAN_ACTIVE"],
  ["NEEDS_HUMAN", "FAILED"],
  ["HUMAN_ACTIVE", "RESUMED"],
  ["HUMAN_ACTIVE", "FAILED"],
  ["RESUMED", "RUNNING"],
  ["RESUMED", "DONE"],
  ["RESUMED", "FAILED"],
];

test("1. every valid state transition is allowed", () => {
  for (const [from, to] of VALID_TRANSITIONS) {
    assert.equal(canTransition(from, to), true, `${from} -> ${to} should be valid`);
  }
});

test("2. every other transition is rejected (invalid state transitions)", () => {
  const validSet = new Set(VALID_TRANSITIONS.map(([f, t]) => `${f}->${t}`));
  let checked = 0;
  for (const from of ALL_STATES) {
    for (const to of ALL_STATES) {
      const key = `${from}->${to}`;
      if (validSet.has(key)) continue;
      checked += 1;
      assert.equal(canTransition(from, to), false, `${from} -> ${to} should be invalid`);
    }
  }
  // Sanity check the test itself isn't vacuously trivial.
  assert.ok(checked > 30, "expected to have checked a meaningful number of invalid pairs");
});

test("2b. DONE and FAILED are terminal - nothing transitions out of them", () => {
  for (const to of ALL_STATES) {
    assert.equal(canTransition("DONE", to), false);
    assert.equal(canTransition("FAILED", to), false);
  }
});

test("2c. InvalidTransitionError carries the exact from/to and a readable message", () => {
  const err = new InvalidTransitionError("DONE", "RUNNING");
  assert.equal(err.from, "DONE");
  assert.equal(err.to, "RUNNING");
  assert.equal(err.name, "InvalidTransitionError");
  assert.match(err.message, /DONE -> RUNNING/);
});
