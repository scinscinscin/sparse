import { describe, expect, it } from "vitest";
import { generateStates, tryBuildProductions, tryBuildStates, validateTableStates, TableState } from "../src/index";

const SIMPLE = `<S>: [A] [B];
`;

// Generates the table for SIMPLE and returns both the productions and the table text.
function generateSimple() {
  const productionsResult = tryBuildProductions(SIMPLE);
  expect(productionsResult.success).toBe(true);
  if (productionsResult.success === false) throw new Error(productionsResult.reason);
  const productions = productionsResult.value;

  const statesResult = generateStates(productions, { mode: "lr1" });
  expect(statesResult.success).toBe(true);
  if (statesResult.success === false) throw new Error(statesResult.reason);

  return { productions, table: statesResult.value.toTable() };
}

describe("tryBuildStates", () => {
  it("round-trips a freshly generated table", () => {
    const { productions, table } = generateSimple();
    const result = tryBuildStates(table, { productions });
    expect(result.success).toBe(true);
    if (result.success === false) return;
    expect(result.value.length).toBeGreaterThan(0);
  });

  it("rejects a table with no states", () => {
    const result = tryBuildStates(``);
    expect(result.success).toBe(false);
  });

  it("rejects an action that is not a shift or reduce", () => {
    // "q3" parses as an identifier but is not a valid "sN"/"rN" action.
    const result = tryBuildStates(`[A]=q3`);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.reason).toContain("q3");
  });

  it("rejects a shift to a state that does not exist", () => {
    // A one-state table cannot shift to state 5.
    const result = tryBuildStates(`[A]=s5`);
    expect(result.success).toBe(false);
  });

  it("rejects a reduce by a production index past the end of the grammar", () => {
    const { productions } = generateSimple();
    const maxProduction = productions.length - 1;
    const result = tryBuildStates(`[A]=r9999`, { productions });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.reason).toContain(`${maxProduction}`);
  });

  it("rejects a terminal mapped to a goto action", () => {
    // A terminal entry can only be a shift or reduce, never a goto.
    const state = new TableState();
    state.actions.set("[A]", { type: "goto", value: 1 });
    state.rawActions.set("[A]", "1");
    const result = validateTableStates([state, new TableState()]);
    expect(result.success).toBe(false);
  });

  it("rejects a variable mapped to a shift action", () => {
    // A variable entry can only be a goto, never a shift.
    const state = new TableState();
    state.actions.set("<B>", { type: "shift", value: 1 });
    state.rawActions.set("<B>", "s1");
    const result = validateTableStates([state, new TableState()]);
    expect(result.success).toBe(false);
  });
});
