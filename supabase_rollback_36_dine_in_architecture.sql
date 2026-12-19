-- ============================================================================
-- SMM TAJ IMPERIA — ROLLBACK MIGRATION 36
-- Cleanly removes Dine-In Management tables without touching Delivery tables.
-- ============================================================================

BEGIN;

SET lock_timeout = '5s';

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.dine_in_kot_batches; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.dine_in_sessions; EXCEPTION WHEN others THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime DROP TABLE public.dine_in_tables; EXCEPTION WHEN others THEN NULL; END;
END $$;

ALTER TABLE IF EXISTS public.dine_in_tables
  DROP CONSTRAINT IF EXISTS fk_dine_in_tables_active_session;

DROP TABLE IF EXISTS public.dine_in_kot_items CASCADE;
DROP TABLE IF EXISTS public.dine_in_kot_batches CASCADE;
DROP TABLE IF EXISTS public.dine_in_sessions CASCADE;
DROP TABLE IF EXISTS public.dine_in_charge_settings CASCADE;
DROP TABLE IF EXISTS public.dine_in_menu_overrides CASCADE;
DROP TABLE IF EXISTS public.dine_in_tables CASCADE;
DROP TABLE IF EXISTS public.dine_in_sections CASCADE;

RESET lock_timeout;

COMMIT;
