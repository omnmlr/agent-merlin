/** Host-supplied states only; animation never infers activity. */
export type PresenceState='idle'|'listening'|'working'|'approval';
export type PresenceLayout='hero'|'compact';
export type PresenceQuality='auto'|'high'|'low'|'static';
export type ResolvedQuality=Exclude<PresenceQuality,'auto'>;
export interface MotionState { bob:number;speed:number;brightness:number;density:number;level:number;red:number;green:number;blue:number; }
export const STATE_NAMES=Object.freeze(['idle','listening','working','approval'] as const);
const PALETTES:Readonly<Record<PresenceState,MotionState>>=Object.freeze({
 idle:Object.freeze({bob:.46,speed:.36,brightness:.57,density:.50,level:0,red:47,green:144,blue:255}),
 listening:Object.freeze({bob:.55,speed:.68,brightness:.85,density:.72,level:0,red:35,green:225,blue:255}),
 working:Object.freeze({bob:.85,speed:1.12,brightness:1,density:1,level:0,red:44,green:187,blue:255}),
 approval:Object.freeze({bob:.20,speed:.18,brightness:.92,density:.67,level:0,red:170,green:230,blue:255}),
});
export const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
export const mix=(a:number,b:number,amount:number)=>a+(b-a)*amount;
export function stateFor(state:PresenceState,level=0):MotionState {
 if(!STATE_NAMES.includes(state))throw Error('Invalid presence state');
 const realLevel=state==='listening'?clamp(Number.isFinite(level)?level:0,0,1):0;
 return {...PALETTES[state],level:realLevel,brightness:clamp(PALETTES[state].brightness+realLevel*.15,0,1),density:clamp(PALETTES[state].density+realLevel*.28,0,1)};
}
export function interpolateState(previous:MotionState,target:MotionState,dt:number):MotionState{
 const t=1-Math.exp(-clamp(dt,0,.12)*5);
 return {bob:mix(previous.bob,target.bob,t),speed:mix(previous.speed,target.speed,t),brightness:mix(previous.brightness,target.brightness,t),density:mix(previous.density,target.density,t),level:mix(previous.level,target.level,t),red:mix(previous.red,target.red,t),green:mix(previous.green,target.green,t),blue:mix(previous.blue,target.blue,t)};
}
/** Small, bounded extras behind the intact approved character. */
export function particleBudget(quality:ResolvedQuality,layout:PresenceLayout):number{
 return layout==='compact'?(quality==='high'?7:5):(quality==='high'?22:14);
}
export function fitArtwork(width:number,height:number,sourceWidth:number,sourceHeight:number){
 const scale=Math.min(width/sourceWidth,height/sourceHeight)*.955;
 return {width:Math.max(1,Math.min(width,Math.round(sourceWidth*scale))),height:Math.max(1,Math.min(height,Math.round(sourceHeight*scale)))};
}
