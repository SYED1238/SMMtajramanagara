-- =============================================================================
-- Rollback 32: Revert store_settings RLS Policy to Migration 29 Baseline
-- =============================================================================
-- Note: This restores the prior RLS SELECT predicate and merges payoutConfig /
-- kmPayoutRate back into restaurant_config if needed. It intentionally does NOT
-- restore legacy plaintext ownerPin or ownerPinHash fields.
-- =============================================================================

DO $$
DECLARE
  v_priv JSONB;
BEGIN
  SELECT settings INTO v_priv FROM public.store_settings WHERE id = 'owner_private_settings' LIMIT 1;
  IF jsonb_typeof(v_priv) = 'object' THEN
    UPDATE public.store_settings
    SET
      settings = COALESCE(settings, '{}'::jsonb) || (v_priv - 'ownerPin' - 'ownerPinHash'),
      updated_at = now()
    WHERE id IN ('restaurant_config', 'main_settings');
  END IF;
END $$;

DROP POLICY IF EXISTS "public_read_store_settings" ON public.store_settings;

CREATE POLICY "public_read_store_settings" ON public.store_settings
  FOR SELECT TO anon, authenticated
  USING (id <> 'riders_roster');
