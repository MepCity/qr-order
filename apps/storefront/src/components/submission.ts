import { ApiError, type Cart, type CartItem } from './cart';
import { OPTION_ID, selectionKey } from './options';

export type Problem =
  | 'offline'
  | 'retry'
  | 'busy'
  | 'shared'
  | 'session'
  | 'closed'
  | 'storage'
  | 'recheck'
  | 'review'
  | 'options'
  | 'invalid'
  | 'limit'
  | 'unknown'
  | 'lost'
  | 'released'
  | 'alreadySent'
  | 'pendingElsewhere'
  | 'tooLarge'
  | 'currency'
  | 'notes'
  | 'tableBusy';

export type LineIssue = {
  productId: string;
  kind: 'unavailable' | 'price' | 'selection';
  /** The first basket line concerned (0-based), when the server names it. */
  index?: number;
  /** For `price`: the server's unit price for that line, options included. */
  currentUnitMinor?: number;
  /** For `selection`: the groups the server refused on this line, when named. */
  groupIds?: string[];
  /** For `selection`: specific refused choices per group, when the server named them. */
  choiceIdsByGroup?: Record<string, string[]>;
  reason?: string;
};

export type Failure = {
  problem: Problem;
  /** The server definitively did not record the attempt, so its key can be forgotten. */
  dropPending: boolean;
  /** The guest token was rejected and must not be reused. */
  dropToken: boolean;
  issues?: LineIssue[];
};

/** Problems that need the guest to decide, with staff, whether to send the bag again. */
export const UNVERIFIED: ReadonlySet<Problem> = new Set(['unknown', 'lost']);

function parseChoiceIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !OPTION_ID.test(entry)) return undefined;
    if (!ids.includes(entry)) ids.push(entry);
  }
  return ids;
}

/**
 * Reads optional `details.items` from PRICE_CHANGED, ITEM_UNAVAILABLE and INVALID_SELECTION
 * responses.
 */
export function lineIssues(code: string, details: unknown): LineIssue[] | undefined {
  const items = (details as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return undefined;
  const issues: LineIssue[] = [];
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') continue;
    const { productId, reason, currentUnitMinor, index, groupId, choiceIds } = entry as Record<
      string,
      unknown
    >;
    if (typeof productId !== 'string' || !productId) continue;
    const at =
      Number.isSafeInteger(index) && (index as number) >= 0 ? { index: index as number } : {};
    if (code === 'INVALID_SELECTION') {
      const validGroup = typeof groupId === 'string' && groupId ? groupId : undefined;
      const parsedChoices = validGroup ? parseChoiceIds(choiceIds) : undefined;
      issues.push({
        productId,
        kind: 'selection',
        ...at,
        ...(validGroup ? { groupIds: [validGroup] } : {}),
        ...(validGroup && parsedChoices
          ? { choiceIdsByGroup: { [validGroup]: parsedChoices } }
          : {}),
        ...(typeof reason === 'string' ? { reason } : {}),
      });
      continue;
    }
    const priced = Number.isSafeInteger(currentUnitMinor) && (currentUnitMinor as number) > 0;
    const price =
      typeof reason === 'string' ? /PRICE/i.test(reason) : code === 'PRICE_CHANGED' || priced;
    issues.push(
      price && priced
        ? { productId, kind: 'price', ...at, currentUnitMinor: currentUnitMinor as number }
        : { productId, kind: price ? 'price' : 'unavailable', ...at },
    );
  }
  return issues.length ? issues : undefined;
}

const precedence = { unavailable: 3, selection: 2, price: 1 } as const;

/**
 * Which basket line each issue concerns, by position in `items` (the lines that were sent).
 * - unavailable: every line of the product, whatever its options.
 * - price: the server lists one issue per product and selection combination, naming its first
 *   line; every line with that product and those selections gets it.
 * - selection: the named line only; several issues of one line are merged (all groups).
 * Without a usable `index` (an older API, or one naming another product), every line of the
 * product is flagged; a price is then only taken for lines without options, the others keep
 * their own price and ask the guest to review it.
 */
export function issuesByLine(
  items: readonly CartItem[],
  issues: readonly LineIssue[],
): (LineIssue | undefined)[] {
  const result: (LineIssue | undefined)[] = items.map(() => undefined);
  const put = (i: number, issue: LineIssue) => {
    const current = result[i];
    if (!current || precedence[issue.kind] > precedence[current.kind]) result[i] = issue;
    else if (current.kind === 'selection' && issue.kind === 'selection') {
      // Every refused group of the line is kept, so one round fixes them all. A whole-group
      // refusal overrides choice-level entries for the same group.
      const groupIds = [...new Set([...(current.groupIds ?? []), ...(issue.groupIds ?? [])])];
      const choiceIdsByGroup: Record<string, string[]> = {};
      for (const groupId of groupIds) {
        const currentWhole =
          !!current.groupIds?.includes(groupId) && !current.choiceIdsByGroup?.[groupId];
        const issueWhole =
          !!issue.groupIds?.includes(groupId) && !issue.choiceIdsByGroup?.[groupId];
        if (currentWhole || issueWhole) continue;
        const merged = [
          ...new Set([
            ...(current.choiceIdsByGroup?.[groupId] ?? []),
            ...(issue.choiceIdsByGroup?.[groupId] ?? []),
          ]),
        ];
        if (merged.length) choiceIdsByGroup[groupId] = merged;
      }
      const { choiceIdsByGroup: _previousChoices, ...rest } = current;
      result[i] = {
        ...rest,
        ...(groupIds.length ? { groupIds } : {}),
        ...(Object.keys(choiceIdsByGroup).length ? { choiceIdsByGroup } : {}),
      };
    }
  };
  for (const issue of issues) {
    const named = issue.index === undefined ? undefined : items[issue.index];
    const anchor = named?.productId === issue.productId ? named : undefined;
    items.forEach((line, i) => {
      if (line.productId !== issue.productId) return;
      if (issue.kind === 'unavailable') put(i, issue);
      else if (!anchor) {
        const { currentUnitMinor: _price, ...unpriced } = issue;
        put(i, issue.kind === 'price' && line.selections.length ? unpriced : issue);
      } else if (issue.kind === 'selection') {
        if (line === anchor) put(i, issue);
      } else if (selectionKey(line.selections) === selectionKey(anchor.selections)) put(i, issue);
    });
  }
  return result;
}

/**
 * Maps a failed submission to what the guest sees and what may be forgotten.
 * `retrying`: the attempt existed before this try, so an earlier request may have been recorded.
 * `sent`: this try reached the point of sending the order request.
 */
export function classifyFailure(
  error: unknown,
  { retrying, sent }: { retrying: boolean; sent: boolean },
): Failure {
  const keep = (problem: Problem): Failure => ({ problem, dropPending: false, dropToken: false });
  const drop = (problem: Problem, issues?: LineIssue[]): Failure => ({
    problem,
    dropPending: true,
    dropToken: false,
    ...(issues ? { issues } : {}),
  });
  if (!(error instanceof ApiError)) return keep(sent || retrying ? 'retry' : 'offline');
  const { status, message } = error;
  // Rate limited before any work: nothing was recorded by this request. A pending attempt is
  // kept as it is, so the guest's own retry later reuses its key. No automatic retry here.
  if (status === 429) return keep('busy');
  if (status === 401) {
    // An earlier try may have been recorded under the expired session. Never replay it with a
    // new key automatically: the guest has to choose after checking with staff.
    if (retrying) return keep('lost');
    return { problem: 'session', dropPending: true, dropToken: true };
  }
  // A round with this draft's key and other content exists in this visit: another tab sent a
  // copy of the draft. Definite for this attempt; the draft gets a new key (Shopping).
  if (status === 409 && message === 'REQUEST_KEY_REUSED') return drop('alreadySent');
  // The body was refused before it was read. A first try was recorded nowhere; after an earlier
  // unanswered try it is unknown whether that one was, so the guest decides as after a 401.
  if (status === 413) return retrying ? keep('unknown') : drop('tooLarge');
  if (status === 409 && message === 'CURRENCY_CHANGED') return drop('currency');
  if (status === 422 && message === 'NOTES_DISABLED') return drop('notes');
  if (status === 409 && message === 'IN_PROGRESS') return keep('retry');
  if (status === 409 && message === 'TABLE_BUSY')
    return { problem: 'tableBusy', dropPending: true, dropToken: true };
  if (status === 409 && (message === 'POINT_CLOSED' || message === 'ORDERING_CLOSED'))
    return drop('closed');
  if (message === 'TOTAL_LIMIT' || message === 'SPEND_LIMIT') return drop('limit');
  if (status === 422 && message === 'INVALID_SELECTION') {
    // Without details the guest cannot tell which line: the menu changed, so it is reloaded.
    const issues = lineIssues(message, error.details);
    return issues ? drop('options', issues) : drop('recheck');
  }
  if (status === 400 || status === 422) return drop('invalid');
  if (status === 409) {
    const issues =
      message === 'PRICE_CHANGED' || message === 'ITEM_UNAVAILABLE'
        ? lineIssues(message, error.details)
        : undefined;
    return issues ? drop('review', issues) : drop('recheck');
  }
  return keep(sent || retrying ? 'retry' : 'offline');
}

/** Refusals that the menu at hand cannot explain: it is fetched again before the guest acts. */
export const needsFreshMenu = (failure: Failure) =>
  !!failure.issues || failure.problem === 'currency' || failure.problem === 'notes';

/** Turns an unverifiable attempt back into an editable draft. Nothing is sent. */
export function releasePending(cart: Cart, dropToken: boolean): Cart {
  const { pending, token, tokenExpiresAt, ...rest } = cart;
  const draft: Cart = pending
    ? {
        ...rest,
        items: [...pending.body.items],
        note: pending.body.note,
        method: pending.body.payment,
      }
    : rest;
  return dropToken || !token
    ? draft
    : { ...draft, token, ...(tokenExpiresAt ? { tokenExpiresAt } : {}) };
}

export function withoutPending(cart: Cart): Cart {
  const { pending: _pending, ...rest } = cart;
  return rest;
}

export function withoutToken(cart: Cart): Cart {
  const { token: _token, tokenExpiresAt: _expiry, ...rest } = cart;
  return rest;
}
