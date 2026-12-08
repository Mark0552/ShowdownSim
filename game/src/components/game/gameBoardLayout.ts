/**
 * Shared layout constants for the GameBoard SVG and its sub-components.
 * The board is drawn in a 1400x950 viewBox.
 */

export const PW = 360;            // panel width (away/home lineup panels)
export const DX = PW;             // diamond area starts at x=360
export const DW = 1400 - 2 * PW;  // diamond area width = 680
export const HX = 1400 - PW;      // home panel starts at x=1040
export const TOP = 80;            // top bar height
export const MAIN_TOP = 82;
export const MAIN_BOT = 768;
export const BOT_Y = 770;         // bottom bar starts
export const BOT_H = 178;         // bottom bar height (ends at y=948)
