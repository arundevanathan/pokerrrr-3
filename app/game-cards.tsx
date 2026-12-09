import { CardFace, type CardSize } from './card-face';

export function sortedHoleCards(cards: number[]) {
  return [...cards].sort((a, b) => a % 13 - b % 13 || a - b);
}

export function Card({
  value,
  small = false,
  size = 'extra-small',
  covered = false,
  revealed = false,
  community = false,
  back = false,
  highlight = false,
  dim = false
}: {
  value?: number;
  small?: boolean;
  size?: CardSize;
  covered?: boolean;
  revealed?: boolean;
  community?: boolean;
  back?: boolean;
  highlight?: boolean;
  dim?: boolean;
}) {
  if (back) return <div className={`card back ${small ? 'small' : ''}`}>
    <span>♠</span>
  </div>;
  if (value === undefined) return <div className="card empty" />;
  const rank = '23456789TJQKA'[value % 13],
    suit = ['♣', '♦', '♥', '♠'][Math.floor(value / 13)];
  return <div className={`card face-card ${small ? 'small' : ''} ${'♦♥'.includes(suit) ? 'red' : ''} ${highlight ? 'winning-card' : ''} ${dim ? 'dimmed-card' : ''}`} aria-label={`${rank === 'T' ? '10' : rank} ${['clubs', 'diamonds', 'hearts', 'spades'][Math.floor(value / 13)]}${highlight ? ', winning card' : ''}`}>
    <CardFace community={community} revealed={revealed} covered={covered && !highlight} size={size} rank={rank === 'T' ? '10' : rank} suit={suit} />
  </div>;
}
