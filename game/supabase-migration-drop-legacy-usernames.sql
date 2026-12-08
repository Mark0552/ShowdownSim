-- Migration: remove the legacy public.usernames table and its signup trigger.
--
-- supabase-migration-usernames-table.sql (April) created
--     public.usernames (username, user_id, email)
-- with a SELECT policy of USING (true) for every role, anon included, and an
-- AFTER INSERT trigger on auth.users that copies each new user's username and
-- EMAIL into it. Login moved to public.profiles + the email_for_username RPC
-- in supabase-migration-real-email-auth.sql, but that migration never dropped
-- the old objects, and the app no longer reads the table.
--
-- If they are still present, every signup since has copied a real email
-- address into a table that anyone holding the public anon key can dump with
--     GET /rest/v1/usernames?select=*
-- which is far beyond the accepted "one lookup per known username" trade-off
-- of email_for_username.
--
-- Check first (optional). A row named users_after_insert_copy_username from
-- the first query, or a non-null result from the second, means the objects
-- are still there:
--   select tgname from pg_trigger
--   where tgrelid = 'auth.users'::regclass and not tgisinternal;
--   select to_regclass('public.usernames');
--
-- Nothing in the client or the game server references these objects, so
-- removing them cannot affect signup or login: public.handle_new_user() /
-- on_auth_user_created (profiles) is a separate trigger and is not touched.
-- Safe to re-run.

begin;

-- 1. Make the trigger harmless before touching the table. If the table went
--    first and the trigger could not be removed (step 3), every signup would
--    fail on the trigger's INSERT. Replacing the function body needs only
--    ownership of the function, which the SQL editor role has.
create or replace function public.copy_username_from_metadata()
returns trigger
language plpgsql
security definer
set search_path = ''
as $f$
begin
    return new;
end;
$f$;

-- 2. Drop the table, its rows and its "Anyone can read usernames" policy.
--    This is the step that closes the leak.
drop table if exists public.usernames;

-- 3. Remove the now-inert trigger and function. DROP TRIGGER needs ownership
--    of auth.users, which belongs to supabase_auth_admin; if the SQL editor
--    role is refused, keep the transaction (steps 1-2 already closed the
--    leak) and say what is left to do.
do $$
begin
    drop trigger if exists users_after_insert_copy_username on auth.users;
    drop function if exists public.copy_username_from_metadata();
exception
    when insufficient_privilege then
        raise warning 'public.usernames is dropped and its trigger is now a no-op, so nothing leaks and signup is unaffected, but the trigger itself could not be removed (%). To finish the cleanup, remove trigger users_after_insert_copy_username on auth.users from the dashboard (Database > Triggers) and re-run this file.', sqlerrm;
end;
$$;

commit;

-- Check afterwards:
--   select to_regclass('public.usernames');                      -- expect NULL
--   select tgname from pg_trigger
--   where tgrelid = 'auth.users'::regclass and not tgisinternal; -- expect only on_auth_user_created
--
-- Once applied, supabase-migration-usernames-table.sql and
-- supabase-migration-usernames-table-fix.sql must never be run again; they
-- would recreate the table and the trigger.
