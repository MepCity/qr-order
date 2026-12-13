import {
  OPTION_ID_PATTERN,
  OPTION_LIMITS,
  canonicalSelections,
  isOrderable,
  sumCents,
  validateSelections,
  type SelectionIssueReason,
} from '@qr/domain';
import type { OptionGroup, Product } from '../types';

/*
 * Product options on the guest side (docs/menu-secenekleri.md). The server decides; the rules
 * that keep the guest from sending what it would refuse and that price a line are @qr/domain's,
 * the ones the API applies (validateSelections, canonicalSelections). The helpers here adapt them
 * to the selection panel and notice when a stored line no longer fits a refreshed menu.
 */

/** What a line selected from one group, as the order request carries it. */
export type Selection = { groupId: string; choiceIds: string[] };

/** The panel's working state: group id -> chosen choice ids. */
export type Picks = Readonly<Record<string, readonly string[]>>;

export const OPTION_ID = OPTION_ID_PATTERN;
export const MAX_GROUPS_PER_LINE = OPTION_LIMITS.maxGroupsPerProduct;
export const MAX_SELECTIONS_PER_LINE = OPTION_LIMITS.maxSelectionsPerLine;

export type SelectionReason = SelectionIssueReason;
export type SelectionProblem = { reason: SelectionReason; groupId?: string };

/**
 * The one form a line keeps its selections in (canonicalSelections in @qr/domain): empty groups
 * dropped, choices sorted, groups sorted by id. Two lines with the same choices in any order get
 * the same form, the same merge key and the same request fingerprint on the server.
 */
export const normalizeSelections = (selections: readonly Selection[]): Selection[] =>
  canonicalSelections(selections).map(([groupId, choiceIds]) => ({ groupId, choiceIds }));

export const selectionKey = (selections: readonly Selection[]) =>
  JSON.stringify(canonicalSelections(selections));

/** Whether choosing is part of adding this product: a required group can never be skipped. */
export const requiresChoice = (product: Product) => product.optionGroups.some((g) => g.min > 0);

/** Whether every required group still has enough choices on sale (isOrderable in @qr/domain). */
export const orderable = (groups: readonly OptionGroup[]) => isOrderable(groups);

/**
 * Menu price plus the deltas of the chosen choices. Selections the server accepts are priced as
 * it prices them (price + validateSelections' delta); an incomplete choice still being made in
 * the panel is priced over the choices the menu knows, unknown ones adding nothing.
 */
export function unitPrice(product: Product, selections: readonly Selection[]): number {
  const result = validateSelections(product.optionGroups, selections);
  if (result.ok) return sumCents([product.priceMinor, result.deltaMinor]);
  const deltas: number[] = [];
  for (const { groupId, choiceIds } of selections) {
    const group = product.optionGroups.find((g) => g.id === groupId);
    for (const id of choiceIds)
      deltas.push(group?.choices.find((c) => c.id === id)?.priceDeltaMinor ?? 0);
  }
  return sumCents([product.priceMinor, ...deltas]);
}

/**
 * Every group the server would refuse these selections for, with the first reason it reports for
 * that group (validateSelections in @qr/domain, in its order); empty when they fit the menu as it
 * is now. An entry without choices selects nothing, as on the server.
 */
export function selectionProblems(
  groups: readonly OptionGroup[],
  selections: readonly Selection[],
): SelectionProblem[] {
  const result = validateSelections(groups, selections);
  if (result.ok) return [];
  const problems: SelectionProblem[] = [];
  const seen = new Set<string | undefined>();
  for (const { reason, groupId } of result.issues) {
    if (seen.has(groupId)) continue;
    seen.add(groupId);
    problems.push(groupId === undefined ? { reason } : { reason, groupId });
  }
  return problems;
}

/** The first of selectionProblems, or undefined when the selections fit. */
export const selectionProblem = (
  groups: readonly OptionGroup[],
  selections: readonly Selection[],
): SelectionProblem | undefined => selectionProblems(groups, selections)[0];

/**
 * Opens the panel on a line's selections, keeping only what can still be chosen: unknown or
 * unavailable choices, choices beyond a lowered maximum, choices the server refused
 * (`refusedChoices`) and groups refused as a whole (`reset`) drop out, so the guest chooses them
 * again.
 */
export function picksFrom(
  groups: readonly OptionGroup[],
  selections: readonly Selection[],
  reset: readonly string[] = [],
  refusedChoices: Readonly<Record<string, readonly string[]>> = {},
): Picks {
  const picks: Record<string, string[]> = {};
  for (const group of groups) {
    if (reset.includes(group.id)) continue;
    const refused = refusedChoices[group.id] ?? [];
    const chosen = selections.find((s) => s.groupId === group.id)?.choiceIds ?? [];
    const valid = group.choices
      .filter((c) => c.available && !refused.includes(c.id) && chosen.includes(c.id))
      .map((c) => c.id)
      .slice(0, group.max);
    if (valid.length) picks[group.id] = valid;
  }
  return picks;
}

/**
 * The picks that still fit `groups` (a refreshed menu): unknown groups, unknown or unavailable
 * choices, server-refused choices and choices beyond the maximum drop out. A group the guest
 * emptied stays empty.
 */
export function prunePicks(
  groups: readonly OptionGroup[],
  picks: Picks,
  refusedChoices: Readonly<Record<string, readonly string[]>> = {},
): Picks {
  const pruned: Record<string, readonly string[]> = {};
  for (const group of groups) {
    const chosen = picks[group.id];
    if (!chosen) continue;
    const refused = refusedChoices[group.id] ?? [];
    pruned[group.id] = group.choices
      .filter((c) => c.available && !refused.includes(c.id) && chosen.includes(c.id))
      .map((c) => c.id)
      .slice(0, group.max);
  }
  return pruned;
}

export function toSelections(groups: readonly OptionGroup[], picks: Picks): Selection[] {
  return normalizeSelections(
    groups.map((g) => ({ groupId: g.id, choiceIds: [...(picks[g.id] ?? [])] })),
  );
}

/**
 * Applies one change in one group. A single choice group replaces its choice (null clears an
 * optional one); a multiple choice group adds up to its maximum. Unavailable choices never enter.
 */
export function togglePick(
  picks: Picks,
  group: OptionGroup,
  choiceId: string | null,
  checked: boolean,
  refused: readonly string[] = [],
): Picks {
  const current = picks[group.id] ?? [];
  let next: readonly string[];
  if (choiceId === null) {
    if (group.min > 0) return picks;
    next = [];
  } else {
    const choice = group.choices.find((c) => c.id === choiceId);
    if (checked && (!choice?.available || refused.includes(choiceId))) return picks;
    if (group.max === 1) next = checked ? [choiceId] : group.min > 0 ? current : [];
    else if (!checked) next = current.filter((id) => id !== choiceId);
    else if (current.includes(choiceId) || current.length >= group.max) return picks;
    else next = [...current, choiceId];
  }
  return { ...picks, [group.id]: next };
}

/** Required groups that still need a choice, in display order. */
export const missingGroups = (groups: readonly OptionGroup[], picks: Picks) =>
  groups.filter((g) => (picks[g.id]?.length ?? 0) < g.min);

/** One chosen option with the names the menu uses today (in its language), for the basket line. */
export type ChosenLabel = {
  groupId: string;
  choiceId: string;
  group: string;
  choice: string;
  deltaMinor: number;
};

export function chosenLabels(
  product: Product | undefined,
  selections: readonly Selection[],
): ChosenLabel[] {
  const groups = product?.optionGroups ?? [];
  // Shown in the product's group and choice order; anything the menu no longer has goes last.
  const order = (groupId: string) => {
    const index = groups.findIndex((g) => g.id === groupId);
    return index < 0 ? groups.length : index;
  };
  return [...selections]
    .sort((a, b) => order(a.groupId) - order(b.groupId))
    .flatMap(({ groupId, choiceIds }) => {
      const group = groups.find((g) => g.id === groupId);
      const choices = group?.choices ?? [];
      const position = (id: string) => {
        const index = choices.findIndex((c) => c.id === id);
        return index < 0 ? choices.length : index;
      };
      return [...choiceIds]
        .sort((a, b) => position(a) - position(b))
        .map((id) => {
          const choice = choices.find((c) => c.id === id);
          return {
            groupId,
            choiceId: id,
            group: group ? group.name : groupId,
            choice: choice ? choice.name : id,
            deltaMinor: choice?.priceDeltaMinor ?? 0,
          };
        });
    });
}

/** Shape and size check for selections read from storage (validItems). */
export function validSelections(value: unknown): value is Selection[] {
  if (!Array.isArray(value) || value.length > MAX_GROUPS_PER_LINE) return false;
  let count = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return false;
    const { groupId, choiceIds } = entry as Record<string, unknown>;
    if (typeof groupId !== 'string' || !OPTION_ID.test(groupId) || !Array.isArray(choiceIds))
      return false;
    if (!choiceIds.every((id) => typeof id === 'string' && OPTION_ID.test(id))) return false;
    count += choiceIds.length;
  }
  return count <= MAX_SELECTIONS_PER_LINE;
}
