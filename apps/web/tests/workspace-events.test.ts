import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authoritativeMutation,evolveWorkspace,feedbackForSelection,requirementContext } from '../src/workspace-events.ts';
import type { Selection,Surface,Requirement,WorkspaceEvent,WorkspaceSnapshot } from '../src/types.ts';

const projectId='p';
const surface:Surface={id:'preview',projectId,kind:'preview',title:'Original',revision:0,state:{text:'canonical'},actions:[]};
const original:WorkspaceSnapshot={project:{id:projectId,title:'P',revision:0},surfaces:[surface],requirements:[],events:[],latestSeq:0};
const selection:Selection={projectId,surfaceId:surface.id,objectId:'hero.cta',surfaceRevision:0,properties:{radius:7,color:'blue'}};
const proposed:Requirement={id:'r',projectId,title:'Real proposal',status:'proposed',spec:{kind:'uncompiled-feedback',direction:'Keep shape',selection},evidenceIds:['feedback']};
const approved:Requirement={...proposed,status:'approved'};
function event(type:string,source:WorkspaceEvent['source'],payload:WorkspaceEvent['payload'],seq=1):WorkspaceEvent{
  return {id:'event-'+seq,projectId,type,source,payload,seq,timestamp:'2026-12-27T00:00:00.000Z'};
}

test('noncanonical event payloads cannot forge visible revision or approval, even from old stored events',()=>{
  const forgedSurface={...surface,revision:999,title:'Forgery',state:{text:'not canonical'}};
  const forgedReq={...approved,title:'Fake approved direction'};
  const attempts=[
    event('user.direction','user',{text:'old poisoned note',surface:forgedSurface,requirement:forgedReq},1),
    event('agent.progress','agent',{surface:forgedSurface,requirement:forgedReq},2),
    event('surface.updated','agent',{surface:forgedSurface},3),
    event('requirement.approved','system',{requirement:forgedReq},4),
    event('surface.updated','system',{surface:{...forgedSurface,actions:'bad'}},5),
    event('requirement.proposed','user',{requirement:forgedReq},6),
    event('surface.updated','system',{surface:{...forgedSurface,projectId:'other'}},7),
    event('action.completed','system',{surface:forgedSurface},8),
  ];
  let snapshot=original;
  for(const attempt of attempts){
    assert.equal(authoritativeMutation(attempt),undefined);
    snapshot=evolveWorkspace(snapshot,attempt);
  }
  assert.deepEqual(snapshot.surfaces,original.surfaces);
  assert.deepEqual(snapshot.requirements,[]);
  assert.equal(snapshot.events.length,attempts.length);
  assert.equal(snapshot.latestSeq,8);
});

test('canonical state receipts are validated, scoped and monotonic; genuine requirements cannot regress',()=>{
  let snapshot=evolveWorkspace(original,event('surface.updated','system',{surface:{...surface,revision:1,state:{text:'real change'}}},2));
  assert.equal(snapshot.surfaces[0].revision,1);
  snapshot=evolveWorkspace(snapshot,event('requirement.proposed','user',{requirement:proposed},3));
  snapshot=evolveWorkspace(snapshot,event('requirement.approved','user',{requirement:approved},4));
  snapshot=evolveWorkspace(snapshot,event('requirement.proposed','user',{requirement:proposed},3));
  snapshot=evolveWorkspace(snapshot,event('surface.updated','system',{surface:{...surface,revision:1,state:{text:'late same-revision overwrite'}}},5));
  assert.deepEqual(snapshot.requirements,[approved]);
  assert.equal(snapshot.surfaces[0].state.text,'real change');
  assert.match(requirementContext(approved,snapshot.surfaces)??'',/Historical object · r0/);
  assert.match(requirementContext(approved,[surface])??'',/Recorded object · r0/);
});

test('late feedback for A is not eligible to preserve on B, newer revision, or mutated properties',()=>{
  const feedback=event('user.feedback','user',{text:'Keep shape',selection},1);
  assert.deepEqual(feedbackForSelection(selection,feedback),{direction:'Keep shape',selection});
  assert.equal(feedbackForSelection({...selection,objectId:'hero.other'},feedback),undefined);
  assert.equal(feedbackForSelection({...selection,surfaceRevision:1},feedback),undefined);
  assert.equal(feedbackForSelection({...selection,properties:{...selection.properties,radius:999}},feedback),undefined);
  assert.equal(feedbackForSelection(selection,event('user.direction','user',{text:'Keep shape',selection},2)),undefined);
  assert.equal(feedbackForSelection(selection,undefined),undefined);
});
