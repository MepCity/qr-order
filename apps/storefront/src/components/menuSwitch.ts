/*
 * Which menu request may change the screen (Storefront). A language switch and the in-place
 * refresh after a refused order both fetch a menu; only the newest request started is applied,
 * anything older is dropped on arrival, and the selector always ends on the language shown or
 * on the one still loading. Pure, so the ordering rules are tested without React or a network.
 */

export type SwitchState = Readonly<{
  /** Increases with every request; a request applies only while it is still the newest. */
  generation: number;
  /** The locale a switch is loading, while it is. */
  switching: string | undefined;
  /** The last switch could not be loaded; the previous language stays. */
  failed: boolean;
  /** The locale of the last completed switch, announced to screen readers. */
  announced: string | undefined;
}>;

export const IDLE: SwitchState = {
  generation: 0,
  switching: undefined,
  failed: false,
  announced: undefined,
};

/**
 * The guest chose `locale` while `shown` is on screen. Choosing the shown language again cancels
 * a switch still loading and needs no request (`fetch: false`).
 */
export function requestSwitch(
  state: SwitchState,
  locale: string,
  shown: string | undefined,
): { state: SwitchState; fetch: boolean } {
  const generation = state.generation + 1;
  if (locale === shown)
    return { state: { ...state, generation, switching: undefined, failed: false }, fetch: false };
  return { state: { ...state, generation, switching: locale, failed: false }, fetch: true };
}

/**
 * A refresh of the shown menu (after the server refused a line). It supersedes a switch still
 * loading: the selector returns to the language shown, which the refresh fetches again.
 */
export const requestRefresh = (state: SwitchState): SwitchState => ({
  ...state,
  generation: state.generation + 1,
  switching: undefined,
  failed: false,
});

/**
 * A request finished. `apply` is true only for the newest request that brought a menu; a
 * superseded request changes nothing at all (`state` is returned as it was).
 */
export function settle(
  state: SwitchState,
  generation: number,
  outcome: { kind: 'switch' | 'refresh'; ok: boolean; locale?: string },
): { state: SwitchState; apply: boolean } {
  if (generation !== state.generation) return { state, apply: false };
  const next: SwitchState = {
    ...state,
    switching: undefined,
    failed: outcome.kind === 'switch' && !outcome.ok,
    announced: outcome.kind === 'switch' && outcome.ok ? outcome.locale : state.announced,
  };
  return { state: next, apply: outcome.ok };
}
