import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOT_BASE_ALPHA,backgroundVariant,dotOpacity,gridSpacing,pixelRatio,brushMotion,brushOpacity,BRUSH_LIFE_MS } from '../src/background.ts';

test('background variants are deliberately allowlisted and responsive',()=>{
  assert.equal(backgroundVariant('?fixture=1'),'field');
  assert.equal(backgroundVariant('?background=drift'),'drift');
  assert.equal(backgroundVariant('?background=unknown'),'field');
  assert.equal(gridSpacing(390),24);
  assert.equal(gridSpacing(1440),27);
  assert.equal(pixelRatio(3),2);
});
test('reduced motion yields the identical static dot alpha for both variants',()=>{
  for(const variant of ['field','drift'] as const){
    assert.equal(dotOpacity(60,60,{variant,width:1200,height:780,t:20,pointer:{x:60,y:60,strength:1},pulse:{x:60,y:60,age:0},reducedMotion:true}),DOT_BASE_ALPHA);
  }
});
test('field brightens locally around pointer; drift has a different bounded current',()=>{
  const state={variant:'field' as const,width:1200,height:780,t:1,pointer:{x:200,y:200,strength:1}};
  assert.ok(dotOpacity(200,200,state)>dotOpacity(1100,700,state)+0.15);
  for(let t=0;t<20;t+=0.25)for(let x=0;x<1200;x+=50)for(let y=0;y<780;y+=50){
    const alpha=dotOpacity(x,y,{...state,variant:'drift',t,pulse:{x:200,y:200,age:t*100}});
    assert.ok(alpha>=DOT_BASE_ALPHA&&alpha<=0.49);
  }
});

test('actual brush samples decay smoothly, resample a swipe and never bridge disconnected or invalid motion',()=>{
  const first=brushMotion(undefined,10,20,100)[0];assert.equal(first.linked,false);
  const sweep=brushMotion(first,106,20,166);assert.equal(sweep.length,12);assert.equal(sweep.at(-1)?.x,106);assert(sweep.every(p=>p.linked&&p.speed>0));
  assert(sweep[1].hue>sweep[0].hue);assert.equal(brushMotion(first,12,21,101).length,0);
  assert.equal(brushMotion(first,400,20,110)[0].linked,false);assert.equal(brushMotion(first,20,20,500)[0].linked,false);
  assert.deepEqual(brushMotion(first,NaN,2,100),[]);assert(brushOpacity(100)>brushOpacity(500));assert(brushOpacity(500)>brushOpacity(1100));
  assert.equal(brushOpacity(BRUSH_LIFE_MS),0);assert.equal(brushOpacity(-1),0);
});
