import { useId } from 'react';
const svg = { viewBox: '0 0 100 100', fill: 'none', 'aria-hidden': true as const };
export function BullIcon() {
  const coat = useId(), horn = useId();
  return <svg {...svg}>
    <defs>
      <linearGradient id={coat} x2=".17" y2="1"><stop stopColor="#ad7956"/><stop offset=".43" stopColor="#75452f"/><stop offset="1" stopColor="#3c2623"/></linearGradient>
      <linearGradient id={horn} x2=".2" y2="1"><stop stopColor="#fff2d0"/><stop offset="1" stopColor="#a48861"/></linearGradient>
    </defs>
    <g className="bull-body">
    {/* Low head, high shoulders and a long stride read clearly at picker size. */}
    <g className="bull-tail"><path d="M24 46C16 48 12 40 8 37Q4 36 5 42" stroke="#704631" strokeWidth="2.7" strokeLinecap="round"/>
    <path d="M6 40Q1 42 4 48Q8 48 9 42Z" fill="#38241c"/></g>
    <path d="M31 61L32 73L43 78L46 83L39 84L27 77L23 65M61 60L57 74L72 76L75 81L68 83L52 79L50 72L53 62" fill="#4c342a" stroke="#2d211d" strokeWidth="1.4" strokeLinejoin="round"/>
    <path d="M28 54C17 55 16 47 21 38C27 30 39 35 46 34C53 32 58 27 67 30C78 33 77 42 81 46L90 52L97 57L94 64L83 66L75 61L69 60L61 66L51 66L43 62L35 64L23 62Z" fill={`url(#${coat})`} stroke="#33241f" strokeWidth="1.8" strokeLinejoin="round"/>
    <path d="M32 59C31 66 25 70 20 73L12 83L6 84L8 79L15 68L20 60L21 52M68 59C69 66 67 73 72 78L79 90L74 92L69 86L61 77L59 66" fill={`url(#${coat})`} stroke="#3c2a22" strokeWidth="1.7" strokeLinejoin="round"/>
    <path d="M7 82L14 81L12 85L6 86ZM74 90L79 88L82 92L75 94Z" fill="#241b18"/>
    <path d="M26 40Q35 36 46 40M54 41Q58 34 67 35M69 46Q73 50 73 57M33 53Q40 56 50 56" stroke="#c08960" strokeWidth="1.8" strokeLinecap="round" opacity=".65"/>
    <path d="M80 46Q85 43 89 34Q91 43 86 49M77 45C68 43 63 39 63 34C58 42 65 48 74 50" fill={`url(#${horn})`} stroke="#584739" strokeWidth="1.15" strokeLinejoin="round"/>
    <path d="M78 51L82 50M89 59L93 58" stroke="#28201e" strokeWidth="2" strokeLinecap="round"/>
    <path d="M84 63Q91 63 96 61" stroke="#b58168" strokeWidth="1.3" strokeLinecap="round"/>
    </g>
    <g className="bull-drop" transform="translate(4 37)"><g className="bull-drop-motion"><g transform="scale(.32) translate(-52 -61)"><TurdShape /></g></g></g>
    <g className="bull-drop-steam" transform="translate(0 83)" fill="none" stroke="#f4d4a8" strokeOpacity=".74" strokeWidth="1.7" strokeLinecap="round"><path d="M-4 -1Q-10 -6 -5 -10T-5 -18M4 -2Q9 -7 4 -11T4 -20"/></g>
  </svg>;
}
export function EggIcon() { return <svg {...svg}>
  <path d="M50 14C67 14 78 43 78 59a28 28 0 0 1-56 0c0-16 12-45 28-45Z" fill="#ffedcb" stroke="#a67752" strokeWidth="3"/>
  <path d="M38 32Q30 43 30 54" stroke="#fff8ec" strokeWidth="6" strokeLinecap="round"/>
</svg>; }
function EggImpact() {
  const white = useId(), yolk = useId(), shell = useId();
  return <svg {...svg}>
    <defs>
      <radialGradient id={white} cx=".53" cy=".48" r=".62">
        <stop stopColor="#fff9d6" stopOpacity=".65"/><stop offset=".56" stopColor="#ffefce" stopOpacity=".44"/>
        <stop offset="1" stopColor="#fff9e8" stopOpacity=".16"/>
      </radialGradient>
      <radialGradient id={yolk} cx=".40" cy=".23" r=".79">
        <stop stopColor="#ffde6d"/><stop offset=".46" stopColor="#ffc137"/><stop offset="1" stopColor="#cf711a"/>
      </radialGradient>
      <linearGradient id={shell} x2=".2" y2="1">
        <stop stopColor="#fff3de"/><stop offset="1" stopColor="#cda87e"/>
      </linearGradient>
    </defs>
    <g className="egg-residue">
      <path d="M48 34C57 32 61 39 71 37C79 35 89 36 92 40C96 48 78 46 77 54C76 62 92 57 88 64C84 71 72 62 65 71C61 77 60 89 54 88C47 87 54 75 47 70C38 63 35 76 29 73C22 69 34 64 30 58C24 51 9 56 8 49C7 44 20 43 28 43C37 43 38 36 48 34Z" fill={`url(#${white})`} stroke="#fff3d3" strokeOpacity=".34" strokeWidth=".85"/>
      <path d="M20 46Q27 45 33 45M72 40Q80 38 85 40M61 70Q58 76 58 81" stroke="#fffbed" strokeOpacity=".67" strokeWidth="1.1" strokeLinecap="round"/>
      <path className="egg-yolk" d="M38 47C40 42 49 39 55 41C64 43 69 49 65 56C63 60 58 59 57 65C57 70 54 75 51 73C48 71 52 64 47 61C43 58 36 57 36 53C35 51 36 49 38 47Z" fill={`url(#${yolk})`}/>
      <path d="M41 49Q47 43 54 45M54 61Q55 60 55 58" stroke="#fff5bd" strokeOpacity=".84" strokeWidth="1.65" strokeLinecap="round"/>
      <path className="egg-drip" d="M68 63C70 66 74 70 72 74C70 77 66 75 67 72Z" fill="#fff5d9" fillOpacity=".58"/>
    </g>
    <g fill={`url(#${shell})`} stroke="#a88460" strokeWidth=".7" strokeLinejoin="round">
      <path className="egg-shell egg-shell-left" d="M43 46Q48 47 49 50L46 54L44 51L41 53Q40 49 43 46Z"/>
      <path className="egg-shell egg-shell-right" d="M54 45Q59 43 62 47L61 50L58 48L56 51Z"/>
      <path className="egg-shell egg-shell-top" d="M49 46L51 42L54 44L53 47Z"/>
    </g>
  </svg>;
}
function TurdShape() { return <>
  <path d="M25 70Q21 58 36 54Q30 43 44 40Q40 30 57 28Q68 31 65 43Q81 45 75 57Q84 60 80 71Q72 83 47 82Q26 79 25 70Z" fill="#a7623b" stroke="#5b3428" strokeWidth="4"/>
  <path d="M38 57Q50 64 68 58M45 43Q55 50 65 45" stroke="#e5a466" strokeWidth="3" strokeLinecap="round"/>
</>; }
export function BlufferIcon() { return <Turd icon />; }
function Turd({ icon = false }: { icon?: boolean }) { return <svg {...svg} viewBox={icon ? "16 18 73 73" : svg.viewBox}>
  <TurdShape />
  {icon && <g aria-hidden="true"><ellipse cx="45" cy="59" rx="4.7" ry="5.8" fill="#fff0d1"/><ellipse cx="62" cy="59" rx="4.7" ry="5.8" fill="#fff0d1"/><circle cx="46" cy="60" r="2.1" fill="#352118"/><circle cx="63" cy="60" r="2.1" fill="#352118"/><path d="M47 68Q54 76 61 68Z" fill="#fff0d1"/></g>}
  {!icon && <g className="reaction-steam" stroke="#ffdfa7" strokeWidth="3" strokeLinecap="round">
    <path d="M38 37Q30 28 38 23Q44 19 39 13"/><path d="M52 28Q45 20 52 15Q58 10 53 5"/><path d="M67 35Q62 29 68 25Q74 19 71 14"/>
  </g>}
</svg>; }
function Trident() { return <svg viewBox="0 0 100 50" fill="none" aria-hidden="true">
  <path d="M8 25H91M52 25Q62 25 64 11H90M52 25Q62 25 64 39H90" stroke="#643c23" strokeWidth="8" strokeLinecap="round"/>
  <path d="M8 25H91M52 25Q62 25 64 11H90M52 25Q62 25 64 39H90" stroke="#edbb59" strokeWidth="5" strokeLinecap="round"/>
  <path d="M86 5L98 11L86 17ZM86 19L100 25L86 31ZM86 33L98 39L86 45Z" fill="#ffe1a0" stroke="#a2703f" strokeWidth="1"/>
</svg>; }
const caption = (text: string) => <b className="directed-reaction-caption">{text}</b>;
export function BlufferAnimation() { return <>
  <div className="directed-flight bull-flight"><BullIcon /></div>
  <div className="reaction-at-target directed-impact bluffer-still"><Turd /></div>{caption('BULLSHIT')}
</>; }
export function EggAnimation() { return <>
  <div className="directed-flight egg-flight"><EggIcon /></div>
  <div className="reaction-at-target egg-impact"><EggImpact /></div>
</>; }
export function TridentFlight() {
  return <div className="directed-flight trident-flight"><Trident /></div>;
}
