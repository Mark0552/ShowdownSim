/**
 * Batter and pitcher stat tracking helpers.
 */

/** A batter's line before he has done anything: every stat the engine records. */
export function emptyBatterLine() {
    return { pa: 0, ab: 0, h: 0, r: 0, rbi: 0, bb: 0, ibb: 0, so: 0, hr: 0, db: 0, tr: 0, tb: 0, sb: 0, cs: 0, gidp: 0, sh: 0, sf: 0 };
}

/** A pitcher's line before he has faced anyone. `ip` is counted in outs. */
export function emptyPitcherLine() {
    return { ip: 0, h: 0, r: 0, bb: 0, ibb: 0, so: 0, hr: 0, bf: 0 };
}

export function addBatterStat(team, cardId, stat, amount = 1) {
    const newStats = { ...team.batterStats };
    if (!newStats[cardId]) newStats[cardId] = emptyBatterLine();
    newStats[cardId] = { ...newStats[cardId], [stat]: (newStats[cardId][stat] || 0) + amount };
    return { ...team, batterStats: newStats };
}

export function addPitcherStat(team, cardId, stat, amount = 1) {
    const newStats = { ...team.pitcherStats };
    if (!newStats[cardId]) newStats[cardId] = emptyPitcherLine();
    newStats[cardId] = { ...newStats[cardId], [stat]: (newStats[cardId][stat] || 0) + amount };
    return { ...team, pitcherStats: newStats };
}

/**
 * Update W/L tracker after any scoring event.
 * Call this after runs score and state.score has been updated.
 * Checks if the lead changed and records the responsible pitchers.
 *
 * The winning pitcher candidate is the pitcher of record of the team that
 * took the lead. The losing pitcher candidate is the pitcher charged with
 * the go-ahead run, `goAheadPitcherId`, who is not the pitcher on the mound
 * when that run was an inherited runner. Without it the pitcher on the
 * mound is used.
 */
export function updateWLTracker(state, prevHomeScore, prevAwayScore, goAheadPitcherId = null) {
    const { home, away } = state.score;
    const wl = { ...state.wlTracker };

    const prevLead = prevHomeScore > prevAwayScore ? 'home' : prevAwayScore > prevHomeScore ? 'away' : 'tied';
    const newLead = home > away ? 'home' : away > home ? 'away' : 'tied';

    // If the lead changed (including from tied to leading)
    if (newLead !== prevLead && newLead !== 'tied') {
        if (newLead === 'home') {
            // Home took the lead: home's current pitcher is the WP
            // candidate, the away pitcher charged with the go-ahead run the
            // LP candidate.
            wl.homeWP = state.homeTeam.pitcher.cardId;
            wl.awayLP = goAheadPitcherId ?? state.awayTeam.pitcher.cardId;
        } else {
            // Away took the lead
            wl.awayWP = state.awayTeam.pitcher.cardId;
            wl.homeLP = goAheadPitcherId ?? state.homeTeam.pitcher.cardId;
        }
    }

    return { ...state, wlTracker: wl };
}
