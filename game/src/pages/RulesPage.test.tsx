/**
 * Component tests for the Rules page. The text is checked only where it has
 * to agree with what the server engine does.
 */

import { describe, test, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import RulesPage from './RulesPage';

function openAdvanced() {
    render(<RulesPage onBack={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Advanced Rules' }));
}

/** The Effect cell of one row of the Chart Outcomes table. */
function chartEffect(code: string): string {
    const rows = [...document.querySelectorAll('#chart .rules-table tbody tr')];
    const row = rows.find(r => r.querySelector('td')?.textContent === code);
    if (!row) throw new Error(`no chart row for ${code}`);
    return row.querySelectorAll('td')[2].textContent ?? '';
}

describe('RulesPage', () => {
    test('renders all three tabs', () => {
        render(<RulesPage onBack={() => {}} />);
        expect(document.querySelector('#welcome')).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Advanced Rules' }));
        expect(document.querySelector('#baserunning')).not.toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Expert Rules' }));
        expect(document.querySelector('#expert-status')).not.toBeNull();
    });

    test('describes a fly ball as a tag-up attempt, not an automatic run', () => {
        openAdvanced();
        const fly = chartEffect('FB');
        expect(fly).toMatch(/tag up/);
        expect(fly).toMatch(/Nobody scores automatically/);
        expect(fly).not.toMatch(/Sac-fly scores/);
    });

    test('lists every case in which the engine offers an extra base', () => {
        openAdvanced();
        const section = document.querySelector('#baserunning')!.textContent ?? '';
        // server/engine/phases/extrabase.js: single / single+ (2nd→home, 1st→3rd),
        // double (1st→home), fly ball (tag from 3rd and from 2nd).
        expect(section).toMatch(/Single or Single\+:.*2nd → 3rd may try for home.*1st → 2nd may try for 3rd/s);
        expect(section).toMatch(/Double:.*1st → 3rd may try for home/s);
        expect(section).toMatch(/Fly ball \(tag-up\):.*runner on 3rd may tag.*runner on 2nd may tag/s);
    });
});
