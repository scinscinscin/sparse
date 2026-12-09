import { describe, expect, it } from "vitest";
import { checkGrammar, tryBuildProductions } from "../src/index";

const build = (grammar: string) => {
  const result = tryBuildProductions(grammar);
  expect(result.success).toBe(true);
  if (result.success === false) throw new Error(result.reason);
  return checkGrammar(result.value);
};

const reasons = (diagnostics: { reason: string }[]) => diagnostics.map((d) => d.reason);

describe("checkGrammar", () => {
  it("returns no errors or warnings for a clean grammar", () => {
    const { errors, warnings } = build(`<S>: [A] [B];
`);
    expect(errors).toHaveLength(0);
    expect(warnings).toHaveLength(0);
  });

  it("reports a variable without a left-hand side as an error", () => {
    const { errors } = build(`<S>: <MISSING>;
`);
    expect(errors.some((e) => e.reason.includes('Variable "<MISSING>"'))).toBe(true);
  });

  it("reports an empty right-hand side as an error", () => {
    const { errors } = build(`<S>: <A>;
<A>: (<B>)?;
<B>: [X];
`);
    expect(errors.some((e) => e.reason.includes("empty right-hand side"))).toBe(true);
  });

  it("reports a cycle of single-variable productions as an error", () => {
    const { errors } = build(`<S>: <A>;
<A>: <B>;
<B>: <A>;
`);
    expect(errors.some((e) => e.reason.includes("cycle"))).toBe(true);
  });

  it("warns about a variable unreachable from the start symbol", () => {
    const { warnings } = build(`<S>: [A];
<DEAD>: [B];
`);
    expect(warnings.some((w) => w.reason.includes('Variable "<DEAD>" is unreachable'))).toBe(true);
  });

  it("warns about a variable that cannot derive a terminal", () => {
    // <S> derives a terminal ([X]), but <A> and <B> only reference each other, so neither
    // of them can ever derive a terminal string.
    const { warnings } = build(`<S>: [X] <A>;
<A>: <B>;
<B>: <A>;
`);
    expect(warnings.filter((w) => w.reason.includes("cannot derive a terminal")).length).toBe(2);
  });

  it("warns about duplicate productions", () => {
    const { warnings } = build(`<S>: [A];
<S>: [A];
`);
    expect(warnings.some((w) => w.reason.includes("defined 2 times"))).toBe(true);
  });

  it("warns about left recursion but does not treat it as an error", () => {
    // A left-recursive list is legal and can be conflict-free; it must be a warning.
    const { errors, warnings } = build(`<S>: <L>;
<L>: <L> [A];
<L>: [A];
`);
    expect(errors).toHaveLength(0);
    expect(warnings.some((w) => w.reason.includes('Variable "<L>" is left-recursive'))).toBe(true);
  });
});

describe("checkGrammar message positions", () => {
  it("points at the offending token's line", () => {
    const { errors } = build(`<S>: <MISSING>;
<S>: [A];
`);
    const error = errors.find((e) => e.reason.includes("<MISSING>"));
    expect(error).toBeDefined();
    // <MISSING> is on line 1
    expect(error!.token.line).toBe(1);
  });
});
