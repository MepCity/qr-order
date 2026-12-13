/**
 * The menu if it settles within `ms`, else undefined. The timer is cleared as soon as the menu
 * settles, so nothing is left pending after a fast menu. Decided once: callers share the result.
 */
export function withinBudget<T>(menu: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    const done = (value: T | undefined) => {
      clearTimeout(timer);
      resolve(value);
    };
    menu.then(done, () => done(undefined));
  });
}
