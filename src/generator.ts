import { TableState } from "./parser";
import { GrammarToken, Production } from "./meta/common";
import { Result } from "./utils/Result";

const xContainsAllOfY = <T>(xs: Set<T>, ys: Set<T>) => [...ys].every((x) => xs.has(x));
const EOF_STRING = "[EOF]";

// Creates a list of first sets for each production
function computeFirstSets(allProductions: Production[]): Result<Map<string, Set<string>>> {
  // Empty right-hand sides are rejected up front: they are a product of the "? <TOKENS>"
  // unrolling (a production whose whole rhs is a single optional group) and would otherwise
  // crash the fixpoint below on rhs[0].
  for (const production of allProductions)
    if (production.rhs.length === 0)
      return {
        success: false,
        reason: `Production "${production.identifier}" has an empty right-hand side. Wrap the optional group together with at least one other token, or remove the group.`,
        token: production.lhs,
      };

  // Initialize the hashmap
  const ret = new Map<string, Set<string>>();
  for (const production of allProductions) ret.set(production.identifier, new Set());

  // Keep iterating through all productions until no edits are made
  let wasEdited = true;
  while (wasEdited) {
    wasEdited = false;

    for (const production of allProductions) {
      const toBeModified = ret.get(production.identifier)!;

      const firstRhsToken = production.rhs[0];
      if (firstRhsToken.type === "variable") {
        const add = ret.get(firstRhsToken.identifier);

        if (add == null) {
          return {
            success: false,
            reason: `Variable "${firstRhsToken.identifier}" doesn't have a corresponding left hand side`,
            token: firstRhsToken.token,
          };
        }

        // check if the hashmap of the current production already contains all the items to be added
        // if not then add them and set wasEdited to true so we iterate one more time
        if (!xContainsAllOfY(toBeModified, add)) {
          wasEdited = true;
          ret.set(production.identifier, new Set([...toBeModified, ...add]));
        }
      } else if (firstRhsToken.type === "terminal") {
        // add terminal to toBeModified and set wasEdited to true
        if (toBeModified.has(firstRhsToken.identifier) == false) {
          wasEdited = true;
          ret.set(production.identifier, new Set([...toBeModified, firstRhsToken.identifier]));
        }
      }
    }
  }

  return { success: true, value: ret };
}

function computeFollowSets(
  allProductions: Production[],
): Result<{ firstSets: Map<string, Set<string>>; followSets: Map<string, Set<string>> }> {
  const firstSetsResult = computeFirstSets(allProductions);
  if (firstSetsResult.success === false) return firstSetsResult;

  const firstSets = firstSetsResult.value;

  // create a list of follow sets and add EOF to the initial production
  const ret = new Map<string, Set<string>>();
  for (const production of allProductions) ret.set(production.identifier, new Set());
  ret.get(allProductions[0].identifier)!.add(EOF_STRING);

  let wasEdited = true;
  while (wasEdited) {
    wasEdited = false;

    for (const variable of ret.keys()) {
      for (const currentProduction of allProductions) {
        // check the rhs of current production for variable
        const rhs = currentProduction.rhs;

        for (let i = 0; i < rhs.length; i++) {
          const currentRhsToken = rhs[i];

          if (currentRhsToken.type === "variable" && currentRhsToken.identifier === variable) {
            if (i === rhs.length - 1) {
              // we are at the end of rhs, so whatever is in currentProduction
              // we need to also need to add to variable
              const toBeAdded = ret.get(currentProduction.identifier)!;
              const receiver = ret.get(variable)!;
              if (!xContainsAllOfY(receiver, toBeAdded)) {
                wasEdited = true;
                ret.set(variable, new Set([...toBeAdded, ...receiver]));
              }
            } else {
              // not at the end of rhs, so we need to add the FIRST set of the next rhs token
              const nextRhsToken = rhs[i + 1];
              if (nextRhsToken.type === "terminal") {
                // next token is a terminal, check if its in existng follow set and add if it doesn't exist
                const existing = ret.get(variable)!;
                if (!existing.has(nextRhsToken.identifier)) {
                  wasEdited = true;
                  ret.set(variable, new Set([...existing, nextRhsToken.identifier]));
                }
              } else if (nextRhsToken.type === "variable") {
                // next token is a variable, get the first set of the variable
                // check if it's not in the followset and add if not
                const firstSet = firstSets.get(nextRhsToken.identifier);
                if (firstSet == null)
                  return {
                    success: false,
                    reason: `Variable "${nextRhsToken.identifier}" doesn't have a corresponding left hand side`,
                    token: nextRhsToken.token,
                  };

                if (!xContainsAllOfY(ret.get(variable)!, firstSet)) {
                  wasEdited = true;
                  ret.set(variable, new Set([...ret.get(variable)!, ...firstSet]));
                }
              }
            }
          }
        }
      }
    }
  }

  return { success: true, value: { firstSets, followSets: ret } };
}

const KEY_SEP = "\x00";
const FIELD_SEP = "\x01";

type Item = Production & { dot: number; lookahead: string[]; prodIndex: number; key: string };
type State = { itemSet: Item[]; kernel: Item; count: number };

export type ConflictResolution = "error" | "shift" | "reduce";
export type GeneratorOptions = {
  mode?: "lr1" | "lalr1";
  /**
   * What to do when a state has both a shift and a reduce action for the same terminal.
   * "error" (the default) rejects the grammar; "shift" and "reduce" resolve the conflict
   * with the given preference, like the dangling-else rule in C. Reduce/reduce conflicts
   * are always an error, in every mode.
   */
  conflicts?: ConflictResolution;
};
export const generateStates = (productions: Production[], options: GeneratorOptions = {}): Result<GeneratorResult> => {
  const followSetsResult = computeFollowSets(productions);
  if (followSetsResult.success == false) return followSetsResult;

  const { firstSets, followSets } = followSetsResult.value;
  const conflictResolution = options.conflicts ?? "error";

  // This funciton takes a token and determines what the next lookahead should be
  // The implementation of this function ensures that the table is an LR(1) parsing table
  const determineNextLookAhead = (
    lhs: GrammarToken,
    identifier: string,
    array: { type: "terminal" | "variable"; token: GrammarToken; identifier: string }[],
  ): Result<string[]> => {
    if (array.length === 0) {
      const followSet = followSets.get(identifier);
      if (followSet != undefined) return { success: true, value: [...followSet] };

      return {
        success: false,
        reason: `Variable ${identifier} not present in computed follow sets`,
        token: lhs,
      };
    } else {
      const next = array[0];

      if (next.type === "terminal") return { success: true, value: [next.identifier] };
      const testing = firstSets.get(next.identifier);
      if (testing !== undefined) return { success: true, value: [...testing] };

      return {
        success: false,
        reason: `Variable ${next.identifier} not present in computed first sets`,
        token: next.token,
      };
    }
  };

  const productionIndicesByLhs = new Map<string, number[]>();
  for (let i = 0; i < productions.length; i++) {
    const indexList = productionIndicesByLhs.get(productions[i].identifier);
    if (indexList == undefined) productionIndicesByLhs.set(productions[i].identifier, [i]);
    else indexList.push(i);
  }

  const rhsEntrySignature = (rhsToken: Production["rhs"][number]) =>
    `${rhsToken.type}${FIELD_SEP}${rhsToken.identifier}${FIELD_SEP}${rhsToken.name ?? ""}${FIELD_SEP}${rhsToken.token.line}${FIELD_SEP}${rhsToken.token.column}`;

  const reduceValue: number[] = [];
  {
    const lowestIndexBySignature = new Map<string, number>();
    for (let i = 0; i < productions.length; i++) {
      const production = productions[i];
      const signature = `${production.identifier}${FIELD_SEP}${production.rhs.map(rhsEntrySignature).join(FIELD_SEP)}`;
      const lowest = lowestIndexBySignature.get(signature);
      if (lowest == undefined) lowestIndexBySignature.set(signature, i);
      reduceValue[i] = lowestIndexBySignature.get(signature)!;
    }
  }

  const itemKey = (prodIndex: number, dot: number, lookahead: string[]) =>
    `${prodIndex}${KEY_SEP}${dot}${KEY_SEP}${lookahead.join(FIELD_SEP)}`;

  const itemSetSignature = (itemSet: Item[]) => itemSet.map((item) => item.key).join(FIELD_SEP);

  // This fnuction creates the initial item set based on the
  // production provided. It creating the initial item and expands it
  function generateInitialItemSet(production: Production, prodIndex: number) {
    const lookahead = [EOF_STRING];
    const initialItem = {
      lhs: production.lhs,
      identifier: production.identifier,
      rhs: production.rhs,
      dot: 0,
      lookahead,
      prodIndex,
      key: itemKey(prodIndex, 0, lookahead),
    } as Item;

    return expandItemSet([initialItem]);
  }

  // This function expands the item sets provided to it
  function expandItemSet(items: Item[]): Result<{ itemSet: Item[]; kernel: Item }> {
    const itemSet: Item[] = [...items];
    const knownItems = new Set(items.map((item) => item.key));

    // Create a queue of unprocessed items and keep going until there are no more items left
    const unprocesssedItems: Item[] = [...items];
    let queuePosition = 0;
    while (queuePosition < unprocesssedItems.length) {
      const currentItem = unprocesssedItems[queuePosition++];

      // Check if the symbol after the dot is a non terminal
      const after = currentItem.rhs[currentItem.dot];
      if (after == null) continue; // TODO: check if this should be here

      if (after.type === "variable") {
        // Compute the lookahead for the new productions to be added to the item set
        const rest = currentItem.rhs.slice(currentItem.dot + 1);

        const lookaheadResult = determineNextLookAhead(currentItem.lhs, currentItem.identifier, rest);
        if (lookaheadResult.success === false) return lookaheadResult;
        const lookahead = lookaheadResult.value;

        const productionIndices = productionIndicesByLhs.get(after.identifier) ?? [];
        for (const prodIndex of productionIndices) {
          const newProduction = productions[prodIndex];
          const key = itemKey(prodIndex, 0, lookahead);

          if (knownItems.has(key) == false) {
            knownItems.add(key);
            const newItem = {
              lhs: newProduction.lhs,
              identifier: newProduction.identifier,
              rhs: newProduction.rhs,
              dot: 0,
              lookahead,
              prodIndex,
              key,
            } as Item;
            unprocesssedItems.push(newItem);
            itemSet.push(newItem);
          }
        }
      }
    }

    // Return the item set and the kernel
    return { success: true, value: { itemSet, kernel: items[0] } };
  }

  const initialItemSetResult = generateInitialItemSet(productions[0], 0);
  if (initialItemSetResult.success === false) return initialItemSetResult;
  const initialItemSet = initialItemSetResult.value;

  function generateStates(_initialState: { itemSet: Item[]; kernel: Item }): Result<{
    states: State[];
    GotoTable: Map<string, number>[];
    ActionTable: Map<string, { action: "shift" | "reduce"; value: number }>[];
  }> {
    const initialState = { ..._initialState, count: 0 };
    // Create a list of states to be returned and another list of states that have not been vistited
    const states = [initialState] as State[];
    const unprocessedStates = [initialState] as State[];

    // array of maps whose keys is a variable and the value are the state to goto next
    const GotoTable = [] as Map<string, number>[];
    // array of maps whose keys is a terminal is a value of either to shift or reduce
    const ActionTable = [] as Map<string, { action: "shift" | "reduce"; value: number }>[];

    // map from an item set signature to the index of the state holding it
    const stateIndexBySignature = new Map<string, number>();
    stateIndexBySignature.set(itemSetSignature(initialState.itemSet), 0);

    // While there is an unprocessed state, visit it
    let statePosition = 0;
    while (statePosition < unprocessedStates.length) {
      const currentState = unprocessedStates[statePosition++];
      const nextStates_Goto = new Map<string, Item[]>();
      const nextStates_Shift = new Map<string, Item[]>();

      // determine transitions out of the current state by iterating
      // through all the items in the item set of the state
      calculateNextItem: for (const item of currentState.itemSet) {
        // check next symbol after the dot
        const nextSymbol = item.rhs[item.dot];

        // no next symbol is available, therefore we need to create a reduction
        if (nextSymbol == null) {
          // for each lookahead in the item, create a new entry in the action table to reduce to the production found
          for (const lookahead of item.lookahead) {
            if (ActionTable[currentState.count] === undefined) ActionTable[currentState.count] = new Map();
            const actions = ActionTable[currentState.count]!;
            const existing = actions.get(lookahead);

            // A state cannot reduce by two different productions on the same lookahead.
            // (A shift/reduce conflict can only surface when the shift is written, below,
            // because all reductions of a state are written before any of its shifts.)
            if (existing !== undefined && existing.action === "reduce" && existing.value !== reduceValue[item.prodIndex])
              return {
                success: false,
                reason: `Reduce/reduce conflict in state ${currentState.count} on "${lookahead}": reduce by production ${existing.value} conflicts with reduce by production ${item.prodIndex}`,
                token: currentState.kernel.lhs,
              };

            actions.set(lookahead, { action: "reduce", value: reduceValue[item.prodIndex] });
          }

          continue calculateNextItem;
        }

        // Create the next item by shifting the dot by 1 place
        const newItem: Item = {
          ...item,
          dot: item.dot + 1,
          key: itemKey(item.prodIndex, item.dot + 1, item.lookahead),
        };

        // Determine if we're going to create a GOTO or SHIFT based on the type of the symbol after the dot
        if (nextSymbol.type === "variable") {
          // Next symbol is a variable so we need to add it to the GOTO table
          // Check if the GOTO table already has an entry for the next symbola and either push or create the array
          if (nextStates_Goto.has(nextSymbol.identifier)) nextStates_Goto.get(nextSymbol.identifier)!.push(newItem);
          else nextStates_Goto.set(nextSymbol.identifier, [newItem]);
        } else if (nextSymbol.type === "terminal") {
          // Next symbol is a terminal so we need to add it to the SHIFT table
          // Check if the SHIFT table already has an entry for the next symbola and either push or create the array
          if (nextStates_Shift.has(nextSymbol.identifier)) nextStates_Shift.get(nextSymbol.identifier)!.push(newItem);
          else nextStates_Shift.set(nextSymbol.identifier, [newItem]);
        }
      }

      // For each GOTO transition from the current state, expand  the item set that it points to
      // and check if a state exist with the same itemset already exists
      // If it doesn't exist, create a new state and add it to the list of states
      // Add the existing / created state to the GOTO table
      for (const [gotoTransition, gotoItems] of nextStates_Goto.entries()) {
        const expandedItemsResult = expandItemSet(gotoItems);
        if (expandedItemsResult.success === false) return expandedItemsResult;
        const expandedItems = expandedItemsResult.value;

        // check if a state exist with the same item sets
        const signature = itemSetSignature(expandedItems.itemSet);
        let existingStateIndex = stateIndexBySignature.get(signature);

        if (GotoTable[currentState.count] === undefined) GotoTable[currentState.count] = new Map();
        if (existingStateIndex == undefined) {
          const newState: State = {
            itemSet: expandedItems.itemSet,
            kernel: expandedItems.kernel,
            count: states.length,
          };
          states.push(newState);
          unprocessedStates.push(newState);
          stateIndexBySignature.set(signature, newState.count);
          existingStateIndex = newState.count;
        }

        GotoTable[currentState.count]!.set(gotoTransition, existingStateIndex);
      }

      // For each SHIFT transition from the current state, expand  the item set that it points to
      // and check if a state exist with the same itemset already exists
      // If it doesn't exist, create a new state and add it to the list of states
      // Add the existing / created state to the SHIFT table
      for (const [shiftTransition, shiftItems] of nextStates_Shift.entries()) {
        const expandedItemsResult = expandItemSet(shiftItems);
        if (expandedItemsResult.success === false) return expandedItemsResult;
        const expandedItems = expandedItemsResult.value;

        // check if a state exist with the same item sets
        const signature = itemSetSignature(expandedItems.itemSet);
        let existingStateIndex = stateIndexBySignature.get(signature);

        // If there is no entry in the ActionTable for the current state, create one
        if (ActionTable[currentState.count] === undefined) ActionTable[currentState.count] = new Map();

        // If no such state exists, create a new state and add it to the list of states
        if (existingStateIndex == undefined) {
          const newState: State = {
            itemSet: expandedItems.itemSet,
            kernel: expandedItems.kernel,
            count: states.length,
          };
          states.push(newState);
          unprocessedStates.push(newState);
          stateIndexBySignature.set(signature, newState.count);
          existingStateIndex = newState.count;
        }

        // As with reductions above: a state cannot both shift and reduce on the same terminal.
        // Depending on the "conflicts" option, the conflict is an error or is resolved by
        // preferring one of the two actions (the dangling-else rule of C prefers the shift).
        const existing = ActionTable[currentState.count]!.get(shiftTransition);
        if (existing !== undefined && existing.action === "reduce") {
          if (conflictResolution === "error")
            return {
              success: false,
              reason: `Shift/reduce conflict in state ${currentState.count} on "${shiftTransition}": reduce by production ${existing.value} conflicts with shift to state ${existingStateIndex}`,
              token: currentState.kernel.lhs,
            };

          if (conflictResolution === "reduce") continue;
          // "shift": keep the shift and discard the reduce
        }

        ActionTable[currentState.count]!.set(shiftTransition, { action: "shift", value: existingStateIndex });
      }
    }

    // return the set of states, the GOTO table and the ACTION table
    return { success: true, value: { states, GotoTable, ActionTable } };
  }

  const StatesResult = generateStates(initialItemSet);
  if (StatesResult.success === false) return StatesResult;
  const { states, ActionTable, GotoTable } = StatesResult.value;

  if (options.mode === "lalr1") {
    const merged = mergeStatesForLALR(states, ActionTable, GotoTable);
    if (merged.success === false) return merged;
    return {
      success: true,
      value: new GeneratorResult(merged.value.states, merged.value.ActionTable, merged.value.GotoTable),
    };
  }

  return { success: true, value: new GeneratorResult(states, ActionTable, GotoTable) };
};

// Merges the LR(1) states into LALR(1) states by grouping states that have the same
// "same-core" item set (items compared without their lookahead sets) and unioning
// their item sets, action tables and goto tables. Returns an error if merging any
// group produces a shift/reduce, reduce/reduce, shift or goto conflict, which
// means the grammar is not LALR(1).
function mergeStatesForLALR(
  states: State[],
  ActionTable: Map<string, { action: "shift" | "reduce"; value: number }>[],
  GotoTable: Map<string, number>[],
): Result<{
  states: State[];
  ActionTable: Map<string, { action: "shift" | "reduce"; value: number }>[];
  GotoTable: Map<string, number>[];
}> {
  type Action = { action: "shift" | "reduce"; value: number };

  const itemSkeleton = (item: Item) => `${item.prodIndex}${KEY_SEP}${item.dot}`;
  const stateSkeleton = (state: State) => state.itemSet.map(itemSkeleton).sort().join(FIELD_SEP);

  // Group states by same-core signature, assigning merged indices in first-occurrence order
  const groupIndices: number[][] = [];
  const groupBySkeleton = new Map<string, number>();
  const oldToNew = new Array<number>(states.length);
  for (let i = 0; i < states.length; i++) {
    const skeleton = stateSkeleton(states[i]);
    let group = groupBySkeleton.get(skeleton);
    if (group == undefined) {
      group = groupIndices.length;
      groupBySkeleton.set(skeleton, group);
      groupIndices.push([]);
    }
    groupIndices[group].push(i);
    oldToNew[i] = group;
  }

  const describeAction = (a: Action) =>
    a.action === "reduce" ? `reduce by production ${a.value}` : `shift to state ${a.value}`;
  const conflictToken = (members: number[]) => states[members[0]].kernel.lhs;
  const conflict = (g: number, members: number[], reason: string): Result<never> => ({
    success: false,
    reason: `LALR(1) conflict in state ${g} on ${reason} between LR(1) states ${members.join(", ")}: the grammar is not LALR(1)`,
    token: conflictToken(members),
  });

  const newStates: State[] = [];
  const newActionTable: Map<string, Action>[] = [];
  const newGotoTable: Map<string, number>[] = [];

  for (let g = 0; g < groupIndices.length; g++) {
    const members = groupIndices[g];
    const actions = new Map<string, Action>();
    const gotos = new Map<string, number>();

    for (const member of members) {
      for (const [key, entry] of ActionTable[member].entries()) {
        const value: Action = {
          action: entry.action,
          value: entry.action === "shift" ? oldToNew[entry.value] : entry.value,
        };
        const existing = actions.get(key);
        if (existing == undefined) actions.set(key, value);
        else if (existing.action !== value.action || existing.value !== value.value)
          return conflict(g, members, `"${key}": ${describeAction(existing)} conflicts with ${describeAction(value)}`);
      }

      if (GotoTable[member] !== undefined)
        for (const [key, target] of GotoTable[member]!.entries()) {
          const value = oldToNew[target];
          const existing = gotos.get(key);
          if (existing == undefined) gotos.set(key, value);
          else if (existing !== value)
            return conflict(g, members, `"${key}": goto to state ${existing} conflicts with goto to state ${value}`);
        }
    }

    // Union the item sets of all members, merging the lookahead sets of
    // items that differ only in their lookahead
    const itemsBySkeleton = new Map<string, Item>();
    for (const member of members)
      for (const item of states[member].itemSet) {
        const skeleton = itemSkeleton(item);
        const existing = itemsBySkeleton.get(skeleton);
        if (existing == undefined) itemsBySkeleton.set(skeleton, { ...item, lookahead: [...item.lookahead] });
        else
          for (const lookahead of item.lookahead)
            if (!existing.lookahead.includes(lookahead)) existing.lookahead.push(lookahead);
      }

    newStates.push({ itemSet: [...itemsBySkeleton.values()], kernel: states[members[0]].kernel, count: g });
    newActionTable.push(actions);
    newGotoTable.push(gotos);
  }

  return { success: true, value: { states: newStates, ActionTable: newActionTable, GotoTable: newGotoTable } };
}

export class GeneratorResult {
  constructor(
    public readonly states: State[],
    public readonly ActionTable: Map<string, { action: "shift" | "reduce"; value: number }>[],
    public readonly GotoTable: Map<string, number>[],
  ) {}

  toTable(): string {
    return this.ActionTable.map((actions, idx) => {
      return [
        ...[...actions.entries()].map(([k, { action, value }]) => `${k}=${action === "reduce" ? "r" : "s"}${value}`),
        ...(this.GotoTable[idx] === undefined ? [] : [...this.GotoTable[idx].entries()].map(([k, v]) => `${k}=${v}`)),
      ].join(", ");
    }).join("\n");
  }

  toStates(): TableState[] {
    return this.ActionTable.map((actions, idx) => {
      const tableState = new TableState();

      for (const [k, { action, value }] of actions.entries())
        tableState.actions.set(k, { type: action === "reduce" ? "reduce" : "shift", value });

      if (this.GotoTable[idx] !== undefined)
        for (const [k, value] of this.GotoTable[idx].entries()) tableState.actions.set(k, { type: "goto", value });

      return tableState;
    });
  }

  toJSObject() {
    return this.toStates().map((tableState) => tableState.toJSObject());
  }
}
