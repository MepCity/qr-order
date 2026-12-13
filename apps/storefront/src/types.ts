export type Lang = 'tr' | 'en';
export type Method = 'ONLINE' | 'PAY_LATER' | 'ROOM_CHARGE' | 'ON_DELIVERY';
type Named = { id: string; name: string; nameEn: string };
export type Product = Named & { categoryId: string; priceMinor: number; available: boolean };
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
