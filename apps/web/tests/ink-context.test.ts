import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptsFixtureChoiceReceipt, validFixtureChoiceIds, acceptsInkReceipt, isFixtureInkObject, pinInk, sameInkScope } from '../src/inkContext.ts';
const a={projectId:'p1',surfaceId:'s1',revision:4};
test('exact logical object reference is tied to a single gesture in the current workspace revision',()=>{
  const first=pinInk(a,'first'), second=pinInk(a,'second');
  const receipt={revision:4,inkToken:'first'};
  assert(acceptsInkReceipt(first,a,receipt));
  assert(!acceptsInkReceipt(second,a,receipt));
  assert(!acceptsInkReceipt(null,a,receipt));
  for(const wrong of [{...a,projectId:'p2'},{...a,surfaceId:'s2'},{...a,revision:5}]){
    assert(!sameInkScope(first,wrong));
    assert(!acceptsInkReceipt(first,wrong,receipt));
  }
  assert(!acceptsInkReceipt(first,a,{revision:3,inkToken:'first'}));
  assert(!acceptsInkReceipt(first,a,{revision:4}));
});
test('only registered logical object IDs, not ambiguous coordinate payloads, can identify a fixture selection',()=>{
  for(const id of ['hero.cta','hero.heading','hero.card'])assert(isFixtureInkObject(id));
  for(const unknown of [null,{},['hero.cta','hero.heading'], 'hero.cta,hero.heading', {x:22,y:15},'arbitrary-object'])assert(!isFixtureInkObject(unknown));
  assert.throws(()=>pinInk({...a,revision:-1},'invalid'));
});

test('an explicit named choice receipt is unique, revision-scoped and distinct from stroke data',()=>{
  const first=pinInk(a,'first'),next=pinInk(a,'next'),receipt={revision:4,token:'first'};
  assert(acceptsFixtureChoiceReceipt(first,a,receipt));
  assert(!acceptsFixtureChoiceReceipt(next,a,receipt));
  assert(!acceptsFixtureChoiceReceipt(null,a,receipt));
  assert(!acceptsFixtureChoiceReceipt(first,{...a,revision:5},receipt));
  assert(!acceptsFixtureChoiceReceipt(first,{...a,projectId:'p2'},receipt));
  assert(!acceptsFixtureChoiceReceipt(first,a,{revision:4,inkToken:'first'}));
  assert(validFixtureChoiceIds(['hero.cta','hero.heading']));
  assert(validFixtureChoiceIds([]));
  for(const invalid of [['hero.cta','hero.cta'],['unknown'],[{x:1,y:2}], 'hero.cta',null])assert(!validFixtureChoiceIds(invalid));
});
