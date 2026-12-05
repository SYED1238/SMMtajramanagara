import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { CATEGORIES, MENU_ITEMS, MENU_POLICIES } from '../src/data/tajData.js';

function loadEnvLocal() {
  const envPath = path.resolve(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return {};
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  const out = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    out[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
  }
  return out;
}

async function main() {
  const fileEnv = loadEnvLocal();
  const supabaseUrl = (process.env.SUPABASE_URL || fileEnv.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || fileEnv.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  const sb = createClient(supabaseUrl, serviceRoleKey);

  // Guard: ensure we are strictly targeting SMM Taj Imperia's dedicated Supabase DB
  const { data: cfgRow, error: cfgErr } = await sb
    .from('store_settings')
    .select('id, settings')
    .eq('id', 'restaurant_config')
    .maybeSingle();
  if (cfgErr) throw cfgErr;

  const existingName = String(cfgRow?.settings?.restaurantName || '').trim();
  if (existingName && !existingName.toLowerCase().includes('taj imperia')) {
    throw new Error(`Safety abort: target store_settings belongs to "${existingName}", not SMM Taj Imperia`);
  }

  console.log(`Target verified: ${supabaseUrl} (${existingName || 'SMM Taj Imperia'})`);

  // 1. Inspect existing demo rows before replacing
  const { data: prevCats, error: prevCatsErr } = await sb.from('categories').select('id, name');
  if (prevCatsErr) throw prevCatsErr;
  const { data: prevDishes, error: prevDishesErr } = await sb.from('dishes').select('id, name');
  if (prevDishesErr) throw prevDishesErr;

  console.log(`Existing categories: ${(prevCats || []).length}, Existing dishes: ${(prevDishes || []).length}`);

  const canonicalCategoryIds = new Set(CATEGORIES.map((c) => c.id));
  const canonicalDishIds = new Set(MENU_ITEMS.map((d) => d.id));

  // 2. Delete all non-canonical / demo dishes first, then categories
  const staleDishIds = (prevDishes || []).map((d) => d.id).filter((id) => !canonicalDishIds.has(id));
  if (staleDishIds.length > 0) {
    const { error: delDishErr } = await sb.from('dishes').delete().in('id', staleDishIds);
    if (delDishErr) throw delDishErr;
    console.log(`Removed ${staleDishIds.length} stale/demo dish(es).`);
  }

  const staleCatIds = (prevCats || []).map((c) => c.id).filter((id) => !canonicalCategoryIds.has(id));
  if (staleCatIds.length > 0) {
    const { error: delCatErr } = await sb.from('categories').delete().in('id', staleCatIds);
    if (delCatErr) throw delCatErr;
    console.log(`Removed ${staleCatIds.length} stale/demo category(ies).`);
  }

  // Clear stale category_images map in store_settings so old demo image URLs are not injected
  await sb.from('store_settings').delete().eq('id', 'category_images');

  // 3. Upsert all 15 canonical categories with empty image ''
  const categoryRows = CATEGORIES.map((c, idx) => ({
    id: c.id,
    name: c.name,
    emoji: c.emoji,
    slug: c.id,
    subtitle: c.subtitle || '',
    image: '',
    tint: c.tint || '#F4EAE6',
    sort_order: idx + 1,
    corner_id: null,
  }));

  const { error: catUpsertErr } = await sb
    .from('categories')
    .upsert(categoryRows, { onConflict: 'id' });
  if (catUpsertErr) throw catUpsertErr;
  console.log(`Upserted ${categoryRows.length} categories.`);

  // 4. Upsert all 89 canonical dishes with empty image '' and r2_key ''
  const dishRows = MENU_ITEMS.map((d, idx) => ({
    id: d.id,
    name: d.name,
    category: d.category,
    category_name: d.categoryName,
    short_desc: d.shortDesc || '',
    description: d.description || '',
    price: Number(d.price),
    original_price: null,
    rating: d.rating || '4.9',
    image: '',
    badge: d.badge || '',
    time: d.prepTime || '15–20 Min',
    calories: '',
    carbs: '',
    protein: '',
    fats: '',
    diet: d.diet || 'Non-Veg',
    tint: d.tint || '#F5EAE7',
    portions: Array.isArray(d.portions) ? d.portions : [],
    spice_levels: Array.isArray(d.spiceLevels) ? d.spiceLevels : [],
    ingredients: Array.isArray(d.ingredients) ? d.ingredients : [],
    instructions: Array.isArray(d.instructions) ? d.instructions : [],
    in_stock: d.inStock !== false,
    available_days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
    time_restricted: false,
    available_from: '',
    available_to: '',
    r2_key: '',
    is_combo: Boolean(d.isCombo),
    combo_items: Array.isArray(d.comboItems) && d.comboItems.length > 0 ? d.comboItems : null,
    sort_order: idx + 1,
    corner_id: null,
  }));

  const { error: dishUpsertErr } = await sb
    .from('dishes')
    .upsert(dishRows, { onConflict: 'id' });
  if (dishUpsertErr) throw dishUpsertErr;
  console.log(`Upserted ${dishRows.length} dishes.`);

  // 5. Update store_settings (preserving existing operational/checkout/auth fields)
  const existingCfg = (cfgRow?.settings && typeof cfgRow.settings === 'object') ? cfgRow.settings : {};
  const nextSettings = {
    ...existingCfg,
    restaurantName: 'SMM Taj Imperia',
    restaurantType: 'Multi-Cuisine Restaurant',
    branch: 'SMM Taj Imperia • Multi-Cuisine Restaurant',
    address: 'Opposite Railway Station, Old B.M. Road, Ramanagara - 562159',
    restaurantAddress: 'Opposite Railway Station, Old B.M. Road, Ramanagara - 562159',
    kitchenPrepMinMins: 15,
    kitchenPrepMaxMins: 20,
    menuPolicies: MENU_POLICIES,
  };

  const nowIso = new Date().toISOString();
  const { error: settingsErr } = await sb
    .from('store_settings')
    .upsert([
      { id: 'restaurant_config', settings: nextSettings, updated_at: nowIso },
      { id: 'main_settings', settings: nextSettings, updated_at: nowIso },
    ], { onConflict: 'id' });
  if (settingsErr) throw settingsErr;
  console.log('Updated store_settings (restaurant_config & main_settings) with business info & policies.');

  // 6. Final verification readback
  const [{ data: finalCats }, { data: finalDishes }] = await Promise.all([
    sb.from('categories').select('id, name, image, sort_order').order('sort_order'),
    sb.from('dishes').select('id, name, category, price, diet, portions, is_combo, combo_items, image, r2_key, in_stock, sort_order').order('sort_order'),
  ]);

  const variantCount = (finalDishes || []).reduce(
    (sum, d) => sum + (Array.isArray(d.portions) ? d.portions.length : 0),
    0
  );
  const emptyImageCount = (finalDishes || []).filter((d) => !d.image && !d.r2_key).length;

  console.log('--- VERIFICATION SUMMARY ---');
  console.log(`Categories in DB: ${(finalCats || []).length}`);
  console.log(`Dishes in DB: ${(finalDishes || []).length}`);
  console.log(`Variants in DB: ${variantCount}`);
  console.log(`Dishes with empty image fields: ${emptyImageCount}`);
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
