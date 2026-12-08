import { describe, test, expect, vi, afterEach } from 'vitest';
import type { RawHitter, RawPitcher } from '../types/cards';

const RAW_HITTER: RawHitter = {
    '#': 12, Ed: 'UL', Name: 'Test Hitter', Team: 'BOS', Points: 300, 'Yr.': "'04",
    onBase: 11, Speed: 14, Position: '3B+3, IF+1', H: 'R', Icons: 'G S',
    SO: '1-2', GB: '3-5', FB: '6-7', W: '8-11', S: '12-16', SPlus: null, DB: '17-18', TR: null, HR: '19-20',
    expansion: 'Base', imagePath: 'cards\\2004-Base\\12.jpg',
};

const RAW_PITCHER: RawPitcher = {
    '#': 40, Ed: 'UL', Name: 'Test Closer', Team: 'NYY', Points: 150, 'Yr.': "'05",
    Control: 5, IP: 1, Position: 'Closer', H: 'L', Icons: null,
    PU: '1-2', SO: '3-9', GB: '10-14', FB: '15-17', W: '18', S: '19-20', DB: null, HR: null,
    expansion: 'Base', imagePath: 'cards/2005-Base/40.jpg',
};

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** Route fetch by file name. */
function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
    const fetchMock = vi.fn(async (url: string) => {
        const file = Object.keys(routes).find(name => url.endsWith(name));
        if (!file) throw new Error(`unexpected fetch: ${url}`);
        return routes[file]();
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

// cardData caches the loaded pool at module level, so each test gets a
// fresh copy of the module.
async function freshLoadCards() {
    vi.resetModules();
    return (await import('./cardData')).loadCards;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('loadCards', () => {
    test('loads and transforms both files', async () => {
        stubFetch({ 'hitters.json': () => ok([RAW_HITTER]), 'pitchers.json': () => ok([RAW_PITCHER]) });
        const loadCards = await freshLoadCards();
        const { hitters, pitchers, all } = await loadCards();

        expect(all).toHaveLength(2);
        expect(hitters[0]).toMatchObject({
            id: "Test Hitter|'04|UL|12|BOS", type: 'hitter', points: 300, onBase: 11, speed: 14,
            icons: ['G', 'S'],
            positions: [{ position: '3B', fielding: 3 }, { position: '2B', fielding: 1 }, { position: 'SS', fielding: 1 }],
        });
        expect(hitters[0].imagePath.endsWith('cards/2004-Base/12.jpg')).toBe(true);
        expect(pitchers[0]).toMatchObject({ type: 'pitcher', role: 'Closer', control: 5, ip: 1, icons: [] });
    });

    test('a second call reuses the loaded pool', async () => {
        const fetchMock = stubFetch({ 'hitters.json': () => ok([RAW_HITTER]), 'pitchers.json': () => ok([RAW_PITCHER]) });
        const loadCards = await freshLoadCards();
        const first = await loadCards();
        const second = await loadCards();
        expect(second.all).toBe(first.all);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    test('a missing file rejects with the file name and status', async () => {
        stubFetch({
            'hitters.json': () => new Response('<html>Not Found</html>', { status: 404 }),
            'pitchers.json': () => ok([RAW_PITCHER]),
        });
        const loadCards = await freshLoadCards();
        await expect(loadCards()).rejects.toThrow('Could not load hitters.json (HTTP 404)');
    });

    test('a 200 response that is not JSON rejects with the file name', async () => {
        stubFetch({
            'hitters.json': () => ok([RAW_HITTER]),
            'pitchers.json': () => new Response('<html>index</html>', { status: 200 }),
        });
        const loadCards = await freshLoadCards();
        await expect(loadCards()).rejects.toThrow('Could not load pitchers.json: the response was not valid JSON');
    });

    test('a network failure rejects with the file name', async () => {
        stubFetch({
            'hitters.json': () => { throw new TypeError('Failed to fetch'); },
            'pitchers.json': () => ok([RAW_PITCHER]),
        });
        const loadCards = await freshLoadCards();
        await expect(loadCards()).rejects.toThrow('Could not load hitters.json: Failed to fetch');
    });

    test('a failed load is not cached: the next call retries and succeeds', async () => {
        let hittersUp = false;
        stubFetch({
            'hitters.json': () => (hittersUp ? ok([RAW_HITTER]) : new Response('', { status: 503 })),
            'pitchers.json': () => ok([RAW_PITCHER]),
        });
        const loadCards = await freshLoadCards();
        await expect(loadCards()).rejects.toThrow('HTTP 503');
        hittersUp = true;
        expect((await loadCards()).all).toHaveLength(2);
    });
});
