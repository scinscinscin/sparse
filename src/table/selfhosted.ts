import { GrammarToken, GrammarTokenType, Production } from "../meta/common";
import { BaseNode, getSelfHostedParserGenerator, grammarLexerGenerator, ListNode } from "../meta/selfhosted";
import { LR1ParserGraveError, TableAction, TableState } from "../parser";
import { Result } from "../utils/Result";
import { selfhosted } from "./states";
import { validateTableStates } from "./validate";

class StateNode extends BaseNode {
  constructor(public readonly items: ListNode<ItemNode>) {
    super();
  }

  toTableState(): TableState {
    const state = new TableState();
    for (const item of this.items.getItems()) {
      const key = item.type === "terminal" ? `[${item.name.lexeme}]` : `<${item.name.lexeme}>`;
      state.actions.set(key, item.action);
      state.rawActions.set(key, item.rawAction);
    }
    return state;
  }
}

class ItemNode extends BaseNode {
  constructor(
    public readonly type: "terminal" | "variable",
    public readonly name: GrammarToken,
    public readonly action: TableAction,
    public readonly rawAction: string,
  ) {
    super();
  }
}

type Reducer = (bag: any) => BaseNode;
const reducers: { [key: string]: Reducer } = {
  program: (bag: { states: ListNode<StateNode> }) => bag.states,
  states: (bag: { state: ListNode<ItemNode>; rest?: ListNode<StateNode> }) => {
    if (bag.rest == null) return new ListNode<StateNode>([new StateNode(bag.state)]);
    else return bag.rest.add(new StateNode(bag.state));
  },

  items: (bag: { item: ItemNode; rest?: ListNode<ItemNode> }) => {
    if (bag.rest == null) return new ListNode<ItemNode>([bag.item]);
    else return bag.rest.add(bag.item);
  },

  terminal: (bag: { name: GrammarToken; action: GrammarToken }) => {
    const action: TableAction = {
      type: bag.action.lexeme.startsWith("s") ? "shift" : "reduce",
      value: parseInt(bag.action.lexeme.substring(1)),
    };
    return new ItemNode("terminal", bag.name, action, bag.action.lexeme);
  },

  variable: (bag: { name: GrammarToken; state: GrammarToken }) => {
    const action: TableAction = { type: "goto", value: parseInt(bag.state.lexeme) };
    return new ItemNode("variable", bag.name, action, bag.state.lexeme);
  },
};

export type TryBuildStatesOptions = {
  /** When provided, every "reduce" action is checked against the number of productions. */
  productions?: Production[];
  /** Name of the file the table was read from, used to make error messages actionable. */
  source?: string;
};

export const tryBuildStates = (grammar: string, options: TryBuildStatesOptions = {}): Result<TableState[]> => {
  const lexer = grammarLexerGenerator.generate(grammar, () => ({}));
  const parserGenerator = getSelfHostedParserGenerator(selfhosted as any);
  const parser = parserGenerator.generate(lexer, {
    reducer: ({ bag, name }) => reducers[name ?? ""](bag),
  });

  const parsingResult = parser.tryParse();
  if (parsingResult.status === "success") {
    const states = (parsingResult.result as ListNode<StateNode>).getItemsReversed().map((state) => state.toTableState());
    return validateTableStates(states, options);
  }

  // The table parser has no recovery function, so every failure is a catastrophic one
  const grave = (parsingResult as { threw: LR1ParserGraveError<GrammarTokenType, {}> }).threw;
  return { success: false, reason: grave.reason, token: grave.currentToken };
};

export const buildStates = (grammar: string): TableState[] => {
  const result = tryBuildStates(grammar);
  if (result.success === false)
    throw new Error(`Encountered error "${result.reason}" while parsing table at ${result.token.line}:${result.token.column}`);
  return result.value;
};
