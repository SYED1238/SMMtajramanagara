-- ============================================================================
-- SMM TAJ IMPERIA — ROLLBACK SUPABASE MIGRATION 43
-- Reverts Inventory Enhancements (supplier contact, capacity, +/- RPCs)
-- cleanly back to Migration 42 state.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

REVOKE ALL ON FUNCTION public.chef_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.chef_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT);

REVOKE ALL ON FUNCTION public.admin_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.admin_adjust_inventory_quantity(UUID, NUMERIC, NUMERIC, TEXT);

REVOKE ALL ON FUNCTION public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.record_inventory_purchase(UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, TEXT, TEXT, TEXT);

ALTER TABLE public.inventory_transactions
  DROP COLUMN IF EXISTS supplier_phone;

ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS chk_inventory_items_full_capacity_nonneg,
  DROP COLUMN IF EXISTS full_qty_capacity,
  DROP COLUMN IF EXISTS full_weight_capacity,
  DROP COLUMN IF EXISTS supplier_phone,
  DROP COLUMN IF EXISTS supplier_name;

RESET lock_timeout;

COMMIT;
