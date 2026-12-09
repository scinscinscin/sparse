import { describe, expect, it } from "vitest";
import { generateStates, tryBuildProductions } from "../src/index";

// A classic dangling-else grammar: after "if <S>", the parser must decide on [ELSE]
// whether to reduce (<S> -> [IF] <S>) or shift (the [ELSE] of the outer if).
const DANGLING_ELSE = `<S>: [IF] <S> [ELSE] <S>;
<S>: [IF] <S>;
<S>: [X];
`;

// <C> can be either <A> or <B>, and both <A> and <B> derive [X]. So the state after
// [X] holds both [A -> [X] .] and [B -> [X] .], which both reduce on the same lookahead.
// This is a reduce/reduce conflict, a genuine ambiguity that cannot be resolved by a
// preference. (The start symbol <S> must have a single production, hence the indirection
// through <C>.)
const REDUCE_REDUCE = `<S>: <C>;
<C>: <A>;
<C>: <B>;
<A>: [X];
<B>: [X];
`;

// A production whose entire right-hand side is a single optional group unrolls to an
// empty right-hand side, which the generator rejects up front.
const EMPTY_RHS = `<S>: <A>;
<A>: (<B>)?;
<B>: [X];
`;

describe("conflict detection in generateStates", () => {
  it("reports a shift/reduce conflict on a dangling-else grammar (strict mode)", () => {
    const productions = tryBuildProductions(DANGLING_ELSE);
    expect(productions.success).toBe(true);
    if (productions.success === false) return;

    const result = generateStates(productions.value, { mode: "lr1" });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.reason).toContain("Shift/reduce conflict");
  });

  it("resolves a shift/reduce conflict when conflicts is set to shift", () => {
    const productions = tryBuildProductions(DANGLING_ELSE);
    expect(productions.success).toBe(true);
    if (productions.success === false) return;

    const result = generateStates(productions.value, { mode: "lr1", conflicts: "shift" });
    expect(result.success).toBe(true);
  });

  it("also detects the dangling-else conflict in LALR(1) mode", () => {
    const productions = tryBuildProductions(DANGLING_ELSE);
    expect(productions.success).toBe(true);
    if (productions.success === false) return;

    const result = generateStates(productions.value, { mode: "lalr1" });
    expect(result.success).toBe(false);
  });

  it("always rejects a reduce/reduce conflict, even with a preference", () => {
    const productions = tryBuildProductions(REDUCE_REDUCE);
    expect(productions.success).toBe(true);
    if (productions.success === false) return;

    for (const conflicts of ["error", "shift", "reduce"] as const) {
      const result = generateStates(productions.value, { mode: "lr1", conflicts });
      expect(result.success, `conflicts=${conflicts}`).toBe(false);
      if (result.success) continue;
      expect(result.reason).toContain("Reduce/reduce conflict");
    }
  });

  it("rejects a production with an empty right-hand side instead of crashing", () => {
    const productions = tryBuildProductions(EMPTY_RHS);
    expect(productions.success).toBe(true);
    if (productions.success === false) return;

    const result = generateStates(productions.value, { mode: "lr1" });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.reason).toContain("empty right-hand side");
  });

  it("still generates a conflict-free grammar", () => {
    // The math example's expression grammar is conflict-free LR(1).
    const clean = `<S>: <E>;
<E>: <T> [PLUS] <E>;
<E>: <T>;
<T>: [NUM];
`;
    const productions = tryBuildProductions(clean);
    expect(productions.success).toBe(true);
    if (productions.success === false) return;

    const result = generateStates(productions.value, { mode: "lr1" });
    expect(result.success).toBe(true);
  });
});
