import { useEffect, useState } from 'react';
import { describe, test, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, act } from '@testing-library/react';
import type { Card, HitterCard, PitcherCard, FieldPosition, PitcherRole } from '../types/cards';
import type { RosterSlot } from '../types/team';
import { useTeamStore, type TeamAction } from '../store/teamStore';
import { useDragStore } from '../store/dragStore';
import { createLineup } from '../lib/lineups';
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

type LeaveGuardRef = { current: (() => boolean) | null };

/** Mirrors App: the team is loaded first, then the builder mounts. */
function Harness({ cards, setup, onBack, leaveGuardRef }: {
    cards: Card[]; setup: TeamAction[]; onBack: () => void; leaveGuardRef?: LeaveGuardRef;
}) {
    const teamStore = useTeamStore();
    const dragStore = useDragStore();
    const { dispatch } = teamStore;
    const [ready, setReady] = useState(false);
    useEffect(() => { setup.forEach(dispatch); setReady(true); }, [setup, dispatch]);
    if (!ready) return null;
    return <TeamBuilder cards={cards} teamStore={teamStore} dragStore={dragStore} onBack={onBack} leaveGuardRef={leaveGuardRef} />;
}

function renderBuilder(
    setup: TeamAction[] = [], cards: Card[] = POOL, onBack: () => void = () => {}, leaveGuardRef?: LeaveGuardRef,
) {
    const { container, unmount } = render(<Harness cards={cards} setup={setup} onBack={onBack} leaveGuardRef={leaveGuardRef} />);
    const all = (selector: string) => Array.from(container.querySelectorAll<HTMLElement>(selector));
    const one = (selector: string) => {
        const el = container.querySelector<HTMLElement>(selector);
        if (!el) throw new Error(`no element matches ${selector}`);
        return el;
    };
    const names = (selector: string) => all(selector).map(el => el.textContent ?? '');
    return {
        container, all, one, unmount,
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

/** A legal 20-player roster: nine starters, four SP, three RP, four bench bats. */
function legalRoster(): TeamAction[] {
    const lineup: [string, FieldPosition][] = [
        ['C', 'C'], ['1B', '1B'], ['2B', '2B'], ['3B', '3B'], ['SS', 'SS'],
        ['LF-RF-1', 'LF'], ['LF-RF-2', 'RF'], ['CF', 'CF'], ['DH', 'DH'],
    ];
    return [
        ...lineup.map(([slotKey, position]) => add(hitter(`Starter ${slotKey}`, position), slotKey)),
        ...[1, 2, 3, 4].map(i => add(pitcher(`SP ${i}`, 'Starter'), `Starter-${i}`)),
        ...[1, 2, 3].map(i => add(pitcher(`RP ${i}`, 'Reliever'), 'Reliever')),
        ...[1, 2, 3, 4].map(i => add(hitter(`Backup ${i}`, 'DH'), 'bench')),
    ];
}

describe('lineup status', () => {
    test('an unfinished roster shows how many issues block play, and lists them on request', () => {
        const { one, all, container } = renderBuilder([add(SS_A, 'SS')]);
        const badge = one('.tb-issues-btn');
        // 19 players short, plus the 12 required slots still empty; the two
        // LF-RF slots share a label and a line.
        expect(badge.textContent).toBe('12 issues');
        expect(container.querySelector('.tb-issues')).toBeNull();

        fireEvent.click(badge);
        const issues = all('.tb-issues li').map(li => li.textContent);
        expect(issues).toHaveLength(12);
        expect(issues).toContain('Need exactly 20 players (have 1)');
        expect(issues).toContain('Empty slot: C');
        expect(issues).toContain('Empty slot: LF-RF (2)');
        expect(issues).not.toContain('Empty slot: SS');

        fireEvent.click(badge);
        expect(container.querySelector('.tb-issues')).toBeNull();
    });

    test('an unplayable lineup can still be saved, labelled as a draft', () => {
        const { one } = renderBuilder([add(SS_A, 'SS')]);
        expect(one('.save-btn').textContent).toBe('Save draft');
        expect((one('.save-btn') as HTMLButtonElement).disabled).toBe(false);
    });

    test('a complete, legal roster shows as playable with a plain Save', () => {
        const { one, container } = renderBuilder(legalRoster());
        expect(one('.tb-playable').textContent).toContain('Playable');
        expect(container.querySelector('.tb-issues-btn')).toBeNull();
        expect(one('.save-btn').textContent).toBe('Save');
    });

    test('the count follows the roster as it changes', () => {
        const { one, rosterCell } = renderBuilder(legalRoster());
        fireEvent.click(rosterCell('Backup 1').querySelector('.mobile-ctl-x')!);
        expect(one('.tb-issues-btn').textContent).toBe('1 issue');
    });
});

describe('header and slot status', () => {
    test('an unfinished roster count is amber, not an error', () => {
        const { all } = renderBuilder([add(SS_A, 'SS')]);
        const [players] = all('.header-stat');
        expect(players.textContent).toBe('1 / 20 players');
        expect(players.className).toContain('incomplete');
        expect(players.className).not.toContain('over-cap');
    });

    test('over the cap, the points say by how much', () => {
        const { all } = renderBuilder([add(hitter('Big Contract', 'SS', 5120), 'SS')]);
        const points = all('.header-stat')[1];
        expect(points.className).toContain('over-cap');
        expect(points.textContent).toBe('5,120 / 5,000 pts (120 over)');
    });

    test('a hitter who cannot play the slot is marked illegal, not as a penalty', () => {
        const { lineupSlot } = renderBuilder([add(hitter('Catcher Only', 'C'), 'SS')]);
        const badge = lineupSlot('SS').querySelector('.lineup-penalty')!;
        expect(badge.textContent).toBe('ILLEGAL');
        expect(badge.className).toContain('illegal');
    });
});

describe('slot wording', () => {
    test('the banner and the toast name a rotation slot as it is labelled', () => {
        const { one, all, catalogTile } = renderBuilder();
        fireEvent.click(all('.rp-card.empty')[2]);
        expect(one('.tb-slot-banner').textContent).toContain('Picking for SP3');
        fireEvent.click(catalogTile('Ace'));
        expect(one('.tb-toast-msg').textContent).toBe('Added Ace to SP3');
    });

    test('picking a filled slot says who is being replaced, and the toast says it happened', () => {
        const newShortstop = hitter('New Shortstop', 'SS');
        const { one, lineupSlot, catalogTile } = renderBuilder([add(SS_A, 'SS')], [SS_A, newShortstop]);
        fireEvent.click(lineupSlot('SS'));
        expect(one('.tb-slot-banner').textContent).toContain('Replacing Shortstop A (SS)');
        fireEvent.click(catalogTile('New Shortstop'));
        expect(one('.tb-toast-msg').textContent).toBe('New Shortstop replaced Shortstop A at SS');
    });

    test('a card clicked with no slot selected says how to place it with a mouse', () => {
        const { one, catalogTile } = renderBuilder();
        fireEvent.click(catalogTile('Ace'));
        expect(one('.tb-toast-msg').textContent).toBe('Select a slot first, or drag the card onto one.');
    });
});

describe('saving', () => {
    test('a hitter tapped into a filled lineup slot is saved with that batting spot', async () => {
        const newShortstop = hitter('New Shortstop', 'SS');
        const onBack = vi.fn();
        const { one, lineupSlot, catalogTile } = renderBuilder(legalRoster(), [newShortstop], onBack);

        fireEvent.click(lineupSlot('SS'));
        fireEvent.click(catalogTile('New Shortstop'));
        expect(lineupSlot('SS').textContent).toContain('New Shortstop');

        fireEvent.change(one('.lineup-name-input'), { target: { value: 'Opening Day' } });
        fireEvent.click(one('.save-btn'));
        await waitFor(() => expect(onBack).toHaveBeenCalled());

        const calls = vi.mocked(createLineup).mock.calls;
        const [name, saved] = calls[calls.length - 1];
        expect(name).toBe('Opening Day');
        // What the server reads: the hitters that carry a batting order.
        const batters = (saved.slots as RosterSlot[])
            .filter(s => s.battingOrder != null)
            .sort((a, b) => a.battingOrder! - b.battingOrder!);
        expect(batters.map(s => s.battingOrder)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(batters[4].card.name).toBe('New Shortstop');
        expect(saved.lineupOrder).toEqual(['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'CF', 'DH']);
    });

    test('reordering the lineup with the arrows is what gets saved', async () => {
        const onBack = vi.fn();
        const { one, lineupSlot } = renderBuilder(legalRoster(), [], onBack);

        fireEvent.click(lineupSlot('DH').querySelector('[aria-label="Move left in batting order"]')!);
        fireEvent.change(one('.lineup-name-input'), { target: { value: 'Reordered' } });
        fireEvent.click(one('.save-btn'));
        await waitFor(() => expect(onBack).toHaveBeenCalled());

        const calls = vi.mocked(createLineup).mock.calls;
        const saved = calls[calls.length - 1][1];
        const byOrder = (saved.slots as RosterSlot[])
            .filter(s => s.battingOrder != null)
            .sort((a, b) => a.battingOrder! - b.battingOrder!)
            .map(s => s.assignedPosition);
        expect(byOrder).toEqual(['C', '1B', '2B', '3B', 'SS', 'LF-RF-1', 'LF-RF-2', 'DH', 'CF']);
        expect(saved.lineupOrder).toEqual(byOrder);
    });
});

describe('saving problems are shown in place', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    test('Save with no name asks for one in the name field', () => {
        const prompt = vi.fn();
        vi.stubGlobal('prompt', prompt);
        vi.mocked(createLineup).mockClear();
        const { one } = renderBuilder([add(SS_A, 'SS')]);
        fireEvent.click(one('.save-btn'));
        const input = one('.lineup-name-input') as HTMLInputElement;
        expect(prompt).not.toHaveBeenCalled();
        expect(createLineup).not.toHaveBeenCalled();
        expect(input.className).toContain('missing');
        expect(input.placeholder).toBe('Add a name to save');
        expect(document.activeElement).toBe(input);

        fireEvent.change(input, { target: { value: 'Opening Day' } });
        expect(input.className).not.toContain('missing');
    });

    test('a failed save is reported under the header, not in an alert', async () => {
        const alert = vi.fn();
        vi.stubGlobal('alert', alert);
        vi.mocked(createLineup).mockRejectedValueOnce(new Error('network down'));
        const onBack = vi.fn();
        const { one } = renderBuilder([add(SS_A, 'SS')], POOL, onBack);
        fireEvent.change(one('.lineup-name-input'), { target: { value: 'Opening Day' } });
        fireEvent.click(one('.save-btn'));
        await waitFor(() => expect(one('.tb-save-error').textContent).toContain('Save failed: network down'));
        expect(alert).not.toHaveBeenCalled();
        expect(onBack).not.toHaveBeenCalled();
    });

    test('Save carries an unsaved-changes mark only after a change', () => {
        const { one, catalogTile } = renderBuilder();
        expect(one('.save-btn').className).not.toContain('unsaved');
        fireEvent.click(one('.bench-card.empty'));
        fireEvent.click(catalogTile('Bench Bat'));
        expect(one('.save-btn').className).toContain('unsaved');
    });
});

describe('leaving the builder', () => {
    const setup = [add(SS_A, 'SS')];

    function open(confirmAnswer: boolean) {
        const onBack = vi.fn();
        const confirm = vi.fn(() => confirmAnswer);
        vi.stubGlobal('confirm', confirm);
        const builder = renderBuilder(setup, POOL, onBack);
        return { ...builder, onBack, confirm, back: () => fireEvent.click(builder.one('.back-btn')) };
    }
    afterEach(() => { vi.unstubAllGlobals(); });

    test('with nothing changed, back leaves without asking', () => {
        const { back, onBack, confirm } = open(false);
        back();
        expect(confirm).not.toHaveBeenCalled();
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    test('with an unsaved roster change, back asks first and stays when declined', () => {
        const { back, onBack, confirm, one, catalogTile } = open(false);
        fireEvent.click(one('.bench-card.empty'));
        fireEvent.click(catalogTile('Bench Bat'));
        back();
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(onBack).not.toHaveBeenCalled();
    });

    test('accepting the prompt leaves', () => {
        const { back, onBack, rosterCell } = open(true);
        fireEvent.click(rosterCell('Shortstop A').querySelector('.mobile-ctl-x')!);
        back();
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    test('renaming the lineup counts as a change', () => {
        const { back, confirm, one } = open(false);
        fireEvent.change(one('.lineup-name-input'), { target: { value: 'Opening Day' } });
        back();
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    test('a change that was undone is not an unsaved change', () => {
        const { back, onBack, confirm, one, catalogTile } = open(false);
        fireEvent.click(one('.bench-card.empty'));
        fireEvent.click(catalogTile('Bench Bat'));
        fireEvent.click(one('.tb-toast-undo'));
        back();
        expect(confirm).not.toHaveBeenCalled();
        expect(onBack).toHaveBeenCalledTimes(1);
    });

    describe('by a way the parent sees first', () => {
        function openWithGuard(confirmAnswer: boolean) {
            const leaveGuardRef: LeaveGuardRef = { current: null };
            const confirm = vi.fn(() => confirmAnswer);
            vi.stubGlobal('confirm', confirm);
            const builder = renderBuilder(setup, POOL, () => {}, leaveGuardRef);
            return { ...builder, confirm, mayLeave: () => leaveGuardRef.current!(), leaveGuardRef };
        }

        test('the guard lets an unchanged roster go without asking', () => {
            const { mayLeave, confirm } = openWithGuard(false);
            expect(mayLeave()).toBe(true);
            expect(confirm).not.toHaveBeenCalled();
        });

        test('the guard asks about unsaved changes and passes the answer on', () => {
            const declined = openWithGuard(false);
            fireEvent.click(declined.rosterCell('Shortstop A').querySelector('.mobile-ctl-x')!);
            expect(declined.mayLeave()).toBe(false);
            expect(declined.confirm).toHaveBeenCalledTimes(1);
            declined.unmount();

            const accepted = openWithGuard(true);
            fireEvent.click(accepted.rosterCell('Shortstop A').querySelector('.mobile-ctl-x')!);
            expect(accepted.mayLeave()).toBe(true);
        });

        test('the guard is withdrawn when the builder closes', () => {
            const { leaveGuardRef, unmount } = openWithGuard(false);
            expect(leaveGuardRef.current).toBeTypeOf('function');
            unmount();
            expect(leaveGuardRef.current).toBeNull();
        });
    });

    describe('by reloading or closing the tab', () => {
        const unloadIsHeldUp = () => {
            const event = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        };

        test('the browser is asked to confirm only while something is unsaved', () => {
            const { one, catalogTile, unmount } = open(false);
            expect(unloadIsHeldUp()).toBe(false);

            fireEvent.click(one('.bench-card.empty'));
            fireEvent.click(catalogTile('Bench Bat'));
            expect(unloadIsHeldUp()).toBe(true);

            fireEvent.click(one('.tb-toast-undo'));
            expect(unloadIsHeldUp()).toBe(false);

            fireEvent.click(one('.bench-card.empty'));
            fireEvent.click(catalogTile('Bench Bat'));
            unmount();
            expect(unloadIsHeldUp()).toBe(false);
        });
    });
});

describe('catalog search', () => {
    test('typing narrows the catalog and clearing restores it', () => {
        const { one, catalog } = renderBuilder();
        const search = one('.filter-search') as HTMLInputElement;
        fireEvent.change(search, { target: { value: 'ace' } });
        expect(search.value).toBe('ace');
        expect(catalog()).toEqual(['Ace']);
        fireEvent.change(search, { target: { value: '' } });
        expect(catalog()).toHaveLength(POOL.length);
    });

    test('the search still applies while a slot is being filled', () => {
        const { one, catalog } = renderBuilder();
        fireEvent.change(one('.filter-search'), { target: { value: 'bat' } });
        fireEvent.click(one('.bench-card.empty'));
        expect(catalog()).toEqual(['Bench Bat']);
    });
});

describe('catalog scroll', () => {
    // jsdom has no layout: place the card list 300px down the phone's
    // scrolling catalog column, under a 50px slot banner.
    const rect = (top: number, height = 0) =>
        ({ top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    beforeEach(() => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const column = this.closest('.tb-catalog') as HTMLElement | null;
            if (this.classList.contains('card-catalog')) return rect(300 - (column?.scrollTop ?? 0));
            if (this.classList.contains('tb-slot-banner')) return rect(0, 50);
            return rect(0);
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });

    test('picking a slot scrolls the column back up to the first result', () => {
        const { one, lineupSlot } = renderBuilder();
        const column = one('.tb-catalog');
        column.scrollTop = 900;
        fireEvent.click(lineupSlot('SS'));
        expect(column.scrollTop).toBe(250);
    });

    test('a column scrolled only into the filters keeps its place', () => {
        const { one } = renderBuilder();
        const column = one('.tb-catalog');
        column.scrollTop = 120;
        fireEvent.change(one('.filter-search'), { target: { value: 'ace' } });
        expect(column.scrollTop).toBe(120);
    });
});

describe('no matching cards', () => {
    test('an empty list says so and offers a reset', () => {
        const { one, catalog, container } = renderBuilder();
        fireEvent.change(one('.filter-search'), { target: { value: 'nobody by this name' } });
        expect(catalog()).toEqual([]);
        expect(one('.catalog-empty').textContent).toContain('No cards match these filters.');
        fireEvent.click(one('.catalog-empty-reset'));
        expect(catalog()).toHaveLength(POOL.length);
        expect(container.querySelector('.catalog-empty')).toBeNull();
    });

    test('while filling a slot it names the slot, and the reset keeps the slot', () => {
        const { one, catalog, lineupSlot, container } = renderBuilder();
        fireEvent.click(lineupSlot('SS'));
        fireEvent.change(one('.filter-search'), { target: { value: 'nobody by this name' } });
        expect(one('.catalog-empty').textContent).toContain('No SS cards match these filters.');
        fireEvent.click(one('.catalog-empty-reset'));
        expect(container.querySelector('.tb-slot-banner')).not.toBeNull();
        expect(catalog()).toEqual(['Shortstop A']);
    });
});

describe('position filter while filling a slot', () => {
    test('is locked for a field, rotation or bullpen slot and free for the bench', () => {
        const { one, lineupSlot, all } = renderBuilder();
        const position = () => one('.filter-bar select') as HTMLSelectElement;
        expect(position().disabled).toBe(false);
        fireEvent.click(lineupSlot('SS'));
        expect(position().disabled).toBe(true);
        expect(position().value).toBe('SS');
        fireEvent.click(all('.rp-card.empty')[0]);
        expect(position().disabled).toBe(true);
        fireEvent.click(one('.bench-card.empty'));
        expect(position().disabled).toBe(false);
    });
});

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

describe('dropping a card on a filled slot', () => {
    const NEW_SS = hitter('New Shortstop', 'SS');
    const BACKUP_SS = hitter('Backup Shortstop', 'SS');

    function dropOn(target: HTMLElement, source: HTMLElement) {
        const dataTransfer = fakeDataTransfer();
        fireEvent.dragStart(source, { dataTransfer });
        fireEvent.dragOver(target, { dataTransfer });
        fireEvent.drop(target, { dataTransfer });
    }

    test('a catalog card replaces the occupant, and Undo brings him back', () => {
        const { one, roster, lineupSlot, catalogTile } = renderBuilder([add(SS_A, 'SS')], [SS_A, NEW_SS]);
        dropOn(lineupSlot('SS'), catalogTile('New Shortstop'));
        expect(roster().lineup).toEqual(['New Shortstop']);
        expect(one('.tb-toast-msg').textContent).toBe('New Shortstop replaced Shortstop A');

        fireEvent.click(one('.tb-toast-undo'));
        expect(roster().lineup).toEqual(['Shortstop A']);
    });

    test('a bench card replaces the occupant, and Undo puts both back where they were', () => {
        const { one, roster, lineupSlot, rosterCell } = renderBuilder([add(SS_A, 'SS'), add(BACKUP_SS, 'bench')]);
        dropOn(lineupSlot('SS'), rosterCell('Backup Shortstop'));
        expect(roster()).toMatchObject({ lineup: ['Backup Shortstop'], bench: [] });

        fireEvent.click(one('.tb-toast-undo'));
        expect(roster()).toMatchObject({ lineup: ['Shortstop A'], bench: ['Backup Shortstop'] });
    });

    test('a starting pitcher dropped on a filled rotation slot can be undone too', () => {
        const spare = pitcher('Spare Arm', 'Starter');
        const { one, roster, rosterCell, catalogTile } = renderBuilder([add(ACE, 'Starter-1')], [ACE, spare]);
        dropOn(rosterCell('Ace'), catalogTile('Spare Arm'));
        expect(roster().pitchers).toEqual(['Spare Arm']);

        fireEvent.click(one('.tb-toast-undo'));
        expect(roster().pitchers).toEqual(['Ace']);
    });

    test('filling an empty slot by drag shows no Undo', () => {
        const { container, roster, lineupSlot, catalogTile } = renderBuilder([], [NEW_SS]);
        dropOn(lineupSlot('SS'), catalogTile('New Shortstop'));
        expect(roster().lineup).toEqual(['New Shortstop']);
        expect(container.querySelector('.tb-toast')).toBeNull();
    });
});

describe('roster card tooltips', () => {
    const setup = [add(SS_A, 'SS'), add(BENCH_BAT, 'bench'), add(ACE, 'Starter-1'), add(SETUP_MAN, 'Reliever')];
    afterEach(() => { vi.useRealTimers(); });

    test.each(['Shortstop A', 'Bench Bat', 'Ace', 'Setup Man'])('%s shows its tooltip to a mouse, not to a tap', (name) => {
        vi.useFakeTimers();
        const { rosterCell, container } = renderBuilder(setup);
        fireEvent.pointerEnter(rosterCell(name), { pointerType: 'touch' });
        act(() => { vi.advanceTimersByTime(500); });
        expect(container.querySelector('.card-tooltip')).toBeNull();

        fireEvent.pointerEnter(rosterCell(name), { pointerType: 'mouse' });
        act(() => { vi.advanceTimersByTime(500); });
        expect(container.querySelector('.card-tooltip')).not.toBeNull();
        fireEvent.pointerLeave(rosterCell(name), { pointerType: 'mouse' });
        expect(container.querySelector('.card-tooltip')).toBeNull();
    });
});

describe('removing a card', () => {
    const setup = [add(SS_A, 'SS'), add(BENCH_BAT, 'bench'), add(ACE, 'Starter-1'), add(SETUP_MAN, 'Reliever')];

    test.each(['Shortstop A', 'Bench Bat', 'Ace', 'Setup Man'])('the ✕ on %s offers Undo', (name) => {
        const { one, roster, rosterCell } = renderBuilder(setup);
        const before = roster();
        fireEvent.click(rosterCell(name).querySelector('.mobile-ctl-x')!);
        expect(Object.values(roster()).flat()).not.toContain(name);
        expect(one('.tb-toast-msg').textContent).toBe(`Removed ${name}`);
        fireEvent.click(one('.tb-toast-undo'));
        expect(roster()).toEqual(before);
    });

    test('a card dragged off the roster can be put back', () => {
        const { one, roster, rosterCell } = renderBuilder(setup);
        const before = roster();
        const dataTransfer = fakeDataTransfer();
        fireEvent.dragStart(rosterCell('Ace'), { dataTransfer });
        fireEvent.dragOver(one('.card-catalog'), { dataTransfer });
        fireEvent.drop(one('.card-catalog'), { dataTransfer });
        expect(roster().pitchers).toEqual(['Setup Man']);
        fireEvent.click(one('.tb-toast-undo'));
        expect(roster()).toEqual(before);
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
