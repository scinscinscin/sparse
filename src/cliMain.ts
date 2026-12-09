import fs from "fs/promises";
import path from "path";
import minimist from "minimist";
import { tryBuildProductions, checkGrammar } from "./index";
import { GrammarDiagnostic } from "./checker";
import { generateStates } from "./generator";
import { buildErrorWindow } from "./utils/errorWindowBuilder";
import { tryBuildStates } from "./table/selfhosted";
import { TableState } from "./parser";

const BINARY_NAME = "@scinorandex/sparse";

export const USAGE = `Usage: npx ${BINARY_NAME} --input=<grammar> --output=<table> [options]

Generates an LR(1) parsing table from a grammar file.

Required:
  --input=<file>       Grammar file to read
  --output=<file>      Where to write the parsing table (created if the directory is missing)

Options:
  --lalr              Generate LALR(1) states instead of LR(1) (smaller table, faster parsing)
  --on-conflict=<m>   What to do on a shift/reduce conflict: "error" (the default),
                      "shift" or "reduce" (resolve the conflict with the given preference,
                      like the dangling-else rule in C)
  --check             Do not write anything: verify that <output> already matches the grammar
  --stdout            Print the table to stdout instead of writing it to a file
  --help, -h          Show this message

The grammar is checked before generation: errors abort the build (exit code 1),
warnings are printed but the build continues.`;

const fail = (message: string) => {
  console.error(message);
  return 1;
};

const printDiagnostics = (grammar: string, kind: "error" | "warning", diagnostics: GrammarDiagnostic[]) => {
  for (const diagnostic of diagnostics)
    console.error(
      `${kind === "error" ? "Error" : "Warning"} in grammar at ${diagnostic.token.line}:${diagnostic.token.column}: ${diagnostic.reason}\n` +
        `${buildErrorWindow(grammar, diagnostic.token)}`,
    );
};

const describeAction = (action: { type: "shift" | "reduce" | "goto"; value: number }) =>
  action.type === "reduce" ? `reduce by production ${action.value}` : `${action.type} to state ${action.value}`;

// Compares two tables state by state and describes the first difference, if any
const describeTableDifference = (regenerated: TableState[], existing: TableState[]): string | null => {
  if (regenerated.length !== existing.length)
    return `the table has ${existing.length} states, but the grammar generates ${regenerated.length}`;

  for (let i = 0; i < regenerated.length; i++) {
    const expected = regenerated[i].actions;
    const actual = existing[i].actions;
    if (expected.size !== actual.size) return `state ${i} has ${actual.size} actions, but the grammar generates ${expected.size}`;

    for (const [key, expectedAction] of expected.entries()) {
      const actualAction = actual.get(key);
      if (actualAction == undefined) return `state ${i} is missing "${key}=${expectedAction.type === "reduce" ? "r" : expectedAction.type === "shift" ? "s" : ""}${expectedAction.value}"`;
      if (actualAction.type !== expectedAction.type || actualAction.value !== expectedAction.value)
        return `state ${i} has "${key}=${describeAction(actualAction)}", but the grammar generates "${key}=${describeAction(expectedAction)}"`;
    }
  }

  return null;
};

export const runCli = async (argv: string[]): Promise<number> => {
  const args = minimist(argv);

  if (args.help === true || args.h === true) {
    console.log(USAGE);
    return 0;
  }

  if (typeof args.input !== "string") {
    console.error(`Missing --input.\n\n${USAGE}`);
    return 1;
  }

  const useStdout = args.stdout === true;
  if (useStdout && args.check === true) {
    console.error("--check and --stdout are mutually exclusive");
    return 1;
  }

  const onConflict = args["on-conflict"];
  if (onConflict !== undefined && onConflict !== "error" && onConflict !== "shift" && onConflict !== "reduce") {
    console.error(`Invalid --on-conflict value "${onConflict}": expected "error", "shift" or "reduce"`);
    return 1;
  }

  if (typeof args.output !== "string" && !useStdout) {
    console.error(`Missing --output.\n\n${USAGE}`);
    return 1;
  }

  const inputFile = path.resolve(args.input);
  const outputFile = typeof args.output === "string" ? path.resolve(args.output) : undefined;

  let grammar: string;
  try {
    grammar = await fs.readFile(inputFile, "utf8");
  } catch {
    return fail(`Cannot read grammar file ${inputFile}: it does not exist`);
  }

  console.log(`Reading grammar from ${inputFile}${outputFile == null ? "" : ` and outputting table to ${outputFile}`}\n`);

  const productionsResult = tryBuildProductions(grammar);
  if (productionsResult.success === false) {
    console.log(productionsResult.reason);
    console.log(buildErrorWindow(grammar, productionsResult.token));
    return 1;
  }
  const productions = productionsResult.value;

  const { errors, warnings } = checkGrammar(productions);
  if (warnings.length > 0) printDiagnostics(grammar, "warning", warnings);
  if (errors.length > 0) {
    printDiagnostics(grammar, "error", errors);
    return 1;
  }

  const generatorResult = generateStates(productions, {
    mode: args.lalr === true ? "lalr1" : "lr1",
    conflicts: onConflict,
  });
  if (generatorResult.success === false) {
    console.log(generatorResult.reason);
    console.log(buildErrorWindow(grammar, generatorResult.token));
    return 1;
  }

  const mode = args.lalr === true ? "LALR(1)" : "LR(1)";

  if (args.check === true) {
    if (outputFile == null) {
      console.error("--check needs --output to know which table to check");
      return 1;
    }

    let existingTable: string;
    try {
      existingTable = await fs.readFile(outputFile, "utf8");
    } catch {
      return fail(`Cannot check ${outputFile}: it does not exist`);
    }

    const statesResult = tryBuildStates(existingTable, { productions, source: outputFile });
    if (statesResult.success === false) {
      console.log(statesResult.reason);
      console.log(buildErrorWindow(existingTable, statesResult.token));
      return 1;
    }

    const difference = describeTableDifference(generatorResult.value.toStates(), statesResult.value);
    if (difference != null) {
      console.error(`${outputFile} is out of date: ${difference}`);
      return 1;
    }

    console.log(`${outputFile} matches the ${mode} table generated by ${inputFile}`);
    return 0;
  }

  if (useStdout) {
    console.log(generatorResult.value.toTable());
    return 0;
  }

  await fs.mkdir(path.dirname(outputFile!), { recursive: true });
  await fs.writeFile(outputFile!, generatorResult.value.toTable(), { encoding: "utf-8" });
  return 0;
};
