import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Stand-in for HTMLAudioElement that records what is audible. */
class FakeAudio {
    static all: FakeAudio[] = [];
    preload = '';
    currentTime = 0;
    onended: (() => void) | null = null;
    playing = false;
    plays = 0;
    private rejectPlay: ((e: Error) => void) | null = null;

    constructor(public src: string) { FakeAudio.all.push(this); }

    play(): Promise<void> {
        this.playing = true;
        this.plays++;
        return new Promise((_resolve, reject) => { this.rejectPlay = reject; });
    }
    pause() { this.playing = false; }

    /** The clip reaches its end. */
    end() { this.playing = false; this.onended?.(); }
    /** The browser rejects the play() promise (e.g. it was interrupted). */
    failPlay() { this.rejectPlay?.(new Error('interrupted')); }
}

const clip = (file: string) => FakeAudio.all.find(a => a.src.endsWith(file));
const audible = () => FakeAudio.all.filter(a => a.playing).map(a => a.src.split('/').pop());

let sounds: typeof import('./sounds');

beforeEach(async () => {
    FakeAudio.all = [];
    vi.useFakeTimers();
    vi.stubGlobal('Audio', FakeAudio);
    // The queue is module state: start every test from a fresh copy.
    vi.resetModules();
    sounds = await import('./sounds');
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('queueSound', () => {
    it('does not start a second item while the first is still in its lead-in delay', () => {
        sounds.queueSound('rack-discipline', 300);
        sounds.queueSound('run-scored', 200);

        vi.advanceTimersByTime(250);
        expect(audible()).toEqual([]);

        vi.advanceTimersByTime(50);
        expect(audible()).toEqual(['you-rack-drisipline.mp3']);

        // The second clip waits for the first to finish, then its own delay.
        vi.advanceTimersByTime(5000);
        expect(audible()).toEqual(['you-rack-drisipline.mp3']);
        clip('you-rack-drisipline.mp3')!.end();
        expect(audible()).toEqual([]);
        vi.advanceTimersByTime(200);
        expect(audible()).toEqual(['taco-bell-bong-sfx.mp3']);
    });

    it('plays two queued copies of the same clip one after the other', () => {
        sounds.queueSound('run-scored', 200);
        sounds.queueSound('run-scored', 0);

        vi.advanceTimersByTime(200);
        const bong = clip('taco-bell-bong-sfx.mp3')!;
        expect(bong.plays).toBe(1);

        vi.advanceTimersByTime(1000);
        expect(bong.plays).toBe(1);
        bong.end();
        expect(bong.plays).toBe(2);
    });
});

describe('playSound', () => {
    it('cancels a queued item that is still waiting out its delay', () => {
        sounds.queueSound('safe', 300);
        sounds.playSound('out');
        expect(audible()).toEqual(['out.mp3']);

        vi.advanceTimersByTime(1000);
        expect(audible()).toEqual(['out.mp3']);
    });

    it('is not disturbed when the clip it cut off reports a failed play()', async () => {
        sounds.queueSound('safe');
        sounds.playSound('out');
        expect(audible()).toEqual(['out.mp3']);

        // The interrupted clip's play() promise rejects after the fact.
        clip('safe.mp3')!.failPlay();
        await Promise.resolve();
        await Promise.resolve();

        // 'out' is still playing, so a newly queued clip has to wait for it.
        sounds.queueSound('glove-pop');
        expect(audible()).toEqual(['out.mp3']);
        clip('out.mp3')!.end();
        expect(audible()).toEqual(['glove-pop.mp3']);
    });
});
