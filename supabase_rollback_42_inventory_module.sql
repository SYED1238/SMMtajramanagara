-- ============================================================================
-- SMM TAJ IMPERIA — ROLLBACK MIGRATION 42
-- Cleanly removes Inventory RPCs, Realtime registration, and inventory tables.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

REVOKE ALL ON FUNCTION public.chef_update_inventory_status(UUID, TEXT, TEXT) FROM service_role;
REVOKE ALL ON FUNCTION public.record_inventory_deduction_or_waste(UUID, TEXT, NUMERIC, NUMERIC, TEXT) FROM service_role;
REVOKE ALL ON FUNCTION public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT) FROM service_role;

DROP FUNCTION IF EXISTS public.chef_update_inventory_status(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.record_inventory_deduction_or_waste(UUID, TEXT, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT);

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.inventory_items; EXCEPTION WHEN others THEN NULL; END;
END $$;

DROP TABLE IF EXISTS public.inventory_transactions;
DROP TABLE IF EXISTS public.inventory_items;

RESET lock_timeout;

COMMIT;
