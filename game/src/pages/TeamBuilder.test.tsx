import { useEffect, useState } from 'react';
import { describe, test, expect, vi, beforeAll } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import type { Card, HitterCard, PitcherCard, FieldPosition, PitcherRole } from '../types/cards';
import { useTeamStore, type TeamAction } from '../store/teamStore';
import { useDragStore } from '../store/dragStore';
import TeamBuilder from './TeamBuilder';

vi.mock('../lib/lineups', () => ({
    createLineup: vi.fn(async () => ({})),
    updateLineup: vi.fn(async () => ({})),
}));

beforeAll(() => {
    // jsdom has no matchMedia; the catalog uses it to detect the phone layout.
    window.matchMedia = ((query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as typeof window.matchMedia;
});

function hitter(id: string, position: FieldPosition, points = 100): HitterCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points, onBase: 8, speed: 12, hand: 'R',
        positions: [{ position, fielding: 1 }], icons: [],
        chart: { SO: null, GB: null, FB: null, W: null, S: null, SPlus: null, DB: null, TR: null, HR: null },
        imagePath: '', type: 'hitter',
    };
}

function pitcher(id: string, role: PitcherRole, points = 100): PitcherCard {
    return {
        id, name: id, team: 'TST', cardNum: 1, edition: 'UL', year: "'04",
        expansion: 'Base', points, control: 4, ip: 6, role, hand: 'R', icons: [],
        chart: { PU: null, SO: null, GB: null, FB: null, W: null, S: null, DB: null, HR: null },
        imagePath: '', type: 'pitcher',
    };
}

const SS_A = hitter('Shortstop A', 'SS');
const BENCH_BAT = hitter('Bench Bat', 'DH');
const ACE = pitcher('Ace', 'Starter');
const SETUP_MAN = pitcher('Setup Man', 'Reliever');
const POOL: Card[] = [SS_A, BENCH_BAT, ACE, SETUP_MAN];

const add = (card: Card, slotKey: string): TeamAction => ({ type: 'ADD_TO_SLOT', card, slotKey });

/** Mirrors App: the team is loaded first, then the builder mounts. */
function Harness({ cards, setup }: { cards: Card[]; setup: TeamAction[] }) {
    const teamStore = useTeamStore();
    const dragStore = useDragStore();
    const { dispatch } = teamStore;
    const [ready, setReady] = useState(false);
    useEffect(() => { setup.forEach(dispatch); setReady(true); }, [setup, dispatch]);
    if (!ready) return null;
    return <TeamBuilder cards={cards} teamStore={teamStore} dragStore={dragStore} onBack={() => {}} />;
}

function renderBuilder(setup: TeamAction[] = [], cards: Card[] = POOL) {
    const { container } = render(<Harness cards={cards} setup={setup} />);
    const all = (selector: string) => Array.from(container.querySelectorAll<HTMLElement>(selector));
    const one = (selector: string) => {
        const el = container.querySelector<HTMLElement>(selector);
        if (!el) throw new Error(`no element matches ${selector}`);
        return el;
    };
    const names = (selector: string) => all(selector).map(el => el.textContent ?? '');
    return {
        container, all, one,
        /** Names listed in the catalog, in display order. */
        catalog: () => names('.catalog-card .catalog-card-name'),
        catalogTile: (name: string) => {
            const tile = all('.catalog-card').find(el => el.querySelector('.catalog-card-name')?.textContent === name);
            if (!tile) throw new Error(`${name} is not in the catalog`);
            return tile;
        },
        /** The lineup cell for a position label (C, 1B, ... DH). */
        lineupSlot: (label: string) => {
            const cell = all('.lineup-card').find(el => el.querySelector('.lineup-pos')?.textContent === label);
            if (!cell) throw new Error(`no lineup slot labelled ${label}`);
            return cell;
        },
        /** Pick an option in the catalog's position/type dropdown. */
        filterPosition: (value: string) => fireEvent.change(one('.filter-bar select'), { target: { value } }),
        /** Names on the roster, by panel. */
        roster: () => ({
            lineup: names('.lineup-card .lineup-name'),
            pitchers: names('.rp-card .rp-card-name'),
            bench: names('.bench-card .bench-name'),
        }),
        /** The filled roster cell showing this player. */
        rosterCell: (name: string) => {
            const cell = all('.lineup-card.filled, .rp-card.filled, .bench-card.filled')
                .find(el => el.textContent?.includes(name));
            if (!cell) throw new Error(`${name} is not on the roster`);
            return cell;
        },
    };
}

/** jsdom has no DataTransfer; the handlers only use setData / getData / types. */
function fakeDataTransfer() {
    const data = new Map<string, string>();
    return {
        setData: (type: string, value: string) => { data.set(type, value); },
        getData: (type: string) => data.get(type) ?? '',
        get types() { return [...data.keys()]; },
        effectAllowed: 'none',
        dropEffect: 'none',
    };
}

describe('filling first base', () => {
    const FIRST_BASEMAN = hitter('First Baseman', '1B', 200);
    const SLUGGER = hitter('DH Slugger', 'DH', 400);
    const OUTFIELDER = hitter('Outfielder', 'CF', 300);
    const pool: Card[] = [OUTFIELDER, SLUGGER, FIRST_BASEMAN, ACE];

    test('tapping the 1B slot offers every hitter, natural first basemen first', () => {
        const { catalog, lineupSlot } = renderBuilder([], pool);
        fireEvent.click(lineupSlot('1B'));
        expect(catalog()).toEqual(['First Baseman', 'DH Slugger', 'Outfielder']);
    });

    test('a hitter without 1B on his card can be tapped into the slot, flagged out of position', () => {
        const { catalogTile, lineupSlot, roster } = renderBuilder([], pool);
        fireEvent.click(lineupSlot('1B'));
        fireEvent.click(catalogTile('Outfielder'));
        expect(roster().lineup).toEqual(['Outfielder']);
        expect(lineupSlot('1B').textContent).toContain('OOP -1');
    });

    test('other field slots still list only hitters who play there', () => {
        const { catalog, lineupSlot } = renderBuilder([], pool);
        fireEvent.click(lineupSlot('CF'));
        expect(catalog()).toEqual(['Outfielder']);
    });
});

describe('filling the bench', () => {
    test('tapping the bench slot lists hitters only', () => {
        const { one, catalog } = renderBuilder();
        expect(catalog()).toEqual(expect.arrayContaining(['Ace', 'Setup Man']));
        fireEvent.click(one('.bench-card.empty'));
        expect(catalog().sort()).toEqual(['Bench Bat', 'Shortstop A']);
    });

    test('a pitcher-only catalog filter does not leave the bench with nothing to pick', () => {
        const { one, catalog, filterPosition } = renderBuilder();
        filterPosition('Starter');
        expect(catalog()).toEqual(['Ace']);
        fireEvent.click(one('.bench-card.empty'));
        expect(catalog().sort()).toEqual(['Bench Bat', 'Shortstop A']);
    });

    test('a hitter tapped for the bench is added at 1/5 cost', () => {
        const { one, roster } = renderBuilder([], [hitter('Pricey Bat', 'DH', 101)]);
        fireEvent.click(one('.bench-card.empty'));
        fireEvent.click(one('.catalog-card'));
        expect(roster().bench).toEqual(['Pricey Bat']);
        expect(one('.bench-pts').textContent).toContain('21pt');
    });

    test.each(['Ace', 'Setup Man'])('the bench does not accept %s dragged from the catalog', (name) => {
        const { one, roster, catalogTile } = renderBuilder();
        const dataTransfer = fakeDataTransfer();
        fireEvent.dragStart(catalogTile(name), { dataTransfer });
        expect(fireEvent.dragOver(one('.bench-card.empty'), { dataTransfer })).toBe(true);
        fireEvent.drop(one('.bench-card.empty'), { dataTransfer });
        expect(roster().bench).toEqual([]);
    });
});

describe('dragging a card off the roster', () => {
    const setup = [add(SS_A, 'SS'), add(BENCH_BAT, 'bench'), add(ACE, 'Starter-1'), add(SETUP_MAN, 'Reliever')];

    test.each(['Shortstop A', 'Bench Bat', 'Ace', 'Setup Man'])('dropping %s on the catalog removes it', (name) => {
        const { one, roster, rosterCell } = renderBuilder(setup);
        const dataTransfer = fakeDataTransfer();
        fireEvent.dragStart(rosterCell(name), { dataTransfer });
        const over = fireEvent.dragOver(one('.card-catalog'), { dataTransfer });
        expect(over).toBe(false); // default prevented: the catalog accepts the drop
        fireEvent.drop(one('.card-catalog'), { dataTransfer });
        expect(Object.values(roster()).flat()).not.toContain(name);
        expect(Object.values(roster()).flat()).toHaveLength(3);
    });

    test.each(['Shortstop A', 'Bench Bat', 'Ace', 'Setup Man'])('a cancelled drag of %s removes nothing', (name) => {
        const { one, roster, rosterCell } = renderBuilder(setup);
        const before = roster();
        const dataTransfer = fakeDataTransfer();
        const cell = rosterCell(name);
        fireEvent.dragStart(cell, { dataTransfer });
        fireEvent.dragOver(one('.card-catalog'), { dataTransfer });
        // Esc: the browser fires dragend on the source and no drop anywhere.
        fireEvent.dragEnd(cell, { dataTransfer, clientX: 5, clientY: 5 });
        expect(roster()).toEqual(before);
    });

    test('a roster card over a roster panel is not a remove target', () => {
        const { one, roster, rosterCell } = renderBuilder(setup);
        const before = roster();
        const dataTransfer = fakeDataTransfer();
        fireEvent.dragStart(rosterCell('Shortstop A'), { dataTransfer });
        // A hitter cannot go in the rotation, so nothing accepts this drop.
        expect(fireEvent.dragOver(one('.roster-panel h3'), { dataTransfer })).toBe(true);
        fireEvent.drop(one('.roster-panel h3'), { dataTransfer });
        expect(roster()).toEqual(before);
    });

    test('a catalog card dropped back on the catalog does nothing', () => {
        const { one, all, roster } = renderBuilder(setup, [...POOL, hitter('Free Agent', 'CF')]);
        const before = roster();
        const dataTransfer = fakeDataTransfer();
        const tile = all('.catalog-card').find(el => el.textContent?.includes('Free Agent'))!;
        fireEvent.dragStart(tile, { dataTransfer });
        expect(fireEvent.dragOver(one('.card-catalog'), { dataTransfer })).toBe(true);
        fireEvent.drop(one('.card-catalog'), { dataTransfer });
        expect(roster()).toEqual(before);
    });
});
