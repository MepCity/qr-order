import type { OptionGroup, Product } from '../types';

/*
 * Product options on the guest side (docs/menu-secenekleri.md). The server decides; these helpers
 * only keep the guest from sending what it would refuse, price the line as the server will, and
 * notice when a stored line no longer fits a refreshed menu.
 */

/** What a line selected from one group, as the order request carries it. */
export type Selection = { groupId: string; choiceIds: string[] };

/** The panel's working state: group id -> chosen choice ids. */
export type Picks = Readonly<Record<string, readonly string[]>>;

/** Same as OPTION_ID_PATTERN in @qr/domain. */
export const OPTION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Same as OPTION_LIMITS in @qr/domain. */
export const MAX_GROUPS_PER_LINE = 10;
export const MAX_SELECTIONS_PER_LINE = 20;

export type SelectionReason =
  | 'UNKNOWN_GROUP'
  | 'UNKNOWN_CHOICE'
  | 'DUPLICATE'
  | 'MIN_NOT_MET'
  | 'MAX_EXCEEDED'
  | 'CHOICE_UNAVAILABLE';

export type SelectionProblem = { reason: SelectionReason; groupId?: string };

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The one form a line keeps its selections in: empty groups dropped, choices sorted, groups
 * sorted by id. Two lines with the same choices in any order get the same form, the same merge
 * key and the same request fingerprint on the server (canonicalSelections).
 */
export function normalizeSelections(selections: readonly Selection[]): Selection[] {
  return selections
    .filter((s) => s.choiceIds.length > 0)
    .map((s) => ({ groupId: s.groupId, choiceIds: [...s.choiceIds].sort(byCodeUnits) }))
    .sort((a, b) => byCodeUnits(a.groupId, b.groupId));
}

export const selectionKey = (selections: readonly Selection[]) =>
  JSON.stringify(normalizeSelections(selections).map((s) => [s.groupId, s.choiceIds]));

/** Whether choosing is part of adding this product: a required group can never be skipped. */
export const requiresChoice = (product: Product) => product.optionGroups.some((g) => g.min > 0);

/** Whether every required group still has enough choices on sale. */
export const orderable = (groups: readonly OptionGroup[]) =>
  groups.every((g) => g.choices.filter((c) => c.available).length >= g.min);

/** Menu price plus the deltas of the chosen choices; unknown choices add nothing. */
export function unitPrice(product: Product, selections: readonly Selection[]): number {
  let total = product.priceMinor;
  for (const { groupId, choiceIds } of selections) {
    const group = product.optionGroups.find((g) => g.id === groupId);
    for (const id of choiceIds)
      total += group?.choices.find((c) => c.id === id)?.priceDeltaMinor ?? 0;
  }
  return total;
}

/**
 * Every reason the server would refuse these selections for this product, at most one per group,
 * in the order of validateSelections in @qr/domain; empty when they fit the menu as it is now.
 * An entry without choices selects nothing, as on the server.
 */
export function selectionProblems(
  groups: readonly OptionGroup[],
  selections: readonly Selection[],
): SelectionProblem[] {
  const problems: SelectionProblem[] = [];
  const troubled = new Set<string>();
  const report = (reason: SelectionReason, groupId: string) => {
    if (troubled.has(groupId)) return;
    troubled.add(groupId);
    problems.push({ reason, groupId });
  };
  const seen = new Set<string>();
  const picked = new Map<string, number>();
  for (const { groupId, choiceIds } of selections) {
    if (!choiceIds.length) continue;
    const group = groups.find((g) => g.id === groupId);
    if (!group) {
      report('UNKNOWN_GROUP', groupId);
      continue;
    }
    if (seen.has(groupId) || new Set(choiceIds).size !== choiceIds.length) {
      report('DUPLICATE', groupId);
      continue;
    }
    seen.add(groupId);
    picked.set(groupId, choiceIds.length);
    const choices = choiceIds.map((id) => group.choices.find((c) => c.id === id));
    if (choices.some((c) => !c)) report('UNKNOWN_CHOICE', groupId);
    else if (choices.some((c) => !c?.available)) report('CHOICE_UNAVAILABLE', groupId);
    else if (choiceIds.length > group.max) report('MAX_EXCEEDED', groupId);
  }
  for (const group of groups)
    if ((picked.get(group.id) ?? 0) < group.min) report('MIN_NOT_MET', group.id);
  return problems;
}

/** The first of selectionProblems, or undefined when the selections fit. */
export const selectionProblem = (
  groups: readonly OptionGroup[],
  selections: readonly Selection[],
): SelectionProblem | undefined => selectionProblems(groups, selections)[0];

/**
 * Opens the panel on a line's selections, keeping only what can still be chosen: unknown or
 * unavailable choices, choices beyond a lowered maximum and the groups the server or the menu
 * refused (`reset`) start empty, so the guest chooses them again.
 */
export function picksFrom(
  groups: readonly OptionGroup[],
  selections: readonly Selection[],
  reset: readonly string[] = [],
): Picks {
  const picks: Record<string, string[]> = {};
  for (const group of groups) {
    if (reset.includes(group.id)) continue;
    const chosen = selections.find((s) => s.groupId === group.id)?.choiceIds ?? [];
    const valid = group.choices
      .filter((c) => c.available && chosen.includes(c.id))
      .map((c) => c.id)
      .slice(0, group.max);
    if (valid.length) picks[group.id] = valid;
  }
  return picks;
}

/**
 * The picks that still fit `groups` (a refreshed menu): unknown groups, unknown or unavailable
 * choices and choices beyond the maximum drop out. A group the guest emptied stays empty.
 */
export function prunePicks(groups: readonly OptionGroup[], picks: Picks): Picks {
  const pruned: Record<string, readonly string[]> = {};
  for (const group of groups) {
    const chosen = picks[group.id];
    if (!chosen) continue;
    pruned[group.id] = group.choices
      .filter((c) => c.available && chosen.includes(c.id))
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
): Picks {
  const current = picks[group.id] ?? [];
  let next: readonly string[];
  if (choiceId === null) {
    if (group.min > 0) return picks;
    next = [];
  } else {
    const choice = group.choices.find((c) => c.id === choiceId);
    if (checked && !choice?.available) return picks;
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

/** One chosen option with the names the menu uses today, for the basket line. */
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
  name: (entry: { name: string; nameEn: string }) => string,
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
            group: group ? name(group) : groupId,
            choice: choice ? name(choice) : id,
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
