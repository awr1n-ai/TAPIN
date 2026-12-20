// MOCKED: stands in for env.AI.run() / the real Workers AI model. This
// scripts deterministic responses so the real parsing/validation/fallback
// code in agent.ts (interpretGoal, chooseNextFormAction) can be exercised
// repeatably. It tests OUR handling of a model's response, not whether the
// real model's judgment is good - that was observed live in Task 2/3.
export function makeScriptedAi({ fields, actionScript = [], throwsOnGoal = false, throwsOnAction = false } = {}) {
  let actionIndex = 0;
  return {
    actionCallCount: () => actionIndex,
    async run(_model, input) {
      const systemContent = input.messages?.[0]?.content ?? "";
      const isGoalInterpretation = systemContent.includes("Extract expense report fields");

      if (isGoalInterpretation) {
        if (throwsOnGoal) throw new Error("fake AI: simulated failure interpreting goal");
        return { response: JSON.stringify(fields ?? {}) };
      }

      if (throwsOnAction) throw new Error("fake AI: simulated failure selecting action");
      const action = actionScript[actionIndex] ?? "submit";
      actionIndex += 1;
      return { response: action };
    },
  };
}
