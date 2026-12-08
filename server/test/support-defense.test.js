/**
 * The defensive-alignment rules every substitution shares (defense.js):
 * when a backup may enter, what a player is worth at a slot, what is derived
 * from a lineup, and whether a native arrangement exists.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startedGame } from './helpers.js';
import {
    canBackupEnter, backupRejection, placeAtSlot, refreshDefense, validPossible, cardCanPlaySlotNatively,
} from '../engine/defense.js';

const card = (positions, extra = {}) => ({
    cardId: 'x', name: 'X', type: 'hitter', assignedPosition: 'bench', fielding: 0, arm: 0,
    positions: Object.entries(positions).map(([position, fielding]) => ({ position, fielding })),
    ...extra,
});

test('backups may enter from the 7th, the home team from the bottom of the 6th', () => {
    const at = (inning, halfInning) => ({ inning, halfInning });
    assert.equal(canBackupEnter(at(5, 'bottom'), true), false);
    assert.equal(canBackupEnter(at(6, 'top'), true), false);
    assert.equal(canBackupEnter(at(6, 'bottom'), true), true);
    assert.equal(canBackupEnter(at(6, 'bottom'), false), false);
    assert.equal(canBackupEnter(at(7, 'top'), false), true);
    assert.equal(canBackupEnter(at(7, 'top'), true), true);
    assert.equal(canBackupEnter(at(12, 'bottom'), false), true);
    assert.match(backupRejection(true), /bottom of the 6th/);
    assert.match(backupRejection(false), /top of the 7th/);
});

test('a player fields a slot with his own card\'s rating for it', () => {
    const utility = card({ SS: 3, '2B': 2, LF: 1 });
    assert.deepEqual([placeAtSlot(utility, 'SS').fielding, placeAtSlot(utility, 'SS').arm], [3, 0]);
    assert.equal(placeAtSlot(utility, '2B').fielding, 2);
    assert.equal(placeAtSlot(utility, 'LF-RF-2').fielding, 1, 'a corner-outfield slot takes his LF or RF rating');
    assert.equal(placeAtSlot(utility, 'CF').fielding, 0, 'no rating at a position his card does not list');
    assert.equal(placeAtSlot(utility, 'DH').fielding, 0);
    assert.equal(placeAtSlot(utility, 'SS').assignedPosition, 'SS');
});

test('a catcher\'s rating is his arm, not infield fielding', () => {
    const catcher = card({ C: 9, '1B': 0 });
    const behindThePlate = placeAtSlot(catcher, 'C');
    assert.deepEqual([behindThePlate.fielding, behindThePlate.arm], [0, 9]);
    const atFirst = placeAtSlot(catcher, '1B');
    assert.deepEqual([atFirst.fielding, atFirst.arm], [0, 0]);
    assert.deepEqual([placeAtSlot(card({ SS: 3 }), 'C').fielding, placeAtSlot(card({ SS: 3 }), 'C').arm], [0, 0]);
});

test('placing a player returns a copy and leaves the original alone', () => {
    const original = card({ SS: 3 });
    const before = structuredClone(original);
    const placed = placeAtSlot(original, 'SS');
    assert.notEqual(placed, original);
    assert.deepEqual(original, before);
});

test('refreshDefense derives totals, catcher arm, fieldingAt and roster from the lineup', () => {
    const base = startedGame().homeTeam;
    const team = { ...base, totalInfieldFielding: -99, totalOutfieldFielding: -99, catcherArm: -99, fieldingAt: {}, roster: {} };
    const out = refreshDefense(team);
    assert.equal(out, team, 'updates the object it is given');
    assert.equal(team.totalInfieldFielding, base.totalInfieldFielding);
    assert.equal(team.totalOutfieldFielding, base.totalOutfieldFielding);
    assert.equal(team.catcherArm, base.catcherArm);
    assert.deepEqual(team.fieldingAt, base.fieldingAt);
    assert.deepEqual(Object.keys(team.roster).sort(), Object.keys(base.roster).sort());

    const infield = base.lineup.filter(p => ['1B', '2B', '3B', 'SS'].includes(p.assignedPosition));
    assert.equal(base.totalInfieldFielding, infield.reduce((n, p) => n + p.fielding, 0), 'fixture lineups are all at their own positions');
    assert.equal(base.catcherArm, base.lineup.find(p => p.assignedPosition === 'C').arm);
    assert.equal(base.fieldingAt.P, base.pitcher.cardId);
});

test('a native arrangement exists for a normal lineup and not without a catcher', () => {
    const lineup = startedGame().homeTeam.lineup;
    assert.equal(validPossible(lineup), true);
    const noCatchers = lineup.map(p => ({ ...p, positions: p.positions.filter(x => x.position !== 'C') }));
    assert.equal(validPossible(noCatchers), false);
    assert.equal(validPossible(lineup.slice(0, 6)), false, 'too few players for seven positions');
    assert.equal(validPossible(null), false);
});

test('one player cannot cover two positions at once', () => {
    // Eight specialists and nobody for 3B except the shortstop: no arrangement.
    const lineup = startedGame().homeTeam.lineup;
    const third = lineup.find(p => p.assignedPosition === '3B');
    const short = lineup.find(p => p.assignedPosition === 'SS');
    const squeezed = lineup.map(p => {
        if (p === short) return { ...p, positions: [{ position: 'SS', fielding: 3 }, { position: '3B', fielding: 1 }] };
        if (p === third) return { ...p, positions: [{ position: '1B', fielding: 0 }] };
        return { ...p, positions: p.positions.filter(x => !['SS', '3B'].includes(x.position)) };
    });
    assert.equal(validPossible(squeezed), false);
});

test('LF and RF both count as native for the corner-outfield slots', () => {
    assert.equal(cardCanPlaySlotNatively(card({ RF: 1 }), 'LF-RF-1'), true);
    assert.equal(cardCanPlaySlotNatively(card({ LF: 1 }), 'LF-RF-2'), true);
    assert.equal(cardCanPlaySlotNatively(card({ CF: 2 }), 'LF-RF-1'), false);
    assert.equal(cardCanPlaySlotNatively(card({ SS: 2 }), 'SS'), true);
    assert.equal(cardCanPlaySlotNatively(null, 'SS'), false);
});
