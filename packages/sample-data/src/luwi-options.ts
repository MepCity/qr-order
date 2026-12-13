import type { LocalizedText } from '@qr/domain';
import type { ChoiceOverrideDefinition, OptionGroupDefinition } from '@qr/database';

/**
 * ASSUMPTION: every option group, choice, price delta and override below is invented sample
 * data. Neither menu publishes options, and the venue has not been asked; only the Kadıköy
 * overrides follow prices Kadıköy publishes for extras as separate products (Ekstra Shot
 * Espresso 50 ₺, Çift Shot 70 ₺, plant milks 60 ₺). Replace with the venue's real options.
 */

const tr = (tr: string, en: string): LocalizedText => ({ tr, en });

export const LUWI_OPTION_GROUPS: readonly OptionGroupDefinition[] = [
  {
    // Optional: no selection means the standard milk, so a plain latte needs no choice.
    id: 'sut-secimi',
    name: tr('Süt seçimi', 'Milk'),
    min: 0,
    max: 1,
    choices: [
      { id: 'laktozsuz', name: tr('Laktozsuz süt', 'Lactose-free milk') },
      { id: 'yulaf', name: tr('Yulaf sütü', 'Oat milk'), priceDeltaMinor: 5000 },
      { id: 'badem', name: tr('Badem sütü', 'Almond milk'), priceDeltaMinor: 5000 },
      { id: 'soya', name: tr('Soya sütü', 'Soy milk'), priceDeltaMinor: 5000 },
    ],
  },
  {
    id: 'ek-shot',
    name: tr('Ek shot', 'Extra shot'),
    min: 0,
    max: 1,
    choices: [
      { id: 'tek', name: tr('Ekstra shot', 'Extra shot'), priceDeltaMinor: 4000 },
      { id: 'cift', name: tr('Çift shot', 'Double shot'), priceDeltaMinor: 6000 },
    ],
  },
  {
    id: 'pisirme-derecesi',
    name: tr('Pişirme derecesi', 'Doneness'),
    min: 1,
    max: 1,
    choices: [
      { id: 'az', name: tr('Az pişmiş', 'Rare') },
      { id: 'orta', name: tr('Orta pişmiş', 'Medium') },
      { id: 'iyi', name: tr('İyi pişmiş', 'Well done') },
    ],
  },
  {
    id: 'cikarilacak-malzeme',
    name: tr('Çıkarılacak malzeme', 'Leave out'),
    min: 0,
    max: 4,
    choices: [
      { id: 'sogan', name: tr('Soğansız', 'No onion') },
      { id: 'tursu', name: tr('Turşusuz', 'No pickles') },
      { id: 'domates', name: tr('Domatessiz', 'No tomato') },
      { id: 'marul', name: tr('Marulsuz', 'No lettuce') },
    ],
  },
  {
    // Set menu main course: each choice is a burger card, whose station goes onto the line.
    id: 'set-burger',
    name: tr('Burger seçimi', 'Burger'),
    min: 1,
    max: 1,
    choices: [
      { id: 'klasik', name: tr('Klasik Burger', 'Classic Burger'), productId: 'klasik-burger' },
      { id: 'cheese', name: tr('Cheese Burger', 'Cheeseburger'), productId: 'cheese-burger' },
      {
        id: 'mantarli',
        name: tr('Mantarlı Burger', 'Mushroom Burger'),
        productId: 'mantarli-burger',
      },
      {
        id: 'meksikan',
        name: tr('Meksikan Burger', 'Mexican Burger'),
        productId: 'meksikan-burger',
        priceDeltaMinor: 2000,
      },
      { id: 'tavuk', name: tr('Tavuk Burger', 'Chicken Burger'), productId: 'tavuk-burger' },
    ],
  },
  {
    // Set menu drink: each choice is a drink card served by the bar.
    id: 'set-icecek',
    name: tr('İçecek seçimi', 'Drink'),
    min: 1,
    max: 1,
    choices: [
      { id: 'kola', name: tr('Coca Cola', 'Coca Cola'), productId: 'coca-cola' },
      { id: 'fanta', name: tr('Fanta', 'Fanta'), productId: 'fanta' },
      { id: 'sprite', name: tr('Sprite', 'Sprite'), productId: 'sprite' },
      { id: 'ice-tea', name: tr('Ice Tea', 'Ice Tea'), productId: 'ice-tea' },
      { id: 'maden-suyu', name: tr('Maden Suyu', 'Sparkling Water'), productId: 'maden-suyu' },
      {
        id: 'limonata',
        name: tr('Ev Yapımı Limonata', 'Homemade Lemonade'),
        productId: 'ev-yapimi-limonata',
        priceDeltaMinor: 3000,
      },
    ],
  },
];

const MILK_COFFEES = [
  'cappuccino',
  'flat-white',
  'cortado',
  'latte',
  'latte-macchiato',
  'karamel-macchiato',
  'latte-karamel',
  'latte-vanilya',
  'lotus-latte',
  'pumpkin-spice-latte',
  'toffee-nut-latte',
  'salted-caramel-latte',
  'chai-tea-latte',
  'matcha-latte',
  'mocha',
  'white-chocolate-mocha',
  'iced-white-chocolate-mocha',
  'iced-mocha',
  'iced-vanilya-latte',
  'iced-caramel-latte',
  'iced-latte',
  'iced-matcha-latte',
  'iced-pumpkin-spice-latte',
  'iced-toffee-nut-latte',
  'iced-salted-caramel-latte',
  'creme-brulee-latte',
  'cherry-brownie-latte',
  'dirty-chai-cinnamon',
];
/** Espresso-based drinks: tea and matcha lattes take no shot. */
const NO_SHOT = new Set(['chai-tea-latte', 'matcha-latte', 'iced-matcha-latte']);
const SHOT_ONLY = ['americano', 'iced-americano'];

const SETS_WITH_DRINK = [
  'cajun-tavuk-icecek',
  'karisik-pizza-icecek',
  'kusbasi-kasarli-pide-icecek',
  '2-lahmacun-icecek-sutlac',
];
const DONENESS_BURGERS = ['klasik-burger', 'cheese-burger', 'mantarli-burger', 'meksikan-burger'];

/** Product id -> its option groups in display order. */
export const LUWI_PRODUCT_OPTIONS: ReadonlyMap<string, readonly string[]> = new Map<
  string,
  readonly string[]
>([
  ...MILK_COFFEES.map(
    (id) => [id, NO_SHOT.has(id) ? ['sut-secimi'] : ['sut-secimi', 'ek-shot']] as const,
  ),
  ...SHOT_ONLY.map((id) => [id, ['ek-shot']] as const),
  ...DONENESS_BURGERS.map((id) => [id, ['pisirme-derecesi', 'cikarilacak-malzeme']] as const),
  ['tavuk-burger', ['cikarilacak-malzeme']],
  ['burger-cesitleri-icecek', ['set-burger', 'set-icecek']],
  ...SETS_WITH_DRINK.map((id) => [id, ['set-icecek']] as const),
]);

/** Ataşehir: almond milk has run out (shows a choice that is visible but not selectable). */
export const ATASEHIR_OVERRIDES: readonly ChoiceOverrideDefinition[] = [
  { groupId: 'sut-secimi', choiceId: 'badem', available: false },
];

/** Kadıköy: its published prices for extras. */
export const KADIKOY_OVERRIDES: readonly ChoiceOverrideDefinition[] = [
  { groupId: 'sut-secimi', choiceId: 'yulaf', priceDeltaMinor: 6000 },
  { groupId: 'sut-secimi', choiceId: 'badem', priceDeltaMinor: 6000 },
  { groupId: 'sut-secimi', choiceId: 'soya', priceDeltaMinor: 6000 },
  { groupId: 'ek-shot', choiceId: 'tek', priceDeltaMinor: 5000 },
  { groupId: 'ek-shot', choiceId: 'cift', priceDeltaMinor: 7000 },
];
