import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LIMITS, ProtocolError, assertActionRevision, assertSelectionRevision, nextRevision,
  parseActionDescriptor, parseActionRequest, parseActionSchema, parseArtifactRef,
  parseEvent, parseEventStream, parseId, parseJson, parseJsonRecord, parseProject,
  parseRequirement, parseRevision, parseSelection, parseSurface, safeParse,
  validateActionInput, validateActionRequest, validateUncompiledFeedbackEvidence
} from '@merlin/protocol';

// Synthetic, local-only protocol fixtures. No live provider or user data.
const project = () => ({id:'project-1',title:'Fixture project',revision:0});
const editAction = () => ({
  id:'button.style', label:'Update button style', mutates:true,
  inputSchema:{
    type:'object',
    properties:{
      radius:{type:'integer',minimum:0,maximum:48},
      color:{enum:['red','blue']},
      labels:{type:'array',items:{type:'string',maxLength:20},maxItems:3},
    },
    required:['radius','color'], additionalProperties:false,
  }
});
const artifact = () => ({
  id:'artifact-1',kind:'text/html',uri:'/preview/fixture',sha256:'A'.repeat(64),revision:3
});
const surface = () => ({
  id:'surface-1',projectId:'project-1',kind:'preview',title:'Fixture working preview',
  revision:4,state:{button:{radius:0,color:'red'}},actions:[editAction()],artifact:artifact(),
});
const request = () => ({
  id:'action-1',projectId:'project-1',surfaceId:'surface-1',actionId:'button.style',
  expectedRevision:4,input:{radius:12,color:'blue'}
});
const selection = () => ({
  projectId:'project-1',surfaceId:'surface-1',objectId:'button.save',
  surfaceRevision:4,properties:{radius:0,color:'red'}
});
const event = (id='event-1',seq=1) => ({
  id,projectId:'project-1',timestamp:'2026-12-27T04:00:00.000Z',
  source:'agent',type:'artifact/updated',payload:{artifactId:'artifact-1'},seq,
});
const requirement = () => ({
  id:'requirement-1',projectId:'project-1',title:'Fixture button radius',
  status:'proposed',evidenceIds:['event-1'],spec:{property:'radius',operator:'equals',expected:12}
});
function rejects(func,code,path) {
  assert.throws(func,error=>{
    assert(error instanceof ProtocolError);
    if(code!==undefined)assert.equal(error.code,code);
    if(path!==undefined)assert.equal(error.path,path);
    return true;
  });
}

test('v0 package exports parse all exact data model types',()=>{
  assert.deepEqual(parseProject(project()),project());
  assert.deepEqual(parseActionDescriptor(editAction()),editAction());
  assert.deepEqual(parseActionRequest(request()),request());
  assert.deepEqual(parseSelection(selection()),selection());
  assert.deepEqual(parseEvent(event()),event());
  assert.deepEqual(parseRequirement(requirement()),requirement());
  const expected={...surface(),artifact:{...artifact(),sha256:'a'.repeat(64)}};
  assert.deepEqual(parseSurface(surface()),expected);
});

test('input clones prevent post-validation mutation through original references',()=>{
  const input=surface(), output=parseSurface(input);
  input.state.button.radius=99;
  input.actions[0].inputSchema.properties.radius.maximum=100000;
  assert.equal(output.state.button.radius,0);
  assert.equal(output.actions[0].inputSchema.properties.radius.maximum,48);
});

test('known fields are mandatory; unknown top-level fields fail instead of disappearing',()=>{
  rejects(()=>parseProject({id:'p',title:'Demo'}),'missing_field','$.revision');
  rejects(()=>parseSurface({...surface(),hiddenCommand:'ignored?'}),'unknown_field','$.hiddenCommand');
  rejects(()=>parseActionRequest({...request(),actorRole:'owner'}),'unknown_field','$.actorRole');
  rejects(()=>parseEvent({...event(),chainOfThought:'not observable'}),'unknown_field','$.chainOfThought');
  rejects(()=>parseRequirement({...requirement(),status:'accepted'}),'invalid_value','$.status');
});

test('safe identifiers and nonnegative safe-integer revisions',()=>{
  for(const id of ['project-1','a_b','A.0','a:2','0'])assert.equal(parseId(id),id);
  for(const id of ['', '../secret','abc/def','a b','a\nb','a'.repeat(129),'__proto__','constructor','prototype']) {
    rejects(()=>parseId(id));
  }
  assert.equal(parseRevision(0),0);
  assert.equal(nextRevision(4),5);
  for(const rev of [-1,1.2,Infinity,NaN,'4',Number.MAX_SAFE_INTEGER+1])rejects(()=>parseRevision(rev));
  rejects(()=>nextRevision(Number.MAX_SAFE_INTEGER),'limit_exceeded');
});

test('scope checks and stale revisions protect actions and selections',()=>{
  assert.doesNotThrow(()=>assertActionRevision(surface(),request()));
  assert.doesNotThrow(()=>assertSelectionRevision(surface(),selection()));
  rejects(()=>assertActionRevision(surface(),{...request(),projectId:'project-2'}),'scope_mismatch','$.projectId');
  rejects(()=>assertActionRevision(surface(),{...request(),surfaceId:'surface-2'}),'scope_mismatch','$.surfaceId');
  rejects(()=>assertActionRevision(surface(),{...request(),expectedRevision:3}),'stale_revision','$.expectedRevision');
  rejects(()=>assertSelectionRevision(surface(),{...selection(),surfaceRevision:3}),'stale_revision','$.surfaceRevision');
});

test('registered actions validate exact inputs and stale requests fail after revision change',()=>{
  const initial=surface(), wanted=request(), original=structuredClone(initial);
  const validated=validateActionRequest(initial,wanted);
  assert.deepEqual(validated.request,wanted);
  assert.equal(validated.action.id,'button.style');
  assert.equal(validated.action.mutates,true);
  assert.deepEqual(initial,original);
  rejects(()=>validateActionRequest(initial,{...wanted,actionId:'not.registered'}),'unknown_action','$.actionId');
  rejects(()=>validateActionRequest(initial,{...wanted,input:{radius:999,color:'blue'}}),'schema_mismatch','$.input.radius');
  rejects(()=>validateActionRequest(initial,{...wanted,input:{radius:2.2,color:'red'}}),'schema_mismatch','$.input.radius');
  rejects(()=>validateActionRequest(initial,{...wanted,input:{radius:12,color:'green'}}),'schema_mismatch','$.input.color');
  rejects(()=>validateActionRequest(initial,{...wanted,input:{radius:12}}),'schema_mismatch','$.input.color');
  rejects(()=>validateActionRequest(initial,{...wanted,input:{radius:12,color:'blue',extra:1}}),'schema_mismatch','$.input.extra');
  rejects(()=>validateActionRequest({...initial,revision:nextRevision(initial.revision)},wanted),'stale_revision','$.expectedRevision');
});

test('surface cannot register duplicate action IDs or exceed action count',()=>{
  rejects(()=>parseSurface({...surface(),actions:[editAction(),editAction()]}),'invalid_value','$.actions');
  rejects(()=>parseSurface({...surface(),kind:'arbitrary'}),'invalid_value','$.kind');
  rejects(()=>parseSurface({...surface(),actions:Array.from({length:LIMITS.surfaceActions+1},(_,i)=>({...editAction(),id:'a'+i}))}),'limit_exceeded','$.actions');
  rejects(()=>parseActionDescriptor({...editAction(),mutates:1}),'invalid_type','$.mutates');
});

test('artifact URI is inert and excludes script URLs or embedded credentials',()=>{
  for(const u of ['/preview/1?mode=test','https://example.invalid/a','http://127.0.0.1:1234/view','artifact://repo/test','merlin://surface/a','box://fixture/1','sprite://fixture/a','urn:fixture:one']){
    assert.equal(parseArtifactRef({...artifact(),uri:u}).uri,u);
  }
  for(const u of ['javascript:alert(1)','data:text/html,test','file:///private','//example.invalid','https://name:secret@example.invalid/file','/\\example.invalid','https:example.invalid','/a%0A','foo/bar']) {
    rejects(()=>parseArtifactRef({...artifact(),uri:u}),'invalid_value','$.uri');
  }
  rejects(()=>parseArtifactRef({...artifact(),sha256:'not-a-hash'}),'invalid_value','$.sha256');
});

test('event timestamps validate calendar and timezone; optional sequence remains optional',()=>{
  assert.equal(parseEvent({...event(),timestamp:'2024-02-29T23:59:59+01:00'}).timestamp,'2024-02-29T23:59:59+01:00');
  const {seq,...unsaved}=event();
  assert.equal(parseEvent(unsaved).seq,undefined);
  for(const stamp of ['2026-02-29T00:00:00Z','2026-02-30T00:00:00Z','2026-12-31T24:00:00Z','2026-12-27','2026-12-27T00:00:00','yesterday']) {
    rejects(()=>parseEvent({...event(),timestamp:stamp}),'invalid_value','$.timestamp');
  }
  rejects(()=>parseEvent({...event(),seq:-1}),'invalid_value','$.seq');
  rejects(()=>parseEvent({...event(),source:'private-reasoning'}),'invalid_value','$.source');
});

test('event replay validates ordered unique in-project server sequences',()=>{
  assert.deepEqual(parseEventStream([event('e1',1),event('e2',2)],'project-1',0),[event('e1',1),event('e2',2)]);
  assert.deepEqual(parseEventStream([], 'project-1',6),[]);
  rejects(()=>parseEventStream([event('e1',2),event('e2',1)],'project-1'),'event_order');
  rejects(()=>parseEventStream([event('e1',1),event('e2',3)],'project-1',0),'event_order');
  rejects(()=>parseEventStream([event('e1',1),event('e1',2)]),'event_order');
  rejects(()=>parseEventStream([event('e1',1),{...event('e2',2),projectId:'project-2'}]),'scope_mismatch');
  const {seq,...unsaved}=event();
  rejects(()=>parseEventStream([unsaved]),'event_order');
});

test('requirement provenance IDs must be safe and distinct',()=>{
  rejects(()=>parseRequirement({...requirement(),evidenceIds:['event-1','event-1']}),'invalid_value','$.evidenceIds');
  rejects(()=>parseRequirement({...requirement(),evidenceIds:['../event-1']}),'invalid_value');
  assert.equal(parseRequirement({...requirement(),status:'approved'}).status,'approved');
});

test('JSON clone rejects prototype pollution, getters, symbol keys and non-JSON values',()=>{
  for(const x of [NaN,Infinity,123n,undefined,()=>{},new Date(),Buffer.from('x'),new Map(),Object.create({hidden:1}),JSON.parse('{"a":{"__proto__":{"polluted":true}}}'),JSON.parse('{"constructor":{}}'),JSON.parse('{"prototype":{}}')]){
    rejects(()=>parseJson(x));
  }
  assert.equal({}.polluted,undefined);
  const sparse=Array(3);sparse[2]=1;
  rejects(()=>parseJson(sparse));
  const extra=[1,2];extra.x=3;rejects(()=>parseJson(extra));
  const sym={};sym[Symbol('a')]=1;rejects(()=>parseJson(sym));
  const hidden={};Object.defineProperty(hidden,'value',{value:1});rejects(()=>parseJson(hidden));
  let getterRan=false;
  const accessor={};Object.defineProperty(accessor,'value',{enumerable:true,get(){getterRan=true;return 1;}});
  rejects(()=>parseJson(accessor));assert.equal(getterRan,false);
  const cycle={};cycle.self=cycle;rejects(()=>parseJson(cycle),'invalid_value');
  const dictionary=Object.create(null);dictionary.ok=[1,true,null];
  assert.deepEqual(parseJson(dictionary),{ok:[1,true,null]});
  assert.equal(parseJson(-0),0);
  rejects(()=>parseJsonRecord([]),'invalid_type');
});

test('JSON limits reject depth, string length, bytes, node, key and array overflows',()=>{
  let nested={};for(let i=0;i<LIMITS.jsonDepth+2;i++)nested={nested};
  rejects(()=>parseJson(nested),'limit_exceeded');
  rejects(()=>parseJson('x'.repeat(LIMITS.jsonStringLength+1)),'limit_exceeded');
  rejects(()=>parseJson(Array.from({length:10},()=> 'é'.repeat(32768))),'limit_exceeded');
  rejects(()=>parseJson(Array.from({length:11},()=>Array(1000).fill(0))),'limit_exceeded');
  rejects(()=>parseJson(Object.fromEntries(Array.from({length:LIMITS.jsonObjectKeys+1},(_,i)=>['key'+i,0]))),'limit_exceeded');
  rejects(()=>parseJson(Array(LIMITS.jsonArrayLength+1).fill(0)),'limit_exceeded');
});

test('schema subset rejects unsupported dynamic reference and regex',()=>{
  rejects(()=>parseActionSchema({type:'object',properties:{a:{$ref:'https://example.invalid/schema'}}}),'invalid_schema');
  rejects(()=>parseActionSchema({type:'object',properties:{a:{type:'string',pattern:'(a+)+$'}}}),'invalid_schema');
  rejects(()=>parseActionSchema({type:'object',properties:{a:true}}),'invalid_schema');
  rejects(()=>parseActionSchema({minimum:10,maximum:0}),'invalid_schema');
  rejects(()=>parseActionSchema({anyOf:[]}),'invalid_schema');
  rejects(()=>parseActionSchema({type:['number','number']}),'invalid_value');
  rejects(()=>parseActionSchema({required:['a','a']}),'invalid_value');
  let deep={};for(let i=0;i<LIMITS.schemaDepth+2;i++)deep={items:deep};
  rejects(()=>parseActionSchema(deep),'limit_exceeded');
});

test('bounded JSON schema handles nested input, typed additional keys, conditions and canonical equality',()=>{
  const schema={
    type:'object',required:['items','flag','style','extra'],
    properties:{
      flag:{type:['boolean','null']},
      items:{type:'array',items:{type:'object',required:['x','y'],additionalProperties:false,
        properties:{x:{type:'number',exclusiveMinimum:0},y:{type:'number',exclusiveMaximum:10}}},minItems:1,uniqueItems:true},
      style:{const:{fill:'blue',radius:10}},
      extra:{type:'object',additionalProperties:{type:'integer'}},
    },
    allOf:[{minProperties:4},{not:{required:['forbidden']}}],
    anyOf:[{properties:{flag:{const:false}}},{properties:{flag:{const:null}}}],
    oneOf:[{properties:{flag:{const:false}}},{properties:{flag:{const:null}}}],
    additionalProperties:false,
  };
  const input={items:[{x:1,y:2}],flag:null,style:{radius:10,fill:'blue'},extra:{a:9}};
  assert.deepEqual(validateActionInput(schema,input),input);
  rejects(()=>validateActionInput(schema,{...input,items:[{x:1,y:2},{y:2,x:1}]}),'schema_mismatch','$.input.items');
  rejects(()=>validateActionInput(schema,{...input,items:[{x:0,y:2}]}),'schema_mismatch');
  rejects(()=>validateActionInput(schema,{...input,flag:true}),'schema_mismatch');
  rejects(()=>validateActionInput(schema,{...input,extra:{a:1.5}}),'schema_mismatch','$.input.extra.a');
  rejects(()=>validateActionInput(schema,{...input,style:{fill:'red',radius:10}}),'schema_mismatch','$.input.style');
});

test('safeParse handles protocol errors, not unexpected programmer exceptions',()=>{
  assert.deepEqual(safeParse(parseProject,project()),{success:true,data:project()});
  const fail=safeParse(parseProject,{});
  assert.equal(fail.success,false);
  assert(fail.error instanceof ProtocolError);
  assert.throws(()=>safeParse(()=>{throw new TypeError('bug');},null),TypeError);
});


test('uncompiled feedback binds exact text, selection properties, scope and committed evidence',()=>{
  const selected=selection();
  const evidence={...event(),source:'user',type:'user.feedback',payload:{text:'Keep selected button blue',selection:selected}};
  const spec={kind:'uncompiled-feedback',direction:evidence.payload.text,selection:{...selected,properties:{color:'red',radius:0}}};
  assert.deepEqual(validateUncompiledFeedbackEvidence(spec,evidence),{direction:spec.direction,selection:selected});
  assert.throws(()=>validateUncompiledFeedbackEvidence({...spec,direction:'different'},evidence),ProtocolError);
  assert.throws(()=>validateUncompiledFeedbackEvidence({...spec,selection:{...selected,properties:{radius:7,color:'red'}}},evidence),ProtocolError);
  assert.throws(()=>validateUncompiledFeedbackEvidence({...spec,selection:{...selected,objectId:'other'}},evidence),ProtocolError);
  assert.throws(()=>validateUncompiledFeedbackEvidence(spec,{...evidence,type:'user.direction'}),ProtocolError);
  assert.throws(()=>validateUncompiledFeedbackEvidence(spec,{...evidence,source:'agent'}),ProtocolError);
  assert.throws(()=>validateUncompiledFeedbackEvidence(spec,{...evidence,projectId:'other'}),ProtocolError);
  const {seq,...uncommitted}=evidence;
  assert.throws(()=>validateUncompiledFeedbackEvidence(spec,uncommitted),ProtocolError);
  assert.throws(()=>validateUncompiledFeedbackEvidence(spec,{...evidence,seq:0}),ProtocolError);
});
