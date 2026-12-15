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
  portion_variants JSONB DEFAULT NULL,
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
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS portion_variants JSONB DEFAULT NULL;
ALTER TABLE public.dishes ADD COLUMN IF NOT EXISTS detail_options JSONB DEFAULT NULL;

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
  custom_delivery_rules_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  delivery_base_radius_km NUMERIC DEFAULT NULL,
  delivery_max_radius_km NUMERIC DEFAULT NULL,
  delivery_extra_per_km_fee NUMERIC DEFAULT NULL,
  cod_distance_limit_enabled BOOLEAN DEFAULT NULL,
  cod_max_distance_km NUMERIC DEFAULT NULL,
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
-- Store Settings: Public read excluding sensitive riders_roster, writes service_role only
DROP POLICY IF EXISTS "store_settings_public_read" ON public.store_settings;
DROP POLICY IF EXISTS "public_read_store_settings" ON public.store_settings;
DROP POLICY IF EXISTS "service_role_manage_store_settings" ON public.store_settings;
REVOKE ALL ON TABLE public.store_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.store_settings TO anon, authenticated;
GRANT ALL ON TABLE public.store_settings TO service_role;
CREATE POLICY "public_read_store_settings" ON public.store_settings FOR SELECT TO anon, authenticated USING (id <> 'riders_roster');
CREATE POLICY "service_role_manage_store_settings" ON public.store_settings FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Categories: Public read, writes service_role only
DROP POLICY IF EXISTS "public_read_categories" ON public.categories;
DROP POLICY IF EXISTS "categories_public_read" ON public.categories;
DROP POLICY IF EXISTS "service_role_manage_categories" ON public.categories;
REVOKE ALL ON TABLE public.categories FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.categories TO anon, authenticated;
GRANT ALL ON TABLE public.categories TO service_role;
CREATE POLICY "public_read_categories" ON public.categories FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "service_role_manage_categories" ON public.categories FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Dishes: Public read, writes service_role only
DROP POLICY IF EXISTS "public_read_dishes" ON public.dishes;
DROP POLICY IF EXISTS "dishes_public_read" ON public.dishes;
DROP POLICY IF EXISTS "service_role_manage_dishes" ON public.dishes;
REVOKE ALL ON TABLE public.dishes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.dishes TO anon, authenticated;
GRANT ALL ON TABLE public.dishes TO service_role;
CREATE POLICY "public_read_dishes" ON public.dishes FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY "service_role_manage_dishes" ON public.dishes FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Orders: Strictly locked (no anon/authenticated read or write; service_role manages via server gateway)
DROP POLICY IF EXISTS "orders_select_owner_or_staff" ON public.orders;
DROP POLICY IF EXISTS "service_manage_orders" ON public.orders;
DROP POLICY IF EXISTS "service_role_manage_orders" ON public.orders;
REVOKE ALL ON TABLE public.orders FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.orders TO service_role;
CREATE POLICY "service_role_manage_orders" ON public.orders FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Riders: service_role only (protects PINs & payouts)
DROP POLICY IF EXISTS "service_role_manage_riders" ON public.riders;
REVOKE ALL ON TABLE public.riders FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.riders TO service_role;
CREATE POLICY "service_role_manage_riders" ON public.riders FOR ALL TO service_role USING (true) WITH CHECK (true);

-- User Addresses: Authenticated owners only (zero anon access) + service_role
DROP POLICY IF EXISTS "owner_manage_user_addresses" ON public.user_addresses;
DROP POLICY IF EXISTS "authenticated_manage_own_addresses" ON public.user_addresses;
DROP POLICY IF EXISTS "service_role_manage_user_addresses" ON public.user_addresses;
REVOKE ALL ON TABLE public.user_addresses FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_addresses TO authenticated;
GRANT ALL ON TABLE public.user_addresses TO service_role;
CREATE POLICY "authenticated_manage_own_addresses" ON public.user_addresses
  FOR ALL TO authenticated
  USING (auth.uid() IS NOT NULL AND auth.uid()::text = user_id)
  WITH CHECK (auth.uid() IS NOT NULL AND auth.uid()::text = user_id);
CREATE POLICY "service_role_manage_user_addresses" ON public.user_addresses FOR ALL TO service_role USING (true) WITH CHECK (true);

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

-- Account Deletion Verification & Audit Table (strict service_role-only RLS; PII scrubbed upon completion)
CREATE TABLE IF NOT EXISTS public.account_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_id text NOT NULL UNIQUE,
  request_type text NOT NULL CHECK (request_type IN ('in_app', 'email_verification', 'manual_support_review')),
  status text NOT NULL DEFAULT 'pending_verification' CHECK (status IN ('pending_verification', 'pending_manual_review', 'completed', 'cancelled', 'expired')),
  user_id uuid,
  email text,
  email_hash text,
  phone text,
  account_identifier text,
  reason text,
  verification_token_hash text,
  ip_hash text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  requested_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_token_hash ON public.account_deletion_requests (verification_token_hash) WHERE verification_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_email_hash ON public.account_deletion_requests (email_hash) WHERE email_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_user_id ON public.account_deletion_requests (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_status_requested ON public.account_deletion_requests (status, requested_at DESC);

ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service_role_manage_account_deletion_requests" ON public.account_deletion_requests;
REVOKE ALL ON TABLE public.account_deletion_requests FROM anon, authenticated, public;
GRANT ALL ON TABLE public.account_deletion_requests TO service_role;
CREATE POLICY "service_role_manage_account_deletion_requests" ON public.account_deletion_requests FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Web Push Subscriptions Table (Migration 28 — strict service_role-only RLS)
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint text UNIQUE NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  customer_phone text DEFAULT NULL,
  order_id text DEFAULT NULL,
  user_agent text DEFAULT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_customer_phone ON public.push_subscriptions (customer_phone);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_order_id ON public.push_subscriptions (order_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service_role_manage_push_subscriptions" ON public.push_subscriptions;
REVOKE ALL ON TABLE public.push_subscriptions FROM anon, authenticated, public;
GRANT ALL ON TABLE public.push_subscriptions TO service_role;
CREATE POLICY "service_role_manage_push_subscriptions" ON public.push_subscriptions FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Resend Email Dispatch & Idempotency Log (Migration 23 — strict service_role-only RLS)
CREATE TABLE IF NOT EXISTS public.email_dispatch_log (
  dispatch_key TEXT PRIMARY KEY,
  email_type TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  user_id TEXT DEFAULT NULL,
  order_id TEXT DEFAULT NULL,
  resend_email_id TEXT DEFAULT NULL,
  send_count INTEGER NOT NULL DEFAULT 1,
  last_sent_at BIGINT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT chk_email_dispatch_type CHECK (
    email_type IN ('welcome', 'order_confirmed', 'payment_receipt', 'order_delivered_invoice', 'custom')
  )
);

CREATE INDEX IF NOT EXISTS idx_email_dispatch_log_recipient_type ON public.email_dispatch_log (recipient_email, email_type);
CREATE INDEX IF NOT EXISTS idx_email_dispatch_log_order_id ON public.email_dispatch_log (order_id) WHERE order_id IS NOT NULL;

ALTER TABLE public.email_dispatch_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service_role_manage_email_dispatch_log" ON public.email_dispatch_log;
REVOKE ALL ON TABLE public.email_dispatch_log FROM anon, authenticated, public;
GRANT ALL ON TABLE public.email_dispatch_log TO service_role;
CREATE POLICY "service_role_manage_email_dispatch_log" ON public.email_dispatch_log FOR ALL TO service_role USING (true) WITH CHECK (true);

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
    IF OLD.status IN ('delivered', 'undelivered') THEN
      RAISE EXCEPTION 'Cannot cancel terminal order (% to %)', OLD.status, NEW.status;
    END IF;
    IF OLD.status IN ('cooking', 'on_the_way') AND auth.role() IS DISTINCT FROM 'service_role' THEN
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

  -- Allow server-authorized rider release from 'on_the_way' back to 'ready_for_pickup'
  -- ONLY when rider assignment is cleared (assigned_rider_pin IS NULL).
  IF OLD.status = 'on_the_way' AND NEW.status = 'ready_for_pickup' THEN
    IF (auth.role() = 'service_role' OR current_setting('app.allow_rider_release', true) = 'on')
       AND NULLIF(TRIM(COALESCE(NEW.assigned_rider_pin, '')), '') IS NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  CASE OLD.status
    WHEN 'pending_payment' THEN old_rank := -1;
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
    WHEN 'pending_payment' THEN new_rank := -1;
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
$$ LANGUAGE plpgsql
SET search_path = public, pg_temp;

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
$$ LANGUAGE plpgsql
SET search_path = public, pg_temp;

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
SET search_path = public, pg_temp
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
        -- Enforce 3-minute anti-cherry-picking cooldown after releasing an order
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

    v_details := (COALESCE(v_order.address_details, '{}'::jsonb) - 'bagReturnRequired' - 'releasedAfterPickupBy') || jsonb_build_object(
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
  "restaurantType": "Multi-Cuisine Restaurant",
  "branch": "SMM Taj Imperia • Multi-Cuisine Restaurant",
  "address": "Opposite Railway Station, Old B.M. Road, Ramanagara - 562159",
  "restaurantAddress": "Opposite Railway Station, Old B.M. Road, Ramanagara - 562159",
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
  "cashfreeEnabled": false,
  "menuPolicies": [
    "Prices are not inclusive of taxes.",
    "All items are subject to availability of commodities.",
    "Preparation time: 15–20 minutes.",
    "Outside eatables are not allowed.",
    "Liquor and cigarettes are strictly prohibited.",
    "Rights of admission reserved.",
    "Management is not responsible for loss of personal belongings.",
    "Once ordered, orders cannot be cancelled.",
    "Parcel extra charges apply.",
    "GST extra as applicable.",
    "T&C apply.",
    "Free delivery within 3 km.",
    "Delivery charges apply where applicable.",
    "Catering service available."
  ]
}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.categories (id, name, emoji, slug, subtitle, image, tint, sort_order)
VALUES
  ('bbq-tandoori', 'BBQ & Tandoori Items', '🔥', 'bbq-tandoori', 'Charcoal grills, tandoori & kababs', '', '#F8EDE4', 1),
  ('mandi', 'Mandi', '🍛', 'mandi', 'Complimentary 500 ml cold drink', '', '#F5ECE2', 2),
  ('chinese-dry', 'Chinese Dry Items', '🍗', 'chinese-dry', 'Crispy dry starters & lollipops', '', '#FBECE9', 3),
  ('mutton-starters', 'Mutton Starters', '🥩', 'mutton-starters', 'Rich dry-roasted mutton specials', '', '#F4EAE6', 4),
  ('indian-bread', 'Indian Bread', '🫓', 'indian-bread', 'Fresh tandoori naan, roti & kulcha', '', '#F8EFE3', 5),
  ('chicken-gravy', 'Chicken Gravy', '🍲', 'chicken-gravy', 'Signature & classic chicken curries', '', '#F5EAE7', 6),
  ('biryani-rice', 'Biryani / Rice', '🍚', 'biryani-rice', 'Dum biryanis & aromatic rice dishes', '', '#F4EDE9', 7),
  ('mutton-gravy', 'Mutton Gravy', '🍖', 'mutton-gravy', 'Slow-cooked mutton gravies', '', '#F5EBF2', 8),
  ('chicken-rolls', 'Chicken Rolls', '🌯', 'chicken-rolls', 'Freshly wrapped rolls', '', '#FBF4EC', 9),
  ('vegetarian-items', 'Vegetarian Items', '🥗', 'vegetarian-items', 'Paneer & dal favorites', '', '#E8F1EC', 10),
  ('seafood-seasonal', 'Seafood (Seasonal)', '🦐', 'seafood-seasonal', 'Seasonal fish & prawns specials', '', '#EAF2F6', 11),
  ('egg-items', 'Egg Items', '🥚', 'egg-items', 'Egg curries, dry starters & omelette', '', '#FDF5EC', 12),
  ('chinese-rice-noodles', 'Chinese Rice / Noodles', '🍜', 'chinese-rice-noodles', 'Wok-tossed fried rice specials', '', '#EFF5EF', 13),
  ('desserts', 'Desserts', '🍮', 'desserts', 'Signature sweets & rich custard', '', '#FAEEEA', 14),
  ('tandoor-non-veg-platter', 'Tandoor Non-Veg Platter', '🍱', 'tandoor-non-veg-platter', 'Grand sharing platter combo', '', '#F6E8E4', 15)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.dishes (
  id, name, category, category_name, short_desc, description, price, time,
  badge, diet, rating, tint, image, portions, spice_levels, ingredients, instructions,
  is_combo, combo_items, in_stock, sort_order
)
VALUES
  (
    'tandoori-chicken', 'Tandoori Chicken', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 299, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[{"id":"half","label":"Half","delta":0},{"id":"full","label":"Full","delta":251}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 1
  ),
  (
    'grill-chicken', 'Grill Chicken', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 299, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[{"id":"half","label":"Half","delta":0},{"id":"full","label":"Full","delta":251}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 2
  ),
  (
    'al-faham-chicken', 'Al-Faham Chicken', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 299, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[{"id":"half","label":"Half","delta":0},{"id":"full","label":"Full","delta":251}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 3
  ),
  (
    'bbq-chicken', 'BBQ Chicken', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 299, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[{"id":"half","label":"Half","delta":0},{"id":"full","label":"Full","delta":251}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 4
  ),
  (
    'afghani-chicken', 'Afghani Chicken', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 299, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[{"id":"half","label":"Half","delta":0},{"id":"full","label":"Full","delta":251}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 5
  ),
  (
    'kalmi-kabab-leg-1-pc', 'Kalmi Kabab (Leg 1 Pc)', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 90, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 6
  ),
  (
    'chicken-tikka', 'Chicken Tikka', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 280, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 7
  ),
  (
    'haryali-kabab', 'Haryali Kabab', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 280, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 8
  ),
  (
    'malai-tikka', 'Malai Tikka', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 280, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 9
  ),
  (
    'titar-fry-1-nos', 'Titar Fry (1 Nos)', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 170, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 10
  ),
  (
    'titar-pepper-dry-2-nos', 'Titar Pepper Dry (2 Nos)', 'bbq-tandoori', 'BBQ & Tandoori Items',
    '', '', 325, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F8EDE4', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 11
  ),
  (
    'grill-mandi', 'Grill Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 780, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[{"id":"regular","label":"Regular","delta":0},{"id":"large","label":"Large","delta":370}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 12
  ),
  (
    'tandoori-mandi', 'Tandoori Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 780, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[{"id":"regular","label":"Regular","delta":0},{"id":"large","label":"Large","delta":370}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 13
  ),
  (
    'al-faham-mandi', 'Al-Faham Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 780, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[{"id":"regular","label":"Regular","delta":0},{"id":"large","label":"Large","delta":370}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 14
  ),
  (
    'chicken-mandi', 'Chicken Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 780, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[{"id":"regular","label":"Regular","delta":0},{"id":"large","label":"Large","delta":370}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 15
  ),
  (
    'mutton-mandi', 'Mutton Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 1370, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[{"id":"regular","label":"Regular","delta":0},{"id":"large","label":"Large","delta":430}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 16
  ),
  (
    'titar-mandi', 'Titar Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 1700, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 17
  ),
  (
    'fish-mandi', 'Fish Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 1299, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 18
  ),
  (
    'prawns-mandi', 'Prawns Mandi', 'mandi', 'Mandi',
    'Complimentary 500 ml cold drink', 'Complimentary 500 ml cold drink.', 1399, '15–20 Min',
    'Complimentary 500 ml Cold Drink', 'Non-Veg', '4.9', '#F5ECE2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 19
  ),
  (
    'chicken-manchurian', 'Chicken Manchurian', 'chinese-dry', 'Chinese Dry Items',
    '', '', 350, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 20
  ),
  (
    'chilli-chicken-dry', 'Chilli Chicken Dry', 'chinese-dry', 'Chinese Dry Items',
    '', '', 350, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 21
  ),
  (
    'chicken-65', 'Chicken 65', 'chinese-dry', 'Chinese Dry Items',
    '', '', 350, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 22
  ),
  (
    'chicken-pepper-dry', 'Chicken Pepper Dry', 'chinese-dry', 'Chinese Dry Items',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 23
  ),
  (
    'lemon-chicken', 'Lemon Chicken', 'chinese-dry', 'Chinese Dry Items',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 24
  ),
  (
    'dragon-chicken', 'Dragon Chicken', 'chinese-dry', 'Chinese Dry Items',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 25
  ),
  (
    'crispy-chicken', 'Crispy Chicken', 'chinese-dry', 'Chinese Dry Items',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 26
  ),
  (
    'chicken-lollipop', 'Chicken Lollipop', 'chinese-dry', 'Chinese Dry Items',
    '', '', 290, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 27
  ),
  (
    'spl-golden-chicken-lollipop', 'Spl Golden Chicken Lollipop', 'chinese-dry', 'Chinese Dry Items',
    '', '', 340, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 28
  ),
  (
    'wings-95', 'Wings 95', 'chinese-dry', 'Chinese Dry Items',
    '', '', 240, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 29
  ),
  (
    'chicken-kabab', 'Chicken Kabab', 'chinese-dry', 'Chinese Dry Items',
    '', '', 150, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBECE9', '',
    '[{"id":"half","label":"Half","delta":0},{"id":"full","label":"Full","delta":140}]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 30
  ),
  (
    'taj-imperia-spl-mutton-dry', 'Taj Imperia Spl Mutton Dry', 'mutton-starters', 'Mutton Starters',
    '', '', 520, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EAE6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 31
  ),
  (
    'pepper-mutton-dry-sukhi-phal', 'Pepper Mutton Dry (Sukhi Phal)', 'mutton-starters', 'Mutton Starters',
    '', '', 490, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EAE6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 32
  ),
  (
    'mutton-chilli', 'Mutton Chilli', 'mutton-starters', 'Mutton Starters',
    '', '', 490, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EAE6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 33
  ),
  (
    'plain-naan', 'Plain Naan', 'indian-bread', 'Indian Bread',
    '', '', 40, '15–20 Min',
    '', 'Veg', '4.9', '#F8EFE3', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 34
  ),
  (
    'butter-naan', 'Butter Naan', 'indian-bread', 'Indian Bread',
    '', '', 55, '15–20 Min',
    '', 'Veg', '4.9', '#F8EFE3', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 35
  ),
  (
    'tandoori-roti', 'Tandoori Roti', 'indian-bread', 'Indian Bread',
    '', '', 35, '15–20 Min',
    '', 'Veg', '4.9', '#F8EFE3', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 36
  ),
  (
    'tandoori-butter-roti', 'Tandoori Butter Roti', 'indian-bread', 'Indian Bread',
    '', '', 40, '15–20 Min',
    '', 'Veg', '4.9', '#F8EFE3', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 37
  ),
  (
    'kulcha', 'Kulcha', 'indian-bread', 'Indian Bread',
    '', '', 55, '15–20 Min',
    '', 'Veg', '4.9', '#F8EFE3', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 38
  ),
  (
    'butter-kulcha', 'Butter Kulcha', 'indian-bread', 'Indian Bread',
    '', '', 40, '15–20 Min',
    '', 'Veg', '4.9', '#F8EFE3', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 39
  ),
  (
    'taj-imperia-spl-chicken-gravy', 'Taj Imperia Spl Chicken Gravy', 'chicken-gravy', 'Chicken Gravy',
    '', '', 400, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EAE7', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 40
  ),
  (
    'butter-chicken', 'Butter Chicken', 'chicken-gravy', 'Chicken Gravy',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EAE7', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 41
  ),
  (
    'chicken-kadai', 'Chicken Kadai', 'chicken-gravy', 'Chicken Gravy',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EAE7', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 42
  ),
  (
    'chicken-hyderabadi', 'Chicken Hyderabadi', 'chicken-gravy', 'Chicken Gravy',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EAE7', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 43
  ),
  (
    'chilly-chicken-semi-gravy', 'Chilly Chicken Semi Gravy', 'chicken-gravy', 'Chicken Gravy',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EAE7', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 44
  ),
  (
    'pepper-chicken-masala', 'Pepper Chicken Masala', 'chicken-gravy', 'Chicken Gravy',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EAE7', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 45
  ),
  (
    'zabardast-chicken-gravy', 'Zabardast Chicken Gravy', 'chicken-gravy', 'Chicken Gravy',
    '', '', 360, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EAE7', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 46
  ),
  (
    'chicken-biryani', 'Chicken Biryani', 'biryani-rice', 'Biryani / Rice',
    '', '', 190, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 47
  ),
  (
    'chicken-hydrabadi-biryani', 'Chicken Hydrabadi Biryani', 'biryani-rice', 'Biryani / Rice',
    '', '', 320, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 48
  ),
  (
    'mutton-biryani', 'Mutton Biryani', 'biryani-rice', 'Biryani / Rice',
    '', '', 410, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 49
  ),
  (
    'mutton-hydrabadi-biryani', 'Mutton Hydrabadi Biryani', 'biryani-rice', 'Biryani / Rice',
    '', '', 410, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 50
  ),
  (
    'jeera-rice', 'Jeera Rice', 'biryani-rice', 'Biryani / Rice',
    '', '', 160, '15–20 Min',
    '', 'Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 51
  ),
  (
    'ghee-rice-gr', 'Ghee Rice - GR', 'biryani-rice', 'Biryani / Rice',
    '', '', 90, '15–20 Min',
    '', 'Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 52
  ),
  (
    'biryani-rice-mr', 'Biryani Rice - MR', 'biryani-rice', 'Biryani / Rice',
    '', '', 100, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 53
  ),
  (
    'hydrabadi-biryani-rice-hmr', 'Hydrabadi Biryani Rice - HMR', 'biryani-rice', 'Biryani / Rice',
    '', '', 150, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 54
  ),
  (
    'ghee-rice-with-2-pc-kabab', 'Ghee Rice With 2 Pc Kabab', 'biryani-rice', 'Biryani / Rice',
    '', '', 140, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F4EDE9', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 55
  ),
  (
    'mutton-taj-imperia-spl', 'Mutton Taj Imperia Spl', 'mutton-gravy', 'Mutton Gravy',
    '', '', 520, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EBF2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 56
  ),
  (
    'mutton-gravy-kali-mirch-phaal', 'Mutton Gravy (Kali Mirch Phaal)', 'mutton-gravy', 'Mutton Gravy',
    '', '', 490, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EBF2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 57
  ),
  (
    'mutton-hyderabadi', 'Mutton Hyderabadi', 'mutton-gravy', 'Mutton Gravy',
    '', '', 490, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EBF2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 58
  ),
  (
    'mutton-kadai', 'Mutton Kadai', 'mutton-gravy', 'Mutton Gravy',
    '', '', 490, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EBF2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 59
  ),
  (
    'mutton-gravy-zabardast', 'Mutton Gravy Zabardast', 'mutton-gravy', 'Mutton Gravy',
    '', '', 520, '15–20 Min',
    '', 'Non-Veg', '4.9', '#F5EBF2', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 60
  ),
  (
    'shawarma-roll', 'Shawarma Roll', 'chicken-rolls', 'Chicken Rolls',
    '', '', 100, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBF4EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 61
  ),
  (
    'chicken-tikka-roll', 'Chicken Tikka Roll', 'chicken-rolls', 'Chicken Rolls',
    '', '', 130, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FBF4EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 62
  ),
  (
    'paneer-butter-masala', 'Paneer Butter Masala', 'vegetarian-items', 'Vegetarian Items',
    '', '', 290, '15–20 Min',
    '', 'Veg', '4.9', '#E8F1EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 63
  ),
  (
    'paneer-manchurian', 'Paneer Manchurian', 'vegetarian-items', 'Vegetarian Items',
    '', '', 290, '15–20 Min',
    '', 'Veg', '4.9', '#E8F1EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 64
  ),
  (
    'paneer-chilli', 'Paneer Chilli', 'vegetarian-items', 'Vegetarian Items',
    '', '', 290, '15–20 Min',
    '', 'Veg', '4.9', '#E8F1EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 65
  ),
  (
    'paneer-65', 'Paneer 65', 'vegetarian-items', 'Vegetarian Items',
    '', '', 290, '15–20 Min',
    '', 'Veg', '4.9', '#E8F1EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 66
  ),
  (
    'dal-tadka', 'Dal Tadka', 'vegetarian-items', 'Vegetarian Items',
    '', '', 190, '15–20 Min',
    '', 'Veg', '4.9', '#E8F1EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 67
  ),
  (
    'dal-fry', 'Dal Fry', 'vegetarian-items', 'Vegetarian Items',
    '', '', 180, '15–20 Min',
    '', 'Veg', '4.9', '#E8F1EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 68
  ),
  (
    'fish-manchurian', 'Fish Manchurian', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 360, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 69
  ),
  (
    'fish-chilli', 'Fish Chilli', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 360, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 70
  ),
  (
    'tandoori-fish-tikka', 'Tandoori Fish Tikka', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 410, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 71
  ),
  (
    'afghani-fish-tikka', 'Afghani Fish Tikka', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 410, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 72
  ),
  (
    'lahori-fish-tikka', 'Lahori Fish Tikka', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 410, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 73
  ),
  (
    'prawns-pepper-dry', 'Prawns Pepper Dry', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 530, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 74
  ),
  (
    'prawns-manchurian', 'Prawns Manchurian', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 530, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 75
  ),
  (
    'prawns-chilli', 'Prawns Chilli', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 530, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 76
  ),
  (
    'lemon-prawns', 'Lemon Prawns', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 530, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 77
  ),
  (
    'prawns-65', 'Prawns 65', 'seafood-seasonal', 'Seafood (Seasonal)',
    '', '', 530, '15–20 Min',
    'Seasonal', 'Non-Veg', '4.9', '#EAF2F6', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 78
  ),
  (
    'egg-masala', 'Egg Masala', 'egg-items', 'Egg Items',
    '', '', 160, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FDF5EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 79
  ),
  (
    'egg-pepper-dry', 'Egg Pepper Dry', 'egg-items', 'Egg Items',
    '', '', 160, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FDF5EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 80
  ),
  (
    'egg-65', 'Egg 65', 'egg-items', 'Egg Items',
    '', '', 160, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FDF5EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 81
  ),
  (
    'egg-chilli', 'Egg Chilli', 'egg-items', 'Egg Items',
    '', '', 160, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FDF5EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 82
  ),
  (
    'egg-omelette-double', 'Egg Omelette (Double)', 'egg-items', 'Egg Items',
    '', '', 70, '15–20 Min',
    '', 'Non-Veg', '4.9', '#FDF5EC', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 83
  ),
  (
    'veg-fried-rice', 'Veg Fried Rice', 'chinese-rice-noodles', 'Chinese Rice / Noodles',
    '', '', 130, '15–20 Min',
    '', 'Veg', '4.9', '#EFF5EF', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 84
  ),
  (
    'paneer-fried-rice', 'Paneer Fried Rice', 'chinese-rice-noodles', 'Chinese Rice / Noodles',
    '', '', 150, '15–20 Min',
    '', 'Veg', '4.9', '#EFF5EF', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 85
  ),
  (
    'chicken-fried-rice', 'Chicken Fried Rice', 'chinese-rice-noodles', 'Chinese Rice / Noodles',
    '', '', 180, '15–20 Min',
    '', 'Non-Veg', '4.9', '#EFF5EF', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 86
  ),
  (
    'taj-imperia-rich-custard', 'Taj Imperia Rich Custard', 'desserts', 'Desserts',
    '', '', 170, '15–20 Min',
    '', 'Veg', '4.9', '#FAEEEA', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 87
  ),
  (
    'daal-ka-meetha', 'Daal Ka Meetha', 'desserts', 'Desserts',
    '', '', 80, '15–20 Min',
    '', 'Veg', '4.9', '#FAEEEA', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    false, NULL, true, 88
  ),
  (
    'tandoor-non-veg-platter', 'Tandoor Non Veg Platter', 'tandoor-non-veg-platter', 'Tandoor Non-Veg Platter',
    'Combo platter: 4 tandoor & starter pairings', '1. Kalmi Kabab (Leg 4 Pc) + Lahori Fish Tikka
2. Prawns 65 + Chicken Tandoori (Half)
3. Mutton Chilli + Al-Faham Chicken (Half)
4. Titar Pepper Dry', 2200, '15–20 Min',
    'Combo Platter', 'Non-Veg', '4.9', '#F6E8E4', '',
    '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
    true, '["Kalmi Kabab (Leg 4 Pc) + Lahori Fish Tikka","Prawns 65 + Chicken Tandoori (Half)","Mutton Chilli + Al-Faham Chicken (Half)","Titar Pepper Dry"]'::jsonb, true, 89
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.riders (pin, id, name, phone, vehicle, status, avatar, max_active_orders)
VALUES
  ('3141', 'rider-3141', 'Imran K.', '+91 78297 42661', '🏍️ Pulsar 150', 'online', '🏍️', 1),
  ('5262', 'rider-5262', 'Arjun S.', '+91 78297 42662', '🛵 Activa 6G', 'online', '🛵', 1)
ON CONFLICT (pin) DO NOTHING;

RESET lock_timeout;

COMMIT;
