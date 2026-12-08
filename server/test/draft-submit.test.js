/**
 * validateSubmittedLineup: the gate between a client-submitted lineup for a
 * drafted team and the play engine. The client only gets to choose positions,
 * batting order and rotation order; everything else comes from the server's
 * own record of the draft.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allCards, initializeGame, HOME, AWAY } from './helpers.js';
import { runDraft, clientLineup } from './draft-helpers.js';
import { validateSubmittedLineup } from '../engine/draft.js';

const draft = runDraft();
const cards = allCards();
const byId = new Map(cards.map(c => [c.id, c]));

const submit = (lineup, side = 'home') => validateSubmittedLineup(lineup, draft[side], cards);
const slotOf = (lineup, pred) => lineup.slots.find(pred);
const starters = (lineup) => lineup.slots.filter(s => s.card.type === 'hitter' && s.assignedPosition !== 'bench');
const bench = (lineup) => lineup.slots.filter(s => s.assignedPosition === 'bench');

test('accepts the default lineup a client sends back unchanged', () => {
    const result = submit(clientLineup(draft, 'home'));
    assert.equal(result.slots.length, 20);
    assert.deepEqual(
        result.slots.map(s => s.card.id).sort(),
        [...draft.home.starterHitters, ...draft.home.benchHitters,
            ...draft.home.starterPitchers, ...draft.home.reliefPitchers].sort(),
    );
});

test('keeps the positions, batting order and rotation the client chose', () => {
    const lineup = clientLineup(draft, 'home');
    const [a, b] = starters(lineup);
    [a.battingOrder, b.battingOrder] = [b.battingOrder, a.battingOrder];
    const sp1 = slotOf(lineup, s => s.assignedPosition === 'Starter-1');
    const sp4 = slotOf(lineup, s => s.assignedPosition === 'Starter-4');
    [sp1.assignedPosition, sp4.assignedPosition] = ['Starter-4', 'Starter-1'];
    // 1B and DH accept any hitter, so those two can always trade places.
    const first = slotOf(lineup, s => s.assignedPosition === '1B');
    const dh = slotOf(lineup, s => s.assignedPosition === 'DH');
    [first.assignedPosition, dh.assignedPosition] = ['DH', '1B'];

    const result = submit(lineup);
    const out = (id) => slotOf(result, s => s.card.id === id);
    assert.equal(out(a.card.id).battingOrder, a.battingOrder);
    assert.equal(out(b.card.id).battingOrder, b.battingOrder);
    assert.equal(out(sp1.card.id).assignedPosition, 'Starter-4');
    assert.equal(out(sp4.card.id).assignedPosition, 'Starter-1');
    assert.equal(out(first.card.id).assignedPosition, 'DH');
    assert.equal(out(dh.card.id).assignedPosition, '1B');
});

test('card stats come from the server pool, not from the submission', () => {
    const lineup = clientLineup(draft, 'home');
    const hitter = starters(lineup)[0];
    hitter.card.onBase = 20;
    hitter.card.speed = 30;
    hitter.card.icons = ['V', 'S', 'HR', 'SB', 'G'];
    hitter.card.chart = { ...hitter.card.chart, SO: null, GB: null, FB: null, HR: '1-20' };
    hitter.card.positions = [{ position: 'C', fielding: 12 }];
    const sp = slotOf(lineup, s => s.assignedPosition === 'Starter-1');
    sp.card.control = 12;
    sp.card.ip = 15;
    sp.card.role = 'Reliever';

    const result = submit(lineup);
    for (const tampered of [hitter, sp]) {
        const real = byId.get(tampered.card.id);
        const { imagePath, ...got } = slotOf(result, s => s.card.id === tampered.card.id).card;
        const { imagePath: _ignored, ...want } = real;
        assert.deepEqual(got, want);
    }
});

test('rebuilt cards are copies, so play state never aliases the shared pool', () => {
    const result = submit(clientLineup(draft, 'home'));
    for (const slot of result.slots) {
        const real = byId.get(slot.card.id);
        assert.notEqual(slot.card, real);
        assert.notEqual(slot.card.chart, real.chart);
        assert.notEqual(slot.card.icons, real.icons);
    }
});

test('isBackup follows the draft bucket, whatever the client sends', () => {
    const lineup = clientLineup(draft, 'home');
    for (const s of bench(lineup)) s.isBackup = false;
    for (const s of starters(lineup)) s.isBackup = true;

    const result = submit(lineup);
    assert.equal(bench(result).length, draft.home.benchHitters.length);
    assert.ok(bench(result).every(s => s.isBackup === true));
    assert.ok(starters(result).every(s => s.isBackup === false));
});

test('a hitter drafted to the bench cannot be submitted as a starter', () => {
    const lineup = clientLineup(draft, 'home');
    const benched = bench(lineup)[0];
    const dh = slotOf(lineup, s => s.assignedPosition === 'DH');
    // Trade places: the bench bat (paid for at 1/5 cost) takes the DH slot.
    benched.assignedPosition = 'DH';
    benched.battingOrder = dh.battingOrder;
    benched.isBackup = false;
    dh.assignedPosition = 'bench';
    dh.battingOrder = null;
    dh.isBackup = true;

    assert.throws(() => submit(lineup), /drafted/i);
});

test('the lineup the caller holds is the sanitised one', () => {
    // The WebSocket handler stores the object it passed in, so tampering has
    // to be gone from that object, not only from the return value.
    const lineup = clientLineup(draft, 'home');
    const hitter = starters(lineup)[0];
    hitter.card.onBase = 20;
    lineup.injected = { anything: true };

    const result = submit(lineup);
    assert.equal(result, lineup);
    assert.equal(slotOf(lineup, s => s.card.id === hitter.card.id).card.onBase, byId.get(hitter.card.id).onBase);
    assert.deepEqual(Object.keys(lineup).sort(), ['name', 'rules', 'slots']);
});

test('image paths: the web client base prefix is kept, anything else is replaced', () => {
    const lineup = clientLineup(draft, 'home', '/ShowdownSim/');
    const [kept, offsite, unrelated] = lineup.slots;
    const canonical = (slot) => byId.get(slot.card.id).imagePath.replace(/\\/g, '/');
    offsite.card.imagePath = `https://example.invalid/x?${canonical(offsite)}`;
    unrelated.card.imagePath = '/ShowdownSim/cards/other.jpg';

    const result = submit(lineup);
    const out = (slot) => slotOf(result, s => s.card.id === slot.card.id).card.imagePath;
    assert.equal(out(kept), `/ShowdownSim/${canonical(kept)}`);
    assert.equal(out(offsite), canonical(offsite));
    assert.equal(out(unrelated), canonical(unrelated));
});

test('batting order must be the whole numbers 1-9, each used once', () => {
    const fractional = clientLineup(draft, 'home');
    starters(fractional)[0].battingOrder = 1.5;
    assert.throws(() => submit(fractional), /batting order/i);

    const text = clientLineup(draft, 'home');
    starters(text)[0].battingOrder = '1';
    assert.throws(() => submit(text), /batting order/i);

    const repeated = clientLineup(draft, 'home');
    starters(repeated)[0].battingOrder = starters(repeated)[1].battingOrder;
    assert.throws(() => submit(repeated), /assigned twice/);

    const benchOrder = clientLineup(draft, 'home');
    bench(benchOrder)[0].battingOrder = 3;
    assert.throws(() => submit(benchOrder), /batting ?order/i);
});

test('rejects rosters that are not exactly the drafted twenty', () => {
    const short = clientLineup(draft, 'home');
    short.slots.pop();
    assert.throws(() => submit(short), /expected 20 slots/);

    const repeated = clientLineup(draft, 'home');
    repeated.slots[1] = structuredClone(repeated.slots[0]);
    assert.throws(() => submit(repeated), /Duplicate card/);

    const foreign = clientLineup(draft, 'home');
    foreign.slots[0].card = structuredClone(clientLineup(draft, 'away').slots[0].card);
    assert.throws(() => submit(foreign), /not on your drafted roster|does not match/i);

    const noId = clientLineup(draft, 'home');
    delete noId.slots[0].card.id;
    assert.throws(() => submit(noId), /missing card\.id/);

    assert.throws(() => submit(null), /missing slots/);
    assert.throws(() => submit({ slots: 'nope' }), /missing slots/);
});

test('rejects malformed slot entries instead of crashing', () => {
    const lineup = clientLineup(draft, 'home');
    lineup.slots[0] = null;
    assert.throws(() => submit(lineup), /missing card\.id/);
});

test('rejects illegal slot assignments', () => {
    const doubled = clientLineup(draft, 'home');
    const dh = slotOf(doubled, s => s.assignedPosition === 'DH');
    dh.assignedPosition = '1B';
    assert.throws(() => submit(doubled), /assigned twice/);

    // Every lineup has a hitter who cannot catch; put one behind the plate.
    const misfit = clientLineup(draft, 'home');
    const catcher = slotOf(misfit, s => s.assignedPosition === 'C');
    const nonCatcher = starters(misfit).find(s => !byId.get(s.card.id).positions.some(p => p.position === 'C'));
    [catcher.assignedPosition, nonCatcher.assignedPosition] = [nonCatcher.assignedPosition, 'C'];
    assert.throws(() => submit(misfit), /cannot play C/);

    const badHitterSlot = clientLineup(draft, 'home');
    starters(badHitterSlot)[0].assignedPosition = 'Starter-1';
    assert.throws(() => submit(badHitterSlot), /invalid slot/);

    const badRotation = clientLineup(draft, 'home');
    slotOf(badRotation, s => s.assignedPosition === 'Starter-2').assignedPosition = 'Starter-1';
    assert.throws(() => submit(badRotation), /assigned twice/);

    const spInPen = clientLineup(draft, 'home');
    slotOf(spInPen, s => s.assignedPosition === 'Starter-3').assignedPosition = 'Reliever';
    assert.throws(() => submit(spInPen), /Starter-1\.\.4/);

    const rpInRotation = clientLineup(draft, 'home');
    slotOf(rpInRotation, s => s.assignedPosition === 'Reliever' || s.assignedPosition === 'Closer')
        .assignedPosition = 'Starter-1';
    assert.throws(() => submit(rpInRotation), /Reliever' or 'Closer'/);
});

test('validated lineups start a game with the canonical cards and bench flags', () => {
    const home = submit(clientLineup(draft, 'home'), 'home');
    const away = submit(clientLineup(draft, 'away'), 'away');
    const state = initializeGame(home, away, HOME, AWAY);

    assert.equal(state.phase, 'sp_roll');
    for (const [side, team] of [['home', state.homeTeam], ['away', state.awayTeam]]) {
        assert.deepEqual(team.lineup.map(p => p.cardId).sort(), [...draft[side].starterHitters].sort());
        assert.deepEqual(team.bench.map(p => p.cardId).sort(), [...draft[side].benchHitters].sort());
        assert.ok(team.bench.every(p => p.isBackup));
        for (const p of team.lineup) {
            assert.equal(p.onBase, byId.get(p.cardId).onBase);
            assert.deepEqual(p.chart, byId.get(p.cardId).chart);
        }
    }
});
