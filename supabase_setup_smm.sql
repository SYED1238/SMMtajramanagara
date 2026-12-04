-- ============================================================================
-- SMM TAJ IMPERIA — MASTER SUPABASE SCHEMA, SECURITY HARDENING & SEED DATA
-- ============================================================================
-- Isolated database setup for SMM Taj Imperia (Ramanagara).
-- Combines core schema, stuck-order recovery (Mig 15), dish extensions (16-19),
-- corners architecture (Mig 20-21), COD blocklist (Mig 22), and RLS hardening.
-- 100% Idempotent — safe to run on a fresh DB or re-run safely.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

BEGIN;

SET lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. CORE TABLES
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🍽️',
  slug TEXT NOT NULL,
  subtitle TEXT DEFAULT '',
  image TEXT DEFAULT '',
  tint TEXT DEFAULT '#F4EAE6',
  sort_order INTEGER DEFAULT NULL,
  corner_id TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS subtitle TEXT DEFAULT '';
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS tint TEXT DEFAULT '#F4EAE6';
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT NULL;
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS corner_id TEXT DEFAULT NULL;

CREATE TABLE IF NOT EXISTS public.dishes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  category_name TEXT,
  short_desc TEXT DEFAULT '',
  price NUMERIC NOT NULL,
  original_price NUMERIC,
  rating TEXT DEFAULT '4.9',
  image TEXT NOT NULL,
  badge TEXT DEFAULT '',
  time TEXT DEFAULT '15 Min',
  calories TEXT DEFAULT '',
  carbs TEXT DEFAULT '',
  protein TEXT DEFAULT '',
  fats TEXT DEFAULT '',
  diet TEXT DEFAULT 'Veg',
  tint TEXT DEFAULT '#F5EAE7',
  description TEXT DEFAULT '',
  portions JSONB DEFAULT '[]'::jsonb,
  spice_levels JSONB DEFAULT '[]'::jsonb,
  ingredients JSONB DEFAULT '[]'::jsonb,
  instructions JSONB DEFAULT '[]'::jsonb,
  in_stock BOOLEAN DEFAULT TRUE NOT NULL,
  available_days TEXT[] DEFAULT '{mon,tue,wed,thu,fri,sat,sun}',
  time_restricted BOOLEAN DEFAULT FALSE,
  available_from TEXT DEFAULT '',
  available_to TEXT DEFAULT '',
  r2_key TEXT DEFAULT '',
  is_combo BOOLEAN DEFAULT NULL,
  sort_order INTEGER DEFAULT NULL,
  stock_out_date TEXT DEFAULT NULL,
  combo_items JSONB DEFAULT NULL,
  corner_id TEXT DEFAULT NULL,
  stock_out_mode TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS short_desc TEXT DEFAULT '';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS original_price NUMERIC;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS carbs TEXT DEFAULT '';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS protein TEXT DEFAULT '';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS fats TEXT DEFAULT '';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS tint TEXT DEFAULT '#F5EAE7';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS portions JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS spice_levels JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS ingredients JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS instructions JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS available_days TEXT[] DEFAULT '{mon,tue,wed,thu,fri,sat,sun}';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS time_restricted BOOLEAN DEFAULT FALSE;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS available_from TEXT DEFAULT '';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS available_to TEXT DEFAULT '';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS r2_key TEXT DEFAULT '';
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS is_combo BOOLEAN DEFAULT NULL;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT NULL;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS stock_out_date TEXT DEFAULT NULL;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS combo_items JSONB DEFAULT NULL;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS corner_id TEXT DEFAULT NULL;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS stock_out_mode TEXT DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_dishes_stock_out_mode'
      AND conrelid = 'public.dishes'::regclass
  ) THEN
    ALTER TABLE public.dishes
      ADD CONSTRAINT chk_dishes_stock_out_mode
      CHECK (stock_out_mode IS NULL OR stock_out_mode IN ('today', 'manual'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.orders (
  id TEXT PRIMARY KEY,
  created_at BIGINT NOT NULL,
  user_id TEXT,
  customer_name TEXT,
  customer_email TEXT,
  customer_phone TEXT,
  delivery_address TEXT,
  lat NUMERIC,
  lng NUMERIC,
  address_details JSONB,
  payment_method TEXT DEFAULT 'Cash on Delivery (COD)',
  payment_status TEXT DEFAULT 'Cash on Delivery',
  step_index INTEGER DEFAULT 0 NOT NULL,
  status TEXT DEFAULT 'accepted' NOT NULL,
  status_label TEXT DEFAULT 'Accepted' NOT NULL,
  eta TEXT,
  items_summary TEXT,
  items JSONB,
  total TEXT,
  pickup_code TEXT,
  assigned_rider_pin TEXT,
  assigned_rider_name TEXT,
  assigned_rider_phone TEXT,
  assigned_rider_vehicle TEXT,
  claimed_at BIGINT,
  delivered_at BIGINT,
  rider_assigned_at BIGINT,
  dropped_rider_pins JSONB DEFAULT '[]'::jsonb,
  rider_notes TEXT,
  cash_collected NUMERIC,
  dispatch_time TIMESTAMPTZ,
  cancellation_reason TEXT,
  tip_amount NUMERIC DEFAULT 0,
  is_paid_online BOOLEAN DEFAULT false,
  payment_gateway TEXT DEFAULT 'cashfree',
  cf_order_id TEXT,
  cf_payment_id TEXT,
  cf_payment_status TEXT,
  doorstep_upi BOOLEAN DEFAULT false,
  doorstep_upi_vpa TEXT,
  tracking_token UUID DEFAULT gen_random_uuid(),
  order_scope TEXT DEFAULT 'main_only',
  corner_statuses JSONB DEFAULT NULL,
  pickup_location_type TEXT DEFAULT 'smm_main',
  pickup_corner_id TEXT DEFAULT NULL,
  settled_corners JSONB DEFAULT '{}'::jsonb,
  inserted_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS rider_assigned_at BIGINT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dropped_rider_pins JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS rider_notes TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cash_collected NUMERIC;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS dispatch_time TIMESTAMPTZ;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS tip_amount NUMERIC DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS is_paid_online BOOLEAN DEFAULT false;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_gateway TEXT DEFAULT 'cashfree';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cf_order_id TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cf_payment_id TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cf_payment_status TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS doorstep_upi BOOLEAN DEFAULT false;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS doorstep_upi_vpa TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS tracking_token UUID DEFAULT gen_random_uuid();
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS order_scope TEXT DEFAULT 'main_only';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS corner_statuses JSONB DEFAULT NULL;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pickup_location_type TEXT DEFAULT 'smm_main';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pickup_corner_id TEXT DEFAULT NULL;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS settled_corners JSONB DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_order_scope'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_order_scope
      CHECK (order_scope IS NULL OR order_scope IN ('main_only', 'mixed', 'outside_only'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_pickup_location_type'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_pickup_location_type
      CHECK (pickup_location_type IS NULL OR pickup_location_type IN ('smm_main', 'outside_corner', 'multi_corner'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_orders_tracking_token ON public.orders(tracking_token);
CREATE INDEX IF NOT EXISTS idx_orders_created_at_desc ON public.orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_order_scope ON public.orders(order_scope);
CREATE INDEX IF NOT EXISTS idx_orders_ready_assigned
  ON public.orders (status, rider_assigned_at)
  WHERE status = 'ready_for_pickup' AND assigned_rider_pin IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.user_addresses (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  user_email TEXT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  tag TEXT DEFAULT 'Home',
  flat_no TEXT NOT NULL,
  area TEXT NOT NULL,
  city TEXT,
  pincode TEXT,
  lat NUMERIC,
  lng NUMERIC,
  distance_km NUMERIC,
  is_default BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.store_settings (
  id TEXT PRIMARY KEY,
  settings JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.riders (
  pin TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  vehicle TEXT DEFAULT '🏍️ Bike',
  status TEXT DEFAULT 'online',
  avatar TEXT DEFAULT '🏍️',
  avatar_img TEXT,
  cash_settled_at BIGINT,
  upi_vpa VARCHAR(64) DEFAULT NULL,
  bank_account_no VARCHAR(32) DEFAULT NULL,
  bank_ifsc VARCHAR(16) DEFAULT NULL,
  payout_method_pref VARCHAR(16) DEFAULT 'cash',
  earnings NUMERIC DEFAULT 0,
  trips INTEGER DEFAULT 0,
  payout_paid_at BIGINT,
  payout_amount_paid NUMERIC DEFAULT 0,
  cash_handover_status TEXT DEFAULT NULL,
  cash_handover_amount NUMERIC DEFAULT 0,
  cash_handover_requested_at BIGINT DEFAULT NULL,
  max_active_orders INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);

CREATE TABLE IF NOT EXISTS public.corners (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT DEFAULT '🏪',
  image TEXT DEFAULT '',
  location_label TEXT DEFAULT '',
  corner_type TEXT NOT NULL DEFAULT 'outside',
  pin_salt TEXT DEFAULT NULL,
  pin_hash TEXT DEFAULT NULL,
  is_enabled_by_kitchen BOOLEAN NOT NULL DEFAULT TRUE,
  is_open_by_corner BOOLEAN NOT NULL DEFAULT TRUE,
  lat NUMERIC DEFAULT NULL,
  lng NUMERIC DEFAULT NULL,
  address_label TEXT DEFAULT '',
  handover_mode TEXT NOT NULL DEFAULT 'auto',
  corner_only_delivery_mode TEXT NOT NULL DEFAULT 'free',
  corner_only_delivery_fee NUMERIC NOT NULL DEFAULT 0,
  offers_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  promo_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  promo_code TEXT DEFAULT NULL,
  promo_max_percent NUMERIC DEFAULT NULL,
  promo_max_amount NUMERIC DEFAULT NULL,
  coupon_bearer_mode TEXT NOT NULL DEFAULT 'main',
  dynamic_pricing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  dynamic_pricing_min_order NUMERIC DEFAULT NULL,
  dynamic_pricing_discount_pct NUMERIC DEFAULT NULL,
  default_software_fee NUMERIC NOT NULL DEFAULT 0,
  prep_min_mins INTEGER DEFAULT NULL,
  prep_max_mins INTEGER DEFAULT NULL,
  sort_order INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_corners_type CHECK (corner_type IN ('personal', 'outside')),
  CONSTRAINT chk_corners_handover_mode CHECK (handover_mode IN ('auto', 'always_main', 'always_direct')),
  CONSTRAINT chk_corners_delivery_mode CHECK (corner_only_delivery_mode IN ('free', 'fixed', 'rider_distance')),
  CONSTRAINT chk_corners_coupon_bearer_mode CHECK (coupon_bearer_mode IN ('main', 'split_50_50', 'corner'))
);

CREATE TABLE IF NOT EXISTS public.corner_dish_pricing (
  dish_id TEXT PRIMARY KEY REFERENCES public.dishes(id) ON DELETE CASCADE,
  corner_id TEXT NOT NULL REFERENCES public.corners(id) ON DELETE CASCADE,
  corner_price NUMERIC NOT NULL,
  owner_markup NUMERIC NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.corner_payouts (
  id TEXT PRIMARY KEY,
  corner_id TEXT NOT NULL REFERENCES public.corners(id) ON DELETE RESTRICT,
  period_from BIGINT DEFAULT NULL,
  period_to BIGINT DEFAULT NULL,
  order_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  order_count INTEGER NOT NULL DEFAULT 0,
  item_count INTEGER NOT NULL DEFAULT 0,
  corner_gross_sales NUMERIC NOT NULL DEFAULT 0,
  coupon_deduction NUMERIC NOT NULL DEFAULT 0,
  net_corner_share NUMERIC NOT NULL DEFAULT 0,
  owner_markup_earned NUMERIC NOT NULL DEFAULT 0,
  software_fee NUMERIC NOT NULL DEFAULT 0,
  net_paid NUMERIC NOT NULL DEFAULT 0,
  payment_method TEXT DEFAULT 'manual',
  notes TEXT DEFAULT '',
  paid_by TEXT DEFAULT 'owner',
  paid_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.cod_blocked_customers (
  block_key TEXT PRIMARY KEY,
  phone TEXT DEFAULT NULL,
  user_id TEXT DEFAULT NULL,
  customer_name TEXT DEFAULT NULL,
  reason TEXT NOT NULL DEFAULT 'COD blocked by restaurant management',
  source_order_id TEXT DEFAULT NULL,
  blocked_by_role TEXT NOT NULL DEFAULT 'admin',
  blocked_at BIGINT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  unblocked_by_role TEXT DEFAULT NULL,
  unblocked_at BIGINT DEFAULT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_cod_blocked_by_role CHECK (blocked_by_role IN ('admin', 'owner')),
  CONSTRAINT chk_cod_unblocked_by_role CHECK (unblocked_by_role IS NULL OR unblocked_by_role IN ('admin', 'owner'))
);

CREATE INDEX IF NOT EXISTS idx_categories_corner_id ON public.categories(corner_id);
CREATE INDEX IF NOT EXISTS idx_dishes_corner_id ON public.dishes(corner_id);
CREATE INDEX IF NOT EXISTS idx_corner_dish_pricing_corner_id ON public.corner_dish_pricing(corner_id);
CREATE INDEX IF NOT EXISTS idx_corner_payouts_corner_id ON public.corner_payouts(corner_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_cod_blocked_customers_active_phone
  ON public.cod_blocked_customers (phone)
  WHERE is_active = TRUE AND phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cod_blocked_customers_active_user_id
  ON public.cod_blocked_customers (user_id)
  WHERE is_active = TRUE AND user_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY (RLS) HARDENING
-- ----------------------------------------------------------------------------

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dishes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.riders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.corners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.corner_dish_pricing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.corner_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cod_blocked_customers ENABLE ROW LEVEL SECURITY;

-- Store Settings: Public read, service_role manage
DROP POLICY IF EXISTS "public_read_store_settings" ON public.store_settings;
DROP POLICY IF EXISTS "store_settings_public_read" ON public.store_settings;
DROP POLICY IF EXISTS "service_role_manage_store_settings" ON public.store_settings;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.store_settings FROM anon, public, authenticated;
GRANT SELECT ON TABLE public.store_settings TO anon, authenticated, public;
GRANT ALL ON TABLE public.store_settings TO service_role;
CREATE POLICY "store_settings_public_read" ON public.store_settings FOR SELECT USING (true);
CREATE POLICY "service_role_manage_store_settings" ON public.store_settings FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Categories: Public read, service_role manage
DROP POLICY IF EXISTS "public_read_categories" ON public.categories;
DROP POLICY IF EXISTS "categories_public_read" ON public.categories;
DROP POLICY IF EXISTS "service_role_manage_categories" ON public.categories;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.categories FROM anon, public, authenticated;
GRANT SELECT ON TABLE public.categories TO anon, authenticated, public;
GRANT ALL ON TABLE public.categories TO service_role;
CREATE POLICY "categories_public_read" ON public.categories FOR SELECT USING (true);
CREATE POLICY "service_role_manage_categories" ON public.categories FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Dishes: Public read, service_role manage
DROP POLICY IF EXISTS "public_read_dishes" ON public.dishes;
DROP POLICY IF EXISTS "dishes_public_read" ON public.dishes;
DROP POLICY IF EXISTS "service_role_manage_dishes" ON public.dishes;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.dishes FROM anon, public, authenticated;
GRANT SELECT ON TABLE public.dishes TO anon, authenticated, public;
GRANT ALL ON TABLE public.dishes TO service_role;
CREATE POLICY "dishes_public_read" ON public.dishes FOR SELECT USING (true);
CREATE POLICY "service_role_manage_dishes" ON public.dishes FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Orders: Strictly locked (no anon read/write; service_role manages)
DROP POLICY IF EXISTS "orders_select_owner_or_staff" ON public.orders;
DROP POLICY IF EXISTS "service_manage_orders" ON public.orders;
DROP POLICY IF EXISTS "service_role_manage_orders" ON public.orders;
REVOKE ALL ON TABLE public.orders FROM anon, public;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.orders FROM authenticated;
GRANT SELECT ON TABLE public.orders TO authenticated;
GRANT ALL ON TABLE public.orders TO service_role;
CREATE POLICY "orders_select_owner_or_staff" ON public.orders
  FOR SELECT TO authenticated
  USING (
    (auth.uid() IS NOT NULL AND auth.uid()::text = user_id)
    OR (auth.jwt() ->> 'email' IS NOT NULL AND LOWER(auth.jwt() ->> 'email') = LOWER(customer_email))
    OR (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'staff', 'rider', 'owner')
    OR auth.role() = 'service_role'
  );
CREATE POLICY "service_role_manage_orders" ON public.orders FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Riders: service_role only (protects PINs & payouts)
DROP POLICY IF EXISTS "service_role_manage_riders" ON public.riders;
REVOKE ALL ON TABLE public.riders FROM anon, authenticated, public;
GRANT ALL ON TABLE public.riders TO service_role;
CREATE POLICY "service_role_manage_riders" ON public.riders FOR ALL TO service_role USING (true) WITH CHECK (true);

-- User Addresses: owner/staff/service_role only
DROP POLICY IF EXISTS "owner_manage_user_addresses" ON public.user_addresses;
REVOKE ALL ON TABLE public.user_addresses FROM anon, public;
GRANT ALL ON TABLE public.user_addresses TO authenticated, service_role;
CREATE POLICY "owner_manage_user_addresses" ON public.user_addresses
  FOR ALL USING (
    (auth.uid() IS NOT NULL AND auth.uid()::text = user_id)
    OR (auth.jwt() ->> 'email' IS NOT NULL AND auth.jwt() ->> 'email' = user_email)
    OR (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'staff', 'rider', 'owner')
    OR auth.role() = 'service_role'
  ) WITH CHECK (
    (auth.uid() IS NOT NULL AND auth.uid()::text = user_id)
    OR (auth.jwt() ->> 'email' IS NOT NULL AND auth.jwt() ->> 'email' = user_email)
    OR (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'staff', 'rider', 'owner')
    OR auth.role() = 'service_role'
  );

-- Corners, Corner Pricing, Corner Payouts & COD Blocks: service_role only
DROP POLICY IF EXISTS "service_role_manage_corners" ON public.corners;
REVOKE ALL ON TABLE public.corners FROM anon, authenticated, public;
GRANT ALL ON TABLE public.corners TO service_role;
CREATE POLICY "service_role_manage_corners" ON public.corners FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_manage_corner_dish_pricing" ON public.corner_dish_pricing;
REVOKE ALL ON TABLE public.corner_dish_pricing FROM anon, authenticated, public;
GRANT ALL ON TABLE public.corner_dish_pricing TO service_role;
CREATE POLICY "service_role_manage_corner_dish_pricing" ON public.corner_dish_pricing FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_manage_corner_payouts" ON public.corner_payouts;
REVOKE ALL ON TABLE public.corner_payouts FROM anon, authenticated, public;
GRANT ALL ON TABLE public.corner_payouts TO service_role;
CREATE POLICY "service_role_manage_corner_payouts" ON public.corner_payouts FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role_manage_cod_blocked_customers" ON public.cod_blocked_customers;
REVOKE ALL ON TABLE public.cod_blocked_customers FROM anon, authenticated, public;
GRANT ALL ON TABLE public.cod_blocked_customers TO service_role;
CREATE POLICY "service_role_manage_cod_blocked_customers" ON public.cod_blocked_customers FOR ALL TO service_role USING (true) WITH CHECK (true);

-- ----------------------------------------------------------------------------
-- 3. INTEGRITY TRIGGERS & SECURITY DEFINER RPCS
-- ----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.verify_rider_pin(TEXT);

CREATE OR REPLACE FUNCTION public.track_guest_order(p_order_id TEXT, p_tracking_token UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  clean_id TEXT;
  o RECORD;
BEGIN
  IF p_order_id IS NULL OR p_tracking_token IS NULL THEN
    RETURN NULL;
  END IF;

  clean_id := regexp_replace(trim(p_order_id), '^#+', '');

  SELECT id, created_at, status, status_label, step_index, eta,
         items_summary, items, total, delivery_address,
         payment_method, payment_status, is_paid_online,
         cf_order_id, cf_payment_status, doorstep_upi,
         pickup_code, assigned_rider_name, assigned_rider_phone,
         assigned_rider_vehicle, delivered_at, cancellation_reason,
         order_scope, corner_statuses, pickup_location_type, pickup_corner_id
  INTO o
  FROM public.orders
  WHERE (id = clean_id OR id = ('#' || clean_id))
    AND tracking_token = p_tracking_token
  LIMIT 1;

  IF o.id IS NULL THEN
    RETURN NULL;
  END IF;

  RETURN to_jsonb(o);
END;
$$;

GRANT EXECUTE ON FUNCTION public.track_guest_order(TEXT, UUID) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.cancel_guest_order(p_order_id TEXT, p_tracking_token UUID, p_reason TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  clean_id TEXT;
  curr_status TEXT;
  rows_updated INT;
BEGIN
  IF p_order_id IS NULL OR p_tracking_token IS NULL THEN
    RETURN FALSE;
  END IF;

  clean_id := regexp_replace(trim(p_order_id), '^#+', '');

  SELECT status INTO curr_status
  FROM public.orders
  WHERE (id = clean_id OR id = ('#' || clean_id))
    AND tracking_token = p_tracking_token;

  IF curr_status IS NULL THEN
    RETURN FALSE;
  END IF;

  IF curr_status NOT IN ('pending', 'accepted') THEN
    RAISE EXCEPTION 'Order cannot be cancelled once kitchen preparation has begun';
  END IF;

  UPDATE public.orders
  SET status = 'cancelled',
      status_label = 'Cancelled',
      step_index = -1,
      cancellation_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Cancelled by customer')
  WHERE (id = clean_id OR id = ('#' || clean_id))
    AND tracking_token = p_tracking_token;

  GET DIAGNOSTICS rows_updated = ROW_COUNT;
  RETURN rows_updated > 0;
END;
$$;

GRANT EXECUTE ON FUNCTION public.cancel_guest_order(TEXT, UUID, TEXT) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.prevent_order_status_reversal()
RETURNS TRIGGER AS $$
DECLARE
  old_rank INT := 0;
  new_rank INT := 0;
BEGIN
  IF current_setting('app.allow_order_deletion', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'cancelled' THEN
    IF OLD.status = 'ready_for_pickup' THEN
      IF NULLIF(trim(NEW.cancellation_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Cancellation reason is required to cancel an order ready for pickup';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.status IN ('cooking', 'on_the_way', 'delivered', 'undelivered') THEN
      RAISE EXCEPTION 'Cannot cancel order once kitchen preparation has begun (% to %)', OLD.status, NEW.status;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'delivered' AND NEW.status != 'delivered' THEN
    RAISE EXCEPTION 'Cannot modify an order that has already been delivered.';
  END IF;
  IF OLD.status = 'undelivered' AND NEW.status != 'undelivered' THEN
    RAISE EXCEPTION 'Cannot modify an order that was marked undelivered.';
  END IF;
  IF OLD.status = 'cancelled' AND NEW.status != 'cancelled' THEN
    RAISE EXCEPTION 'Cannot reactivate an order that was cancelled.';
  END IF;

  CASE OLD.status
    WHEN 'pending' THEN old_rank := 0;
    WHEN 'accepted' THEN old_rank := 1;
    WHEN 'cooking' THEN old_rank := 2;
    WHEN 'ready_for_pickup' THEN old_rank := 3;
    WHEN 'on_the_way' THEN old_rank := 4;
    WHEN 'delivered' THEN old_rank := 5;
    WHEN 'undelivered' THEN old_rank := 5;
    ELSE old_rank := 0;
  END CASE;

  CASE NEW.status
    WHEN 'pending' THEN new_rank := 0;
    WHEN 'accepted' THEN new_rank := 1;
    WHEN 'cooking' THEN new_rank := 2;
    WHEN 'ready_for_pickup' THEN new_rank := 3;
    WHEN 'on_the_way' THEN new_rank := 4;
    WHEN 'delivered' THEN new_rank := 5;
    WHEN 'undelivered' THEN new_rank := 5;
    ELSE new_rank := 0;
  END CASE;

  IF new_rank < old_rank THEN
    RAISE EXCEPTION 'Order status cannot be reversed from % (rank %) to % (rank %).', OLD.status, old_rank, NEW.status, new_rank;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_order_status_reversal ON public.orders;
CREATE TRIGGER trg_prevent_order_status_reversal
  BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_order_status_reversal();

CREATE OR REPLACE FUNCTION public.prevent_order_financial_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role TEXT := auth.role();
  v_old_rank INT := 0;
  v_new_rank INT := 0;
BEGIN
  IF v_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF OLD.status IN ('delivered', 'undelivered', 'cancelled') THEN
    RAISE EXCEPTION 'Order % is in terminal status (%) and cannot be modified.', OLD.id, OLD.status;
  END IF;

  IF (OLD.total IS NOT NULL AND NEW.total IS DISTINCT FROM OLD.total)
     OR (OLD.items IS NOT NULL AND NEW.items IS DISTINCT FROM OLD.items)
     OR (OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id) THEN
    RAISE EXCEPTION 'Order financial totals and items are immutable after creation.';
  END IF;

  IF (OLD.customer_phone IS NOT NULL AND NEW.customer_phone IS DISTINCT FROM OLD.customer_phone)
     OR (OLD.customer_name IS NOT NULL AND NEW.customer_name IS DISTINCT FROM OLD.customer_name)
     OR (OLD.customer_email IS NOT NULL AND NEW.customer_email IS DISTINCT FROM OLD.customer_email)
     OR (OLD.delivery_address IS NOT NULL AND NEW.delivery_address IS DISTINCT FROM OLD.delivery_address)
     OR (OLD.pickup_code IS NOT NULL AND NEW.pickup_code IS DISTINCT FROM OLD.pickup_code) THEN
    RAISE EXCEPTION 'Customer delivery information and pickup code are immutable after order placement.';
  END IF;

  IF (NEW.is_paid_online IS DISTINCT FROM OLD.is_paid_online)
     OR (NEW.cf_payment_status IS DISTINCT FROM OLD.cf_payment_status)
     OR (NEW.payment_status IS DISTINCT FROM OLD.payment_status) THEN
    RAISE EXCEPTION 'Unauthorized payment modification.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_order_financial_tampering ON public.orders;
CREATE TRIGGER trg_prevent_order_financial_tampering
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_order_financial_tampering();

CREATE OR REPLACE FUNCTION public.prevent_order_deletion()
RETURNS TRIGGER AS $$
BEGIN
  IF current_setting('app.allow_order_deletion', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Orders cannot be deleted: Orders are permanent financial and audit records.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_order_deletion ON public.orders;
CREATE TRIGGER trg_prevent_order_deletion
  BEFORE DELETE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_order_deletion();

CREATE OR REPLACE FUNCTION public.clear_all_orders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted_count integer;
BEGIN
  PERFORM set_config('app.allow_order_deletion', 'on', true);
  DELETE FROM public.orders WHERE id IS NOT NULL;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_all_orders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_all_orders() TO service_role;

CREATE OR REPLACE FUNCTION public.delete_category_cascade(
    p_category_id TEXT,
    p_category_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_target_key TEXT;
    v_matched_id TEXT;
    v_dishes_deleted INT := 0;
    v_categories_deleted INT := 0;
BEGIN
    IF p_category_id IS NULL OR TRIM(p_category_id) = '' THEN
        RAISE EXCEPTION 'Category ID is required';
    END IF;

    v_target_key := COALESCE(NULLIF(TRIM(p_category_key), ''), p_category_id);

    SELECT id INTO v_matched_id
    FROM public.categories
    WHERE id = p_category_id OR id = v_target_key
    LIMIT 1
    FOR UPDATE;

    IF v_matched_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'not_found', true,
            'error', 'Category not found in database',
            'dishes_deleted', 0,
            'categories_deleted', 0
        );
    END IF;

    WITH deleted_dishes AS (
        DELETE FROM public.dishes
        WHERE category = v_target_key OR category = p_category_id OR category = v_matched_id
        RETURNING id
    )
    SELECT COUNT(*) INTO v_dishes_deleted FROM deleted_dishes;

    DELETE FROM public.categories WHERE id = v_matched_id;
    v_categories_deleted := 1;

    RETURN jsonb_build_object(
        'success', true,
        'category_id', v_matched_id,
        'dishes_deleted', v_dishes_deleted,
        'categories_deleted', v_categories_deleted
    );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_category_cascade(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_category_cascade(TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.rider_assign_or_claim_order(
  p_action TEXT,
  p_order_id TEXT,
  p_rider_pin TEXT,
  p_rider_name TEXT DEFAULT NULL,
  p_rider_phone TEXT DEFAULT NULL,
  p_rider_vehicle TEXT DEFAULT 'Bike',
  p_eta TEXT DEFAULT NULL,
  p_within_counter_zone BOOLEAN DEFAULT FALSE,
  p_is_rider BOOLEAN DEFAULT TRUE,
  p_now_ms BIGINT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now_ms BIGINT := COALESCE(p_now_ms, FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT);
  v_clean_id TEXT := REGEXP_REPLACE(COALESCE(p_order_id, ''), '^#', '');
  v_order public.orders%ROWTYPE;
  v_max_allowed INTEGER := 1;
  v_rider_max INTEGER;
  v_existing_pin TEXT;
  v_assigned_at BIGINT := 0;
  v_other_active_count INTEGER := 0;
  v_otw_count INTEGER := 0;
  v_first_otw_id TEXT;
  v_all_recent_pickup BOOLEAN := FALSE;
  v_details JSONB;
  v_updated public.orders%ROWTYPE;
BEGIN
  IF p_rider_pin IS NOT NULL AND TRIM(p_rider_pin) <> '' THEN
    PERFORM pg_advisory_xact_lock(hashtext('rider_cap_' || TRIM(p_rider_pin)));

    SELECT max_active_orders INTO v_rider_max
    FROM public.riders
    WHERE pin = TRIM(p_rider_pin)
    FOR UPDATE;

    IF v_rider_max IS NOT NULL THEN
      v_max_allowed := GREATEST(1, LEAST(4, v_rider_max));
    END IF;
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = v_clean_id OR id = ('#' || v_clean_id)
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 404, 'error', 'Order not found');
  END IF;

  v_existing_pin := COALESCE(TRIM(v_order.assigned_rider_pin), '');

  IF p_action = 'assign_order' THEN
    IF p_rider_pin IS NOT NULL AND v_order.dropped_rider_pins IS NOT NULL AND jsonb_typeof(v_order.dropped_rider_pins) = 'array' THEN
      IF EXISTS (
        SELECT 1
        FROM jsonb_array_elements(v_order.dropped_rider_pins) elem
        WHERE (elem->>'pin') = TRIM(p_rider_pin)
          AND (v_now_ms - COALESCE((elem->>'droppedAt')::BIGINT, 0)) < 180000
      ) THEN
        RETURN jsonb_build_object(
          'ok', false,
          'http_status', 409,
          'error', 'Rider recently released this order. Please wait 3 minutes before re-claiming.'
        );
      END IF;
    END IF;

    IF v_existing_pin <> '' AND v_existing_pin <> COALESCE(TRIM(p_rider_pin), '') THEN
      v_assigned_at := COALESCE(
        v_order.rider_assigned_at,
        FLOOR(COALESCE(NULLIF(v_order.address_details->>'riderAssignedAt', ''), '0')::NUMERIC)::BIGINT,
        0
      );

      IF NOT (
        v_order.status = 'ready_for_pickup'
        AND v_assigned_at > 0
        AND (v_now_ms - v_assigned_at) > 900000
      ) THEN
        RETURN jsonb_build_object(
          'ok', false,
          'http_status', 409,
          'error', 'Order is already accepted by another rider',
          'claimedBy', v_order.assigned_rider_name
        );
      END IF;
    END IF;

    IF v_order.status <> 'ready_for_pickup' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'http_status', 400,
        'error', format('Order is not ready for pickup (current status: %s)', v_order.status)
      );
    END IF;

    IF COALESCE(TRIM(p_rider_pin), '') <> '' AND v_existing_pin <> TRIM(p_rider_pin) THEN
      SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE status = 'on_the_way'),
        MIN(id) FILTER (WHERE status = 'on_the_way'),
        COALESCE(
          BOOL_AND(
            CASE WHEN status = 'on_the_way' THEN
              (FLOOR(COALESCE(NULLIF(address_details->>'pickedUpAt', ''), '0')::NUMERIC)::BIGINT > 0
                AND (v_now_ms - FLOOR(COALESCE(NULLIF(address_details->>'pickedUpAt', ''), '0')::NUMERIC)::BIGINT) <= 180000)
            ELSE TRUE END
          ),
          FALSE
        )
      INTO v_other_active_count, v_otw_count, v_first_otw_id, v_all_recent_pickup
      FROM public.orders
      WHERE assigned_rider_pin = TRIM(p_rider_pin)
        AND status IN ('on_the_way', 'ready_for_pickup', 'cooking', 'accepted')
        AND REGEXP_REPLACE(id, '^#', '') <> v_clean_id;

      IF v_otw_count > 0 THEN
        IF NOT (v_max_allowed > 1 AND v_other_active_count < v_max_allowed AND (COALESCE(p_within_counter_zone, FALSE) OR v_all_recent_pickup)) THEN
          RETURN jsonb_build_object(
            'ok', false,
            'http_status', 409,
            'code', 'ACTIVE_ORDER_LIMIT',
            'error', format('Rider already has an active order (%s) on the way. Complete current delivery before accepting another order.', COALESCE(v_first_otw_id, ''))
          );
        END IF;
      END IF;

      IF v_other_active_count >= v_max_allowed THEN
        RETURN jsonb_build_object(
          'ok', false,
          'http_status', 409,
          'code', 'ACTIVE_ORDER_LIMIT',
          'error', format('Rider has reached the active order limit (%s). Complete existing order(s) first.', v_max_allowed)
        );
      END IF;
    END IF;

    v_details := COALESCE(v_order.address_details, '{}'::jsonb) || jsonb_build_object(
      'riderPickupStage', 'going_to_restaurant',
      'riderAssignedAt', v_now_ms
    );

    UPDATE public.orders
    SET status_label = 'Rider Going to Restaurant',
        eta = COALESCE(NULLIF(TRIM(p_eta), ''), NULLIF(TRIM(v_order.eta), ''), 'Heading to Restaurant'),
        assigned_rider_pin = NULLIF(TRIM(p_rider_pin), ''),
        assigned_rider_name = NULLIF(TRIM(p_rider_name), ''),
        assigned_rider_phone = NULLIF(TRIM(p_rider_phone), ''),
        assigned_rider_vehicle = COALESCE(NULLIF(TRIM(p_rider_vehicle), ''), 'Bike'),
        rider_assigned_at = v_now_ms,
        address_details = v_details
    WHERE id = v_order.id
    RETURNING * INTO v_updated;

    RETURN jsonb_build_object('ok', true, 'http_status', 200, 'order', to_jsonb(v_updated));
  END IF;

  IF p_action = 'claim_order' THEN
    IF p_is_rider THEN
      IF v_existing_pin <> '' AND v_existing_pin <> COALESCE(TRIM(p_rider_pin), '') THEN
        RETURN jsonb_build_object(
          'ok', false,
          'http_status', 409,
          'error', 'Order is already claimed by another rider',
          'claimedBy', v_order.assigned_rider_name
        );
      END IF;

      IF NOT (v_existing_pin <> '' AND v_existing_pin = COALESCE(TRIM(p_rider_pin), '') AND v_order.status = 'on_the_way') THEN
        IF v_order.status <> 'ready_for_pickup' AND NOT (v_order.status = 'on_the_way' AND v_existing_pin = '') THEN
          RETURN jsonb_build_object(
            'ok', false,
            'http_status', 400,
            'error', format('Order is not ready for pickup (current status: %s). Food must be ready on counter before claim.', v_order.status)
          );
        END IF;

        IF COALESCE(TRIM(p_rider_pin), '') <> '' THEN
          SELECT COUNT(*), MIN(id)
          INTO v_otw_count, v_first_otw_id
          FROM public.orders
          WHERE assigned_rider_pin = TRIM(p_rider_pin)
            AND status = 'on_the_way'
            AND REGEXP_REPLACE(id, '^#', '') <> v_clean_id;

          IF v_otw_count >= v_max_allowed THEN
            RETURN jsonb_build_object(
              'ok', false,
              'http_status', 409,
              'code', 'ACTIVE_ORDER_LIMIT',
              'error', format('Rider already has an active order (%s) on the way. Complete current delivery before claiming another order.', COALESCE(v_first_otw_id, ''))
            );
          END IF;
        END IF;
      END IF;
    END IF;

    v_details := COALESCE(v_order.address_details, '{}'::jsonb) || jsonb_build_object(
      'riderPickupStage', 'picked_up',
      'pickedUpAt', v_now_ms
    );

    UPDATE public.orders
    SET status = 'on_the_way',
        step_index = 3,
        status_label = 'Rider is on the Way Towards You',
        assigned_rider_pin = NULLIF(TRIM(p_rider_pin), ''),
        assigned_rider_name = NULLIF(TRIM(p_rider_name), ''),
        assigned_rider_phone = NULLIF(TRIM(p_rider_phone), ''),
        assigned_rider_vehicle = COALESCE(NULLIF(TRIM(p_rider_vehicle), ''), 'Bike'),
        address_details = v_details
    WHERE id = v_order.id
    RETURNING * INTO v_updated;

    RETURN jsonb_build_object('ok', true, 'http_status', 200, 'order', to_jsonb(v_updated));
  END IF;

  RETURN jsonb_build_object('ok', false, 'http_status', 400, 'error', 'Unsupported rider order action');
END;
$$;

REVOKE ALL ON FUNCTION public.rider_assign_or_claim_order(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rider_assign_or_claim_order(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BIGINT) TO service_role;

-- ----------------------------------------------------------------------------
-- 4. ENABLE REALTIME
-- ----------------------------------------------------------------------------

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.categories; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.dishes; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.orders; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.store_settings; EXCEPTION WHEN others THEN NULL; END;
END $$;

-- ----------------------------------------------------------------------------
-- 5. SEED SMM TAJ IMPERIA STORE SETTINGS, CATEGORIES, MENU & RIDERS
-- ----------------------------------------------------------------------------

INSERT INTO public.store_settings (id, settings)
VALUES (
  'restaurant_config',
  '{
    "restaurantName": "SMM Taj Imperia",
    "branch": "SMM Taj Imperia • Ramanagara",
    "address": "#20/4283, Old BM Road, Opp. Railway Station, Ramanagara, Karnataka 562159",
    "phone": "+91 78297 42661",
    "supportEmail": "support@smmtajimperia.foodbliz.in",
    "storeLat": 12.7214574,
    "storeLng": 77.2829333,
    "storeOpen": true,
    "openTime": "11:00 AM",
    "closeTime": "11:30 PM",
    "isRushPaused": false,
    "pauseUntil": 0,
    "pauseReason": "",
    "freeDeliveryEnabled": true,
    "freeDeliveryThreshold": 349,
    "deliveryFeeStandard": 35,
    "deliveryRadiusKm": 7,
    "minOrderValue": 0,
    "offerActive": true,
    "offerCode": "TAJ15",
    "offerPromoCode": "TAJ15",
    "offerMinOrder": 299,
    "offerDiscountType": "percent",
    "offerDiscountPercent": 15,
    "offerFreeDelivery": false,
    "freeDeliveryPromoCode": "FREETAJ",
    "freeDeliveryPromoMinOrder": 349,
    "unlockedDealsEnabled": false,
    "unlockedDealsMinOrder": 299,
    "unlockedDealsDiscountPct": 15,
    "kitchenPrepMinMins": 15,
    "kitchenPrepMaxMins": 20,
    "returnStockEveryDay": false,
    "cashfreeEnabled": false
  }'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.categories (id, name, emoji, slug, subtitle, image, tint, sort_order)
VALUES
  ('royal-bowls', 'Royal Bowls', '👑', 'royal-bowls', 'Balanced saffron & grain chef bowls', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/hero-taj.jpg', '#F4EAE6', 1),
  ('fresh-harvest', 'Fresh Bowls', '🥗', 'fresh-harvest', 'Crisp garden greens & warm proteins', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/bowl-harvest.jpg', '#E8F1EC', 2),
  ('charcoal-grill', 'Grills', '🔥', 'charcoal-grill', 'Live charcoal skewers & platters', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/grill-platter.jpg', '#F8EDE4', 3),
  ('dum-biryani', 'Dum Biryani', '🍚', 'dum-biryani', 'Slow-steamed aged basmati pots', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/nizami-biryani.jpg', '#F5ECE2', 4),
  ('artisan-wraps', 'Wraps & Naan', '🌯', 'artisan-wraps', 'Tandoor melts & folded flatbreads', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/wrap-melt.jpg', '#F4EDE9', 5),
  ('desserts', 'Desserts', '🍮', 'desserts', 'Saffron tres leches & rose sweets', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/dessert-saffron.jpg', '#FAEEEA', 6),
  ('coolers', 'Coolers', '🥤', 'coolers', 'Craft shikanji & cardamom lassi', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/cooler-drinks.jpg', '#EAF3EE', 7)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.dishes (
  id, name, category, category_name, short_desc, description, price, time, calories, carbs, protein, fats,
  badge, diet, rating, tint, image, portions, spice_levels, ingredients, instructions, in_stock, sort_order
)
VALUES
  (
    'taj-royal-shahi-bowl', 'Taj Royal Shahi Bowl', 'royal-bowls', 'Royal Bowls',
    'Saffron rice, charred tikka, avocado & pomegranate glaze',
    'Our flagship signature bowl combining aromatic Kashmiri saffron rice, smoky charcoal chicken tikka, creamy sliced avocado, ruby pomegranate seeds, and roasted herb dressing.',
    349, '18 Min', '485 Kcal', '52g Carbs', '38g Protein', '16g Fats',
    'Signature', 'Non-Veg', '4.9', '#F5EAE7', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/hero-taj.jpg',
    '[{"id":"regular","label":"Regular Chef Bowl","delta":0},{"id":"royal","label":"Royal Double Protein","delta":110}]'::jsonb,
    '["Mild Herb","Balanced Taj","Smoky Pepper"]'::jsonb,
    '[{"id":"ing-saffron-rice","name":"Kashmiri Saffron Rice","defaultQty":1,"icon":"🍚","extraPrice":0},{"id":"ing-tikka","name":"Charcoal Chicken Tikka","defaultQty":1,"icon":"🍗","extraPrice":70},{"id":"ing-avocado","name":"Hass Avocado Slices","defaultQty":1,"icon":"🥑","extraPrice":55},{"id":"ing-pomegranate","name":"Ruby Pomegranate & Herbs","defaultQty":1,"icon":"🌿","extraPrice":30},{"id":"ing-garlic-drizzle","name":"Whipped Garlic Tahini","defaultQty":1,"icon":"🥣","extraPrice":35}]'::jsonb,
    '["Slow-marinated chicken char-grilled over live fruitwood embers for 12 minutes.","Layered over warm saffron-infused basmati and finished with cold-pressed herb oil.","Packed in compostable heat-lock bowls with chilled dressing on the side."]'::jsonb,
    true, 1
  ),
  (
    'harvest-herb-paneer-bowl', 'Harvest Herb Paneer Bowl', 'fresh-harvest', 'Fresh Bowls',
    'Charred malai paneer, quinoa, broccoli & mint tahini',
    'Wholesome vegetarian powerhouse with flame-kissed paneer medallions, tri-color quinoa, blistered broccoli florets, pickled shallots, cucumber ribbons, and creamy mint tahini.',
    289, '15 Min', '420 Kcal', '44g Carbs', '29g Protein', '14g Fats',
    'Fresh Pick', 'Veg', '4.9', '#EAF2EE', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/bowl-harvest.jpg',
    '[{"id":"regular","label":"Single Harvest Bowl","delta":0},{"id":"protein-plus","label":"Extra Paneer + Quinoa","delta":85}]'::jsonb,
    '["Garden Mild","Zesty Herb","Cracked Chili"]'::jsonb,
    '[{"id":"ing-paneer","name":"Charred Malai Paneer","defaultQty":1,"icon":"🧀","extraPrice":65},{"id":"ing-quinoa","name":"Herbed Tri-Color Quinoa","defaultQty":1,"icon":"🌾","extraPrice":0},{"id":"ing-broccoli","name":"Flame-Blistered Broccoli","defaultQty":1,"icon":"🥦","extraPrice":35},{"id":"ing-pickled-onion","name":"Sumac Pickled Shallots","defaultQty":1,"icon":"🧅","extraPrice":20},{"id":"ing-mint-tahini","name":"Fresh Mint Tahini Drizzle","defaultQty":1,"icon":"🌿","extraPrice":30}]'::jsonb,
    '["Cottage cheese blocks pressed fresh daily and seared with cracked coriander.","Tossed lightly with lemon zest, baby greens, and micro-basil right before dispatch."]'::jsonb,
    true, 2
  ),
  (
    'charcoal-tikka-platter', 'Charcoal Tikka Platter', 'charcoal-grill', 'Grills',
    'Smoked skewers, blistered tomatoes & saffron rice',
    'Generous chef grill platter featuring two charcoal-glazed tikka skewers, blistered cherry tomatoes, charred lime, mint-coriander chutney, and fragrant jeera saffron rice.',
    399, '22 Min', '560 Kcal', '48g Carbs', '44g Protein', '20g Fats',
    'Chef''s Grill', 'Non-Veg', '4.8', '#F8EDE4', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/grill-platter.jpg',
    '[{"id":"solo","label":"Solo Grill Plate","delta":0},{"id":"feast","label":"Double Skewer Feast","delta":150}]'::jsonb,
    '["Classic Charcoal","Pepper Masala","Fiery Taj"]'::jsonb,
    '[{"id":"ing-skewers","name":"Charcoal Tikka Skewers","defaultQty":2,"icon":"🍢","extraPrice":90},{"id":"ing-jeera-rice","name":"Saffron Jeera Rice","defaultQty":1,"icon":"🍚","extraPrice":0},{"id":"ing-chutney","name":"Stone-Ground Mint Chutney","defaultQty":1,"icon":"🥣","extraPrice":25},{"id":"ing-naan-bites","name":"Warm Butter Naan Strips","defaultQty":1,"icon":"🫓","extraPrice":45}]'::jsonb,
    '["Marinated 8 hours in hung yogurt, roasted cumin, and cold-pressed mustard oil.","Finished over glowing charcoal embers for crisp edges and tender centers."]'::jsonb,
    true, 3
  ),
  (
    'nizami-lamb-dum-biryani', 'Nizami Lamb Dum Biryani', 'dum-biryani', 'Dum Biryani',
    'Slow-cooked lamb, saffron basmati & crispy shallots',
    'Aged long-grain basmati layered with succulent slow-braised lamb, caramelized shallots, golden cashews, Kashmiri saffron milk, and house cucumber-mint raita.',
    429, '20 Min', '640 Kcal', '64g Carbs', '39g Protein', '22g Fats',
    'Bestseller', 'Non-Veg', '5.0', '#F4EAE2', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/nizami-biryani.jpg',
    '[{"id":"handi","label":"Signature Clay Handi","delta":0},{"id":"family","label":"Royal Family Pot (Serves 2)","delta":290}]'::jsonb,
    '["Nizami Mild","Traditional Taj","Pepper Spicy"]'::jsonb,
    '[{"id":"ing-lamb","name":"Braised Lamb Cuts","defaultQty":1,"icon":"🍖","extraPrice":120},{"id":"ing-birista","name":"Crispy Caramelized Onions","defaultQty":1,"icon":"🧅","extraPrice":25},{"id":"ing-raita","name":"Cool Cucumber Mint Raita","defaultQty":1,"icon":"🥛","extraPrice":35},{"id":"ing-egg","name":"Spiced Roast Boiled Egg","defaultQty":0,"icon":"🥚","extraPrice":30}]'::jsonb,
    '["Sealed in a heavy copper pot (dum) so meat juices infuse every saffron rice grain.","Served piping hot with chilled toasted-cumin raita and caramelized cashews."]'::jsonb,
    true, 4
  ),
  (
    'green-goddess-avocado-bowl', 'Emerald Avocado Crunch Bowl', 'fresh-harvest', 'Fresh Bowls',
    'Crisp garden greens, edamame, sesame & citrus herb',
    'Vibrant clean-eating bowl inspired by coastal kitchens: baby spinach, charred corn, smashed avocado, crunchy roasted chickpeas, and bright lemon-basil vinaigrette.',
    269, '14 Min', '355 Kcal', '38g Carbs', '18g Protein', '15g Fats',
    'Light & Crisp', 'Veg', '4.8', '#EBF3EE', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/bowl-harvest.jpg',
    '[{"id":"regular","label":"Regular Fresh Bowl","delta":0},{"id":"with-chicken","label":"Add Herb Grilled Chicken","delta":85}]'::jsonb,
    '["Citrus Herb","Cracked Pepper","Chili Lime"]'::jsonb,
    '[{"id":"ing-avocado-2","name":"Fresh Sliced Avocado","defaultQty":1,"icon":"🥑","extraPrice":55},{"id":"ing-chickpeas","name":"Spiced Crispy Chickpeas","defaultQty":1,"icon":"🫘","extraPrice":30},{"id":"ing-greens","name":"Hydroponic Baby Greens","defaultQty":1,"icon":"🥬","extraPrice":0},{"id":"ing-feta","name":"Crumbled Herb Feta","defaultQty":1,"icon":"🧀","extraPrice":45}]'::jsonb,
    '["Greens are triple-washed in chilled filtered water for maximum crispness.","Citrus basil emulsion packed separately so every bite stays crunchy."]'::jsonb,
    true, 5
  ),
  (
    'truffle-garlic-naan-melt', 'Truffle Garlic Naan Wrap', 'artisan-wraps', 'Wraps & Naan',
    'Folded clay-oven naan, spiced pulled chicken & herb aioli',
    'Pillowy blistered garlic naan folded around smoky pulled tikka, pickled cucumbers, crisp lettuce, and roasted garlic-truffle aioli.',
    249, '14 Min', '430 Kcal', '46g Carbs', '28g Protein', '14g Fats',
    'Quick Bite', 'Non-Veg', '4.8', '#F5EDE9', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/wrap-melt.jpg',
    '[{"id":"single","label":"Single Folded Wrap","delta":0},{"id":"combo","label":"Wrap + Rose Cooler Combo","delta":95}]'::jsonb,
    '["Garlic Mild","Classic Taj","Hot Harissa"]'::jsonb,
    '[{"id":"ing-naan","name":"Blistered Butter Garlic Naan","defaultQty":1,"icon":"🫓","extraPrice":0},{"id":"ing-aioli","name":"Truffle Garlic Aioli","defaultQty":1,"icon":"🧄","extraPrice":35},{"id":"ing-slaw","name":"Crisp Pickled Cucumber Slaw","defaultQty":1,"icon":"🥒","extraPrice":20}]'::jsonb,
    '["Hand-stretched dough baked to order inside our 450°C clay tandoor.","Wrapped in breathable parchment to preserve tandoor crust crispness."]'::jsonb,
    true, 6
  ),
  (
    'smoked-malabar-bowl', 'Malabar Pepper Feast Bowl', 'royal-bowls', 'Royal Bowls',
    'Cracked black pepper roast, coconut rice & curry leaf',
    'Aromatic coastal fusion bowl pairing slow-roasted black pepper strips with toasted curry leaves, fragrant coconut-herb rice, and crispy shallots.',
    339, '18 Min', '510 Kcal', '49g Carbs', '36g Protein', '18g Fats',
    'Spicy Kick', 'Non-Veg', '4.9', '#F3EAE6', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/hero-taj.jpg',
    '[{"id":"regular","label":"Regular Bowl","delta":0},{"id":"large","label":"Feast Bowl","delta":100}]'::jsonb,
    '["Pepper Warm","Authentic Malabar","Extra Cracked Pepper"]'::jsonb,
    '[{"id":"ing-pepper-roast","name":"Malabar Pepper Roast","defaultQty":1,"icon":"🌶️","extraPrice":75},{"id":"ing-coconut-rice","name":"Curry Leaf Rice","defaultQty":1,"icon":"🍚","extraPrice":0},{"id":"ing-appam-crisp","name":"Crispy Rice Lace Chips","defaultQty":1,"icon":"🍘","extraPrice":30}]'::jsonb,
    '["Tellicherry peppercorns freshly dry-toasted and stone-crushed per batch.","Balanced with cooling toasted coconut flakes and fresh lime."]'::jsonb,
    true, 7
  ),
  (
    'charred-paneer-skewers', 'Zafrani Paneer Grill Plate', 'charcoal-grill', 'Grills',
    'Saffron-yogurt glazed paneer skewers & herb couscous',
    'Artisanal skewers of saffron-marinated cottage cheese, sweet bell peppers, and smoky onions served beside lemon-herb grain pilaf and mint glaze.',
    309, '17 Min', '445 Kcal', '40g Carbs', '26g Protein', '18g Fats',
    'Veg Grill', 'Veg', '4.8', '#F7EEE6', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/grill-platter.jpg',
    '[{"id":"solo","label":"Solo Grill Plate","delta":0},{"id":"duo","label":"Sharing Platter","delta":130}]'::jsonb,
    '["Saffron Mild","Tangy Chaat","Smoky Chili"]'::jsonb,
    '[{"id":"ing-paneer-skewer","name":"Saffron Paneer Skewers","defaultQty":2,"icon":"🍢","extraPrice":80},{"id":"ing-mint-glaze","name":"Mint Yogurt Dip","defaultQty":1,"icon":"🥣","extraPrice":25},{"id":"ing-herb-pilaf","name":"Lemon Herb Pilaf","defaultQty":1,"icon":"🍚","extraPrice":0}]'::jsonb,
    '["Basted lightly with saffron ghee while turning over gentle charcoal heat."]'::jsonb,
    true, 8
  ),
  (
    'saffron-pistachio-tres-leches', 'Saffron Pistachio Tres Leches', 'desserts', 'Desserts',
    'Three-milk sponge steeped in Kashmiri saffron & rose',
    'Feather-light sponge soaked in cardamom saffron cream, crowned with whipped mascarpone, crushed Iranian pistachios, and dried rose petals.',
    219, '8 Min', '320 Kcal', '36g Carbs', '9g Protein', '14g Fats',
    'Sweet Star', 'Veg', '5.0', '#FAEEEA', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/dessert-saffron.jpg',
    '[{"id":"slice","label":"Individual Royal Tin","delta":0},{"id":"box-2","label":"Celebration Duo Box","delta":190}]'::jsonb,
    '["Chilled Classic","Extra Saffron Milk"]'::jsonb,
    '[{"id":"ing-pistachio","name":"Crushed Green Pistachios","defaultQty":1,"icon":"🥜","extraPrice":40},{"id":"ing-saffron-milk","name":"Extra Saffron Cream Pour","defaultQty":1,"icon":"🥛","extraPrice":35},{"id":"ing-rose","name":"Organic Rose Petals","defaultQty":1,"icon":"🌹","extraPrice":0}]'::jsonb,
    '["Steeped overnight in chilled three-milk infusion for melt-in-mouth silkiness."]'::jsonb,
    true, 9
  ),
  (
    'rose-mint-shikanji', 'Sparkling Rose Mint Cooler', 'coolers', 'Coolers',
    'Pressed lime, damask rose water, mint & crushed ice',
    'Crisp, jewel-toned botanical cooler shaken with fresh lime juice, organic Kannauj rose syrup, muddled garden mint, and black salt sparkle.',
    129, '5 Min', '85 Kcal', '20g Carbs', '1g Protein', '0g Fats',
    'Refreshing', 'Veg', '4.9', '#EAF3EE', 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev/menu/cooler-drinks.jpg',
    '[{"id":"glass","label":"Chilled 350ml Bottle","delta":0},{"id":"duo","label":"Couple Cooler Pack (2x)","delta":110}]'::jsonb,
    '["Lightly Sweet","Classic Tangy","Zero Sugar Mint"]'::jsonb,
    '[{"id":"ing-mint","name":"Garden Muddled Mint","defaultQty":1,"icon":"🌿","extraPrice":15},{"id":"ing-chia","name":"Soaked Basil Seeds (Sabja)","defaultQty":1,"icon":"🫧","extraPrice":20}]'::jsonb,
    '["Prepared fresh upon dispatch in sealed leak-proof glass-feel bottles."]'::jsonb,
    true, 10
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.riders (pin, id, name, phone, vehicle, status, avatar, max_active_orders)
VALUES
  ('3141', 'rider-3141', 'Imran K.', '+91 78297 42661', '🏍️ Pulsar 150', 'online', '🏍️', 1),
  ('5262', 'rider-5262', 'Arjun S.', '+91 78297 42662', '🛵 Activa 6G', 'online', '🛵', 1)
ON CONFLICT (pin) DO NOTHING;

RESET lock_timeout;

COMMIT;
