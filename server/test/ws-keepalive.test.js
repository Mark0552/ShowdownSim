/**
 * The database keep-alive. Supabase's free plan pauses a project after a
 * week of low activity, so the server reads one row at start-up and then on
 * an interval (SUPABASE_KEEPALIVE_MS, default one hour). It must keep going
 * through failures, never stack reads or take the server down, refuse
 * intervals that would hammer the database, stay off when there is no
 * database or it is turned off, and tell an outside monitor (/health/db)
 * whether it is working.
 */

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, startFakeSupabase, sleep, waitFor } from './ws-harness.js';

let fake;
before(async () => { fake = await startFakeSupabase(); });
after(async () => { await fake.stop(); });
beforeEach(() => {
    fake.intercept = null;
    fake.requests.length = 0;
});

const isPing = (r) => r.method === 'GET' && r.table === 'games'
    && r.query.includes('select=id') && r.query.includes('limit=1');
const pings = () => fake.requests.filter(isPing);
const INVALID_WARNING = /SUPABASE_KEEPALIVE_MS=.* using the default \(3600000 ms\)/;

/** Start a server against the fake database, run `body`, always stop it. */
async function withServer(env, body) {
    const server = await startServer({ ...fake.env, ...env });
    try {
        await body(server);
    } finally {
        await server.stop();
    }
}

/** GET /health/db: { status, body }. */
async function dbHealth(server) {
    const res = await fetch(`http://127.0.0.1:${server.port}/health/db`);
    return { status: res.status, body: await res.json() };
}

describe('database keep-alive', () => {
    test('reads once at start-up and then on every interval; /health and /health/db report it', async () => {
        await withServer({ SUPABASE_KEEPALIVE_MS: '1000' }, async (server) => {
            await waitFor(() => pings().length >= 3, 'three keep-alive reads', 8000);
            assert.match(server.output(), /Supabase keep-alive: every 1 s/);

            const health = await server.health();
            assert.equal(health.ok, true);
            assert.equal(health.dbPing.ok, true);
            assert.ok(Math.abs(Date.now() - Date.parse(health.dbPing.at)) < 10000, 'dbPing.at is a recent timestamp');

            const db = await dbHealth(server);
            assert.equal(db.status, 200);
            assert.equal(db.body.ok, true);
            assert.equal(db.body.keepAliveMs, 1000);
        });
    });

    test('unset or blank means the one-hour default: one read at start-up, then nothing soon', async () => {
        // undefined removes the variable (spawn drops it), as on Railway.
        for (const value of [undefined, '', '   ']) {
            fake.requests.length = 0;
            await withServer({ SUPABASE_KEEPALIVE_MS: value }, async (server) => {
                await waitFor(() => pings().length === 1, `the start-up read (SUPABASE_KEEPALIVE_MS=${JSON.stringify(value)})`);
                await sleep(300);
                assert.equal(pings().length, 1, `no second read soon after (SUPABASE_KEEPALIVE_MS=${JSON.stringify(value)})`);
                assert.equal((await server.health()).dbPing.ok, true);
                assert.equal((await dbHealth(server)).body.keepAliveMs, 3600000);
                assert.doesNotMatch(server.output(), INVALID_WARNING);
            });
        }
    });

    test('a value that is not 0 or a whole number of at least 1000 ms falls back to the default with a warning', async () => {
        // '12' is the typo this guards against: hours typed into a millisecond field.
        for (const value of ['12', '999', '-5', '0x10', '1.5e6', 'not-a-number']) {
            fake.requests.length = 0;
            await withServer({ SUPABASE_KEEPALIVE_MS: value }, async (server) => {
                await waitFor(() => pings().length === 1, `the start-up read (SUPABASE_KEEPALIVE_MS='${value}')`);
                await sleep(300);
                assert.equal(pings().length, 1, `no second read soon after (SUPABASE_KEEPALIVE_MS='${value}')`);
                assert.match(server.output(), INVALID_WARNING, `a warning for '${value}'`);
            });
        }
    });

    test('an interval beyond what setInterval can wait is capped, not turned into a 1 ms flood', async () => {
        // Node replaces a delay above 2^31-1 ms with 1 ms.
        await withServer({ SUPABASE_KEEPALIVE_MS: String(2 ** 31 * 10) }, async () => {
            await waitFor(() => pings().length >= 1, 'the start-up read');
            await sleep(300);
            assert.equal(pings().length, 1);
        });
    });

    test('a slow database does not stack reads', async () => {
        // Hold every keep-alive read for 2.5s: the ticks at 1s and 2s must not send more.
        fake.intercept = async (entry) => { if (isPing(entry)) await sleep(2500); };
        await withServer({ SUPABASE_KEEPALIVE_MS: '1000' }, async (server) => {
            await waitFor(() => pings().length === 1, 'the start-up read');
            await sleep(2200);
            assert.equal(pings().length, 1, 'no second read while the first is out');
            await waitFor(async () => (await server.health()).dbPing?.ok === true, 'the held read to finish', 8000);
        });
    });

    test('a failing database is logged and reported; the server stays up and recovers', async () => {
        fake.intercept = async (entry) => (isPing(entry) ? 'fail' : undefined);
        await withServer({ SUPABASE_KEEPALIVE_MS: '1000' }, async (server) => {
            await waitFor(async () => (await server.health()).dbPing?.ok === false, 'a failed keep-alive on /health', 8000);
            assert.match(server.output(), /Supabase keep-alive failed/);
            assert.equal((await server.health()).ok, true, 'a failed ping does not make the server unhealthy');
            assert.ok(server.isRunning());
            const failing = await dbHealth(server);
            assert.equal(failing.status, 503);
            assert.equal(failing.body.ok, false);

            fake.intercept = null;
            await waitFor(async () => (await server.health()).dbPing?.ok === true, 'a working keep-alive again', 8000);
            assert.equal((await dbHealth(server)).status, 200);
        });
    });

    test('is off when SUPABASE_KEEPALIVE_MS is 0', async () => {
        await withServer({ SUPABASE_KEEPALIVE_MS: '0' }, async (server) => {
            await sleep(300);
            assert.equal(pings().length, 0);
            assert.equal((await server.health()).dbPing, null);
            assert.match(server.output(), /Supabase keep-alive: off/);
            const db = await dbHealth(server);
            assert.equal(db.status, 503);
            assert.equal(db.body.keepAliveMs, 0);
        });
    });

    test('is off without a database', async () => {
        const server = await startServer({ SUPABASE_KEEPALIVE_MS: '1000' });
        try {
            // Longer than a failed read's retries (200 + 600 ms), so a
            // keep-alive running against no database would have reported.
            await sleep(1200);
            const health = await server.health();
            assert.equal(health.persistence, false);
            assert.equal(health.dbPing, null);
            assert.doesNotMatch(server.output(), /keep-alive/);
            assert.equal((await dbHealth(server)).status, 503);
            assert.ok(server.isRunning());
        } finally {
            await server.stop();
        }
    });
});
