import type { CSSProperties } from 'react';
export type IconName = 'sigil'|'orbit'|'spark'|'collapse'|'send'|'chevron'|'plus'|'grid'|'activity'|'lock'|'focus'|'pointer'|'hand'|'close'|'check'|'arrow'|'mic'|'link'|'refresh'|'layers'|'document'|'play'|'stop'|'minus'|'undo'|'settings';
const brandSprite=import.meta.env.BASE_URL+'brand/symbols.svg';
const symbols:Partial<Record<IconName,string>>={sigil:'merlin-sigil-micro',orbit:'project',spark:'merlin-sigil-micro',mic:'voice',pointer:'selection',activity:'activity',lock:'approvals',focus:'expand',collapse:'collapse',send:'send'};
const paths: Partial<Record<IconName, React.ReactNode>> = {
  sigil:<><path d="M2 16C9.8 11.3 12.5 10.1 17.7 2.3C15.1 9.4 16.1 13 22 8.5C16.4 13.8 11.2 14 6.5 21.5C8.8 15.3 7.9 13.8 2 16Z" fill="currentColor" stroke="none"/><path d="M2.3 16.1Q12 12.2 20.8 4.5M10.5 13.5 5.2 22" strokeWidth=".65" opacity=".55"/></>,
  orbit:<><path d="M4.2 12a7.8 7.8 0 0 1 12.7-6.1M19.8 12a7.8 7.8 0 0 1-12.7 6.1"/><ellipse cx="12" cy="12" rx="10.5" ry="3.1" transform="rotate(-37 12 12)" strokeWidth="1"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/></>,
  spark:<><path d="M12 2v20M2 12h20M5 5l14 14M5 19 19 5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/></>,
  chevron:<path d="m8 10 4 4 4-4"/>,
  plus:<path d="M12 5v14M5 12h14"/>,
  grid:<><path d="M4 4h7v7H4ZM13 4h7v7h-7ZM4 13h7v7H4ZM13 13h7v7h-7Z" strokeWidth="1.1"/></>,
  activity:<><path d="M3 12h4l3-7 4 14 3-7h4"/></>,
  lock:<><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/></>,
  focus:<><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/></>,
  pointer:<path d="m5 3 14 11-7 1-3 6L5 3Z"/>,
  hand:<path d="M7 13V6a2 2 0 0 1 4 0v5-7a2 2 0 0 1 4 0v8-5a2 2 0 0 1 4 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-3-4a2 2 0 0 1 3-2l2 2"/>,
  close:<path d="m6 6 12 12M6 18 18 6"/>,
  check:<path d="m5 12 4 4L19 6"/>,
  arrow:<path d="M12 20V4.5M6.4 10.1 12 4.5l5.6 5.6"/>,
  mic:<><path d="M12 2.8v18.4M7.8 7.5v9M16.2 7.5v9M3.6 10.3v3.4M20.4 10.3v3.4" strokeWidth="1.45"/></>,
  link:<><path d="M10 14a4 4 0 0 0 6 0l4-4a4 4 0 1 0-6-6l-2 2m2 4a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2"/></>,
  refresh:<><path d="M20 10a8 8 0 1 0-1 7m1-13v6h-6"/></>,
  layers:<><path d="m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5"/></>,
  document:<><path d="M5 3h9l5 5v13H5zm9 0v5h5M8 12h8m-8 4h8"/></>,
  play:<path d="m8 5 12 7-12 7V5Z"/>,
  stop:<rect x="6" y="6" width="12" height="12" rx="1"/>,
  minus:<path d="M5 12h14"/>,
  undo:<path d="M9 6 4 11l5 5m-5-5h10a6 6 0 0 1 0 12"/>,
  settings:<><circle cx="12" cy="12" r="3"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4M5 5l3 3m8 8 3 3m0-14-3 3M8 16l-3 3"/></>
};
export function Icon({name,size=18,style}: {name:IconName;size?:number;style?:CSSProperties}) {
  const symbol=symbols[name];
  if(symbol)return <svg aria-hidden="true" width={size} height={size} viewBox={symbol.startsWith('merlin-')?'0 0 64 64':'0 0 24 24'} focusable="false" style={style}><use href={brandSprite+'#'+symbol}/></svg>;
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" style={style}>{paths[name]}</svg>;
}

export function BrandLockup(){return <svg className="brand-lockup" aria-hidden="true" focusable="false" viewBox="0 0 234 76"><use href={brandSprite+'#merlin-lockup'}/></svg>;}
