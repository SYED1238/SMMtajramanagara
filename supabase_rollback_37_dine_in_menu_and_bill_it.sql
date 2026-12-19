-- ============================================================================
-- SMM TAJ IMPERIA — ROLLBACK MIGRATION 37
-- Cleanly reverses Phase 1.5 & Phase 1.6 additions without touching Delivery.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.dine_in_kot_items; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.dine_in_menu_items; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.dine_in_categories; EXCEPTION WHEN others THEN NULL; END;
END $$;

DROP FUNCTION IF EXISTS public.settle_dine_in_bill(UUID, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.generate_dine_in_bill(UUID, NUMERIC, TEXT, BOOLEAN);
DROP SEQUENCE IF EXISTS public.dine_in_invoice_seq;

ALTER TABLE IF EXISTS public.dine_in_sessions
  DROP COLUMN IF EXISTS billed_at,
  DROP COLUMN IF EXISTS payment_split,
  DROP COLUMN IF EXISTS service_charge_removed,
  DROP COLUMN IF EXISTS discount_reason,
  DROP COLUMN IF EXISTS discount_amount;

ALTER TABLE IF EXISTS public.dine_in_charge_settings
  DROP COLUMN IF EXISTS bill_footer_note,
  DROP COLUMN IF EXISTS qr_enabled_on_bill,
  DROP COLUMN IF EXISTS upi_payee_name,
  DROP COLUMN IF EXISTS upi_id;

DROP TABLE IF EXISTS public.dine_in_menu_items CASCADE;
DROP TABLE IF EXISTS public.dine_in_categories CASCADE;

RESET lock_timeout;

COMMIT;
