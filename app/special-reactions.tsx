import { useId, type CSSProperties } from 'react';
import './special-reactions.css';

export function Bucket() {
  const steel = useId(), water = useId();
  return <svg viewBox="0 0 100 100" aria-hidden="true">
    <defs>
      <linearGradient id={steel}>
        {['#283946','#a1b6c4','#f9ffff','#8a9ba3','#405362','#cfe3ee','#394956'].map((color, i) =>
          <stop key={i} offset={i / 6} stopColor={color} />)}
      </linearGradient>
      <linearGradient id={water} x2="0" y2="1">
        <stop stopColor="#0769af" /><stop offset="1" stopColor="#84faff" />
      </linearGradient>
    </defs>
    <path d="M13 42C11 -8 89 -8 87 42" stroke="#b9ccd1" fill="none" strokeWidth="3" />
    <path d="M38 8Q50 5 62 8" stroke="#553321" strokeWidth="7" strokeLinecap="round" />
    <path d="M10 31L20 83C23 97 77 97 80 83L90 31Z" fill={`url(#${steel})`} stroke="#263e50" strokeWidth="2"/>
    <path d="M16 59Q50 74 84 59M19 78Q50 91 81 78" stroke="#243f50" strokeWidth="3" fill="none"/>
    <path d="M16 57Q50 72 84 57M19 76Q50 89 81 76" stroke="#f3fcff" strokeWidth="2" fill="none"/>
    <ellipse cx="50" cy="31" rx="41" ry="13" fill="#192f3e" stroke="#e4f5fc" strokeWidth="4" />
    <g className="pail-fill">
      <ellipse cx="50" cy="33" rx="37" ry="10" fill={`url(#${water})`} />
      <path d="M20 32Q29 26 49 28M59 38L75 34" fill="none" stroke="#edffff" strokeWidth="3" strokeLinecap="round" />
    </g>
  </svg>;
}

export function BucketAnimation() {
  return <>
    <div className="pail-flight"><Bucket /></div>
    <div className="pail-stream" />
    <div className="reaction-at-target pail-impact">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <path fill="#19baff" fillOpacity=".8" stroke="#adfaff" strokeWidth="2"
          d="M16 96Q36 68 5 38Q40 65 23 20Q55 65 51 31Q64 70 94 18Q76 61 115 33Q86 62 110 87Q87 64 88 107Q64 65 63 99Q45 64 36 105Q40 72 16 96Z"/>
        <path d="M15 44Q58 91 105 39M29 78Q58 45 90 74M35 40L56 62L79 39" stroke="white" strokeWidth="5" fill="none" strokeLinecap="round"/>
      </svg>
      {Array.from({ length: 24 }, (_, i) => {
        const angle = Math.PI * i / 12;
        const radius = 42 + (i * 17 % 38);
        return <i key={i} style={{
          '--dx': Math.cos(angle) * radius + 'px', '--dy': Math.sin(angle) * radius - 16 + 'px',
          width: 3 + i % 5, height: 6 + i % 9
        } as CSSProperties} />;
      })}
    </div>
  </>;
}

export function Dancer() {
  const silk = useId();
  return <svg viewBox="0 0 100 120" aria-hidden="true">
    <defs><linearGradient id={silk}>
      <stop stopColor="#85041c"/><stop offset=".34" stopColor="#ff4851"/>
      <stop offset=".52" stopColor="#af001c"/><stop offset=".82" stopColor="#ff2835"/><stop offset="1" stopColor="#85041c"/>
    </linearGradient></defs>
    <g stroke="#ffbf86" strokeWidth="5" strokeLinecap="round" fill="none">
      <path d="M46 35Q28 19 48 5M55 34Q73 50 90 29M49 26L50 34"/>
      <path d="M47 64L49 86L43 111"/>
      <path className="dance-kick" d="M52 64L71 80L87 69"/>
    </g>
    <path d="M45 107L44 117L30 117L41 110Z" fill="#fa1739"/>
    <circle cx="51" cy="21" r="8" fill="#ffbf86"/>
    <path d="M43 26Q40 8 55 13L61 18L52 17L46 28Z" fill="#261816"/>
    <circle cx="42" cy="17" r="5" fill="#2a1715"/>
    <circle cx="45" cy="14" r="3" fill="#ff213d"/>
    <path d="M40 31L51 35L57 30Q63 36 57 43L54 54H43L45 43Z" fill={`url(#${silk})`}/>
    <g className="dance-skirt">
      <path d="M44 50C38 68 19 49 4 75Q11 70 18 80T39 81Q50 94 66 78Q80 81 93 58C73 68 63 53 54 50Z" fill={`url(#${silk})`} stroke="#ff6d56" strokeWidth="1.5"/>
      <path d="M46 54Q41 72 20 74M52 54Q55 68 72 71M49 56L44 82" stroke="#ff906d" strokeWidth="2" fill="none"/>
    </g>
  </svg>;
}

export function DanceAnimation() {
  return <div className="social-flight dance-flight"><Dancer /></div>;
}
