import { describe, expect, it } from "vitest";
import { dehydateProduction, hydrateProduction } from "../src/meta/common";
import { tryBuildProductions, generateStates } from "../src/index";

describe("dehydateProduction / hydrateProduction round-trip", () => {
  it("preserves the bracketed/angled rhs identifiers", () => {
    const result = tryBuildProductions(`<S>: <A> [B];
<A>: [X];
`);
    expect(result.success).toBe(true);
    if (result.success === false) return;

    const start = result.value.find((p) => p.identifier === "<S>")!;
    expect(start.rhs.map((r) => r.identifier)).toEqual(["<A>", "[B]"]);

    const hydrated = hydrateProduction(dehydateProduction(start));

    // Before the fix, hydrate rebuilt the identifier from token.lexeme, dropping the
    // brackets/angles (yielding "A" and "B" instead of "<A>" and "[B]").
    expect(hydrated.rhs.map((r) => r.identifier)).toEqual(["<A>", "[B]"]);
    expect(hydrated.rhs.map((r) => r.type)).toEqual(["variable", "terminal"]);
  });

  it("produces a hydrated grammar that still generates a table", () => {
    const result = tryBuildProductions(`<S>: <A> [B];
<A>: [X];
`);
    expect(result.success).toBe(true);
    if (result.success === false) return;

    const roundTripped = result.value.map((p) => hydrateProduction(dehydateProduction(p)));
    const states = generateStates(roundTripped, { mode: "lr1" });
    expect(states.success).toBe(true);
  });
});
