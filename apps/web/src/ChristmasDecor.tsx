import './christmas.css';

const shades=['#ff3f43','#ffee60','#51e875','#76b9ff','#ff71ce'];
/** Original CSS ornaments. Pure decoration, no IO or pointer target. */
export function ChristmasDecor(){
  return <div className="christmas-decor" aria-hidden="true">
    <div className="christmas-garland">
      {Array.from({length:20},(_,i)=><i key={i} style={{backgroundColor:shades[i%shades.length],color:shades[i%shades.length],transform:`translateY(${Math.round(Math.sin(i*.55)*8)}px) rotate(${i%2?18:-18}deg)`}}/>)}
    </div>
    <div className="christmas-flakes">{Array.from({length:18},(_,i)=><span key={i} style={{left:`${(i*37+8)%97}%`,top:`${(i*23+12)%93}%`,fontSize:`${13+(i%3)*9}px`,animationDelay:`-${i%8}s`}}>{i%3===0?'✧':'❄'}</span>)}</div>
    <div className="christmas-candy-rail"/>
  </div>;
}
export function ChristmasSweater(){
  return <span className="christmas-knit" aria-hidden="true"><span>❄ <b>▲</b> ❄</span></span>;
}
