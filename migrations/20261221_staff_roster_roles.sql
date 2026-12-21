-- Night manager and prep tablet roster roles (Jeff 2026-12-20: "Simple Name/Pin Logins for now").
-- A night manager signs in with their own name and PIN and opens only their own store's nightly prep
-- count; a prep tablet signs in the same way and opens on Bulk prep. Neither is a manager or owner
-- login. Replaces the roster role check in supabase/schema.sql with the same two roles plus these two,
-- and lets a sign-in end because the person's role changed (after 20261101_staff_personal_login.sql).
-- Seeds nothing; changes no staff, stock, food or accounting records.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.staff_members DROP CONSTRAINT IF EXISTS staff_members_role_check;
ALTER TABLE public.staff_members ADD CONSTRAINT staff_members_role_check
 CHECK (role IN ('cook', 'owner_admin', 'night_manager', 'prep_tablet'));
ALTER TABLE prep_inventory.staff_sessions DROP CONSTRAINT IF EXISTS staff_sessions_end_reason_check;
ALTER TABLE prep_inventory.staff_sessions ADD CONSTRAINT staff_sessions_end_reason_check
 CHECK (end_reason IN ('signed_out', 'pin_reset', 'deactivated', 'role_changed'));
COMMIT;
