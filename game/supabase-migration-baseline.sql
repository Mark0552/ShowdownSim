-- =============================================================================
-- Baseline schema: everything the app needs, in one re-runnable file
-- =============================================================================
-- FOR A NEW SUPABASE PROJECT (staging, local, disaster recovery). The live
-- database already has all of this; there is no reason to run it there.
--
-- Why this file exists: the older supabase-*.sql files were applied to the
-- live database one at a time and can no longer rebuild it in any order.
--   * supabase-game-tables.sql puts a unique constraint on series_id /
--     game_number, columns that only supabase-series.sql adds, and that file
--     in turn alters the games table the first one failed to create.
--   * supabase-migration-real-email-auth.sql renames home_user_email, which
--     the base files no longer create, so its whole transaction (profiles,
--     signup trigger, email_for_username) rolls back.
--   * supabase-migration-dedup-constraints.sql re-adds constraints the base
--     files now declare.
-- Treat those files as history. Do not run them on a new project.
--
-- What this file is: the end state those files describe, plus three things
-- the client depends on that no SQL file ever created. Each is marked
-- "NOT IN ANY EARLIER FILE" below with the code that needs it.
--
-- What this file is NOT: a dump of the live database. It was reconstructed
-- from the repository, and the live schema is known to have been edited by
-- hand. For an exact copy, dump the live project instead:
--     supabase db dump --linked --schema public -f baseline.sql
--
-- Re-runnable: every statement is IF NOT EXISTS / OR REPLACE or is guarded by
-- a catalog lookup. It never drops anything and never changes the columns or
-- constraints of a table that already exists, so it cannot repair a
-- half-migrated database.
--
-- After this file, run supabase-migration-guard-game-writes.sql.
--
-- Dashboard settings that SQL cannot set (Authentication > Email): enable
-- "Confirm email", use {{ .Token }} in the confirmation and recovery
-- templates (the app verifies a 6-digit code, not a link), and configure SMTP.

begin;

-- -----------------------------------------------------------------------------
-- Helper: CREATE POLICY has no IF NOT EXISTS
-- -----------------------------------------------------------------------------
create or replace function pg_temp.ensure_policy(p_table text, p_name text, p_definition text)
returns void
language plpgsql
as $$
begin
    if not exists (
        select 1 from pg_policies
        where schemaname = 'public' and tablename = p_table and policyname = p_name
    ) then
        execute format('create policy %I on public.%I %s', p_name, p_table, p_definition);
    end if;
end;
$$;

create or replace function public.update_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- lineups: saved teams, private to their owner
-- -----------------------------------------------------------------------------
create table if not exists public.lineups (
    id         uuid default gen_random_uuid() primary key,
    user_id    uuid references auth.users(id) on delete cascade not null,
    name       text not null,
    data       jsonb not null,
    created_at timestamptz default now() not null,
    updated_at timestamptz default now() not null
);

-- Lineup names are unique per user, case-insensitively.
create unique index if not exists lineups_user_name_unique
    on public.lineups (user_id, lower(name));

alter table public.lineups enable row level security;

select pg_temp.ensure_policy('lineups', 'Users can view own lineups',
    $p$ for select using (auth.uid() = user_id) $p$);
select pg_temp.ensure_policy('lineups', 'Users can create lineups',
    $p$ for insert with check (auth.uid() = user_id) $p$);
select pg_temp.ensure_policy('lineups', 'Users can update own lineups',
    $p$ for update using (auth.uid() = user_id) $p$);
select pg_temp.ensure_policy('lineups', 'Users can delete own lineups',
    $p$ for delete using (auth.uid() = user_id) $p$);

create or replace trigger lineups_updated_at
    before update on public.lineups
    for each row
    execute function public.update_updated_at();

-- -----------------------------------------------------------------------------
-- series: a best-of-N between two users. home_user_id is the creator for the
-- whole series, regardless of which side hosts an individual game.
-- -----------------------------------------------------------------------------
create table if not exists public.series (
    id               uuid primary key default gen_random_uuid(),
    mode             text not null default 'lineup',
    home_user_id     uuid not null references auth.users(id),
    away_user_id     uuid references auth.users(id),
    home_username    text,
    away_username    text,
    best_of          int not null default 1,
    home_wins        int default 0,
    away_wins        int default 0,
    home_lineup_id   uuid,
    away_lineup_id   uuid,
    home_lineup_name text,
    away_lineup_name text,
    status           text default 'waiting',
    winner_user_id   uuid,
    starter_offset   int default 0,
    reliever_history jsonb default '{}'::jsonb,
    created_at       timestamptz default now(),
    constraint series_mode_check check (mode in ('lineup', 'draft'))
);

alter table public.series enable row level security;

select pg_temp.ensure_policy('series', 'Anyone can view waiting series',
    $p$ for select using (status = 'waiting' or auth.uid() = home_user_id or auth.uid() = away_user_id) $p$);
select pg_temp.ensure_policy('series', 'Users can create series',
    $p$ for insert with check (auth.uid() = home_user_id) $p$);
select pg_temp.ensure_policy('series', 'Participants can update series',
    $p$ for update using (auth.uid() = home_user_id or auth.uid() = away_user_id) $p$);
select pg_temp.ensure_policy('series', 'Creator can delete own series',
    $p$ for delete using (auth.uid() = home_user_id) $p$);

-- -----------------------------------------------------------------------------
-- games
-- -----------------------------------------------------------------------------
-- status: waiting -> lineup_select -> in_progress -> finished          (lineup mode)
--         waiting -> lineup_select -> drafting -> setting_lineup
--                                              -> in_progress -> finished (draft mode)
create table if not exists public.games (
    id               uuid default gen_random_uuid() primary key,
    status           text not null default 'waiting',
    mode             text not null default 'lineup',
    home_user_id     uuid references auth.users(id) not null,
    away_user_id     uuid references auth.users(id),
    home_username    text,
    away_username    text,
    -- SET NULL: deleting a saved lineup must not block on old games. The play
    -- state embeds the lineup (state.homeLineup / state.awayLineup).
    home_lineup_id   uuid references public.lineups(id) on delete set null,
    away_lineup_id   uuid references public.lineups(id) on delete set null,
    home_lineup_name text,
    away_lineup_name text,
    home_ready       boolean default false,
    away_ready       boolean default false,
    home_ready_next  boolean default false,
    away_ready_next  boolean default false,
    state            jsonb default '{}'::jsonb,
    pending_action   jsonb,
    winner_user_id   uuid references auth.users(id),
    password         text,
    series_id        uuid references public.series(id),
    game_number      int default 1,
    created_at       timestamptz default now(),
    updated_at       timestamptz default now(),
    constraint games_mode_check check (mode in ('lineup', 'draft')),
    -- Both clients may try to create the next series game at once.
    constraint games_series_game_number_unique unique (series_id, game_number)
);

alter table public.games enable row level security;

select pg_temp.ensure_policy('games', 'Anyone can view open games',
    $p$ for select using (status = 'waiting' or auth.uid() = home_user_id or auth.uid() = away_user_id) $p$);
select pg_temp.ensure_policy('games', 'Users can create games',
    $p$ for insert with check (auth.uid() = home_user_id) $p$);
select pg_temp.ensure_policy('games', 'Participants can update games',
    $p$ for update using (auth.uid() = home_user_id or auth.uid() = away_user_id) $p$);

-- NOT IN ANY EARLIER FILE. joinGame() (game/src/lib/games.ts) updates a row
-- the caller is not yet a participant of, so "Participants can update games"
-- alone filters it out and the join silently affects 0 rows.
select pg_temp.ensure_policy('games', 'Users can join waiting games',
    $p$ for update to authenticated
        using (status = 'waiting' and away_user_id is null)
        with check (auth.uid() = away_user_id) $p$);

-- NOT IN ANY EARLIER FILE. The earlier files only let the creator delete a
-- waiting game, but the client deletes in three more situations: either
-- player cancelling from the lineup-select screen (LobbyPage handleCancelGame),
-- the creator's Delete button on any of their games, and deleteSeries()
-- removing every game of a series including those the creator played as away.
select pg_temp.ensure_policy('games', 'Participants can delete their games',
    $p$ for delete using (auth.uid() = home_user_id or auth.uid() = away_user_id) $p$);

create or replace trigger games_updated_at
    before update on public.games
    for each row
    execute function public.update_updated_at();

-- The lobby and the ready-up screen follow games through Realtime.
do $$
begin
    if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
       and not exists (
           select 1 from pg_publication_tables
           where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'games'
       ) then
        alter publication supabase_realtime add table public.games;
    end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- game_player_stats: one row per (game, user, card), written at game over
-- -----------------------------------------------------------------------------
create table if not exists public.game_player_stats (
    id        uuid primary key default gen_random_uuid(),
    game_id   uuid not null references public.games(id) on delete cascade,
    -- SET NULL: deleting a series detaches its stats instead of destroying them.
    series_id uuid references public.series(id) on delete set null,
    user_id   uuid not null,
    card_id   text not null,
    card_name text not null,
    card_type text not null,
    -- batting
    ab int default 0, h int default 0, r int default 0, rbi int default 0,
    bb int default 0, ibb int default 0, so int default 0, hr int default 0,
    sb int default 0, cs int default 0,
    -- NOT IN ANY EARLIER FILE (also added by supabase-migration-stats-columns.sql).
    -- saveGameStats() and the career queries in game/src/lib/stats.ts use them.
    pa int default 0, db int default 0, tr int default 0, tb int default 0,
    gidp int default 0, sh int default 0, sf int default 0,
    -- pitching (ip is outs recorded)
    ip int default 0,
    p_h int default 0, p_r int default 0, p_bb int default 0, p_ibb int default 0,
    p_so int default 0, p_hr int default 0, bf int default 0,
    win  boolean default false,
    loss boolean default false,
    save boolean default false,
    created_at timestamptz default now(),
    -- Both clients save at game over and may do so more than once.
    constraint game_player_stats_game_user_card_unique unique (game_id, user_id, card_id)
);

alter table public.game_player_stats enable row level security;

select pg_temp.ensure_policy('game_player_stats', 'Users insert own stats',
    $p$ for insert with check (auth.uid() = user_id) $p$);
select pg_temp.ensure_policy('game_player_stats', 'Users view own stats',
    $p$ for select using (auth.uid() = user_id) $p$);

-- -----------------------------------------------------------------------------
-- profiles: username per auth user, unique case-insensitively
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
    user_id    uuid primary key references auth.users(id) on delete cascade,
    username   text not null unique,
    created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_lower_idx
    on public.profiles (lower(username));

alter table public.profiles enable row level security;

select pg_temp.ensure_policy('profiles', 'Authed users read all profiles',
    $p$ for select to authenticated using (true) $p$);
select pg_temp.ensure_policy('profiles', 'Users update own profile',
    $p$ for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id) $p$);

-- Runs inside the signup transaction, so a duplicate username aborts the
-- whole signup and no auth.users row is left behind. Dashboard-created users
-- carry no username and simply get no profile.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
    if new.raw_user_meta_data ->> 'username' is null then
        return new;
    end if;

    insert into public.profiles (user_id, username)
    values (new.id, new.raw_user_meta_data ->> 'username');

    return new;
end;
$$;

create or replace trigger on_auth_user_created
    after insert on auth.users
    for each row
    execute function public.handle_new_user();

-- Username login: the client resolves a username to its email before calling
-- signInWithPassword, so anon must be able to call this. It reveals the email
-- behind a known username; that trade-off is accepted (see CLAUDE.md).
create or replace function public.email_for_username(p_username text)
returns text
language plpgsql
security definer
set search_path = public, auth
as $$
declare
    found_email text;
begin
    select u.email
    into found_email
    from public.profiles p
    join auth.users u on u.id = p.user_id
    where lower(p.username) = lower(p_username);
    return found_email;
end;
$$;

grant execute on function public.email_for_username(text) to anon, authenticated;

commit;
