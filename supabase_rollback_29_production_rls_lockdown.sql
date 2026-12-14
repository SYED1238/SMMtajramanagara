-- ==============================================================================
-- Rollback 29: Revert Production RLS Lockdown & Security Advisor Changes
-- ==============================================================================
-- Use ONLY if an emergency rollback of Migration 29 is required.
-- Restores the prior policy names and grants documented before Migration 29.
-- ==============================================================================

BEGIN;

-- 1. Revert public.orders policies & triggers
DROP POLICY IF EXISTS "service_role_manage_orders" ON public.orders;
DROP TRIGGER IF EXISTS trg_prevent_order_financial_tampering ON public.orders;
DROP TRIGGER IF EXISTS trg_prevent_order_status_reversal ON public.orders;

GRANT SELECT ON TABLE public.orders TO authenticated;

CREATE POLICY "orders_select_owner_or_staff" ON public.orders
  FOR SELECT TO authenticated
  USING (
    (auth.uid() IS NOT NULL AND auth.uid()::text = user_id)
    OR (auth.jwt() ->> 'email' IS NOT NULL AND LOWER(auth.jwt() ->> 'email') = LOWER(customer_email))
    OR (auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'staff', 'rider', 'owner')
    OR auth.role() = 'service_role'
  );

-- 2. Revert public.riders policies
DROP POLICY IF EXISTS "service_role_manage_riders" ON public.riders;
CREATE POLICY "service_role_manage_riders" ON public.riders
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 3. Revert public.user_addresses policies
DROP POLICY IF EXISTS "authenticated_manage_own_addresses" ON public.user_addresses;
DROP POLICY IF EXISTS "service_role_manage_user_addresses" ON public.user_addresses;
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

-- 4. Revert public.dishes, public.categories, public.store_settings
DROP POLICY IF EXISTS "public_read_dishes" ON public.dishes;
DROP POLICY IF EXISTS "service_role_manage_dishes" ON public.dishes;
GRANT SELECT ON TABLE public.dishes TO anon, authenticated, public;
CREATE POLICY "dishes_public_read" ON public.dishes FOR SELECT USING (true);
CREATE POLICY "service_role_manage_dishes" ON public.dishes FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "public_read_categories" ON public.categories;
DROP POLICY IF EXISTS "service_role_manage_categories" ON public.categories;
GRANT SELECT ON TABLE public.categories TO anon, authenticated, public;
CREATE POLICY "categories_public_read" ON public.categories FOR SELECT USING (true);
CREATE POLICY "service_role_manage_categories" ON public.categories FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "public_read_store_settings" ON public.store_settings;
DROP POLICY IF EXISTS "service_role_manage_store_settings" ON public.store_settings;
GRANT SELECT ON TABLE public.store_settings TO anon, authenticated, public;
CREATE POLICY "store_settings_public_read" ON public.store_settings FOR SELECT USING (true);
CREATE POLICY "service_role_manage_store_settings" ON public.store_settings FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 5. Revert search_path on order triggers
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'prevent_order_deletion'
  ) THEN
    ALTER FUNCTION public.prevent_order_deletion() RESET search_path;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'prevent_order_status_reversal'
  ) THEN
    ALTER FUNCTION public.prevent_order_status_reversal() RESET search_path;
  END IF;
END $$;

COMMIT;
