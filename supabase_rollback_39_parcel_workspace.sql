-- ============================================================================
-- SMM TAJ IMPERIA — SUPABASE ROLLBACK 39
-- Safely reverses Migration 39 (Parcel Workspace, Menu, Fee Settings & RPCs)
-- ============================================================================

BEGIN;

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.parcel_order_items; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.parcel_orders; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.parcel_charge_settings; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.parcel_menu_items; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.parcel_categories; EXCEPTION WHEN others THEN NULL; END;
END $$;

DROP FUNCTION IF EXISTS public.reject_parcel_order(UUID, TEXT, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.settle_parcel_bill(UUID, TEXT, JSONB, BOOLEAN);
DROP FUNCTION IF EXISTS public.generate_parcel_bill(UUID, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.create_parcel_order(JSONB, TEXT, TEXT, BOOLEAN, TEXT, NUMERIC);

DROP SEQUENCE IF EXISTS public.parcel_invoice_seq;

DROP TABLE IF EXISTS public.parcel_order_items CASCADE;
DROP TABLE IF EXISTS public.parcel_orders CASCADE;
DROP TABLE IF EXISTS public.parcel_charge_settings CASCADE;
DROP TABLE IF EXISTS public.parcel_menu_items CASCADE;
DROP TABLE IF EXISTS public.parcel_categories CASCADE;

COMMIT;
