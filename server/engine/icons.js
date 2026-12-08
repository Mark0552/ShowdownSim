/**
 * Icon usage tracking helpers.
 */

import { gIconEligible, normalizePosition } from './fielding.js';

export const ICON_MAX_USES = { K: 1, G: 1, HR: 1, SB: 1, '20': Infinity, CY: Infinity, RP: 1, S: 1, V: 2 };

export function canUseIcon(team, cardId, icon) {
    const usage = team.iconUsage?.[cardId]?.[icon] || 0;
    return usage < (ICON_MAX_USES[icon] || 1);
}

export function recordIconUse(team, cardId, icon) {
    const newUsage = { ...team.iconUsage };
    if (!newUsage[cardId]) newUsage[cardId] = {};
    newUsage[cardId] = { ...newUsage[cardId] };
    newUsage[cardId][icon] = (newUsage[cardId][icon] || 0) + 1;
    return { ...team, iconUsage: newUsage };
}

export function playerHasIcon(player, iconName) {
    return player.icons && player.icons.includes(iconName);
}

// Find any player on team with unused G icon
export function findGPlayer(team) {
    return team.lineup.find(p => playerHasIcon(p, 'G') && canUseIcon(team, p.cardId, 'G'));
}

// Find ALL fielders on team with an unused G icon (for player choice),
// optionally only those at the given positions. A Gold Glove needs a glove
// in the field at the player's own position: the DH has none, and a player
// out of position cannot use his (gIconEligible, the same test the plays
// apply when the icon is spent).
export function findAllGPlayers(team, positionFilter) {
    return team.lineup
        .map(p => ({ player: p, position: normalizePosition(p.assignedPosition) }))
        .filter(({ player, position }) => {
            if (!position || position === 'DH' || position === 'bench') return false;
            if (positionFilter && !positionFilter.includes(position)) return false;
            if (!playerHasIcon(player, 'G') || !canUseIcon(team, player.cardId, 'G')) return false;
            return gIconEligible(player, player.assignedPosition);
        })
        .map(({ player, position }) => ({ cardId: player.cardId, name: player.name, position }));
}
