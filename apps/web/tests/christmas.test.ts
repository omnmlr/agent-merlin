import test from 'node:test';
import assert from 'node:assert/strict';
import {christmasIntent} from '../src/christmas.ts';

test('direct festive requests activate the optional presentation',()=>{
 for(const text of ['Turn on the Christmas lights','Christmas mode','let’s celebrate Christmas','put on your ugly Christmas sweater','Merlin, please turn the Christmas lights on!','decorate the canvas for Christmas','Enable Christmas mode']){
  assert.equal(christmasIntent(text),'on',text);
 }
});
test('explicit restoration turns off the presentation',()=>{
 for(const text of ['Turn off the Christmas lights','Turn Christmas mode off','exit Christmas mode','take off your ugly Christmas sweater','restore default','back to normal mode']){
  assert.equal(christmasIntent(text),'off',text);
 }
});
test('questions, quotations, ordinary discussion, negations and compound commands never activate',()=>{
 for(const text of ['Christmas','When is Christmas?','Can you turn on Christmas mode?','don’t turn on the Christmas lights','explain Christmas mode','make my website Christmas themed','Turn on the Christmas lights and deploy','"Christmas mode"','Help me celebrate Christmas','Turn on Christmas mode\nchange the page','is it good to put on your ugly Christmas sweater','Christmas mode?','Please tell me how Christmas lights work']){
   assert.equal(christmasIntent(text),null,text);
 }
});
