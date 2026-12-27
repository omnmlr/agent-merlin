import type { CSSProperties } from 'react';
export type IconName = 'spark'|'chevron'|'plus'|'grid'|'activity'|'lock'|'focus'|'pointer'|'hand'|'close'|'check'|'arrow'|'mic'|'link'|'refresh'|'layers'|'document'|'play'|'stop'|'minus'|'undo'|'settings';
const paths: Record<IconName, React.ReactNode> = {
  spark:<><path d="M12 2v20M2 12h20M5 5l14 14M5 19 19 5"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/></>,
  chevron:<path d="m8 10 4 4 4-4"/>,
  plus:<path d="M12 5v14M5 12h14"/>,
  grid:<><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></>,
  activity:<><path d="M3 12h4l3-7 4 14 3-7h4"/></>,
  lock:<><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/></>,
  focus:<><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/></>,
  pointer:<path d="m5 3 14 11-7 1-3 6L5 3Z"/>,
  hand:<path d="M7 13V6a2 2 0 0 1 4 0v5-7a2 2 0 0 1 4 0v8-5a2 2 0 0 1 4 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-3-4a2 2 0 0 1 3-2l2 2"/>,
  close:<path d="m6 6 12 12M6 18 18 6"/>,
  check:<path d="m5 12 4 4L19 6"/>,
  arrow:<path d="M12 19V5m-6 6 6-6 6 6"/>,
  mic:<><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-3 0h6"/></>,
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
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" style={style}>{paths[name]}</svg>;
}
