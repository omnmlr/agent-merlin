import { fail } from './errors.ts';
import type { RegisteredAction, Surface } from './types.ts';

export const counterFixtureActions: ReadonlyMap<string,RegisteredAction>=new Map<string,RegisteredAction>([
  ['fixture.increment',{mutates:true,handle:(input,surface)=>{
    if(surface.kind!=='simulator'||surface.state.fixture!==true||typeof surface.state.count!=='number'||typeof input.amount!=='number') fail(400,'invalid_fixture','Counter fixture state/input is invalid');
    const count=surface.state.count+input.amount;
    if(!Number.isSafeInteger(count)||Math.abs(count)>1_000_000) fail(400,'fixture_limit','Counter outside fixture limits');
    return {state:{...surface.state,count},result:{count}};
  }}],
  ['fixture.rename',{mutates:true,handle:(input,surface)=>{
    if(surface.state.fixture!==true||typeof input.label!=='string'||input.label.trim().length===0||input.label.length>80) fail(400,'invalid_fixture','Fixture label is invalid');
    return {state:{...surface.state,label:input.label},result:{label:input.label}};
  }}],
  ['fixture.inspect',{mutates:false,handle:(_input,surface)=>({result:{state:surface.state}})}]
]);

/** A real, deterministic local counter, not a fake Codex or provider response. */
export function makeCounterFixture(projectId: string, surfaceId='local-counter'):Surface {
  return {
    id:surfaceId,projectId,kind:'simulator',title:'Local fixture · counter',revision:0,
    state:{fixture:true,label:'Counter',count:0},
    actions:[
      {id:'fixture.increment',label:'Increment',mutates:true,inputSchema:{type:'object',properties:{amount:{type:'integer',minimum:-100,maximum:100}},required:['amount'],additionalProperties:false}},
      {id:'fixture.rename',label:'Change label',mutates:true,inputSchema:{type:'object',properties:{label:{type:'string',minLength:1,maxLength:80}},required:['label'],additionalProperties:false}},
      {id:'fixture.inspect',label:'Inspect',mutates:false,inputSchema:{type:'object',additionalProperties:false}}
    ]
  };
}
