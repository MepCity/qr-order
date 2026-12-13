import type { MenuData, Product } from '../types';
import type { Receipt } from './cart';

/** A name and the language it is in, for its `lang` attribute. */
export type Labelled = { readonly text: string; readonly lang: string };

export type ReceiptLabels = {
  name: Labelled;
  options: { key: string; group: Labelled; choice: Labelled; deltaMinor: number }[];
};

/**
 * A receipt line as the guest reads it. The server stores names in the branch language at order
 * time; while the menu still has the product (and the option, by id), today's name in the menu's
 * language is shown instead, otherwise the stored copy, marked with the branch language. Amounts
 * always stay those of the receipt.
 */
export function receiptLabels(
  line: Receipt['items'][number],
  product: Product | undefined,
  data: Pick<MenuData, 'locale' | 'defaultLocale'>,
): ReceiptLabels {
  const current = (text: string): Labelled => ({ text, lang: data.locale });
  const stored = (text: string): Labelled => ({ text, lang: data.defaultLocale });
  const options = (Array.isArray(line.selections) ? line.selections : []).map((option, i) => {
    const group = product?.optionGroups.find((g) => g.id === option.groupId);
    const choice = group?.choices.find((c) => c.id === option.choiceId);
    return {
      key: i + ':' + (option.groupId ?? option.groupName) + ':' + (option.choiceId ?? ''),
      group: group ? current(group.name) : stored(option.groupName),
      choice: choice ? current(choice.name) : stored(option.choiceName),
      deltaMinor: option.priceDeltaMinor,
    };
  });
  return { name: product ? current(product.name) : stored(line.name), options };
}
