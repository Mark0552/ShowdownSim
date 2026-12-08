/**
 * MLB postseason home-field schedule.
 *
 * The series creator is the higher seed and gets the home-field advantage
 * pattern for their bestOf format:
 *   3-game series (Wild Card):    all 3 games at creator (3-0-0).
 *   5-game series (Division):     creator hosts 1, 2, 5 (2-2-1).
 *   7-game series (LCS / WS):     creator hosts 1, 2, 6, 7 (2-3-2).
 *
 * Returns true if the creator (higher seed) hosts the given game.
 */
export function isCreatorHomeInGame(bestOf: number, gameNumber: number): boolean {
    if (bestOf === 3) return true;
    if (bestOf === 5) return [1, 2, 5].includes(gameNumber);
    if (bestOf === 7) return [1, 2, 6, 7].includes(gameNumber);
    // Any non-standard bestOf: default to creator-hosts-game-1 only.
    return gameNumber === 1;
}

/**
 * Count finished-game wins per PLAYER. series.home_wins / away_wins belong to
 * the creator / opponent for the whole series, while each game's home/away
 * sides follow the schedule above (the opponent hosts games 3-4 of a
 * best-of-5 and 3-5 of a best-of-7), so a game's winner has to be matched
 * against the series creator rather than against that game's home side.
 */
export function tallySeriesWins(
    games: Array<{ status: string; winner_user_id: string | null }>,
    creatorUserId: string,
): { creatorWins: number; opponentWins: number } {
    let creatorWins = 0;
    let opponentWins = 0;
    for (const g of games) {
        if (g.status !== 'finished' || !g.winner_user_id) continue;
        if (g.winner_user_id === creatorUserId) creatorWins++;
        else opponentWins++;
    }
    return { creatorWins, opponentWins };
}

/** True once either player has won more than half of the series' games. */
export function isSeriesDecided(bestOf: number, creatorWins: number, opponentWins: number): boolean {
    return Math.max(creatorWins, opponentWins) > bestOf / 2;
}

/** Short label for a game's home-field ownership, for UI badges. */
export function homeFieldLabel(bestOf: number, gameNumber: number): 'creator' | 'opponent' {
    return isCreatorHomeInGame(bestOf, gameNumber) ? 'creator' : 'opponent';
}
