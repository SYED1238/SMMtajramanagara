-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE ROLLBACK 46
-- Reverts Migration 46 Kitchen-In "Out for Today" mode
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.kitchen_toggle_item_stock(TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT);

DO $$
BEGIN
  IF to_regclass('public.dine_in_menu_items') IS NOT NULL THEN
    ALTER TABLE public.dine_in_menu_items
      DROP CONSTRAINT IF EXISTS dine_in_menu_items_stock_out_mode_chk,
      DROP COLUMN IF EXISTS stock_out_date,
      DROP COLUMN IF EXISTS stock_out_mode;
  END IF;

  IF to_regclass('public.parcel_menu_items') IS NOT NULL THEN
    ALTER TABLE public.parcel_menu_items
      DROP CONSTRAINT IF EXISTS parcel_menu_items_stock_out_mode_chk,
      DROP COLUMN IF EXISTS stock_out_date,
      DROP COLUMN IF EXISTS stock_out_mode;
  END IF;
END $$;

-- Re-run supabase_migration_40_kitchen_stock_sync.sql after rollback to restore 5-arg RPC.

RESET lock_timeout;

COMMIT;
