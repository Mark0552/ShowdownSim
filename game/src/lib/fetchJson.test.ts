import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchJson } from './fetchJson';

afterEach(() => { vi.unstubAllGlobals(); });

describe('fetchJson', () => {
    it('returns the parsed body of a successful response', async () => {
        vi.stubGlobal('fetch', async () => new Response('[{"Name":"Santana"}]', { status: 200 }));

        await expect(fetchJson('/hitters.json')).resolves.toEqual([{ Name: 'Santana' }]);
    });

    it('reports the status of a failed response instead of trying to parse its error page', async () => {
        vi.stubGlobal('fetch', async () => new Response('<!doctype html><title>Not Found</title>', { status: 404 }));

        await expect(fetchJson('/hitters.json')).rejects.toThrow('/hitters.json returned HTTP 404');
    });
});
