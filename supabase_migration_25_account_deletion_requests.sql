-- =============================================================================
-- Migration 25: Google Play Customer Account Deletion Requests Audit & Verification Table
-- =============================================================================
-- Additive, idempotent migration. Safe for live deployment without downtime.
-- Strict RLS: service_role only (zero anon, authenticated, or public access).
-- Backend endpoints degrade gracefully if this table has not been applied yet.
-- PII fields (email, phone, account_identifier, reason, ip_hash, verification_token_hash)
-- are scrubbed to NULL once deletion completes.
-- =============================================================================

BEGIN;
SET lock_timeout = '5s';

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

CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_token_hash
  ON public.account_deletion_requests (verification_token_hash)
  WHERE verification_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_email_hash
  ON public.account_deletion_requests (email_hash)
  WHERE email_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_user_id
  ON public.account_deletion_requests (user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_account_deletion_requests_status_requested
  ON public.account_deletion_requests (status, requested_at DESC);

ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service_role_manage_account_deletion_requests" ON public.account_deletion_requests;
REVOKE ALL ON TABLE public.account_deletion_requests FROM anon, authenticated, public;
GRANT ALL ON TABLE public.account_deletion_requests TO service_role;

CREATE POLICY "service_role_manage_account_deletion_requests"
  ON public.account_deletion_requests
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

RESET lock_timeout;
COMMIT;
