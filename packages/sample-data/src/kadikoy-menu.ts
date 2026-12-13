import type { LocalizedText } from '@qr/domain';

/**
 * Luwi House Coffee Kadıköy: the public QR menu (luwihouse.com/qr-menu, 13.12.2026) as sample
 * data, transcribed from research_notes/QR sipariş ve ödeme sistemi/luwi_menu.md. Prices are the
 * published lira prices converted to kuruş; English names are our translations. Neither has been
 * confirmed by the venue.
 *
 * A product that Ataşehir also sells reuses its product card (same id) at Kadıköy's own price.
 */

/** Products only Kadıköy sells. Tax rate and station are set where the products are built. */
export interface KadikoyProduct {
  readonly id: string;
  readonly name: LocalizedText;
  /** Non-food merchandise uses the general VAT rate instead of the food rate. */
  readonly merchandise?: boolean;
}

export interface KadikoySection {
  readonly id: string;
  readonly name: LocalizedText;
  /** [product id, price in lira] in menu order. */
  readonly items: readonly (readonly [string, number])[];
}

const tr = (tr: string, en: string): LocalizedText => ({ tr, en });

export const kadikoyProducts: readonly KadikoyProduct[] = [
  { id: 'portakal-suyu', name: tr('Portakal Suyu', 'Orange Juice') },
  { id: 'limonata', name: tr('Limonata', 'Lemonade') },
  { id: 'coca-cola', name: tr('Coca Cola', 'Coca Cola') },
  { id: 'fanta', name: tr('Fanta', 'Fanta') },
  { id: 'ice-tea', name: tr('Ice Tea', 'Ice Tea') },
  { id: 'sprite', name: tr('Sprite', 'Sprite') },
  { id: 'cappy', name: tr('Cappy', 'Cappy') },
  { id: 'donemsel-tatlilar', name: tr('Dönemsel Tatlılar', 'Seasonal Desserts') },
  { id: 'cupcake', name: tr('Cupcake', 'Cupcake') },
  { id: 'pumpkin-spice-matcha', name: tr('Pumpkin Spice Matcha', 'Pumpkin Spice Matcha') },
  {
    id: 'iced-pumpkin-spice-matcha',
    name: tr('Iced Pumpkin Spice Matcha', 'Iced Pumpkin Spice Matcha'),
  },
  { id: 'dirty-chai-cinnamon', name: tr('Dirty Chai Cinnamon', 'Dirty Chai Cinnamon') },
  { id: 'creme-brulee-latte', name: tr('Crème Brûlée Latte', 'Crème Brûlée Latte') },
  { id: 'cherry-brownie-latte', name: tr('Cherry Brownie Latte', 'Cherry Brownie Latte') },
  { id: 'mango-dragon-fruit', name: tr('Mango Dragon Fruit', 'Mango Dragon Fruit') },
  { id: 'luwian-lemonade-coffee', name: tr('Luwian Lemonade Coffee', 'Luwian Lemonade Coffee') },
  { id: 'luwi-classic-sandvic', name: tr('Luwi Classic', 'Luwi Classic') },
  { id: 'italyan-sandvic', name: tr('İtalyan', 'Italian') },
  { id: 'hindi-fumeli-sandvic', name: tr('Hindi Fümeli', 'Smoked Turkey') },
  { id: 'dort-peynirli-sandvic', name: tr('Dört Peynirli', 'Four Cheese') },
  { id: 'ekstra-shot-espresso', name: tr('Ekstra Shot Espresso', 'Extra Espresso Shot') },
  { id: 'cift-shot', name: tr('Çift Shot', 'Double Shot') },
  { id: 'ekstra-sut', name: tr('Ekstra Süt', 'Extra Milk') },
  { id: 'ekstra-surup', name: tr('Ekstra Şurup', 'Extra Syrup') },
  { id: 'badem-sutu', name: tr('Badem Sütü', 'Almond Milk') },
  { id: 'soya-sutu', name: tr('Soya Sütü', 'Soy Milk') },
  { id: 'yulaf-sutu', name: tr('Yulaf Sütü', 'Oat Milk') },
  { id: 'dondurma-1-top', name: tr('1 Top Dondurma', '1 Scoop Ice Cream') },
  ...(
    [
      ['kraft-defter', 'Kraft Defter', 'Kraft Notebook'],
      ['kapibara-kalem', 'Kapibara Kalem', 'Capybara Pen'],
      ['anahtarlik', 'Anahtarlık', 'Keychain'],
      ['not-defteri', 'Not Defteri', 'Notepad'],
      ['unicorn-defter', 'Unicorn Defter', 'Unicorn Notebook'],
      ['defter-puffy', 'Defter Puffy', 'Puffy Notebook'],
      ['islak-mendil', 'Islak Mendil', 'Wet Wipes'],
      ['plastik-bardak', 'Plastik Bardak', 'Plastic Cup'],
      ['aglayan-pelus-defter', 'Ağlayan Peluş Defter', 'Crying Plush Notebook'],
      ['kutulu-kirtasiye-seti', 'Kutulu Kırtasiye Seti', 'Boxed Stationery Set'],
      ['mini-kar-kuresi', 'Mini Kar Küresi', 'Mini Snow Globe'],
      ['orta-kar-kuresi', 'Orta Kar Küresi', 'Medium Snow Globe'],
      ['kutu-anime', 'Kutu (Anime)', 'Box (Anime)'],
      ['atli-karinca', 'Atlı Karınca', 'Carousel'],
      ['buhurdanlik', 'Buhurdanlık', 'Incense Burner'],
      ['cocuk-matara', 'Çocuk Matara', "Kids' Water Bottle"],
    ] as const
  ).map(([id, name, en]) => ({ id, name: tr(name, en), merchandise: true })),
];

export const kadikoySections: readonly KadikoySection[] = [
  {
    id: 'sicak-icecekler',
    name: tr('Sıcak İçecekler', 'Hot Drinks'),
    items: [
      ['espresso', 120],
      ['double-espresso', 140],
      ['espresso-macchiato', 200],
      ['americano', 180],
      ['cappuccino', 220],
      ['flat-white', 220],
      ['cortado', 220],
      ['filtre-kahve', 180],
      ['latte', 220],
      ['latte-macchiato', 220],
      ['karamel-macchiato', 260],
      ['latte-karamel', 260],
      ['latte-vanilya', 260],
      ['lotus-latte', 260],
      ['pumpkin-spice-latte', 260],
      ['toffee-nut-latte', 260],
      ['salted-caramel-latte', 260],
      ['chai-tea-latte', 260],
      ['matcha-latte', 270],
      ['mocha', 260],
      ['white-chocolate-mocha', 260],
      ['sahlep', 250],
      ['sicak-cikolata', 250],
      ['turk-kahvesi', 130],
      ['double-turk-kahvesi', 150],
    ],
  },
  {
    id: 'iced-coffee',
    name: tr('Iced Coffee', 'Iced Coffee'),
    items: [
      ['iced-white-chocolate-mocha', 260],
      ['iced-mocha', 260],
      ['iced-vanilya-latte', 260],
      ['iced-caramel-latte', 260],
      ['iced-filtre-kahve', 180],
      ['iced-americano', 180],
      ['iced-latte', 220],
      ['iced-matcha-latte', 270],
      ['iced-pumpkin-spice-latte', 260],
      ['iced-toffee-nut-latte', 260],
      ['iced-salted-caramel-latte', 260],
      ['frappuccino-oreo', 260],
      ['frappuccino-kakao', 260],
      ['frappuccino-cilek', 260],
      ['frappe', 250],
      ['affogato', 250],
    ],
  },
  {
    id: 'caylar',
    name: tr('Çaylar', 'Teas'),
    items: [
      ['cay-bardak', 70],
      ['cay-fincan', 120],
      ['bitki-caylari', 180],
    ],
  },
  {
    id: 'milkshakeler',
    name: tr('Milkshakes', 'Milkshakes'),
    items: [
      ['vanilyali-milkshake', 320],
      ['cikolatali-milkshake', 320],
      ['muzlu-milkshake', 320],
      ['kahveli-milkshake', 280],
      ['cilekli-milkshake', 320],
      ['oreolu-milkshake', 320],
    ],
  },
  {
    id: 'frozen-limonatalar',
    name: tr('Frozen & Limonatalar', 'Frozen & Lemonades'),
    items: [
      ['mango-mint', 270],
      ['mango-frozen', 270],
      ['nane-limon', 270],
      ['purple-sky', 270],
      ['cool-lime', 270],
      ['sakura-1964', 270],
      ['berry-hibiskus', 270],
      ['cilek-frozen', 270],
      ['cilek-hibiscus-frozen', 270],
    ],
  },
  {
    id: 'mesrubat',
    name: tr('Meşrubat', 'Soft Drinks'),
    items: [
      ['cam-sise-su', 50],
      ['maden-suyu', 60],
      ['portakal-suyu', 180],
      ['limonata', 180],
      ['churchill', 180],
      ['coca-cola', 90],
      ['fanta', 90],
      ['ice-tea', 90],
      ['sprite', 90],
      ['cappy', 90],
    ],
  },
  {
    id: 'tatlilar',
    name: tr('Tatlılar', 'Desserts'),
    items: [
      ['cilekli-luwi-kitir', 350],
      ['lotus-cheesecake', 350],
      ['san-sebastian', 350],
      ['cikolatali-pasta', 350],
      ['cevizli-brownie', 350],
      ['limonlu-cheesecake', 350],
      ['frambuazli-cheesecake', 350],
      ['profiterol', 350],
      ['magnolia', 350],
      ['tiramisu', 350],
      ['cilekli-rulo-pasta', 350],
      ['donemsel-tatlilar', 350],
      ['cupcake', 200],
    ],
  },
  {
    id: 'donemsel-urunler',
    name: tr('Dönemsel Ürünler', 'Seasonal Specials'),
    items: [
      ['pumpkin-spice-matcha', 290],
      ['iced-pumpkin-spice-matcha', 290],
      ['dirty-chai-cinnamon', 280],
      ['creme-brulee-latte', 280],
      ['cherry-brownie-latte', 260],
      ['mango-dragon-fruit', 270],
      ['luwian-lemonade-coffee', 280],
    ],
  },
  {
    id: 'sandvicler',
    name: tr('Sandviçler', 'Sandwiches'),
    items: [
      ['luwi-classic-sandvic', 325],
      ['italyan-sandvic', 325],
      ['hindi-fumeli-sandvic', 325],
      ['dort-peynirli-sandvic', 325],
    ],
  },
  {
    id: 'ekstralar',
    name: tr('Ekstralar', 'Extras'),
    items: [
      ['ekstra-shot-espresso', 50],
      ['cift-shot', 70],
      ['ekstra-sut', 50],
      ['ekstra-surup', 45],
      ['badem-sutu', 60],
      ['soya-sutu', 60],
      ['yulaf-sutu', 60],
      ['dondurma-1-top', 100],
    ],
  },
  {
    id: 'hediyelikler',
    name: tr('Hediyelikler', 'Gifts'),
    items: [
      ['kraft-defter', 150],
      ['kapibara-kalem', 60],
      ['anahtarlik', 150],
      ['not-defteri', 120],
      ['unicorn-defter', 75],
      ['defter-puffy', 250],
      ['islak-mendil', 60],
      ['plastik-bardak', 30],
      ['aglayan-pelus-defter', 250],
      ['kutulu-kirtasiye-seti', 250],
      ['mini-kar-kuresi', 120],
      ['orta-kar-kuresi', 450],
      ['kutu-anime', 200],
      ['atli-karinca', 300],
      ['buhurdanlik', 350],
      ['cocuk-matara', 350],
    ],
  },
];
