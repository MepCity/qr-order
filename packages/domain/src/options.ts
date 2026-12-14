import type { LocalizedText } from './i18n.js';
import { sumCents } from './pricing.js';

/**
 * Product options and set menus (docs/menu-secenekleri.md). An option group is tenant-wide and
 * linked to products; its choices carry a nonnegative price delta, so the menu price of a product
 * is its cheapest combination. A menu may override the delta and the availability of a choice.
 */

/** A choice as one menu offers it, with that menu's override already applied. */
export interface MenuOptionChoice {
  readonly id: string;
  readonly name: LocalizedText;
  readonly priceDeltaMinor: number;
  readonly available: boolean;
  /** The component product of a set menu choice (e.g. the drink); null for a plain option. */
  readonly productId: string | null;
  /** The component product's station, copied onto the order line. */
  readonly station: string | null;
}

/** A group as one menu offers it for one product, in the product's group order. */
export interface MenuOptionGroup {
  readonly id: string;
  readonly name: LocalizedText;
  /** Fewest choices a line must select; a group with min >= 1 is required. */
  readonly min: number;
  /** Most choices a line may select (at least 1). */
  readonly max: number;
  /** Live (not archived) choices in display order, unavailable ones included. */
  readonly choices: readonly MenuOptionChoice[];
}

/** A menu override; null or absent means "no override" for that field. */
export interface ChoiceOverride {
  readonly priceDeltaMinor?: number | null;
  readonly available?: boolean | null;
}

/** The delta and availability a menu shows for a choice: the override wins field by field. */
export function applyChoiceOverride(
  choice: { readonly priceDeltaMinor: number; readonly available: boolean },
  override?: ChoiceOverride,
): { priceDeltaMinor: number; available: boolean } {
  return {
    priceDeltaMinor: override?.priceDeltaMinor ?? choice.priceDeltaMinor,
    available: override?.available ?? choice.available,
  };
}

/**
 * The groups a guest is offered: an optional group with no live choice is left out, a required
 * one is kept (and makes the product not orderable, see isOrderable).
 */
export function offeredGroups(groups: readonly MenuOptionGroup[]): MenuOptionGroup[] {
  return groups.filter((group) => group.min > 0 || group.choices.length > 0);
}

/**
 * What selection checking reads of a choice and a group. MenuOptionGroup has it; so does the
 * guest storefront's localised copy of the menu, which applies the same rules before sending.
 */
export interface SelectableChoice {
  readonly id: string;
  readonly priceDeltaMinor: number;
  readonly available: boolean;
}
export interface SelectableGroup {
  readonly id: string;
  readonly min: number;
  readonly max: number;
  readonly choices: readonly SelectableChoice[];
}

/**
 * Whether every group can still be satisfied with the choices on sale. A product whose required
 * group has too few available choices is shown as not orderable instead of failing the menu.
 */
export function isOrderable(groups: readonly SelectableGroup[]): boolean {
  return unsatisfiedGroups(groups).length === 0;
}

/**
 * The groups that cannot be satisfied with the choices on sale (fewer available choices than
 * their minimum), in the given order. isOrderable is true exactly when this is empty; the admin
 * API reports these ids so a manager sees why a product would not be orderable.
 */
export function unsatisfiedGroups<G extends SelectableGroup>(groups: readonly G[]): G[] {
  return groups.filter((group) => group.choices.filter((c) => c.available).length < group.min);
}

/** What a guest selected for one group of one line, as sent by the client. */
export interface SelectionInput {
  readonly groupId: string;
  readonly choiceIds: readonly string[];
}

export const SELECTION_ISSUE_REASONS = Object.freeze([
  'UNKNOWN_GROUP',
  'UNKNOWN_CHOICE',
  'DUPLICATE',
  'MIN_NOT_MET',
  'MAX_EXCEEDED',
  'CHOICE_UNAVAILABLE',
] as const);
export type SelectionIssueReason = (typeof SELECTION_ISSUE_REASONS)[number];

export interface SelectionIssue {
  readonly reason: SelectionIssueReason;
  /** Absent only when no group can be named. Every reason today names one. */
  readonly groupId?: string;
  /** Present for UNKNOWN_CHOICE and CHOICE_UNAVAILABLE: the distinct offending choice ids. */
  readonly choiceIds?: readonly string[];
}

export interface SelectedOption<G extends SelectableGroup = MenuOptionGroup> {
  readonly group: G;
  readonly choice: G['choices'][number];
}

export type SelectionResult<G extends SelectableGroup = MenuOptionGroup> =
  | {
      readonly ok: true;
      /** In the product's group order, then the group's choice order, whatever the input order. */
      readonly selected: readonly SelectedOption<G>[];
      /** Sum of the selected price deltas, to be added to the menu price. */
      readonly deltaMinor: number;
    }
  | { readonly ok: false; readonly issues: readonly SelectionIssue[] };

interface PendingIssue {
  readonly reason: SelectionIssueReason;
  readonly groupId: string;
  readonly choiceIds?: string[];
}

/**
 * Checks one line's selections against the groups the menu offers for its product. Reports every
 * distinct (reason, group) problem, in input order, then the unmet required groups in group
 * order. A group listed twice and a choice listed twice in a group are DUPLICATE. An entry with
 * an empty choice list is ignored altogether, exactly as if it were absent (canonicalSelections
 * drops it too, so both forms fingerprint alike).
 */
export function validateSelections<G extends SelectableGroup>(
  groups: readonly G[],
  selections: readonly SelectionInput[],
): SelectionResult<G> {
  const issues = new Map<string, PendingIssue>();
  const report = (reason: SelectionIssueReason, groupId: string, choiceId?: string) => {
    const key = reason + '\0' + groupId;
    const existing = issues.get(key);
    if (!existing) {
      if (choiceId === undefined) issues.set(key, { reason, groupId });
      else issues.set(key, { reason, groupId, choiceIds: [choiceId] });
      return;
    }
    if (choiceId === undefined || !existing.choiceIds) return;
    if (!existing.choiceIds.includes(choiceId)) existing.choiceIds.push(choiceId);
  };
  const byId = new Map(groups.map((group) => [group.id, group]));
  const picked = new Map<string, Set<string>>();
  const troubled = new Set<string>();
  for (const { groupId, choiceIds } of selections) {
    if (choiceIds.length === 0) continue;
    const group = byId.get(groupId);
    if (!group) {
      report('UNKNOWN_GROUP', groupId);
      continue;
    }
    if (picked.has(groupId)) {
      report('DUPLICATE', groupId);
      troubled.add(groupId);
      continue;
    }
    const chosen = new Set<string>();
    picked.set(groupId, chosen);
    const choices = new Map(group.choices.map((choice) => [choice.id, choice]));
    const seen = new Set<string>();
    for (const id of choiceIds) {
      if (seen.has(id)) {
        report('DUPLICATE', groupId);
        troubled.add(groupId);
        continue;
      }
      seen.add(id);
      const choice = choices.get(id);
      if (!choice) report('UNKNOWN_CHOICE', groupId, id);
      else if (!choice.available) report('CHOICE_UNAVAILABLE', groupId, id);
      else {
        chosen.add(id);
        continue;
      }
      troubled.add(groupId);
    }
    if (seen.size > group.max) {
      report('MAX_EXCEEDED', groupId);
      troubled.add(groupId);
    }
  }
  for (const group of groups)
    if (!troubled.has(group.id) && (picked.get(group.id)?.size ?? 0) < group.min)
      report('MIN_NOT_MET', group.id);
  if (issues.size) return { ok: false, issues: [...issues.values()] };

  const selected: SelectedOption<G>[] = [];
  for (const group of groups) {
    const chosen = picked.get(group.id);
    if (!chosen) continue;
    for (const choice of group.choices) if (chosen.has(choice.id)) selected.push({ group, choice });
  }
  return {
    ok: true,
    selected,
    deltaMinor: sumCents(selected.map((s) => s.choice.priceDeltaMinor)),
  };
}

const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The order-independent form of one line's selections, for request fingerprints and for telling
 * lines apart: choice ids sorted within each entry, entries sorted by group id, then by choices.
 * Entries with no choice are dropped (validateSelections ignores them); nothing else is merged or
 * dropped, so two inputs share a form only if they validate identically.
 */
export function canonicalSelections(
  selections: readonly SelectionInput[],
): [groupId: string, choiceIds: string[]][] {
  return selections
    .filter(({ choiceIds }) => choiceIds.length > 0)
    .map(({ groupId, choiceIds }): [string, string[]] => [
      groupId,
      [...choiceIds].sort(byCodeUnits),
    ])
    .sort(
      ([groupA, choicesA], [groupB, choicesB]) =>
        byCodeUnits(groupA, groupB) ||
        byCodeUnits(JSON.stringify(choicesA), JSON.stringify(choicesB)),
    );
}
