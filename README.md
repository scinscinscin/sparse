## Sparse - Scin's Parsing Library

Sparse allows developers to easily create LR1 parsers and LR1 parsing tables.

**Features:**
 - Complete Error Handling API - when parsing fails, you have the final say on where parsing stops
 - Deferred Reductions - you create the nodes and Sparse builds the tree 
 - Full [Slex](https://github.com/scinscinscin/slex) integration - define your entire language as a set of DFA and CFG rules
 - Optional Table Output - use Sparse to build your tables for use in other languages

## Getting Started

1. **Define the CFG of your language.**

The CFG is defined by creating a file containing a list of productions. Variables are identifiers encased in angle brackets like `<STATEMENT>`, while terminals are encased in square-brackets like `[L_COLON]`. 

An example production includes: `<IF_STATEMENT> : [IF] [L_PAREN] <EXPRESSION> [R_PAREN] <STATEMENT> <ELSE_IF_STATEMENTS> [ELSE] <STATEMENT>;`. 

An example CFG for a basic MDAS calculator is the following:

```
<S>: <PROGRAM>;
<PROGRAM>: <EXPRESSION> [EOF];
<PROGRAM>: [EOF];
<EXPRESSION>: <TERM_EXPRESSION>;
<TERM_EXPRESSION>: <FACTOR_EXPRESSION> [PLUS] <TERM_EXPRESSION>;
<TERM_EXPRESSION>: <FACTOR_EXPRESSION> [MINUS] <TERM_EXPRESSION>;
<TERM_EXPRESSION>: <FACTOR_EXPRESSION>;
<FACTOR_EXPRESSION>: <ENDPOINT> [STAR] <FACTOR_EXPRESSION>;
<FACTOR_EXPRESSION>: <ENDPOINT> [SLASH] <FACTOR_EXPRESSION>;
<FACTOR_EXPRESSION>: <ENDPOINT>;
<ENDPOINT>: [NUMBER];
```

2. **Create your [Slex](https://github.com/scinscinscin/slex) lexer.**

```ts
import { Slex } from "@scinorandex/slex";

// Make sure the identifiers here match with the terminals in your CFG.
enum TokenType {
  PLUS, MINUS, STAR, SLASH, NUMBER, EOF
}

type Metadata = {};

const lexerGenerator = new Slex<TokenType, Metadata>({
  EOF_TYPE: TokenType.EOF,
  isHigherPrecedence: ({ current, next }) => false,
});

lexerGenerator.addRule("plus", "$+", TokenType.PLUS);
lexerGenerator.addRule("minus", "$-", TokenType.MINUS);
lexerGenerator.addRule("star", "$*", TokenType.STAR);
lexerGenerator.addRule("forward_slash", "$/", TokenType.SLASH);
lexerGenerator.addRule("digit", "0|1|2|3|4|5|6|7|8|9");
lexerGenerator.addRule("float_number", "(${digit})+$.(${digit})+");
lexerGenerator.addRule("decimal_number", "(${digit})+");
lexerGenerator.addRule("number_literal", "${float_number}|${decimal_number}", TokenType.NUMBER);

const lexer = lexerGenerator.generate(`2.4 + 3.5 * 1 / 456.789`, () => ({}));
```

3. **Define the node representation.** 

Sparse allows you to build the AST however you want, deferring to your functions when its time to make a reduction, giving you control over the representation.

```ts
type StringifiedNode = (StringifiedNode | string)[];

// It doesn't have to be a class. It just has to be a structure that all nodes
// in the AST adhere to. Classes allow this to be done easily through subclassing.
class Node {
  constructor(public readonly nodes: LR1StackSymbol<TokenType, {}, Node>[]) {}
  toObject(): StringifiedNode {
    return this.nodes.map((node) => (node.type === "token" 
      ? node.token.lexeme 
      : node.node.toObject()
    ));
  }
}
```

4. **Building the productions and the parser.**

Productions are built using the `buildProductions()` function, which can be passed into Sparse alongside `toStringifiedTokenType`, which converts a numerical TypeScript enum to the name of the terminal.

```ts
async function main() {
  const toStringifiedTokenType = (type: TokenType) => TokenType[type];
  const productions = buildProductions(await fs.readFile("./example/math/grammar.txt", "utf8"));
  const parserGenerator = Sparse.fromProductions<TokenType, Metadata, Node>({ productions, toStringifiedTokenType });
}
```

5. **Define your reducer and begin parsing.**

Finally, you can define the parser's reduction function and optionally define the recovery handling function.

```ts
const parser = parserGenerator.generate(lexer, {
  reducer: (_, { input, index }) => new Node(input),
});

console.log(parser.parse().result!.toObject());
```

## Exporting and Loading the Parsing Table

You can export the parsing table with `npx @scinorandex/sparse --input=<grammar> --output=<table>`.

By default, LR(1) states are generated. You can generate LALR(1) states instead by passing the `--lalr` flag (or setting `mode: "lalr1"` in `Sparse.fromProductions`): the resulting table is never larger than the LR(1) one, but generation fails if the grammar is not LALR(1). Using LALR(1) yields a ~35% performance boost over LR(1) for the same grammar (tested on the LoLang example).

### CLI options

```
Usage: npx @scinorandex/sparse --input=<grammar> --output=<table> [options]

  --input=<file>       Grammar file to read
  --output=<file>      Where to write the parsing table (created if the directory is missing)
  --lalr               Generate LALR(1) states instead of LR(1)
  --on-conflict=<m>    What to do on a shift/reduce conflict: "error" (the default),
                       "shift" or "reduce" (resolve the conflict with the given preference,
                       like the dangling-else rule in C)
  --check              Do not write anything: verify that <output> already matches the grammar
  --stdout             Print the table to stdout instead of writing it to a file
  --help, -h           Show the help message
```

The exit code is `0` on success and `1` on any failure (missing or unreadable file, a grammar error, a conflict, or an out-of-date table under `--check`).

The grammar is checked before generation (see [Grammar checking](#grammar-checking) below): errors abort the build, warnings are printed but the build continues.

Shift/reduce conflicts are reported by default. Pass `--on-conflict=shift` (or `reduce`) to resolve them with the given preference instead - this is how grammars with a dangling `else` (clause) are typically handled. Reduce/reduce conflicts are always an error, because they are a genuine ambiguity with no standard resolution. The same behaviour is available from the library via `generateStates(productions, { conflicts: "shift" })` and `Sparse.fromProductions({ ..., conflicts: "shift" })`.

`--check` regenerates the table in memory and compares it to the existing `<output>` file, reporting the first difference. It never writes, so it is safe to run in CI to detect a table that has drifted from its grammar.

Afterwards, you can create a parser with pre-built states like the following:

```ts
async function main() {
  const toStringifiedTokenType = (type: TokenType) => TokenType[type];
  const productions = buildProductions(await fs.readFile("./example/math/grammar.txt", "utf8"));

  // Notice how the "new Sparse()" constructor is used here instead of "Sparse.fromProductions()"
  const states = buildStates(await fs.readFile("./example/math/table.txt", "utf8"));
  const parserGenerator = new Sparse<TokenType, Metadata, Node>({ productions, states, toStringifiedTokenType });
}
```

## AI Disclaimer

This project was originally written without the use of AI tools, the core LR(1) table generator was written by hand as per the algorithms described in the Dragon Book. Every release prior to v0.1 contained no AI generated code.

OpenCode and Qwen 3.8 27B were to implement performance improvements on the original LR(1) table generator, implement LALR(1) support and partially implement grammar checking.

The v0.2 release (conflict detection, the `--on-conflict` option, table validation, the extended `checkGrammar`, and the CLI's `--check`/`--stdout` flags) was also implemented with OpenCode and Qwen 3.8 27B.
