-- =============================================================================
-- Rollback 25: Revert Customer Account Deletion Requests Audit Table
-- =============================================================================
-- WARNING: Do NOT execute on live production databases unless intentionally
-- rolling back Migration 25.
-- =============================================================================

BEGIN;
SET lock_timeout = '5s';

DROP POLICY IF EXISTS "service_role_manage_account_deletion_requests" ON public.account_deletion_requests;
REVOKE ALL ON TABLE public.account_deletion_requests FROM anon, authenticated, service_role, public;
DROP TABLE IF EXISTS public.account_deletion_requests;

RESET lock_timeout;
COMMIT;
