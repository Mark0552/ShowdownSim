/**
 * Barrel re-export for series-level logic. Consumers should import from
 * '../lib/series' rather than drilling into individual files.
 */

export {
    createSeries,
    getSeries,
    getSeriesByIds,
    getSeriesGames,
    getSeriesGameSummaries,
    updateSeries,
    deleteSeries,
    ensureNextSeriesGame,
    nextSeriesGameBlocker,
    setReadyForNextGame,
    subscribeToSeriesGames,
} from './db';

export {
    findGame1StarterNumber,
    syncSeriesStarterOffsetFromGames,
    syncSeriesRelieverHistoryFromGames,
    syncSeriesWinsFromGames,
} from './sync';

export { finalizeSeriesGame } from './finalize';

export { isCreatorHomeInGame, tallySeriesWins, isSeriesDecided } from '../seriesSchedule';
export {
    computeStarterSlot,
    findStarterNameInLineup,
    winnerSide,
    gameScore,
    liveInning,
} from '../seriesRotation';
export type { GameScore, InningMarker } from '../seriesRotation';
