-- =============================================================================
-- Migration 32: Lock Down store_settings & Isolate Owner Private Settings
-- =============================================================================
-- SECURITY OBJECTIVES:
-- 1. Extract sensitive payoutConfig & kmPayoutRate out of public storefront
--    store_settings rows ('restaurant_config' / 'main_settings') into a private
--    row 'owner_private_settings' readable ONLY by service_role.
-- 2. Scrub any legacy client PIN hashes ('ownerPin', 'ownerPinHash') from all
--    store_settings JSONB blobs.
-- 3. Tighten RLS SELECT policy "public_read_store_settings" so anon/authenticated
--    REST clients cannot read 'riders_roster' or 'owner_private_settings'.
--
-- SAFE TO RE-RUN (Idempotent). See supabase_rollback_32_store_settings_lockdown.sql
-- =============================================================================

DO $$
DECLARE
  v_priv JSONB := '{}'::jsonb;
  v_cfg JSONB;
  v_main JSONB;
BEGIN
  SELECT settings INTO v_cfg FROM public.store_settings WHERE id = 'restaurant_config' LIMIT 1;
  SELECT settings INTO v_main FROM public.store_settings WHERE id = 'main_settings' LIMIT 1;

  IF jsonb_typeof(v_cfg) = 'object' THEN
    IF v_cfg ? 'payoutConfig' THEN
      v_priv := v_priv || jsonb_build_object('payoutConfig', v_cfg -> 'payoutConfig');
    END IF;
    IF v_cfg ? 'kmPayoutRate' THEN
      v_priv := v_priv || jsonb_build_object('kmPayoutRate', v_cfg -> 'kmPayoutRate');
    END IF;
  END IF;

  IF NOT (v_priv ? 'payoutConfig') AND jsonb_typeof(v_main) = 'object' AND (v_main ? 'payoutConfig') THEN
    v_priv := v_priv || jsonb_build_object('payoutConfig', v_main -> 'payoutConfig');
  END IF;
  IF NOT (v_priv ? 'kmPayoutRate') AND jsonb_typeof(v_main) = 'object' AND (v_main ? 'kmPayoutRate') THEN
    v_priv := v_priv || jsonb_build_object('kmPayoutRate', v_main -> 'kmPayoutRate');
  END IF;

  IF v_priv <> '{}'::jsonb THEN
    INSERT INTO public.store_settings (id, settings, updated_at)
    VALUES ('owner_private_settings', v_priv, now())
    ON CONFLICT (id) DO UPDATE
      SET settings = COALESCE(public.store_settings.settings, '{}'::jsonb) || EXCLUDED.settings,
          updated_at = now();
  END IF;
END $$;

-- Scrub legacy PINs/hashes and private payout configuration from public rows
UPDATE public.store_settings
SET
  settings = (settings - 'ownerPin' - 'ownerPinHash' - 'payoutConfig' - 'kmPayoutRate'),
  updated_at = now()
WHERE id IN ('restaurant_config', 'main_settings')
  AND jsonb_typeof(settings) = 'object'
  AND (
    settings ? 'ownerPin'
    OR settings ? 'ownerPinHash'
    OR settings ? 'payoutConfig'
    OR settings ? 'kmPayoutRate'
  );

-- Enforce strict RLS policy excluding private rows from anon/authenticated SELECT
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "public_read_store_settings" ON public.store_settings;

CREATE POLICY "public_read_store_settings" ON public.store_settings
  FOR SELECT TO anon, authenticated
  USING (id NOT IN ('riders_roster', 'owner_private_settings'));
