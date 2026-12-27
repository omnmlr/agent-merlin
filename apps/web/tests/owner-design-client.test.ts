import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OwnerDesignClient,OWNER_DESIGN_SURFACE,parseDesignCapability,parseDesignDocument,parseDesignState,parseDesignProposalResponse,readDesignSurface,sameDesignPin} from '../src/owner-design-client.ts';
const document={schema:'merlin.structured-design/v1',heading:'Owner catalogue',buttonText:'Explore collection',width:148,height:44};
const limits={minDimension:16,maxDimension:1024,maxProposals:64,maxCommits:32,maxText:80,maxInstruction:400};
const sha256='a'.repeat(64);
const artifact={id:OWNER_DESIGN_SURFACE,kind:'browser-bundle',revision:0,uri:'merlin://bundle/'+sha256,sha256};
const project={id:'project-a',title:'Owner document',revision:1};
const surface={id:OWNER_DESIGN_SURFACE,projectId:project.id,kind:'preview',title:'Structured design',revision:0,artifact,actions:[],state:{structuredDesign:document,objects:{cta:{width:148,height:44,text:document.buttonText},heading:{text:document.heading}},renderedMeasurements:false}};
const pin={projectRevision:1,surfaceId:OWNER_DESIGN_SURFACE,surfaceRevision:0,objectId:'cta',artifact};
const state={document,project,surface,pin};
const cap={enabled:true,mode:'workos-staging-structured',limits,design:state};
const scope={projectId:project.id,tenantId:'tenant-a',actorId:'owner-a'};
test('exact capability distinguishes disabled, empty, and typed current structured design',()=>{
 assert.deepEqual(parseDesignCapability({enabled:false,mode:'disabled'},project.id),{enabled:false,mode:'disabled'});
 assert.deepEqual(parseDesignCapability({...cap,design:null},project.id).enabled,true);
 const parsed=parseDesignCapability(cap,project.id);
 assert(parsed.enabled&&parsed.design);
 assert.deepEqual(parsed.design.document,document);
 assert.equal(parsed.design.surface.state.renderedMeasurements,false);
 assert(sameDesignPin(parsed.design.pin,parseDesignState(state,project.id).pin));
 for(const bad of [{...cap,mode:'fixture'},{...cap,mode:'live'},{...cap,provider:'model'},{...cap,limits:{...limits,maxDimension:2000}},{...cap,design:{...state,project:{...project,id:'project-b'}}}]) assert.throws(()=>parseDesignCapability(bad,project.id));
});
test('typed document rejects markup, URI commands, nonfinite/fractional/out-of-range dimensions and extra instructions',()=>{
 for(const bad of [{...document,buttonText:'<script>'},{...document,heading:'javascript:alert(1)'},{...document,width:15},{...document,width:1025},{...document,width:44.5},{...document,height:Infinity},{...document,width:'148'},{...document,url:'data:text/html,x'}])assert.throws(()=>parseDesignDocument(bad));
});
test('canonical surface rejects mismatched bytes, claimed measurement, arbitrary action or foreign project',()=>{
 for(const bad of [{...surface,artifact:{...artifact,uri:'https://example.com/'}},{...surface,artifact:{...artifact,revision:1}},{...surface,actions:[{id:'arbitrary',label:'Arbitrary'}]},{...surface,state:{...surface.state,renderedMeasurements:true}},{...surface,state:{...surface.state,objects:{...surface.state.objects,cta:{...surface.state.objects.cta,width:180}}}},{...surface,projectId:'project-b'}])assert.throws(()=>readDesignSurface(bad,project.id));
 for(const bad of [{...state,pin:{...pin,projectRevision:2}},{...state,pin:{...pin,surfaceRevision:1}},{...state,document:{...document,width:180}}])assert.throws(()=>parseDesignState(bad,project.id));
 const a=parseDesignState(state,project.id).pin,b={...a,projectRevision:2};
 assert(!sameDesignPin(a,b));
});
test('inert rejected plan still requires exact measured source, request and object',async()=>{
 const a={requestId:'request-a',state:parseDesignState(state,project.id),instruction:'Make red'};
 const selection={projectId:project.id,surfaceId:OWNER_DESIGN_SURFACE,objectId:'cta',surfaceRevision:0,properties:{width:148,height:44}};
 const result={requestId:a.requestId,replayed:false,selection,plan:{status:'rejected',code:'unsupported'}};
 assert.equal((await parseDesignProposalResponse(result,scope,a)).plan.status,'rejected');
 for(const bad of [{...result,requestId:'other'},{...result,selection:{...selection,objectId:'heading'}},{...result,selection:{...selection,surfaceRevision:1}},{...result,selection:{...selection,properties:{...selection.properties,width:149}}},{...result,plan:{...result.plan,execute:true}}])await assert.rejects(()=>parseDesignProposalResponse(bad,scope,a));
});
test('owner capability uses only fixed same-origin cookie read, no body or mutation on failure',async()=>{
 let calls=0;const c=new OwnerDesignClient(scope,async(input,init)=>{calls++;assert.equal(input,'/api/projects/project-a/design');assert.equal(init?.credentials,'same-origin');assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'error');assert.equal(init?.method,undefined);assert.equal(init?.body,undefined);return Response.json({error:{code:'design_owner_required'}},{status:403});});
 await assert.rejects(()=>c.capability(),{status:403,code:'design_owner_required'});assert.equal(calls,1);
});
