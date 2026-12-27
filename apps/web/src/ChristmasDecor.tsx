import './christmas.css';

const shades=['#ff253e','#edff00','#29fc4c','#32b9ff','#ff3ed4'];
/** Original kitsch decorations. No network, audio or pointer targets. */
export function ChristmasDecor(){
 return <div className="christmas-decor" aria-hidden="true">
  <div className="christmas-garland">{Array.from({length:20},(_,i)=><i key={i} style={{backgroundColor:shades[i%5],color:shades[i%5],transform:'translateY('+Math.round(Math.sin(i*.55)*12)+'px) rotate('+(i%2?18:-18)+'deg)'}}/>)}</div>
  <div className="christmas-tinsel christmas-tinsel-left"/><div className="christmas-tinsel christmas-tinsel-right"/>
  <div className="christmas-baubles">{Array.from({length:6},(_,i)=><i key={i} style={{color:shades[i%5],left:[5,17,31,69,83,95][i]+'%',height:[70,110,48,48,112,70][i]+'px',animationDelay:'-'+i*.55+'s'}}><b>{['★','❄','✦','✦','❄','★'][i]}</b></i>)}</div>
  <div className="christmas-flakes">{Array.from({length:24},(_,i)=><span key={i} style={{left:(i*37+8)%97+'%',top:(i*23+12)%93+'%',fontSize:17+(i%4)*10+'px',color:shades[i%5],animationDelay:'-'+i%8+'s'}}>{i%3===0?'✧':'❄'}</span>)}</div>
  <svg className="christmas-cane christmas-cane-left" viewBox="0 0 40 100"><path d="M34 97V22C34 3 6 3 6 22" stroke="#fff0c9" strokeWidth="12" strokeLinecap="round" fill="none"/><path d="M34 97V22C34 3 6 3 6 22" stroke="#f72c42" strokeWidth="10" strokeDasharray="7 10" fill="none"/></svg>
  <svg className="christmas-cane christmas-cane-right" viewBox="0 0 40 100"><path d="M34 97V22C34 3 6 3 6 22" stroke="#fff0c9" strokeWidth="12" strokeLinecap="round" fill="none"/><path d="M34 97V22C34 3 6 3 6 22" stroke="#f72c42" strokeWidth="10" strokeDasharray="7 10" fill="none"/></svg>
  <div className="christmas-candy-rail"/>
 </div>;
}
/** Actual oversized sweater silhouette: scoop collar, drooping sleeves, cuffs,
 * ribbed hem, clashing fair-isle knit and comically large Rudolph. */
export function ChristmasSweater(){
 return <svg className="christmas-knit" viewBox="0 0 160 116" aria-hidden="true" focusable="false">
 <defs>
  <clipPath id="festive-sweater-cut"><path d="M54 8Q62 24 80 24Q98 24 106 8L124 18L158 64L138 82L120 63L120 105Q80 111 40 105L40 63L22 82L2 64L36 18Z"/></clipPath>
  <pattern id="festive-knit-stitch" width="6" height="8" patternUnits="userSpaceOnUse"><path d="M1 0L3 4L5 0M1 4L3 8L5 4" fill="none" stroke="#fff5cd" strokeWidth=".9" opacity=".3"/></pattern>
  <pattern id="festive-knit-zig" width="24" height="14" patternUnits="userSpaceOnUse"><path d="M0 6L6 0 12 6 18 0 24 6V14L18 8 12 14 6 8 0 14Z" fill="#eaff00"/></pattern>
  <pattern id="festive-knit-rib" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M1 0V5M4 0V5" stroke="#ff8261" strokeWidth="1.1"/></pattern>
 </defs>
 <g clipPath="url(#festive-sweater-cut)">
  <path d="M0 0H160V116H0Z" fill="#d80b2a"/>
  <path d="M0 20H160V39H0ZM0 86H160V104H0Z" fill="#069f36"/>
  <path d="M0 23H160V37H0ZM0 87H160V101H0Z" fill="url(#festive-knit-zig)"/>
  <path d="M0 40H160V84H0Z" fill="#f725b1"/>
  <path d="M12 39L38 56 18 71 0 52ZM148 39L122 56 142 71 160 52Z" fill="#47ec1b"/>
  <path d="M0 0H160V116H0Z" fill="url(#festive-knit-stitch)"/>
  <path d="M41 100H119V112H41ZM0 63L22 83 32 70 10 51ZM160 63L138 83 128 70 150 51Z" fill="#9f0622" stroke="#ffe835" strokeWidth="2.4"/>
  <path d="M41 100H119V112H41Z" fill="url(#festive-knit-rib)"/>
  <g fill="#f8edb3" stroke="#900a57" strokeWidth="1.3"><path d="M42 46L45 53 53 53 47 58 49 65 42 61 35 65 37 58 31 53 39 53Z"/><path d="M118 46L121 53 129 53 123 58 125 65 118 61 111 65 113 58 107 53 115 53Z"/></g>
  <g stroke="#fff1a7" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.5" fill="none"><path d="M69 50L62 39 60 29M62 39L55 34M91 50L98 39 100 29M98 39L105 34"/></g>
  <path d="M64 50Q52 39 52 51Q53 60 65 59M96 50Q108 39 108 51Q107 60 95 59" fill="#d77e31" stroke="#542009" strokeWidth="2"/>
  <ellipse cx="80" cy="62" rx="16" ry="21" fill="#d77e31" stroke="#542009" strokeWidth="2.5"/>
  <ellipse cx="80" cy="72" rx="12" ry="9" fill="#f6d69b"/>
  <circle cx="74" cy="58" r="3" fill="#fff"/><circle cx="86" cy="58" r="3" fill="#fff"/><circle cx="74" cy="59" r="1.5"/><circle cx="86" cy="59" r="1.5"/>
  <circle cx="80" cy="70" r="6.8" fill="#ff2334" stroke="#fff568" strokeWidth="1.8"/><circle cx="78" cy="68" r="1.9" fill="#fff7c7"/>
  <path d="M73 77Q80 81 87 77" stroke="#55200c" strokeWidth="1.8" fill="none"/>
 </g>
 <path d="M54 8Q62 24 80 24Q98 24 106 8L124 18L158 64L138 82L120 63L120 105Q80 111 40 105L40 63L22 82L2 64L36 18Z" fill="none" stroke="#ffdd57" strokeWidth="2.4" strokeLinejoin="round"/>
 <path d="M54 8Q62 24 80 24Q98 24 106 8" fill="none" stroke="#a50724" strokeWidth="8" strokeLinecap="round"/><path d="M54 8Q62 24 80 24Q98 24 106 8" fill="none" stroke="#ffda58" strokeWidth="2.4" strokeDasharray="2 3"/>
 <path d="M80 105q0 9 0 8" stroke="#f1ff00" strokeWidth="2"/><circle cx="80" cy="111" r="4" fill="#f8c400" stroke="#fff5b0" strokeWidth="1.4"/>
 </svg>;
}
