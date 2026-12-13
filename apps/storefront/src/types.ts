export type Lang = 'tr' | 'en';
export type Method = 'ONLINE' | 'PAY_LATER' | 'ROOM_CHARGE' | 'ON_DELIVERY';
type Named = { id: string; name: string; nameEn: string };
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
  point: string;
  currency: string;
  /** Methods are empty while ordering is closed; `version` is the API settings version. */
  policy: { methods: Method[]; version: string };
  /** Whether guests may add notes to lines and rounds at this point. */
  notes: boolean;
  categories: Named[];
  items: Product[];
};
