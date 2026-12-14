export type Method = 'ONLINE' | 'PAY_LATER' | 'ROOM_CHARGE' | 'ON_DELIVERY';
/** Names arrive localised for the menu's `locale` (docs/api.md); ids never change with it. */
type Named = { id: string; name: string };
/** A choice as the menu offers it: a choice that is not on sale is shown but not selectable. */
export type OptionChoice = Named & { priceDeltaMinor: number; available: boolean };
/** `min >= 1` makes the group required; `max === 1` makes it a single choice. */
export type OptionGroup = Named & { min: number; max: number; choices: OptionChoice[] };
export type Product = Named & {
  categoryId: string;
  priceMinor: number;
  available: boolean;
  /** In display order; empty for a product without options. */
  optionGroups: OptionGroup[];
};
export type MenuData = {
  /** Only decides whether demo notices are shown. Any other value is a regular menu. */
  mode?: string;
  venue: string;
  brand: string;
  /** The point's label in `locale`. */
  point: string;
  /** ISO 4217 code; amounts are integers in its minor unit. */
  currency: string;
  /** The language the names are in. */
  locale: string;
  /** Languages the branch offers, the switcher's choices; always contains `locale`. */
  locales: string[];
  /** The branch language: order copies (receipt names) are stored in it. */
  defaultLocale: string;
  /** Methods are empty while ordering is closed; `version` is the API settings version. */
  policy: { methods: Method[]; version: string };
  /** Whether guests may add notes to lines and rounds at this point. */
  notes: boolean;
  /** Whether the point offers waiter/bill calls (settings.service.callWaiter). */
  callWaiter?: boolean;
  categories: Named[];
  items: Product[];
};
