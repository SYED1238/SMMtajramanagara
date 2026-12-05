const metaEnv = (typeof import.meta !== 'undefined' && import.meta.env) ? import.meta.env : {};
const R2_BASE = String(
  metaEnv.VITE_R2_PUBLIC_URL ||
  'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev'
).replace(/\/+$/, '');

export const r2Media = (key) => `${R2_BASE}/${String(key || '').replace(/^\/+/, '')}`;

export const STORE_BRANCHES = [
  {
    id: 'branch-ramanagara',
    label: 'Opposite Railway Station, Old B.M. Road, Ramanagara - 562159',
    fullAddress: 'SMM Taj Imperia, Opposite Railway Station, Old B.M. Road, Ramanagara - 562159',
    branch: 'SMM Taj Imperia • Multi-Cuisine Restaurant',
    eta: '15–20 mins',
    distance: 'Opposite Railway Station',
    mapUrl: 'https://maps.app.goo.gl/uNRbdsH6PcHLvGSU6',
  },
];

export const MENU_POLICIES = [
  'Prices are not inclusive of taxes.',
  'All items are subject to availability of commodities.',
  'Preparation time: 15–20 minutes.',
  'Outside eatables are not allowed.',
  'Liquor and cigarettes are strictly prohibited.',
  'Rights of admission reserved.',
  'Management is not responsible for loss of personal belongings.',
  'Once ordered, orders cannot be cancelled.',
  'Parcel extra charges apply.',
  'GST extra as applicable.',
  'T&C apply.',
  'Free delivery within 3 km.',
  'Delivery charges apply where applicable.',
  'Catering service available.',
];

export const HERO_METRICS = [
  { value: '15–20 Min', label: 'Prep Time' },
  { value: '15', label: 'Menu Categories' },
  { value: 'Free ≤ 3 km', label: 'Local Delivery' },
];

export const HERO_SLIDES = [
  {
    id: 'tandoori-chicken',
    eyebrow: 'BBQ & Tandoori Items',
    line1: 'SMM',
    italicWord: 'Taj Imperia',
    line2: 'Multi-Cuisine Kitchen',
    line3: 'Ramanagara.',
    subtitle: 'BBQ & Tandoori grills, Arabian Mandi with complimentary 500 ml cold drink, dum biryanis, curries & platters.',
    featuredItemId: 'tandoori-chicken',
    image: '',
    badgeLeft: 'Freshly Prepared',
    badgeRight: '15–20 Min',
    statPrice: '₹299',
  },
];

export const CATEGORIES = [
  {
    id: 'bbq-tandoori',
    label: 'BBQ & Tandoori Items',
    name: 'BBQ & Tandoori Items',
    emoji: '🔥',
    subtitle: 'Charcoal grills, tandoori & kababs',
    image: '',
    tint: '#F8EDE4',
  },
  {
    id: 'mandi',
    label: 'Mandi',
    name: 'Mandi',
    emoji: '🍛',
    subtitle: 'Complimentary 500 ml cold drink',
    image: '',
    tint: '#F5ECE2',
  },
  {
    id: 'chinese-dry',
    label: 'Chinese Dry Items',
    name: 'Chinese Dry Items',
    emoji: '🍗',
    subtitle: 'Crispy dry starters & lollipops',
    image: '',
    tint: '#FBECE9',
  },
  {
    id: 'mutton-starters',
    label: 'Mutton Starters',
    name: 'Mutton Starters',
    emoji: '🥩',
    subtitle: 'Rich dry-roasted mutton specials',
    image: '',
    tint: '#F4EAE6',
  },
  {
    id: 'indian-bread',
    label: 'Indian Bread',
    name: 'Indian Bread',
    emoji: '🫓',
    subtitle: 'Fresh tandoori naan, roti & kulcha',
    image: '',
    tint: '#F8EFE3',
  },
  {
    id: 'chicken-gravy',
    label: 'Chicken Gravy',
    name: 'Chicken Gravy',
    emoji: '🍲',
    subtitle: 'Signature & classic chicken curries',
    image: '',
    tint: '#F5EAE7',
  },
  {
    id: 'biryani-rice',
    label: 'Biryani / Rice',
    name: 'Biryani / Rice',
    emoji: '🍚',
    subtitle: 'Dum biryanis & aromatic rice dishes',
    image: '',
    tint: '#F4EDE9',
  },
  {
    id: 'mutton-gravy',
    label: 'Mutton Gravy',
    name: 'Mutton Gravy',
    emoji: '🍖',
    subtitle: 'Slow-cooked mutton gravies',
    image: '',
    tint: '#F5EBF2',
  },
  {
    id: 'chicken-rolls',
    label: 'Chicken Rolls',
    name: 'Chicken Rolls',
    emoji: '🌯',
    subtitle: 'Freshly wrapped rolls',
    image: '',
    tint: '#FBF4EC',
  },
  {
    id: 'vegetarian-items',
    label: 'Vegetarian Items',
    name: 'Vegetarian Items',
    emoji: '🥗',
    subtitle: 'Paneer & dal favorites',
    image: '',
    tint: '#E8F1EC',
  },
  {
    id: 'seafood-seasonal',
    label: 'Seafood (Seasonal)',
    name: 'Seafood (Seasonal)',
    emoji: '🦐',
    subtitle: 'Seasonal fish & prawns specials',
    image: '',
    tint: '#EAF2F6',
  },
  {
    id: 'egg-items',
    label: 'Egg Items',
    name: 'Egg Items',
    emoji: '🥚',
    subtitle: 'Egg curries, dry starters & omelette',
    image: '',
    tint: '#FDF5EC',
  },
  {
    id: 'chinese-rice-noodles',
    label: 'Chinese Rice / Noodles',
    name: 'Chinese Rice / Noodles',
    emoji: '🍜',
    subtitle: 'Wok-tossed fried rice specials',
    image: '',
    tint: '#EFF5EF',
  },
  {
    id: 'desserts',
    label: 'Desserts',
    name: 'Desserts',
    emoji: '🍮',
    subtitle: 'Signature sweets & rich custard',
    image: '',
    tint: '#FAEEEA',
  },
  {
    id: 'tandoor-non-veg-platter',
    label: 'Tandoor Non-Veg Platter',
    name: 'Tandoor Non-Veg Platter',
    emoji: '🍱',
    subtitle: 'Grand sharing platter combo',
    image: '',
    tint: '#F6E8E4',
  },
];

const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.id, c]));

function makeDish({
  id,
  name,
  category,
  price,
  diet = 'Non-Veg',
  portions = [],
  badge = '',
  shortDesc = '',
  description = '',
  isCombo = false,
  comboItems = null,
}) {
  const cat = CATEGORY_MAP.get(category);
  return {
    id,
    name,
    category,
    categoryName: cat?.name || category,
    price,
    prepTime: '15–20 Min',
    calories: '',
    carbs: '',
    protein: '',
    fats: '',
    badge,
    diet,
    dietary: diet,
    rating: '4.9',
    tint: cat?.tint || '#F5EAE7',
    shortDesc,
    description,
    image: '',
    portions,
    spiceLevels: [],
    ingredients: [],
    instructions: [],
    isCombo,
    comboItems,
    inStock: true,
  };
}

export const MENU_ITEMS = [
  // CATEGORY 1: BBQ & TANDOORI ITEMS (11 products, 5 with Half/Full)
  makeDish({
    id: 'tandoori-chicken',
    name: 'Tandoori Chicken',
    category: 'bbq-tandoori',
    price: 299,
    diet: 'Non-Veg',
    portions: [
      { id: 'half', label: 'Half', delta: 0 },
      { id: 'full', label: 'Full', delta: 251 },
    ],
  }),
  makeDish({
    id: 'grill-chicken',
    name: 'Grill Chicken',
    category: 'bbq-tandoori',
    price: 299,
    diet: 'Non-Veg',
    portions: [
      { id: 'half', label: 'Half', delta: 0 },
      { id: 'full', label: 'Full', delta: 251 },
    ],
  }),
  makeDish({
    id: 'al-faham-chicken',
    name: 'Al-Faham Chicken',
    category: 'bbq-tandoori',
    price: 299,
    diet: 'Non-Veg',
    portions: [
      { id: 'half', label: 'Half', delta: 0 },
      { id: 'full', label: 'Full', delta: 251 },
    ],
  }),
  makeDish({
    id: 'bbq-chicken',
    name: 'BBQ Chicken',
    category: 'bbq-tandoori',
    price: 299,
    diet: 'Non-Veg',
    portions: [
      { id: 'half', label: 'Half', delta: 0 },
      { id: 'full', label: 'Full', delta: 251 },
    ],
  }),
  makeDish({
    id: 'afghani-chicken',
    name: 'Afghani Chicken',
    category: 'bbq-tandoori',
    price: 299,
    diet: 'Non-Veg',
    portions: [
      { id: 'half', label: 'Half', delta: 0 },
      { id: 'full', label: 'Full', delta: 251 },
    ],
  }),
  makeDish({
    id: 'kalmi-kabab-leg-1-pc',
    name: 'Kalmi Kabab (Leg 1 Pc)',
    category: 'bbq-tandoori',
    price: 90,
    diet: 'Non-Veg',
  }),
  makeDish({
    id: 'chicken-tikka',
    name: 'Chicken Tikka',
    category: 'bbq-tandoori',
    price: 280,
    diet: 'Non-Veg',
  }),
  makeDish({
    id: 'haryali-kabab',
    name: 'Haryali Kabab',
    category: 'bbq-tandoori',
    price: 280,
    diet: 'Non-Veg',
  }),
  makeDish({
    id: 'malai-tikka',
    name: 'Malai Tikka',
    category: 'bbq-tandoori',
    price: 280,
    diet: 'Non-Veg',
  }),
  makeDish({
    id: 'titar-fry-1-nos',
    name: 'Titar Fry (1 Nos)',
    category: 'bbq-tandoori',
    price: 170,
    diet: 'Non-Veg',
  }),
  makeDish({
    id: 'titar-pepper-dry-2-nos',
    name: 'Titar Pepper Dry (2 Nos)',
    category: 'bbq-tandoori',
    price: 325,
    diet: 'Non-Veg',
  }),

  // CATEGORY 2: MANDI (8 products, 5 with Regular/Large, all with complimentary 500 ml cold drink)
  makeDish({
    id: 'grill-mandi',
    name: 'Grill Mandi',
    category: 'mandi',
    price: 780,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
    portions: [
      { id: 'regular', label: 'Regular', delta: 0 },
      { id: 'large', label: 'Large', delta: 370 },
    ],
  }),
  makeDish({
    id: 'tandoori-mandi',
    name: 'Tandoori Mandi',
    category: 'mandi',
    price: 780,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
    portions: [
      { id: 'regular', label: 'Regular', delta: 0 },
      { id: 'large', label: 'Large', delta: 370 },
    ],
  }),
  makeDish({
    id: 'al-faham-mandi',
    name: 'Al-Faham Mandi',
    category: 'mandi',
    price: 780,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
    portions: [
      { id: 'regular', label: 'Regular', delta: 0 },
      { id: 'large', label: 'Large', delta: 370 },
    ],
  }),
  makeDish({
    id: 'chicken-mandi',
    name: 'Chicken Mandi',
    category: 'mandi',
    price: 780,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
    portions: [
      { id: 'regular', label: 'Regular', delta: 0 },
      { id: 'large', label: 'Large', delta: 370 },
    ],
  }),
  makeDish({
    id: 'mutton-mandi',
    name: 'Mutton Mandi',
    category: 'mandi',
    price: 1370,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
    portions: [
      { id: 'regular', label: 'Regular', delta: 0 },
      { id: 'large', label: 'Large', delta: 430 },
    ],
  }),
  makeDish({
    id: 'titar-mandi',
    name: 'Titar Mandi',
    category: 'mandi',
    price: 1700,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
  }),
  makeDish({
    id: 'fish-mandi',
    name: 'Fish Mandi',
    category: 'mandi',
    price: 1299,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
  }),
  makeDish({
    id: 'prawns-mandi',
    name: 'Prawns Mandi',
    category: 'mandi',
    price: 1399,
    diet: 'Non-Veg',
    badge: 'Complimentary 500 ml Cold Drink',
    shortDesc: 'Complimentary 500 ml cold drink',
    description: 'Complimentary 500 ml cold drink.',
  }),

  // CATEGORY 3: CHINESE DRY ITEMS (11 products, 1 with Half/Full)
  makeDish({ id: 'chicken-manchurian', name: 'Chicken Manchurian', category: 'chinese-dry', price: 350, diet: 'Non-Veg' }),
  makeDish({ id: 'chilli-chicken-dry', name: 'Chilli Chicken Dry', category: 'chinese-dry', price: 350, diet: 'Non-Veg' }),
  makeDish({ id: 'chicken-65', name: 'Chicken 65', category: 'chinese-dry', price: 350, diet: 'Non-Veg' }),
  makeDish({ id: 'chicken-pepper-dry', name: 'Chicken Pepper Dry', category: 'chinese-dry', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'lemon-chicken', name: 'Lemon Chicken', category: 'chinese-dry', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'dragon-chicken', name: 'Dragon Chicken', category: 'chinese-dry', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'crispy-chicken', name: 'Crispy Chicken', category: 'chinese-dry', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'chicken-lollipop', name: 'Chicken Lollipop', category: 'chinese-dry', price: 290, diet: 'Non-Veg' }),
  makeDish({ id: 'spl-golden-chicken-lollipop', name: 'Spl Golden Chicken Lollipop', category: 'chinese-dry', price: 340, diet: 'Non-Veg' }),
  makeDish({ id: 'wings-95', name: 'Wings 95', category: 'chinese-dry', price: 240, diet: 'Non-Veg' }),
  makeDish({
    id: 'chicken-kabab',
    name: 'Chicken Kabab',
    category: 'chinese-dry',
    price: 150,
    diet: 'Non-Veg',
    portions: [
      { id: 'half', label: 'Half', delta: 0 },
      { id: 'full', label: 'Full', delta: 140 },
    ],
  }),

  // CATEGORY 4: MUTTON STARTERS (3 products)
  makeDish({ id: 'taj-imperia-spl-mutton-dry', name: 'Taj Imperia Spl Mutton Dry', category: 'mutton-starters', price: 520, diet: 'Non-Veg' }),
  makeDish({ id: 'pepper-mutton-dry-sukhi-phal', name: 'Pepper Mutton Dry (Sukhi Phal)', category: 'mutton-starters', price: 490, diet: 'Non-Veg' }),
  makeDish({ id: 'mutton-chilli', name: 'Mutton Chilli', category: 'mutton-starters', price: 490, diet: 'Non-Veg' }),

  // CATEGORY 5: INDIAN BREAD (6 products, all Veg)
  makeDish({ id: 'plain-naan', name: 'Plain Naan', category: 'indian-bread', price: 40, diet: 'Veg' }),
  makeDish({ id: 'butter-naan', name: 'Butter Naan', category: 'indian-bread', price: 55, diet: 'Veg' }),
  makeDish({ id: 'tandoori-roti', name: 'Tandoori Roti', category: 'indian-bread', price: 35, diet: 'Veg' }),
  makeDish({ id: 'tandoori-butter-roti', name: 'Tandoori Butter Roti', category: 'indian-bread', price: 40, diet: 'Veg' }),
  makeDish({ id: 'kulcha', name: 'Kulcha', category: 'indian-bread', price: 55, diet: 'Veg' }),
  makeDish({ id: 'butter-kulcha', name: 'Butter Kulcha', category: 'indian-bread', price: 40, diet: 'Veg' }),

  // CATEGORY 6: CHICKEN GRAVY (7 products)
  makeDish({ id: 'taj-imperia-spl-chicken-gravy', name: 'Taj Imperia Spl Chicken Gravy', category: 'chicken-gravy', price: 400, diet: 'Non-Veg' }),
  makeDish({ id: 'butter-chicken', name: 'Butter Chicken', category: 'chicken-gravy', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'chicken-kadai', name: 'Chicken Kadai', category: 'chicken-gravy', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'chicken-hyderabadi', name: 'Chicken Hyderabadi', category: 'chicken-gravy', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'chilly-chicken-semi-gravy', name: 'Chilly Chicken Semi Gravy', category: 'chicken-gravy', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'pepper-chicken-masala', name: 'Pepper Chicken Masala', category: 'chicken-gravy', price: 360, diet: 'Non-Veg' }),
  makeDish({ id: 'zabardast-chicken-gravy', name: 'Zabardast Chicken Gravy', category: 'chicken-gravy', price: 360, diet: 'Non-Veg' }),

  // CATEGORY 7: BIRYANI / RICE (9 products)
  makeDish({ id: 'chicken-biryani', name: 'Chicken Biryani', category: 'biryani-rice', price: 190, diet: 'Non-Veg' }),
  makeDish({ id: 'chicken-hydrabadi-biryani', name: 'Chicken Hydrabadi Biryani', category: 'biryani-rice', price: 320, diet: 'Non-Veg' }),
  makeDish({ id: 'mutton-biryani', name: 'Mutton Biryani', category: 'biryani-rice', price: 410, diet: 'Non-Veg' }),
  makeDish({ id: 'mutton-hydrabadi-biryani', name: 'Mutton Hydrabadi Biryani', category: 'biryani-rice', price: 410, diet: 'Non-Veg' }),
  makeDish({ id: 'jeera-rice', name: 'Jeera Rice', category: 'biryani-rice', price: 160, diet: 'Veg' }),
  makeDish({ id: 'ghee-rice-gr', name: 'Ghee Rice - GR', category: 'biryani-rice', price: 90, diet: 'Veg' }),
  makeDish({ id: 'biryani-rice-mr', name: 'Biryani Rice - MR', category: 'biryani-rice', price: 100, diet: 'Non-Veg' }),
  makeDish({ id: 'hydrabadi-biryani-rice-hmr', name: 'Hydrabadi Biryani Rice - HMR', category: 'biryani-rice', price: 150, diet: 'Non-Veg' }),
  makeDish({ id: 'ghee-rice-with-2-pc-kabab', name: 'Ghee Rice With 2 Pc Kabab', category: 'biryani-rice', price: 140, diet: 'Non-Veg' }),

  // CATEGORY 8: MUTTON GRAVY (5 products)
  makeDish({ id: 'mutton-taj-imperia-spl', name: 'Mutton Taj Imperia Spl', category: 'mutton-gravy', price: 520, diet: 'Non-Veg' }),
  makeDish({ id: 'mutton-gravy-kali-mirch-phaal', name: 'Mutton Gravy (Kali Mirch Phaal)', category: 'mutton-gravy', price: 490, diet: 'Non-Veg' }),
  makeDish({ id: 'mutton-hyderabadi', name: 'Mutton Hyderabadi', category: 'mutton-gravy', price: 490, diet: 'Non-Veg' }),
  makeDish({ id: 'mutton-kadai', name: 'Mutton Kadai', category: 'mutton-gravy', price: 490, diet: 'Non-Veg' }),
  makeDish({ id: 'mutton-gravy-zabardast', name: 'Mutton Gravy Zabardast', category: 'mutton-gravy', price: 520, diet: 'Non-Veg' }),

  // CATEGORY 9: CHICKEN ROLLS (2 products)
  makeDish({ id: 'shawarma-roll', name: 'Shawarma Roll', category: 'chicken-rolls', price: 100, diet: 'Non-Veg' }),
  makeDish({ id: 'chicken-tikka-roll', name: 'Chicken Tikka Roll', category: 'chicken-rolls', price: 130, diet: 'Non-Veg' }),

  // CATEGORY 10: VEGETARIAN ITEMS (6 products)
  makeDish({ id: 'paneer-butter-masala', name: 'Paneer Butter Masala', category: 'vegetarian-items', price: 290, diet: 'Veg' }),
  makeDish({ id: 'paneer-manchurian', name: 'Paneer Manchurian', category: 'vegetarian-items', price: 290, diet: 'Veg' }),
  makeDish({ id: 'paneer-chilli', name: 'Paneer Chilli', category: 'vegetarian-items', price: 290, diet: 'Veg' }),
  makeDish({ id: 'paneer-65', name: 'Paneer 65', category: 'vegetarian-items', price: 290, diet: 'Veg' }),
  makeDish({ id: 'dal-tadka', name: 'Dal Tadka', category: 'vegetarian-items', price: 190, diet: 'Veg' }),
  makeDish({ id: 'dal-fry', name: 'Dal Fry', category: 'vegetarian-items', price: 180, diet: 'Veg' }),

  // CATEGORY 11: SEAFOOD (SEASONAL) (10 products, all Non-Veg)
  makeDish({ id: 'fish-manchurian', name: 'Fish Manchurian', category: 'seafood-seasonal', price: 360, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'fish-chilli', name: 'Fish Chilli', category: 'seafood-seasonal', price: 360, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'tandoori-fish-tikka', name: 'Tandoori Fish Tikka', category: 'seafood-seasonal', price: 410, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'afghani-fish-tikka', name: 'Afghani Fish Tikka', category: 'seafood-seasonal', price: 410, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'lahori-fish-tikka', name: 'Lahori Fish Tikka', category: 'seafood-seasonal', price: 410, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'prawns-pepper-dry', name: 'Prawns Pepper Dry', category: 'seafood-seasonal', price: 530, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'prawns-manchurian', name: 'Prawns Manchurian', category: 'seafood-seasonal', price: 530, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'prawns-chilli', name: 'Prawns Chilli', category: 'seafood-seasonal', price: 530, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'lemon-prawns', name: 'Lemon Prawns', category: 'seafood-seasonal', price: 530, diet: 'Non-Veg', badge: 'Seasonal' }),
  makeDish({ id: 'prawns-65', name: 'Prawns 65', category: 'seafood-seasonal', price: 530, diet: 'Non-Veg', badge: 'Seasonal' }),

  // CATEGORY 12: EGG ITEMS (5 products, all Non-Veg)
  makeDish({ id: 'egg-masala', name: 'Egg Masala', category: 'egg-items', price: 160, diet: 'Non-Veg' }),
  makeDish({ id: 'egg-pepper-dry', name: 'Egg Pepper Dry', category: 'egg-items', price: 160, diet: 'Non-Veg' }),
  makeDish({ id: 'egg-65', name: 'Egg 65', category: 'egg-items', price: 160, diet: 'Non-Veg' }),
  makeDish({ id: 'egg-chilli', name: 'Egg Chilli', category: 'egg-items', price: 160, diet: 'Non-Veg' }),
  makeDish({ id: 'egg-omelette-double', name: 'Egg Omelette (Double)', category: 'egg-items', price: 70, diet: 'Non-Veg' }),

  // CATEGORY 13: CHINESE RICE / NOODLES (3 products)
  makeDish({ id: 'veg-fried-rice', name: 'Veg Fried Rice', category: 'chinese-rice-noodles', price: 130, diet: 'Veg' }),
  makeDish({ id: 'paneer-fried-rice', name: 'Paneer Fried Rice', category: 'chinese-rice-noodles', price: 150, diet: 'Veg' }),
  makeDish({ id: 'chicken-fried-rice', name: 'Chicken Fried Rice', category: 'chinese-rice-noodles', price: 180, diet: 'Non-Veg' }),

  // CATEGORY 14: DESSERTS (2 products, all Veg)
  makeDish({ id: 'taj-imperia-rich-custard', name: 'Taj Imperia Rich Custard', category: 'desserts', price: 170, diet: 'Veg' }),
  makeDish({ id: 'daal-ka-meetha', name: 'Daal Ka Meetha', category: 'desserts', price: 80, diet: 'Veg' }),

  // CATEGORY 15: TANDOOR NON-VEG PLATTER (1 combo product)
  makeDish({
    id: 'tandoor-non-veg-platter',
    name: 'Tandoor Non Veg Platter',
    category: 'tandoor-non-veg-platter',
    price: 2200,
    diet: 'Non-Veg',
    badge: 'Combo Platter',
    isCombo: true,
    comboItems: [
      'Kalmi Kabab (Leg 4 Pc) + Lahori Fish Tikka',
      'Prawns 65 + Chicken Tandoori (Half)',
      'Mutton Chilli + Al-Faham Chicken (Half)',
      'Titar Pepper Dry',
    ],
    shortDesc: 'Combo platter: 4 tandoor & starter pairings',
    description:
      '1. Kalmi Kabab (Leg 4 Pc) + Lahori Fish Tikka\n2. Prawns 65 + Chicken Tandoori (Half)\n3. Mutton Chilli + Al-Faham Chicken (Half)\n4. Titar Pepper Dry',
  }),
];

export const ORDER_TRACK_STAGES = [
  { key: 'accepted', label: 'Accepted', icon: '✓' },
  { key: 'preparing', label: 'Kitchen Prep', icon: '🍳' },
  { key: 'packed', label: 'Sealed Hot', icon: '📦' },
  { key: 'on-way', label: 'On the Way', icon: '🛵' },
  { key: 'delivered', label: 'Delivered', icon: '🎉' },
];

export const INITIAL_ORDERS = [];

export const AVATAR_PRESETS = {
  female: [
    { id: 'f-royal', label: 'Zoya', badge: 'Taj Connoisseur', emoji: '👩‍🍳', bg: '#FBECE9' },
    { id: 'f-fresh', label: 'Aisha', badge: 'Harvest Foodie', emoji: '🥗', bg: '#EAF3EE' },
    { id: 'f-gold', label: 'Meera', badge: 'Biryani Lover', emoji: '👸', bg: '#F7EFE4' },
    { id: 'f-boba', label: 'Sana', badge: 'Sweet Tooth', emoji: '🌸', bg: '#F5EBF2' },
  ],
  male: [
    { id: 'm-chef', label: 'Armaan', badge: 'Bowl Master', emoji: '👨‍🍳', bg: '#FBECE9' },
    { id: 'm-royale', label: 'Kabir', badge: 'Grill Regular', emoji: '🧔🏽', bg: '#EAF3EE' },
    { id: 'm-spice', label: 'Rohan', badge: 'Spice Hunter', emoji: '🌶️', bg: '#F7EFE4' },
    { id: 'm-crown', label: 'Zain', badge: 'Taj VIP', emoji: '🤴🏽', bg: '#EFEAF6' },
  ],
};

export const PROMO_CODES = [
  {
    code: 'TAJ15',
    title: '15% Off on Orders ₹299+',
    desc: 'Save 15% on orders above ₹299 across SMM Taj Imperia.',
    badge: '15% OFF',
  },
  {
    code: 'FREETAJ',
    title: 'Free Priority Delivery',
    desc: 'Zero delivery fee on orders ₹349+.',
    badge: 'FREE DELIVERY',
  },
];
