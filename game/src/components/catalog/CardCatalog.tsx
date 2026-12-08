import { memo, useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react';
import type { Card, HitterCard, PitcherCard } from '../../types/cards';
import type { DragStore } from '../../store/dragStore';
import CardTooltip from '../cards/CardTooltip';
import './CardCatalog.css';

interface Props {
    cards: Card[];
    rosterCardIds: Set<string>;
    onAddCard: (card: Card) => void;
    dragStore: DragStore;
    /** What an empty list says, e.g. naming the slot being filled. */
    emptyMessage?: string;
    /** When given, an empty list offers a "Reset filters" button. */
    onResetFilters?: () => void;
}

interface TileProps {
    card: Card;
    onRoster: boolean;
    onAdd: (card: Card) => void;
    onDragStart: (e: React.DragEvent, card: Card) => void;
    onDragEnd: () => void;
    onHover: (card: Card) => void;
    onLeave: () => void;
}

// One tile is ~40 elements and the default view shows every card, so tiles
// are memoised: a tile re-renders only when its own card or roster state
// changes. That holds only while every handler passed in keeps its identity.
const CatalogTile = memo(function CatalogTile({ card, onRoster, onAdd, onDragStart, onDragEnd, onHover, onLeave }: TileProps) {
    return (
        <div
            className={`catalog-card ${onRoster ? 'on-roster' : ''}`}
            draggable={!onRoster}
            // Tap-to-add: when an empty slot is active in
            // RosterPanel/LineupBar/BenchPanel, tapping a
            // catalog card fires onAddCard which routes the
            // card to that slot. Touch users rely on this
            // entirely (HTML5 DnD is unreliable on iOS
            // Safari); desktop users get tap-to-add as a
            // bonus alongside drag-to-add. Clicking an
            // already-on-roster card is a no-op.
            onClick={() => { if (!onRoster) onAdd(card); }}
            onDragStart={(e) => onDragStart(e, card)}
            onDragEnd={onDragEnd}
            onMouseEnter={() => onHover(card)}
            onMouseLeave={onLeave}
        >
            <img
                src={card.imagePath}
                alt={card.name}
                loading="lazy"
                className="catalog-card-img"
                draggable={false}
            />
            <div className="catalog-card-info">
                <div className="catalog-card-name">{card.name}</div>
                <div className="catalog-card-meta">
                    <span>{card.team}</span>
                    <span className="card-points">{card.points} pt</span>
                    <span className="card-edition">{card.edition}</span>
                    <span>{card.year}</span>
                </div>
                {card.type === 'hitter' ? (
                    <div className="catalog-card-meta">
                        <span>OB: {(card as HitterCard).onBase}</span>
                        <span>Spd: {(card as HitterCard).speed}</span>
                        <span>{card.hand}</span>
                        <span>{(card as HitterCard).positions.map(p => `${p.position}+${p.fielding}`).join(', ') || 'DH'}</span>
                        {card.icons.length > 0 && <span>{card.icons.join(' ')}</span>}
                    </div>
                ) : (
                    <div className="catalog-card-meta">
                        <span>Ctrl: {(card as PitcherCard).control}</span>
                        <span>IP: {(card as PitcherCard).ip}</span>
                        <span>{card.hand}</span>
                        <span>{(card as PitcherCard).role}</span>
                        {card.icons.length > 0 && <span>{card.icons.join(' ')}</span>}
                    </div>
                )}
                {onRoster && <div className="on-roster-badge">On Roster</div>}
            </div>
            {/* Chart table: its own grid area. Beside the image under the
                info on desktop; the full tile width on a phone, where the
                info column is too narrow for nine ranges. */}
            <div className="catalog-card-chart">
                {card.type === 'hitter' ? (
                    <table>
                        <thead>
                            <tr>
                                {['SO','GB','FB','W','S','S+','DB','TR','HR'].map(l => <th key={l}>{l}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                {[(card as HitterCard).chart.SO, (card as HitterCard).chart.GB, (card as HitterCard).chart.FB, (card as HitterCard).chart.W, (card as HitterCard).chart.S, (card as HitterCard).chart.SPlus, (card as HitterCard).chart.DB, (card as HitterCard).chart.TR, (card as HitterCard).chart.HR].map((v, i) => <td key={i}>{v || '-'}</td>)}
                            </tr>
                        </tbody>
                    </table>
                ) : (
                    <table>
                        <thead>
                            <tr>
                                {['PU','SO','GB','FB','W','S','DB','HR'].map(l => <th key={l}>{l}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                {[(card as PitcherCard).chart.PU, (card as PitcherCard).chart.SO, (card as PitcherCard).chart.GB, (card as PitcherCard).chart.FB, (card as PitcherCard).chart.W, (card as PitcherCard).chart.S, (card as PitcherCard).chart.DB, (card as PitcherCard).chart.HR].map((v, i) => <td key={i}>{v || '-'}</td>)}
                            </tr>
                        </tbody>
                    </table>
                )}
            </div>
        </div>
    );
});

export default function CardCatalog({ cards, rosterCardIds, onAddCard, dragStore, emptyMessage, onResetFilters }: Props) {
    const { startDrag, endDrag } = dragStore;
    const [hoverCard, setHoverCard] = useState<Card | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Mobile breakpoint — on mobile we suppress the hover-tooltip entirely
    // because (a) the catalog tile itself already shows full card info
    // (image, chart, stats) inline and (b) iOS fires hover-on-tap which
    // races the tap-to-add and surfaces a useless modal the user then has
    // to dismiss after every add. Killing the tooltip on mobile is the
    // single biggest UX win for builder browsing on a phone.
    const [isMobile, setIsMobile] = useState(() =>
        typeof window !== 'undefined' && window.matchMedia('(max-width: 899px)').matches
    );
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const mq = window.matchMedia('(max-width: 899px)');
        const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }, []);

    // The parent passes a new onAddCard on every render. Tiles get one
    // stable function that calls whichever is current; the ref is updated
    // at commit so a tap can never reach a handler from an older render
    // (it closes over the active slot).
    const onAddCardRef = useRef(onAddCard);
    useLayoutEffect(() => { onAddCardRef.current = onAddCard; });
    const handleAdd = useCallback((card: Card) => onAddCardRef.current(card), []);

    const handleDragStart = useCallback((e: React.DragEvent, card: Card) => {
        e.dataTransfer.setData('application/card-id', card.id);
        e.dataTransfer.effectAllowed = 'copyMove';
        startDrag(card);
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
    }, [startDrag]);

    const handleMouseEnter = useCallback((card: Card) => {
        // Tooltip only on desktop — see isMobile comment above.
        if (isMobile) return;
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setHoverCard(card), 400);
    }, [isMobile]);

    const handleMouseLeave = useCallback(() => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        setHoverCard(null);
    }, []);

    // Clear hover when the card list changes and no longer includes the
    // currently-hovered card (e.g. filter change drops it from the grid).
    useEffect(() => {
        if (hoverCard && !cards.some(c => c.id === hoverCard.id)) {
            if (hoverTimer.current) clearTimeout(hoverTimer.current);
            setHoverCard(null);
        }
    }, [cards]); // eslint-disable-line react-hooks/exhaustive-deps

    // A new list (filters, search, the slot being filled) starts at its top:
    // keeping the old offset left the first matches scrolled out of sight.
    const rootRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (rootRef.current) rootRef.current.scrollTop = 0;
    }, [cards]);

    // Rebuilt only when the list or the roster changes, so a re-render for
    // any other reason (tooltip, drag state, the parent's own state) hands
    // React the same elements and skips the grid entirely.
    const tiles = useMemo(() => cards.map(card => (
        <CatalogTile
            key={card.id}
            card={card}
            onRoster={rosterCardIds.has(card.id)}
            onAdd={handleAdd}
            onDragStart={handleDragStart}
            onDragEnd={endDrag}
            onHover={handleMouseEnter}
            onLeave={handleMouseLeave}
        />
    )), [cards, rosterCardIds, handleAdd, handleDragStart, endDrag, handleMouseEnter, handleMouseLeave]);

    return (
        <div className="card-catalog" ref={rootRef}>
            <div className="catalog-grid">{tiles}</div>
            {/* Without this a filter that matches nothing left the area
                blank, with only a small "0 / 1196" to say why. */}
            {cards.length === 0 && (
                <div className="catalog-empty">
                    <p>{emptyMessage ?? 'No cards match these filters.'}</p>
                    {onResetFilters && (
                        <button type="button" className="catalog-empty-reset" onClick={onResetFilters}>
                            Reset filters
                        </button>
                    )}
                </div>
            )}

            {hoverCard && !isMobile && <CardTooltip card={hoverCard} />}
        </div>
    );
}
