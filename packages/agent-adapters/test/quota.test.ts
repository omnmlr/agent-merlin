import test from "node:test";
import assert from "node:assert/strict";
import { parseQuota, quotaAt } from "../src/quota.ts";
test("quota parser projects only bounded Codex windows; elapsed reset is stale, not imagined availability",()=>{
  const now=1700000000000, rate={limitId:"codex",primary:{usedPercent:100,windowDurationMins:300,resetsAt:1700000010},
    secondary:null,private:"ignored"};
  const q=parseQuota({rateLimits:rate,rateLimitResetCredits:{credits:[{id:"ignore"}]}},now);
  assert.deepEqual(q,{status:"exhausted",observedAt:now,primary:{usedPercent:100,windowDurationMins:300,resetsAt:1700000010}});
  assert.equal(quotaAt(q,now+10000).status,"stale");
  assert.equal(quotaAt(q,now-1).status,"stale");
  assert.equal(quotaAt({...q,primary:{...q.primary!,resetsAt:1700010000}},now+60001).status,"stale");
  assert.equal(parseQuota({rateLimits:{...rate,limitId:"other"}},now).status,"unknown");
  assert.equal(parseQuota({rateLimits:{...rate,primary:{...rate.primary,usedPercent:101}}},now).status,"unknown");
  assert.equal(parseQuota({rateLimitsByLimitId:{codex:rate},rateLimits:{...rate,limitId:"other"}},now).status,"exhausted");
});
