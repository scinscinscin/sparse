import { GrammarToken, Production } from "./meta/common";

export type GrammarDiagnostic = { reason: string; token: GrammarToken };
export type GrammarError = GrammarDiagnostic;
export type GrammarWarning = GrammarDiagnostic;

// Errors make the table unusable (or the generation crash) and abort the build.
// Warnings are suspicious constructs that may or may not matter; the build continues.
export type GrammarCheckResult = { errors: GrammarError[]; warnings: GrammarWarning[] };

export const checkGrammar = (productions: Production[]): GrammarCheckResult => {
  const errors: GrammarError[] = [];
  const warnings: GrammarWarning[] = [];
  const emit = (kind: "error" | "warning", diagnostic: GrammarDiagnostic) => {
    const list = kind === "error" ? errors : warnings;
    const has = list.some((x) => JSON.stringify(x) === JSON.stringify(diagnostic));
    if (!has) list.push(diagnostic);
  };

  const validProductionNames = new Set<string>();
  for (const p of productions) validProductionNames.add(p.identifier);

  // Check 1: references to non-existent productions
  for (const p of productions)
    for (const rhs of p.rhs)
      if (rhs.type === "variable" && !validProductionNames.has(rhs.identifier))
        emit("error", {
          reason: `Variable "${rhs.identifier}" doesn't have a corresponding left hand side`,
          token: rhs.token,
        });

  // Check 2: cycles of single-variable productions (e.g. A -> B, B -> A) that can loop without consuming input
  const singleVariable = new Map<string, { target: string; production: Production }[]>();
  for (const p of productions)
    if (p.rhs.length === 1 && p.rhs[0].type === "variable") {
      const list = singleVariable.get(p.identifier) ?? [];
      list.push({ target: p.rhs[0].identifier, production: p });
      singleVariable.set(p.identifier, list);
    }

  const findPath = (from: string, to: string): string[] | null => {
    const visited = new Set<string>();

    const dfs = (node: string, path: string[]): string[] | null => {
      if (node === to) return path;
      if (visited.has(node)) return null;
      visited.add(node);

      for (const { target } of singleVariable.get(node) ?? []) {
        const result = dfs(target, [...path, target]);
        if (result) return result;
      }

      return null;
    };

    return dfs(from, [from]);
  };

  for (const [source, edges] of singleVariable)
    for (const { target, production } of edges) {
      const path = findPath(target, source);
      if (path)
        emit("error", {
          reason: `Production "${source}" -> "${target}" is part of a cycle (${source} -> ${path.join(
            " -> ",
          )}) that can loop without consuming input`,
          token: production.rhs[0].token,
        });
    }

  // Check 3: productions with an empty right-hand side. These can only arise from unrolling a
  // production whose whole rhs is a single optional group (e.g. "<A>: (<B>)?;"); they crash the
  // first-set computation, so they are reported here with a source position instead.
  for (const p of productions)
    if (p.rhs.length === 0)
      emit("error", {
        reason: `Production "${p.identifier}" has an empty right-hand side. Put the optional group next to at least one other token, or remove the group.`,
        token: p.lhs,
      });

  // Check 4: variables that are unreachable from the start symbol (the left-hand side of the
  // first production). They never appear in any derivation, so they are dead weight.
  const reachable = new Set<string>();
  {
    const start = productions[0]?.identifier;
    if (start != null) {
      const queue = [start];
      reachable.add(start);
      while (queue.length > 0) {
        const current = queue.pop()!;
        for (const p of productions)
          if (p.identifier === current)
            for (const rhs of p.rhs)
              if (
                rhs.type === "variable" &&
                validProductionNames.has(rhs.identifier) &&
                !reachable.has(rhs.identifier)
              ) {
                reachable.add(rhs.identifier);
                queue.push(rhs.identifier);
              }
      }
    }
    for (const p of productions)
      if (!reachable.has(p.identifier))
        emit("warning", {
          reason: `Variable "${p.identifier}" is unreachable from the start symbol "${productions[0]?.identifier}"`,
          token: p.lhs,
        });
  }

  // Check 5: variables that cannot derive a terminal string. Any input accepted by the grammar
  // must end in a terminal, so such variables can only appear in input that never parses.
  const generatesTerminal = new Set<string>();
  {
    let wasEdited = true;
    while (wasEdited) {
      wasEdited = false;
      for (const p of productions) {
        if (generatesTerminal.has(p.identifier)) continue;
        const doesGenerate = p.rhs.some(
          (rhs) => rhs.type === "terminal" || (rhs.type === "variable" && generatesTerminal.has(rhs.identifier)),
        );
        if (doesGenerate) {
          wasEdited = true;
          generatesTerminal.add(p.identifier);
        }
      }
    }
    for (const p of productions)
      if (!generatesTerminal.has(p.identifier))
        emit("warning", {
          reason: `Variable "${p.identifier}" cannot derive a terminal string`,
          token: p.lhs,
        });
  }

  // Check 6: duplicate productions (same left-hand side and right-hand side). These are legal -
  // the generator reduces all of them to the first definition - but are almost always a typo.
  {
    const firstBySignature = new Map<string, { count: number; production: Production }>();
    for (const p of productions) {
      const signature = `${p.identifier}::${p.rhs.map((rhs) => `${rhs.type}:${rhs.identifier}`).join(",")}`;
      const entry = firstBySignature.get(signature);
      if (entry == undefined) firstBySignature.set(signature, { count: 1, production: p });
      else entry.count++;
    }
    for (const { count, production } of firstBySignature.values())
      if (count > 1)
        emit("warning", {
          reason: `Production "${production.identifier}" is defined ${count} times; duplicate productions all reduce to the first definition`,
          token: production.lhs,
        });
  }

  // Check 7: left recursion (direct or indirect). A left-recursive grammar is not LR(1) in
  // general, but some left-recursive grammars are conflict-free (the follow sets don't overlap),
  // so this is a warning rather than an error.
  {
    // "starts with" graph: A -> B when some production of A has B as its first rhs symbol
    const startsWith = new Map<string, string[]>();
    for (const p of productions) {
      const first = p.rhs[0];
      if (first?.type === "variable" && validProductionNames.has(first.identifier)) {
        const list = startsWith.get(p.identifier) ?? [];
        list.push(first.identifier);
        startsWith.set(p.identifier, list);
      }
    }

    for (const start of startsWith.keys()) {
      const visited = new Set<string>();
      const dfs = (node: string, path: string[]): string[] | null => {
        if (visited.has(node)) return null;
        visited.add(node);
        for (const next of startsWith.get(node) ?? []) {
          if (next === start) return [...path, next];
          const result = dfs(next, [...path, next]);
          if (result) return result;
        }
        return null;
      };
      const cycle = dfs(start, [start]);
      if (cycle)
        emit("warning", {
          reason: `Variable "${start}" is left-recursive (${cycle.join(" -> ")}); left recursion often causes conflicts`,
          token: productions.find((p) => p.identifier === start)!.lhs,
        });
    }
  }

  return { errors, warnings };
};
