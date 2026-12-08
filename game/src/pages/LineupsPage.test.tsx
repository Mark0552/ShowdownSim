import { describe, test, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { HitterCard, PitcherCard, FieldPosition, PitcherRole } from '../types/cards';
import type { RosterSlot, Team } from '../types/team';
import type { SavedLineup } from '../lib/lineups';
import LineupsPage from './LineupsPage';

const saved: SavedLineup[] = [];
vi.mock('../lib/lineups', () => ({
    getLineups: vi.fn(async () => saved),
    copyLineup: vi.fn(),
    deleteLineup: vi.fn(),
}));

function hitter(id: string, position: FieldPosition, points = 100): HitterCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points, onBase: 8, speed: 12, hand: 'R',
        positions: [{ position, fielding: 1 }], icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
}

function pitcher(id: string, role: PitcherRole): PitcherCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points: 100, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher',
    };
}

const LINEUP: [string, FieldPosition][] = [
    ['C', 'C'], ['1B', '1B'], ['2B', '2B'], ['3B', '3B'], ['SS', 'SS'],
    ['LF-RF-1', 'LF'], ['LF-RF-2', 'RF'], ['CF', 'CF'], ['DH', 'DH'],
];

function legalTeam(): Team {
    const slots: RosterSlot[] = [
        ...LINEUP.map(([slot, pos], i) => ({ card: hitter(`h-${slot}`, pos), assignedPosition: slot, battingOrder: i + 1, isBackup: false })),
        ...[1, 2, 3, 4].map(i => ({ card: pitcher(`sp-${i}`, 'Starter'), assignedPosition: `Starter-${i}`, battingOrder: null, isBackup: false })),
        ...[1, 2, 3].map(i => ({ card: pitcher(`rp-${i}`, 'Reliever'), assignedPosition: 'Reliever', battingOrder: null, isBackup: false })),
        ...[1, 2, 3, 4].map(i => ({ card: hitter(`bench-${i}`, 'DH'), assignedPosition: 'bench', battingOrder: null, isBackup: true })),
    ];
    return { name: '', rules: 'AL', slots };
}

const row = (id: string, name: string, data: Team): SavedLineup =>
    ({ id, name, data, user_id: 'u', created_at: '2026-07-01T00:00:00Z', updated_at: '2026-07-01T00:00:00Z' }) as SavedLineup;

describe('lineup status', () => {
    test('ready, unfinished and illegal lineups are told apart in words', async () => {
        const team = legalTeam();
        const short: Team = { ...team, slots: team.slots.filter(s => !['h-C', 'sp-4'].includes(s.card.id)) };
        const misplaced: Team = { ...team, slots: team.slots.map(s => (s.card.id === 'h-SS' ? { ...s, card: hitter('h-SS', 'C') } : s)) };
        saved.splice(0, saved.length, row('a', 'Opening Day', team), row('b', 'Half done', short), row('c', 'Catcher at short', misplaced));

        render(<LineupsPage onBack={() => {}} onEditLineup={() => {}} />);
        const item = async (name: string) => (await screen.findByText(name)).closest('.lineup-item') as HTMLElement;

        expect(within(await item('Opening Day')).getByText('Ready')).toBeTruthy();

        const half = await item('Half done');
        expect(within(half).getByText('Incomplete 18/20')).toBeTruthy();
        expect(within(half).getByText('Empty slots: C, SP4')).toBeTruthy();

        const illegal = await item('Catcher at short');
        expect(within(illegal).getByText('Not legal')).toBeTruthy();
        expect(within(illegal).getByText('h-SS cannot play SS')).toBeTruthy();
    });
});

describe('older saves', () => {
    test('a hitter saved without a batting order leaves the lineup ready, with a note', async () => {
        // What the builder used to save for a card dropped onto a filled slot.
        const team = legalTeam();
        const unnumbered: Team = { ...team, slots: team.slots.map(s => (s.card.id === 'h-DH' ? { ...s, battingOrder: null } : s)) };
        saved.splice(0, saved.length, row('d', 'Replaced DH', unnumbered));

        render(<LineupsPage onBack={() => {}} onEditLineup={() => {}} />);
        const item = (await screen.findByText('Replaced DH')).closest('.lineup-item') as HTMLElement;

        expect(within(item).getByText('Ready')).toBeTruthy();
        const note = within(item).getByText(/h-DH has no batting order and will bat in the open spot/);
        expect(note.closest('ul')!.className).toContain('lineup-item-warnings');
    });
});
