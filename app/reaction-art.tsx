import { useEffect, useId, useState } from 'react';
import { Bucket, BucketAnimation, Dancer, DanceAnimation } from './special-reactions';
import { BlufferIcon, EggIcon, BlufferAnimation, EggAnimation, TridentFlight } from './reaction-extras';
import { type ComponentType } from 'react';
import { type PokerSound } from '../lib/poker-audio';
const svgProps = { viewBox: '0 0 100 100', fill: 'none', 'aria-hidden': true as const };
function BeerMug() {
  const beer = useId();
  return <g>
    <defs>
      <linearGradient id={beer}>
        <stop stopColor="#ad601c" /><stop offset=".35" stopColor="#edb94a" /><stop offset=".7" stopColor="#cf861e" /><stop offset="1" stopColor="#98521a" />
      </linearGradient>
    </defs>
    <path d="M67 34H76Q85 34 85 43V52Q85 63 68 64V57Q78 56 78 51V44Q78 40 68 41Z" fill="#c8d5cd" fillOpacity=".28" stroke="#e3dfcb" strokeWidth="2" />
    <path d="M27 29H69L66 78Q66 84 60 84H36Q30 84 30 78Z" fill={`url(#${beer})`} stroke="#e3dfcb" strokeWidth="2" />
    <path d="M31 77H65V81Q65 84 60 84H36Q32 84 31 81Z" fill="#f1d394" opacity=".65" />
    <path d="M37 44L39 73M48 45V74M59 44L57 73" stroke="#ffe69c" strokeWidth="2.5" opacity=".6" strokeLinecap="round" />
    <path d="M28 39Q20 37 23 28Q25 23 31 24Q33 15 43 18Q49 11 57 19Q67 17 72 25Q78 32 70 39H62V46Q60 51 56 46L55 39Z" fill="#f9efd6" stroke="#ead4aa" strokeWidth="1.3" />
  </g>;
}
export function CheersArt() {
  return <svg {...svgProps}>
    <g transform="translate(67 13) scale(-.78 .78) rotate(-14 50 52)"><BeerMug /></g>
    <g transform="translate(34 13) scale(.78) rotate(-14 50 52)"><BeerMug /></g>
  </svg>;
}
function SingleMug() {
  return <svg {...svgProps}><BeerMug /></svg>;
}
function TomatoArt() {
  const skin = useId();
  const leaf = useId();
  return <svg {...svgProps}>
    <defs>
      <radialGradient id={skin} cx=".32" cy=".25" r=".78">
        <stop stopColor="#ff8b62" /><stop offset=".44" stopColor="#db402b" /><stop offset=".82" stopColor="#ae251a" /><stop offset="1" stopColor="#751b18" />
      </radialGradient>
      <linearGradient id={leaf} x2=".5" y2="1"><stop stopColor="#849053" /><stop offset="1" stopColor="#31452a" /></linearGradient>
    </defs>
    <path d="M49 31C31 23 17 32 15 48C10 69 24 85 43 87C62 91 83 81 86 64C92 41 73 22 49 31Z" fill={`url(#${skin})`} />
    <path d="M41 37C33 36 25 42 23 50" stroke="#ffd2af" strokeWidth="2.5" opacity=".48" strokeLinecap="round" />
    <path d="M51 29C47 19 49 12 55 12C54 17 54 24 56 28L68 25L61 32L75 37L59 36L64 45L52 37L43 44L45 35L32 38L43 30L34 25Z" fill={`url(#${leaf})`} />
    <path d="M52 29L52 21" stroke="#b6a572" strokeWidth="1.5" />
  </svg>;
}

function TomatoSplat() {
  const pulp = useId();
  return <svg {...svgProps}>
    <defs><radialGradient id={pulp}><stop stopColor="#f36d50" /><stop offset=".56" stopColor="#b8372a" /><stop offset="1" stopColor="#742524" stopOpacity=".65" /></radialGradient></defs>
    <path d="M46 31C53 25 66 32 69 39L91 32L75 47C74 53 89 57 96 59L73 60C70 69 75 72 77 79L63 71C53 77 42 75 36 69L15 77L27 62L5 57L26 52L11 42L32 44C32 36 37 34 46 31Z" fill={`url(#${pulp})`} />
    <path d="M36 45Q51 36 65 47M40 62Q50 67 62 59" stroke="#ffab83" strokeWidth="2" opacity=".52" strokeLinecap="round" />
    <path d="M17 27L20 31M84 22L81 28M19 84L24 78M90 75L85 70" stroke="#a5382a" strokeWidth="4" strokeLinecap="round" />
    <g fill="#e9bc7c"><ellipse cx="48" cy="47" rx="2" ry="1" transform="rotate(-30 48 47)" /><ellipse cx="60" cy="53" rx="2.7" ry="1.2" /><ellipse cx="45" cy="59" rx="2.6" ry="1.1" transform="rotate(25 45 59)" /><ellipse cx="70" cy="45" rx="2" ry="1" /></g>
  </svg>;
}
export function LaughArt() {
  return <svg {...svgProps}><circle cx="50" cy="49" r="35" fill="#bc9254" stroke="#81613a" strokeWidth="2" /><path d="M26 39Q34 29 42 39M58 39Q66 29 74 39" stroke="#54382c" strokeWidth="5" strokeLinecap="round" /><path d="M29 50Q50 62 72 50Q68 80 50 80Q32 80 29 50Z" fill="#613427" /><path d="M33 53Q50 61 68 53L65 61H37Z" fill="#fff2cf" /><path d="M39 74Q50 64 61 74" fill="#e87d77" /><path className="laugh-tear" d="M17 44Q2 57 11 65Q22 70 24 58Z" fill="#9cbbb8" /><path className="laugh-tear" d="M83 44Q98 57 89 65Q78 70 76 58Z" fill="#9cbbb8" /></svg>;
}
// Keep uploaded GIF bytes intact. Still frames provide matching picker icons and
// an accessible reduced-motion alternative without animating the picker itself.
function UploadedArt({ name, animated = false }: { name: string; animated?: boolean }) {
  const still = `/reactions/${name}.png`;
  if (!animated) {
    // Frame the visible artwork rather than its transparent GIF canvas. All
    // picker icons share the same visual envelope as the existing SVG icons.
    const frames: Record<string, { viewBox: string; width: number; height: number }> = {
      'lucky-bastard': { viewBox: '41 58 365 296', width: 437, height: 399 },
      'bad-beat': { viewBox: '181 6 356 233', width: 724, height: 241 },
      'river-king': { viewBox: '242 9 249 228', width: 724, height: 248 }
    };
    const frame = frames[name];
    return <svg viewBox="0 0 100 100" aria-hidden="true">
      <svg x="8" y="8" width="84" height="84" viewBox={frame.viewBox}>
        <image href={still} width={frame.width} height={frame.height} />
      </svg>
    </svg>;
  }
  return <picture className="uploaded-reaction-art">
    {animated && <source media="(prefers-reduced-motion: reduce)" srcSet={still} />}
    <img src={animated ? `/reactions/${name}.gif` : still} alt="" aria-hidden="true" draggable={false} />
  </picture>;
}
function LuckyArt() { return <UploadedArt name="lucky-bastard" />; }
function BadBeatArt() { return <UploadedArt name="bad-beat" />; }
function RiverKingArt() { return <UploadedArt name="river-king" />; }
function LuckyAnimation() { return <div className="social-flight uploaded-flight lucky-celebration"><UploadedArt name="lucky-bastard" animated /></div>; }
function BadBeatAnimation() { return <div className="social-flight uploaded-flight bad-beat-celebration"><UploadedArt name="bad-beat" animated /></div>; }
function RiverSplashAnimation({ impactTime = 0 }: { impactTime?: number }) {
  const [landed, setLanded] = useState(() => Date.now() >= impactTime);
  useEffect(() => {
    const timer = setTimeout(() => setLanded(true), Math.max(0, impactTime - Date.now()));
    return () => clearTimeout(timer);
  }, [impactTime]);
  return <>
    <TridentFlight />
    {landed && <div className="reaction-at-target river-bad-beat">
      <UploadedArt name="bad-beat" animated />
    </div>}
  </>;
}
function RiverKingAnimation() { return <div className="reaction-at-target river-king-celebration"><UploadedArt name="river-king" animated /></div>; }
function CheersAnimation() {
  return <>
    <div className="cheers-glass cheers-sender"><SingleMug /></div>
    <div className="cheers-glass cheers-receiver"><SingleMug /></div>
  </>;
}
function TomatoAnimation() { return <><div className="social-flight tomato-flight"><TomatoArt /></div><div className="reaction-at-target tomato-splat"><TomatoSplat /></div></>; }
function LaughAnimation() { return <div className="social-flight laugh-flight"><div className="laugh-bounce"><LaughArt /></div></div>; }

export const reactionRenderers: Record<string, { Icon: ComponentType; Animation: ComponentType<{ impactTime?: number }>; sound: PokerSound }> = {
  cheers: { Icon: CheersArt, Animation: CheersAnimation, sound: 'cheers' },
  tomato: { Icon: TomatoArt, Animation: TomatoAnimation, sound: 'tomato' },
  laugh: { Icon: LaughArt, Animation: LaughAnimation, sound: 'laugh' },
  lucky: { Icon: LuckyArt, Animation: LuckyAnimation, sound: 'lucky' },
  badBeat: { Icon: BadBeatArt, Animation: BadBeatAnimation, sound: 'badBeat' },
  bluffer: { Icon: BlufferIcon, Animation: BlufferAnimation, sound: 'bluffer' },
  dance: { Icon: Dancer, Animation: DanceAnimation, sound: 'dance' },
  bucket: { Icon: Bucket, Animation: BucketAnimation, sound: 'bucket' },
  eggSplat: { Icon: EggIcon, Animation: EggAnimation, sound: 'eggSplat' },
  riverKingSplash: { Icon: RiverKingArt, Animation: RiverSplashAnimation, sound: 'riverKingSplash' },
  riverKing: { Icon: RiverKingArt, Animation: RiverKingAnimation, sound: 'win' }
};
