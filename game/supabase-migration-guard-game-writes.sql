-- =============================================================================
-- Migration: restrict which game / series columns a browser session may write
-- =============================================================================
-- PROBLEM
-- "Participants can update games" and "Participants can update series" are
-- USING-only policies: once a user is a participant, PostgREST lets them set
-- ANY column of the row. From the browser console a player can run
--     supabase.from('games').update({ status: 'finished', winner_user_id: me })
-- or rewrite state.score. syncSeriesWinsFromGames() then counts the forged
-- win, and the game server reloads the forged state as authoritative the next
-- time the room is rebuilt from the database (handleJoinGame, server/index.js).
--
-- APPROACH
-- Row-level-security policies are NOT changed, so nobody can lose access to a
-- row they can reach today. Instead two BEFORE triggers compare OLD and NEW
-- and reject a write only when it touches a column the client has no business
-- changing at that point in the game's life. Every write the client code
-- performs is listed below and still passes.
--
-- WHO IS RESTRICTED
-- Only statements running as the PostgREST end-user roles `anon` and
-- `authenticated`. Everything else passes through untouched:
--   * the game server (service_role key, SUPABASE_SERVICE_KEY): saveState,
--     saveDraftState, persistSettingLineup, completeDraft in server/index.js;
--   * the SQL editor and dashboard (postgres);
--   * foreign-key actions (ON DELETE SET NULL on games.home_lineup_id when a
--     user deletes a saved lineup), which Postgres runs as the table owner.
--
-- GAMES: what a browser session may still do
--   INSERT  createGame (lib/games.ts), createSeries and ensureNextSeriesGame
--           (lib/series/db.ts). The caller must be the row's home or away
--           user, status must be 'waiting' or 'lineup_select', winner_user_id
--           must be null, and state may hold nothing but homeLineup /
--           awayLineup (what ensureNextSeriesGame carries forward).
--   JOIN    joinGame (lib/games.ts): on a row with status 'waiting' and no
--           away user, set away_user_id to yourself, away_username, and
--           status 'waiting' -> 'lineup_select'. Nothing else in that write.
--   READY / LINEUP, only while status = 'lineup_select'
--           markReadyForDraft and selectLineup (lib/games.ts): the home user
--           may change home_ready, home_lineup_id, home_lineup_name and the
--           homeLineup key of state; the away user the away_* equivalents and
--           the awayLineup key. Each side can no longer overwrite the other
--           side's key, so two simultaneous selectLineup calls now make the
--           later one fail and retry (it already retries on error) instead of
--           silently dropping the first lineup.
--   READY FOR NEXT GAME, at any status
--           setReadyForNextGame (lib/series/db.ts): each user their own
--           home_ready_next / away_ready_next.
--   DELETE  unchanged (deleteGame); these triggers do not fire on DELETE.
--
-- GAMES: what a browser session can no longer do
--   Set winner_user_id; change status other than by joining; write any part
--   of state except its own lineup key during lineup select; change
--   home_user_id, home_username, series_id, game_number, mode, password,
--   created_at or pending_action; replace an away user who has already
--   joined; touch the opponent's ready flag, lineup or ready-next flag. The
--   legacy SQL function set_ready_for_next_game (still on the live database,
--   writes pending_action, called by no client) is now refused as well.
--
-- SERIES: what a browser session may still do on UPDATE
--   * home_wins, away_wins, status, starter_offset, reliever_history: free,
--     because the client still computes them (lib/series/sync.ts and the
--     starter_offset effect in GamePage.tsx).
--   * winner_user_id: null or one of the two users on the series row.
--   * away_user_id / away_username: only to fill an empty away seat, and only
--     with a user who already plays in one of the series' games (the backfill
--     in ensureNextSeriesGame). joinGame's series mirror would pass too, but
--     the live UPDATE policy hides the row from a joiner whose away seat is
--     still empty, so it changes nothing (an existing gap; see CLAUDE.md).
--   Everything else on the row (home_user_id, home_username, best_of, mode,
--   created_at, the unused lineup columns) is read-only. INSERT and DELETE
--   are not guarded.
--
-- WHAT THIS DOES NOT FIX
-- A participant can still forge series.home_wins / away_wins / status and the
-- lineup JSON they submit, because the client is still the writer of those.
-- Closing that needs the series bookkeeping and lineup validation moved to
-- the game server. DELETE is not restricted either: whatever the DELETE
-- policies allow today (including deleting a finished game) stays allowed.
--
-- BEFORE RUNNING
-- The game server must be using the service_role key. With any other key RLS
-- already hides in-progress games from it, so a reconnect that restores a
-- game after a server restart proves the key is the right one.
--
-- Safe to re-run. To undo:
--   drop trigger if exists games_guard_client_write on public.games;
--   drop trigger if exists series_guard_client_update on public.series;
--   drop function if exists public.guard_games_client_write();
--   drop function if exists public.guard_series_client_update();

begin;

-- -----------------------------------------------------------------------------
-- games
-- -----------------------------------------------------------------------------
-- SECURITY INVOKER on purpose: current_user must be the role that issued the
-- statement. That is what lets the server, the dashboard and foreign-key
-- actions through, and it would be the function owner under SECURITY DEFINER.
create or replace function public.guard_games_client_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    uid       uuid;
    is_home   boolean;
    is_away   boolean;
    joining   boolean;
    allowed   boolean;
    col       text;
    old_state jsonb;
    new_state jsonb;
begin
    if current_user not in ('anon', 'authenticated') then
        return new;
    end if;

    uid := auth.uid();

    if tg_op = 'INSERT' then
        if uid is null
           or (uid is distinct from new.home_user_id and uid is distinct from new.away_user_id) then
            raise exception 'a game can only be created by one of its players'
                using errcode = '42501';
        end if;
        if new.status is null or new.status not in ('waiting', 'lineup_select') then
            raise exception 'a client cannot create a game with status %', coalesce(new.status, 'null')
                using errcode = '42501';
        end if;
        if new.winner_user_id is not null then
            raise exception 'a client cannot create a game that already has a winner'
                using errcode = '42501';
        end if;
        -- A row inserted with a homeTeam / awayTeam play state would be
        -- restored by the server as a game already in progress.
        if new.state is not null then
            if jsonb_typeof(new.state) <> 'object' then
                allowed := false;
            else
                allowed := new.state - 'homeLineup' - 'awayLineup' = '{}'::jsonb;
            end if;
            if allowed is not true then
                raise exception 'a client cannot create a game with play state; only homeLineup / awayLineup are accepted'
                    using errcode = '42501';
            end if;
        end if;
        return new;
    end if;

    -- coalesce: with no JWT or an empty away seat these comparisons are NULL,
    -- and a NULL must never read as "allowed" further down.
    is_home := coalesce(uid = old.home_user_id, false);
    is_away := coalesce(uid = old.away_user_id, false);
    joining := coalesce(
        old.status = 'waiting'
        and old.away_user_id is null
        and new.away_user_id = uid
        and new.status = 'lineup_select',
        false);

    if not (joining or is_home or is_away) then
        raise exception 'only a player in this game can change it'
            using errcode = '42501';
    end if;

    -- Allow-list by column: anything not named below is read-only to clients,
    -- including columns added to the table later. updated_at is skipped
    -- because the games_updated_at trigger overwrites it on every update.
    for col in
        select n.key
        from jsonb_each(to_jsonb(new)) as n
        where n.key <> 'updated_at'
          and n.value is distinct from (to_jsonb(old) -> n.key)
        order by n.key
    loop
        if joining then
            allowed := col in ('away_user_id', 'away_username', 'status');
        elsif col = 'home_ready_next' then
            allowed := is_home;
        elsif col = 'away_ready_next' then
            allowed := is_away;
        elsif old.status <> 'lineup_select' then
            allowed := false;
        elsif col in ('home_ready', 'home_lineup_id', 'home_lineup_name') then
            allowed := is_home;
        elsif col in ('away_ready', 'away_lineup_id', 'away_lineup_name') then
            allowed := is_away;
        elsif col = 'state' then
            -- Before play starts state is just { homeLineup?, awayLineup? }.
            -- A player may replace their own key and nothing else, which also
            -- keeps a forged homeTeam / awayTeam play state out of the row.
            old_state := case when jsonb_typeof(old.state) = 'object' then old.state else '{}'::jsonb end;
            new_state := new.state;
            if new_state is null or jsonb_typeof(new_state) <> 'object' then
                allowed := false;
            else
                if is_home then
                    old_state := old_state - 'homeLineup';
                    new_state := new_state - 'homeLineup';
                end if;
                if is_away then
                    old_state := old_state - 'awayLineup';
                    new_state := new_state - 'awayLineup';
                end if;
                allowed := old_state = new_state;
            end if;
        else
            allowed := false;
        end if;

        if allowed is not true then
            raise exception 'games.% cannot be changed by a client while the game is %', col, old.status
                using errcode = '42501',
                      hint = 'Game state, status and results are written by the game server only.';
        end if;
    end loop;

    return new;
end;
$$;

drop trigger if exists games_guard_client_write on public.games;
create trigger games_guard_client_write
    before insert or update on public.games
    for each row
    execute function public.guard_games_client_write();

-- -----------------------------------------------------------------------------
-- series
-- -----------------------------------------------------------------------------
create or replace function public.guard_series_client_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
    allowed boolean;
    col     text;
begin
    if current_user not in ('anon', 'authenticated') then
        return new;
    end if;

    for col in
        select n.key
        from jsonb_each(to_jsonb(new)) as n
        where n.value is distinct from (to_jsonb(old) -> n.key)
        order by n.key
    loop
        if col in ('home_wins', 'away_wins', 'status', 'starter_offset', 'reliever_history') then
            allowed := true;
        elsif col = 'winner_user_id' then
            allowed := new.winner_user_id is null
                       or new.winner_user_id = old.home_user_id
                       or coalesce(new.winner_user_id = new.away_user_id, false);
        elsif col in ('away_user_id', 'away_username') then
            -- The away seat is filled once, by whoever actually plays in the
            -- series: the game row is joined first and is itself guarded.
            allowed := old.away_user_id is null
                       and new.away_user_id is not null
                       and exists (
                           select 1
                           from public.games g
                           where g.series_id = old.id
                             and new.away_user_id in (g.home_user_id, g.away_user_id)
                       );
        else
            allowed := false;
        end if;

        if allowed is not true then
            raise exception 'series.% cannot be changed by a client', col
                using errcode = '42501';
        end if;
    end loop;

    return new;
end;
$$;

drop trigger if exists series_guard_client_update on public.series;
create trigger series_guard_client_update
    before update on public.series
    for each row
    execute function public.guard_series_client_update();

commit;

-- -----------------------------------------------------------------------------
-- Smoke test after applying (SQL editor, as postgres; rolls itself back)
-- -----------------------------------------------------------------------------
-- Replace the placeholders with a finished game's id and one of its players'
-- ids. The update clears the winner, so it is a real change whoever won: the
-- guard ignores a write that sets a column to the value it already has.
-- Expect: ERROR 42501 "games.winner_user_id cannot be changed by a client
-- while the game is finished". The error aborts the transaction, so nothing
-- is kept; finish with the rollback (the SQL editor may need it run again).
-- Run it with write access: a read-only session cannot SET ROLE or update,
-- and fails with its own errors, one of them also 42501.
--
--   begin;
--   set local role authenticated;
--   select set_config('request.jwt.claims', '{"sub":"<PLAYER-UUID>","role":"authenticated"}', true);
--   update public.games set winner_user_id = null where id = '<GAME-UUID>';
--   rollback;
