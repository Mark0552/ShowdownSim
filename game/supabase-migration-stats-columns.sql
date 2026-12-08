-- Migration: game_player_stats columns the client uses but no SQL file creates.
--
-- saveGameStats() in game/src/lib/stats.ts inserts pa, db, tr, tb, gidp, sh,
-- sf (hitters) and loss, save (pitchers), and getCareerBattingStats() /
-- getCareerPitchingStats() select them. supabase-stats.sql and every later
-- migration only define ab/h/r/rbi/bb/ibb/so/hr/sb/cs, ip, p_*, bf and win,
-- so the live table must have been altered by hand. On a database built from
-- the repo PostgREST rejects the whole upsert ("Could not find the 'db'
-- column"), every game ends with "Stats save failed", and the Stats page
-- queries error out.
--
-- Safe to run on the live database and safe to re-run: ADD COLUMN IF NOT
-- EXISTS leaves an existing column (and its data and type) untouched. The
-- types follow what the client sends: counters as integers, W/L/SV flags as
-- booleans, matching the neighbouring columns.

alter table public.game_player_stats
    add column if not exists pa   int default 0,
    add column if not exists db   int default 0,
    add column if not exists tr   int default 0,
    add column if not exists tb   int default 0,
    add column if not exists gidp int default 0,
    add column if not exists sh   int default 0,
    add column if not exists sf   int default 0,
    add column if not exists loss boolean default false,
    add column if not exists save boolean default false;

-- Check afterwards (expect 9 rows):
-- select column_name, data_type, column_default
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'game_player_stats'
--   and column_name in ('pa','db','tr','tb','gidp','sh','sf','loss','save')
-- order by column_name;
