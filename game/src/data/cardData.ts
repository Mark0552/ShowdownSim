import type { RawHitter, RawPitcher, HitterCard, PitcherCard, Card } from '../types/cards';
import { parsePositions, parsePitcherRole } from './parsePosition';

let allHitters: HitterCard[] = [];
let allPitchers: PitcherCard[] = [];
let allCards: Card[] = [];
let loaded = false;

const BASE = import.meta.env.BASE_URL;

function normalizeImagePath(p: string): string {
    return BASE + p.replace(/\\/g, '/');
}

function makeId(name: string, ed: string, yr: string, num: number, team: string): string {
    return `${name}|${yr}|${ed}|${num}|${team}`;
}

function transformHitter(raw: RawHitter): HitterCard {
    return {
        id: makeId(raw.Name, raw.Ed, raw['Yr.'], raw['#'], raw.Team),
        name: raw.Name,
        team: raw.Team,
        cardNum: raw['#'],
        edition: raw.Ed,
        year: raw['Yr.'],
        expansion: raw.expansion,
        points: raw.Points,
        onBase: raw.onBase,
        speed: raw.Speed,
        positions: parsePositions(raw.Position),
        hand: raw.H,
        icons: raw.Icons ? raw.Icons.split(' ').filter(Boolean) : [],
        chart: {
            SO: raw.SO, GB: raw.GB, FB: raw.FB, W: raw.W,
            S: raw.S, SPlus: raw.SPlus, DB: raw.DB, TR: raw.TR, HR: raw.HR,
        },
        imagePath: normalizeImagePath(raw.imagePath),
        type: 'hitter',
    };
}

function transformPitcher(raw: RawPitcher): PitcherCard {
    return {
        id: makeId(raw.Name, raw.Ed, raw['Yr.'], raw['#'], raw.Team),
        name: raw.Name,
        team: raw.Team,
        cardNum: raw['#'],
        edition: raw.Ed,
        year: raw['Yr.'],
        expansion: raw.expansion,
        points: raw.Points,
        control: raw.Control,
        ip: raw.IP,
        role: parsePitcherRole(raw.Position),
        hand: raw.H,
        icons: raw.Icons ? raw.Icons.split(' ').filter(Boolean) : [],
        chart: {
            PU: raw.PU, SO: raw.SO, GB: raw.GB, FB: raw.FB,
            W: raw.W, S: raw.S, DB: raw.DB, HR: raw.HR,
        },
        imagePath: normalizeImagePath(raw.imagePath),
        type: 'pitcher',
    };
}

/** Fetch one card-pool file, failing with a message that names the file and
 *  the reason: a missing file answers with an HTML error page, which would
 *  otherwise surface as a bare JSON syntax error. */
async function fetchCardFile<T>(file: string): Promise<T> {
    let res: Response;
    try {
        res = await fetch(`${BASE}${file}`);
    } catch (err) {
        throw new Error(`Could not load ${file}: ${err instanceof Error ? err.message : 'network error'}`);
    }
    if (!res.ok) throw new Error(`Could not load ${file} (HTTP ${res.status})`);
    try {
        return await res.json() as T;
    } catch {
        throw new Error(`Could not load ${file}: the response was not valid JSON`);
    }
}

/** Rejects if either file cannot be loaded. Nothing is cached on failure,
 *  so calling again retries. */
export async function loadCards(): Promise<{ hitters: HitterCard[]; pitchers: PitcherCard[]; all: Card[] }> {
    if (loaded) return { hitters: allHitters, pitchers: allPitchers, all: allCards };

    const [rawHitters, rawPitchers] = await Promise.all([
        fetchCardFile<RawHitter[]>('hitters.json'),
        fetchCardFile<RawPitcher[]>('pitchers.json'),
    ]);

    allHitters = rawHitters.map(transformHitter);
    allPitchers = rawPitchers.map(transformPitcher);
    allCards = [...allHitters, ...allPitchers];
    loaded = true;

    return { hitters: allHitters, pitchers: allPitchers, all: allCards };
}
