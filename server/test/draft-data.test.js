/**
 * The server keeps its own copy of the card data (server/data) because its
 * Docker build context cannot reach the rest of the repo. The web client is
 * built from simulation/*.json. Draft mode needs both sides to agree on every
 * card, so the copies must not drift.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { allCards } from './helpers.js';

const serverData = (name) => fileURLToPath(new URL(`../data/${name}`, import.meta.url));
const sourceData = (name) => fileURLToPath(new URL(`../../simulation/${name}`, import.meta.url));

for (const name of ['hitters.json', 'pitchers.json']) {
    test(`server/data/${name} matches simulation/${name} byte for byte`, { skip: !existsSync(sourceData(name)) }, () => {
        assert.ok(
            readFileSync(serverData(name)).equals(readFileSync(sourceData(name))),
            `server/data/${name} is out of date: copy simulation/${name} over it`,
        );
    });
}

test('the pool is 753 hitters and 443 pitchers with unique ids', () => {
    const cards = allCards();
    assert.equal(cards.filter(c => c.type === 'hitter').length, 753);
    assert.equal(cards.filter(c => c.type === 'pitcher').length, 443);
    assert.equal(new Set(cards.map(c => c.id)).size, cards.length);
});

test('every hitter has a position and every pitcher a role', () => {
    for (const c of allCards()) {
        if (c.type === 'hitter') {
            assert.ok(c.positions.length > 0, `${c.id} has no parsed position`);
        } else {
            assert.ok(['Starter', 'Reliever', 'Closer'].includes(c.role), `${c.id} has role ${c.role}`);
        }
    }
});

test('a hitter lists each position once, at his best rating there', () => {
    const hitters = allCards().filter(c => c.type === 'hitter');
    for (const c of hitters) {
        const names = c.positions.map(p => p.position);
        assert.equal(new Set(names).size, names.length, `${c.id} repeats a position: ${names.join(', ')}`);
    }
    // The two cards whose text names a position and a group containing it.
    const byName = (name) => hitters.find(c => c.name === name);
    // "3B+3, IF+1"
    assert.deepEqual(byName('Shane Halter').positions, [
        { position: '3B', fielding: 3 },
        { position: '2B', fielding: 1 },
        { position: 'SS', fielding: 1 },
    ]);
    // "LF-RF+1, OF+0"
    assert.deepEqual(byName('Roger Cedeno').positions, [
        { position: 'LF', fielding: 1 },
        { position: 'RF', fielding: 1 },
        { position: 'CF', fielding: 0 },
    ]);
});
