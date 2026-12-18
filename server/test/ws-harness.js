/**
 * Harness for the WebSocket server tests (test/ws-*.test.js).
 *
 * index.js starts listening as soon as it is imported, so the tests run it
 * the way production does: as a child process on a spare port, driven by
 * real `ws` clients. Persistence is off unless a test points the server at
 * the in-process PostgREST stand-in from `startFakeSupabase()`.
 *
 * Always `await server.stop()` (and `fake.stop()`) in a `finally` / `after`
 * so a failing test never leaves a child process behind.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join as joinPath } from 'node:path';
import { WebSocket } from 'ws';

const SERVER_ENTRY = joinPath(dirname(fileURLToPath(import.meta.url)), '..', 'index.js');

export const uuid = () => randomUUID();

export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Start the game server. `env` is merged over a baseline that picks a free
 * port and disables persistence and the database keep-alive. Resolves once
 * the server is listening.
 */
export async function startServer(env = {}) {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
        // The keep-alive is off unless a test turns it on: its reads would
        // land in the fake database's request log of whichever test is running.
        env: { ...process.env, PORT: '0', SUPABASE_SERVICE_KEY: '', NODE_ENV: 'test', SUPABASE_KEEPALIVE_MS: '0', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const exited = new Promise(resolve => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    child.stderr.on('data', (chunk) => { output += chunk; });

    const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error(`server did not start within 10s:\n${output}`));
        }, 10000);
        child.stdout.on('data', (chunk) => {
            output += chunk;
            const m = output.match(/running on port (\d+)/);
            if (m) { clearTimeout(timer); resolve(Number(m[1])); }
        });
        exited.then(({ code, signal }) => {
            clearTimeout(timer);
            reject(new Error(`server exited before listening (code ${code}, signal ${signal}):\n${output}`));
        });
    });

    return {
        port,
        child,
        exited,
        url: `ws://127.0.0.1:${port}`,
        output: () => output,
        isRunning: () => child.exitCode === null && child.signalCode === null,
        async health() {
            const res = await fetch(`http://127.0.0.1:${port}/health`);
            return res.json();
        },
        async stop() {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            await exited;
        },
    };
}

/**
 * Open a WebSocket to the server. Received messages are queued so a test
 * can `await client.next('game_state')` without racing the network.
 */
export async function connect(server, wsOptions) {
    const ws = new WebSocket(server.url, wsOptions);
    const queue = [];    // received, not yet consumed
    const waiters = [];  // { type, resolve }
    const latest = {};   // type -> most recent message of that type

    ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        latest[msg.type] = msg;
        const i = waiters.findIndex(w => w.type === msg.type);
        if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
        else queue.push(msg);
    });
    const closed = new Promise(resolve => {
        ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
    ws.on('error', () => { /* surfaced through `closed` */ });

    await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
    });

    const client = {
        ws,
        closed,
        /** Most recent message of `type`, consumed or not. */
        latestOf: (type) => latest[type] || null,
        /** Most recent game_state message, consumed or not. */
        latestState: () => latest.game_state || null,
        send(message) { ws.send(JSON.stringify(message)); },
        sendRaw(text) { ws.send(text); },
        action(action) { client.send({ type: 'action', action }); },
        /** Next message of `type` (already queued or still to come). */
        next(type, timeout = 4000) {
            const i = queue.findIndex(m => m.type === type);
            if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
            return new Promise((resolve, reject) => {
                const waiter = { type };
                const timer = setTimeout(() => {
                    waiters.splice(waiters.indexOf(waiter), 1);
                    reject(new Error(`timed out waiting for '${type}'; unconsumed: [${queue.map(m => m.type).join(', ')}]`));
                }, timeout);
                waiter.resolve = (msg) => { clearTimeout(timer); resolve(msg); };
                waiters.push(waiter);
            });
        },
        /** Queued messages of `type`, without consuming them. */
        peek(type) { return queue.filter(m => m.type === type); },
        /** Drop everything queued so far. */
        drain() { return queue.splice(0, queue.length); },
        /**
         * Resolve once the server has handled everything this client sent so
         * far. Messages on one socket are handled in order, so the pong comes
         * back after any replies and broadcasts the earlier ones produced.
         */
        async sync() {
            client.send({ type: 'ping' });
            await client.next('pong');
        },
        close() { ws.terminate(); },
    };
    return client;
}

/**
 * Connect and join a game; resolves after the server's `joined` reply.
 * `fields` are the join_game fields (gameId, userId, role, lineupData, ...).
 */
export async function join(server, fields, wsOptions) {
    const client = await connect(server, wsOptions);
    client.send({ type: 'join_game', ...fields });
    await client.next('joined');
    return client;
}

/**
 * Minimal PostgREST stand-in covering the queries the server makes:
 * `GET /rest/v1/<table>?col=eq.value` and `PATCH /rest/v1/<table>?col=eq.value`.
 *
 * `fake.tables.games` / `fake.tables.series` are plain arrays of rows.
 * `fake.intercept` may be set to an async function called with
 * `{ method, table, body }` before each request is served; return 'fail' to
 * answer 503 instead, or 'reject' to answer 400 (await inside it to delay
 * the request).
 * `fake.requests` records every request in arrival order.
 */
export async function startFakeSupabase() {
    const fake = {
        tables: { games: [], series: [] },
        requests: [],
        intercept: null,
    };

    const httpServer = createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
            const url = new URL(req.url, 'http://localhost');
            const table = url.pathname.replace('/rest/v1/', '');
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
            const entry = { method: req.method, table, query: url.search, body };
            fake.requests.push(entry);

            const verdict = fake.intercept ? await fake.intercept(entry) : undefined;
            if (verdict === 'fail') {
                res.writeHead(503, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: 'fake outage', code: '503' }));
                return;
            }
            if (verdict === 'reject') {
                // What PostgREST says to a request it can never serve, such
                // as an id that is not a uuid.
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ message: 'invalid input syntax for type uuid', code: '22P02' }));
                return;
            }

            const rows = fake.tables[table] || [];
            const filters = [...url.searchParams].filter(([key]) => key !== 'select');
            const matches = rows.filter(row => filters.every(([col, expr]) =>
                expr.startsWith('eq.') && String(row[col]) === expr.slice(3)));

            if (req.method === 'GET' && (req.headers.accept || '').includes('vnd.pgrst.object')) {
                // `.single()`: exactly one row as an object, anything else is 406.
                if (matches.length === 1) {
                    res.writeHead(200, { 'Content-Type': 'application/vnd.pgrst.object+json' });
                    res.end(JSON.stringify(matches[0]));
                } else {
                    res.writeHead(406, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        code: 'PGRST116',
                        details: `The result contains ${matches.length} rows`,
                        hint: null,
                        message: 'JSON object requested, multiple (or no) rows returned',
                    }));
                }
            } else if (req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(matches));
            } else if (req.method === 'PATCH') {
                for (const row of matches) Object.assign(row, body);
                res.writeHead(204);
                res.end();
            } else {
                res.writeHead(405);
                res.end();
            }
        });
    });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));

    fake.url = `http://127.0.0.1:${httpServer.address().port}`;
    /** Environment that points a spawned server at this fake. */
    fake.env = { SUPABASE_URL: fake.url, SUPABASE_SERVICE_KEY: 'test-service-key' };
    fake.reads = (table) => fake.requests.filter(r => r.method === 'GET' && (!table || r.table === table));
    /** Saves of one game. Tests share the fake, so "no writes" is asked per game. */
    fake.gameWrites = (gameId) => fake.requests.filter(r =>
        r.method === 'PATCH' && r.table === 'games' && r.query.includes(`id=eq.${gameId}`));
    fake.stop = () => new Promise(resolve => {
        httpServer.closeAllConnections();
        httpServer.close(resolve);
    });
    return fake;
}

/** Poll until `predicate()` is truthy; throws with `label` after `timeout` ms. */
export async function waitFor(predicate, label = 'condition', timeout = 4000) {
    const deadline = Date.now() + timeout;
    for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
        await sleep(20);
    }
}
