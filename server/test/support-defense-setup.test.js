/**
 * DEFENSE_SETUP_COMMIT: the alignment editor's one atomic action. Who plays
 * where, who leaves, where a substitute bats, and what a malformed commit
 * must not be able to do.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, findCard, whoseTurn } from './helpers.js';
import { plainGame } from './atbat-fixtures.js';
import { atDefenseSub, late, alignmentOf, FIELD_SLOTS } from './support-fixtures.js';

const nativeAt = (slot) => (c) => c.type === 'hitter'
    && (c.positions || []).some(p => (slot.startsWith('LF-RF') ? ['LF', 'RF'] : [slot]).includes(p.position));

/** Home in the field in the 7th (backups may enter), defense to act. */
function defenseScene(homeOpts) {
    return atDefenseSub(late(plainGame({ homeOpts })));
}

const bySlot = (team, slot) => team.lineup.find(p => p.assignedPosition === slot);
const battingIndex = (team, cardId) => team.lineup.findIndex(p => p.cardId === cardId);

// ---------------------------------------------------------------------------
// Commits
// ---------------------------------------------------------------------------

test('committing the current alignment changes nobody', () => {
    const scene = defenseScene();
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment: alignmentOf(scene.homeTeam) });
    assert.deepEqual(after.homeTeam.lineup, scene.homeTeam.lineup);
    assert.deepEqual(after.homeTeam.bench, scene.homeTeam.bench);
    assert.equal(after.phase, 'defense_sub', 'a mid-at-bat commit keeps the phase');
    assert.equal(after.gameLog.at(-1), 'Defense set');
});

test('a substitute takes the replaced player\'s spot in the batting order', () => {
    const scene = defenseScene();
    const sub = scene.homeTeam.bench[0];
    const out = bySlot(scene.homeTeam, 'DH');
    const spot = battingIndex(scene.homeTeam, out.cardId);
    const alignment = { ...alignmentOf(scene.homeTeam), DH: sub.cardId };
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment });

    assert.equal(after.homeTeam.lineup[spot].cardId, sub.cardId);
    assert.equal(after.homeTeam.lineup[spot].assignedPosition, 'DH');
    assert.equal(after.homeTeam.archivedPlayers[out.cardId].name, out.name);
    assert.ok(after.homeTeam.usedPlayers.includes(out.cardId));
    assert.ok(!after.homeTeam.bench.some(p => p.cardId === sub.cardId));
    assert.equal(after.homeTeam.fieldingAt.DH, sub.cardId);
    assert.equal(after.homeTeam.roster[out.cardId].name, out.name, 'the box score can still find him');
});

test('two players trading positions keep their batting spots and get their own fielding', () => {
    const scene = defenseScene();
    const dh = bySlot(scene.homeTeam, 'DH');
    const first = bySlot(scene.homeTeam, '1B');
    const alignment = { ...alignmentOf(scene.homeTeam), DH: first.cardId, '1B': dh.cardId };
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment });

    assert.equal(battingIndex(after.homeTeam, dh.cardId), battingIndex(scene.homeTeam, dh.cardId));
    assert.equal(battingIndex(after.homeTeam, first.cardId), battingIndex(scene.homeTeam, first.cardId));
    assert.equal(bySlot(after.homeTeam, '1B').cardId, dh.cardId);
    assert.equal(bySlot(after.homeTeam, 'DH').fielding, 0, 'a DH does not field');
    assert.deepEqual(after.homeTeam.bench, scene.homeTeam.bench);
});

test('a backup cannot be brought in before the 7th', () => {
    const scene = atDefenseSub(plainGame());
    const sub = scene.homeTeam.bench[0];
    const alignment = { ...alignmentOf(scene.homeTeam), DH: sub.cardId };
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment });
    assert.deepEqual(after.homeTeam.lineup, scene.homeTeam.lineup);
    assert.match(after.gameLog.at(-1), /Backup players cannot enter/);
});

test('an out-of-position alignment is refused while a native one is possible', () => {
    const scene = defenseScene();
    const ss = bySlot(scene.homeTeam, 'SS');
    const cf = bySlot(scene.homeTeam, 'CF');
    // Make sure the two really are out of position after the swap.
    const pure = {
        ...scene,
        homeTeam: {
            ...scene.homeTeam,
            lineup: scene.homeTeam.lineup.map(p => {
                if (p.cardId === ss.cardId) return { ...p, positions: [{ position: 'SS', fielding: 3 }] };
                if (p.cardId === cf.cardId) return { ...p, positions: [{ position: 'CF', fielding: 2 }] };
                return p;
            }),
        },
    };
    const alignment = { ...alignmentOf(pure.homeTeam), SS: cf.cardId, CF: ss.cardId };
    const after = act(pure, { type: 'DEFENSE_SETUP_COMMIT', alignment });
    assert.deepEqual(after.homeTeam.lineup, pure.homeTeam.lineup);
    assert.match(after.gameLog.at(-1), /native arrangement exists/);
});

test('at a half-inning boundary the editor is forced once, then remembered', () => {
    // Home's shortstop is not a shortstop and nobody else can play there.
    let scene = { ...plainGame(), phase: 'defense_setup' };
    const noShortstops = (p) => ({ ...p, positions: (p.positions || []).filter(x => x.position !== 'SS') });
    scene = {
        ...scene,
        homeTeam: {
            ...scene.homeTeam,
            lineup: scene.homeTeam.lineup.map(noShortstops),
            bench: scene.homeTeam.bench.map(noShortstops),
        },
    };
    assert.equal(whoseTurn(scene), 'home');
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment: alignmentOf(scene.homeTeam) });
    assert.notEqual(after.phase, 'defense_setup', 'accepted: no native arrangement exists');
    assert.ok(after.homeTeam.lastAcknowledgedAlignmentSig);
});

// ---------------------------------------------------------------------------
// Malformed commits
// ---------------------------------------------------------------------------

/** A commit that must leave both rosters exactly as they were, without throwing. */
function assertRefused(scene, alignment) {
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment });
    assert.deepEqual(after.homeTeam, scene.homeTeam);
    assert.deepEqual(after.awayTeam, scene.awayTeam);
    assert.equal(after.phase, scene.phase);
}

test('an alignment with a missing slot, a duplicate card or an unknown card is refused', () => {
    const scene = defenseScene();
    const good = alignmentOf(scene.homeTeam);
    const { CF: _dropped, ...missing } = good;
    assertRefused(scene, missing);
    assertRefused(scene, { ...good, CF: good.SS });
    assertRefused(scene, { ...good, CF: 'no-such-card' });
    assertRefused(scene, { ...good, CF: scene.awayTeam.bench[0].cardId });
});

test('an alignment that is not an object is refused', () => {
    const scene = defenseScene();
    for (const alignment of [undefined, null, 'C', 7, [], true]) assertRefused(scene, alignment);
});

test('a card id that names an Object.prototype member is an unknown card', () => {
    const scene = defenseScene();
    const good = alignmentOf(scene.homeTeam);
    for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
        assertRefused(scene, { ...good, DH: id });
    }
});

test('keys beyond the nine slots are ignored', () => {
    // An extra key naming the player being replaced used to throw.
    const scene = defenseScene();
    const sub = scene.homeTeam.bench[0];
    const out = bySlot(scene.homeTeam, 'DH');
    const alignment = { ...alignmentOf(scene.homeTeam), DH: sub.cardId, extra: out.cardId, bench: out.cardId };
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment });

    assert.equal(bySlot(after.homeTeam, 'DH').cardId, sub.cardId);
    assert.ok(!after.homeTeam.lineup.some(p => p.cardId === out.cardId));
    assert.deepEqual(after.homeTeam.lineup.map(p => p.assignedPosition).sort(), [...FIELD_SLOTS].sort());
});

// ---------------------------------------------------------------------------
// Where substitutes bat
// ---------------------------------------------------------------------------

/** Home bats DH first and 1B last, so batting order and slot order disagree. */
const DH_LEADS_OFF = ['DH', 'C', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', '1B'];

test('two substitutes each bat where the player they replaced did', () => {
    const scene = defenseScene({ order: DH_LEADS_OFF });
    const [newDh, newFirst] = scene.homeTeam.bench;
    const oldDh = bySlot(scene.homeTeam, 'DH');
    const oldFirst = bySlot(scene.homeTeam, '1B');
    assert.equal(battingIndex(scene.homeTeam, oldDh.cardId), 0);
    assert.equal(battingIndex(scene.homeTeam, oldFirst.cardId), 8);

    const alignment = { ...alignmentOf(scene.homeTeam), DH: newDh.cardId, '1B': newFirst.cardId };
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment });

    assert.equal(battingIndex(after.homeTeam, newDh.cardId), 0, 'the new DH leads off like the old one');
    assert.equal(battingIndex(after.homeTeam, newFirst.cardId), 8, 'the new first baseman bats last');
});

test('a substitute who takes a moved player\'s position bats for the player who left', () => {
    // The catcher and the DH leave. The new catcher replaces the catcher; the
    // other substitute goes to 1B while the first baseman moves to DH, so he
    // is in for the DH and bats in the DH's spot.
    const catcher = findCard(nativeAt('C'), 'hitter');
    const utility = findCard(c => c.type === 'hitter' && c.id !== catcher.id && c.name !== catcher.name, 'hitter');
    const scene = defenseScene({ order: DH_LEADS_OFF, bench: [catcher, utility] });
    const home = scene.homeTeam;
    const newCatcher = home.bench.find(p => p.cardId === catcher.id);
    const other = home.bench.find(p => p.cardId === utility.id);
    const oldCatcher = bySlot(home, 'C');
    const oldDh = bySlot(home, 'DH');
    const first = bySlot(home, '1B');

    const alignment = { ...alignmentOf(home), C: newCatcher.cardId, '1B': other.cardId, DH: first.cardId };
    const after = act(scene, { type: 'DEFENSE_SETUP_COMMIT', alignment });

    assert.equal(battingIndex(after.homeTeam, newCatcher.cardId), battingIndex(home, oldCatcher.cardId));
    assert.equal(battingIndex(after.homeTeam, other.cardId), battingIndex(home, oldDh.cardId));
    assert.equal(battingIndex(after.homeTeam, first.cardId), battingIndex(home, first.cardId), 'the mover keeps his spot');
    assert.equal(after.homeTeam.currentBatterIndex, home.currentBatterIndex);
});
