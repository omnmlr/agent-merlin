// Deterministic synthetic app-server used ONLY by tests. No model or provider requests.
import { createInterface } from "node:readline";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const statePath = process.env.FIXTURE_STATE_PATH;
const tracePath = process.env.FIXTURE_TRACE_PATH;
const flags = process.env.FIXTURE_FLAGS ?? "";
let state = {threadId: "fixture-thread-1", turnSeq: 0, turns: []};
try { state = JSON.parse(readFileSync(statePath, "utf8")); } catch {}
let initialized = false;
const save = () => writeFileSync(statePath, JSON.stringify(state));
const trace = value => appendFileSync(tracePath, JSON.stringify(value) + "\n");
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
const result = (id, value = {}) => send({id, result: value});
const error = (id, code, message = "synthetic rejection") => send({id, error: {code, message}});
const notify = (method, params) => send({method, params});
const active = () => state.turns.findLast(t => t.status === "inProgress");
const thread = () => ({id: state.threadId, cwd: process.cwd(), status: {type: active() ? "active" : "idle"}, turns: state.turns});
const threadResponse = () => ({
  thread: thread(), cwd: process.cwd(), approvalPolicy: flags.includes("badpolicy") ? "never" : "on-request",
  approvalsReviewer: "user", sandbox: {
    type: "workspaceWrite", networkAccess: false, writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true
  }
});
function finish(turn, status = "completed") {
  if (turn.status !== "inProgress") return;
  turn.status = status;
  save();
  notify("turn/completed", {threadId: state.threadId, turn});
}
// The controlled-site exercise loads a real disposable source or applies a
// reviewed numeric constraint to the previous output. No turn-number script.
function materializeSite(prompt) {
  const output=join(process.cwd(),"preview.html");
  const first=prompt.split("\n")[0];
  let html;
  if (first.startsWith("Check the website ") || first.startsWith("Rebuild the current local static page ")) {
    html=readFileSync(join(process.cwd(),"site.html"),"utf8");
  } else {
    const values=/^Apply only this approved layout change to preview\.html\. (\[.*\]) Stay /.exec(first);
    if (!values) throw Error("missing bounded plan");
    const checks=JSON.parse(values[1]);
    const changes=checks.filter(c=>c.role==="change");
    const change=changes[0];
    if (changes.length!==1 || change.objectId!=="cta" || change.property!=="width" ||
      !Number.isInteger(change.px) || change.px<=0 || change.px>800 ||
      !prompt.includes('"objectId":"cta"') ||
      !checks.some(c=>c.objectId==="cta"&&c.property==="height"&&c.role==="preserve"))
      throw Error("unsupported plan");
    html=readFileSync(output,"utf8");
    const original=/button\{width:\d+px;/g;
    if (html.match(original)?.length!==1) throw Error("ambiguous control");
    html=html.replace(original,"button{width:"+change.px+"px;");
  }
  if(!html.includes('data-merlin-id="continue"'))throw Error("missing local control");
  writeFileSync(output,html);
}
function items(turn,prompt) {
  const base = {threadId: state.threadId, turnId: turn.id};
  if (flags.includes("duplicate-activity")) {
    notify("turn/started", {threadId: state.threadId, turn});
    const item = {type:"plan",id:"done-first"};
    notify("item/completed", {...base,item});
    notify("item/started", {...base,item});
    notify("item/completed", {...base,item});
    for (const [turnId,totalTokens] of [[turn.id,21],[turn.id,21],[turn.id,15],[turn.id,-1],
        ["unrelated",1234],[turn.id,58]]) {
      notify("thread/tokenUsage/updated",{...base,turnId,tokenUsage:{total:{totalTokens,private:"PRIVATE_USAGE"}}});
    }
  }
  // Deliberately include private/unowned and raw tool content to test allowlisting.
  notify("item/reasoning/textDelta", {...base, delta: "PRIVATE_REASONING_SENTINEL"});
  notify("item/started", {...base, item: {id:"reason-1", type:"reasoning", content:["PRIVATE_REASONING_SENTINEL"]}});
  notify("rawResponseItem/completed", {...base, content: "PRIVATE_RAW_SENTINEL"});
  notify("item/completed", {...base, threadId:"foreign-thread", item:{id:"foreign",type:"agentMessage",text:"FOREIGN_SENTINEL"}});
  notify("item/started", {...base, item:{id:"cmd-"+turn.id,type:"commandExecution",status:"inProgress",command:"PRIVATE_COMMAND_SENTINEL",aggregatedOutput:"PRIVATE_OUTPUT_SENTINEL"}});
  notify("item/commandExecution/outputDelta", {...base, itemId:"cmd-"+turn.id, delta:"PRIVATE_OUTPUT_SENTINEL"});
  notify("item/completed", {...base, item:{id:"cmd-"+turn.id,type:"commandExecution",status:"completed",exitCode:0,durationMs:5,command:"PRIVATE_COMMAND_SENTINEL"}});
  if(flags.includes("controlled-site") && prompt!=="hold") materializeSite(prompt);
  else {
    writeFileSync(join(process.cwd(),"preview.html"), "<!doctype html><title>Synthetic preview</title><button>Fixture only</button>");
  }
  const item = {id:"file-"+turn.id,type:"fileChange",status:"completed",changes:[
    {path:join(process.cwd(),"preview.html"),kind:{type:"add"},diff:"PRIVATE_DIFF_SENTINEL"},
    {path:"/private/outside-project",kind:{type:"add"},diff:"ignore"},
    {path:"../escape.txt",kind:{type:"add"},diff:"ignore"}
  ]};
  notify("item/completed", {...base,item});
  notify("item/started", {...base, item:{id:"msg-"+turn.id,type:"agentMessage",text:"",phase:"commentary"}});
  notify("item/agentMessage/delta", {...base,itemId:"msg-"+turn.id,delta:"Synthetic public response"});
  notify("item/completed", {...base, item:{id:"msg-"+turn.id,type:"agentMessage",text:"Synthetic public response",phase:"final_answer"}});
}
let pendingApproval = null;
createInterface({input:process.stdin}).on("line",line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  trace(msg);
  if (!msg.method && pendingApproval && msg.id === pendingApproval.requestId) {
    const turn = pendingApproval.turn; pendingApproval = null;
    finish(turn,msg.result?.decision === "accept" ? "completed" : "interrupted");
    return;
  }
  const {id,method,params={}} = msg;
  if (method === "initialize") {
    if (flags.includes("malformed")) { process.stdout.write("not json\n"); return; }
    result(id,{userAgent:"fixture-app-server/1",codexHome:"fixture",platformFamily:"unix",platformOs:"linux"});
  } else if (method === "initialized") {
    initialized = true;
  } else if (method === "account/read") {
    if (!initialized) {error(id,-32600);return;}
    result(id,{account:flags.includes("signedout") ? null:{type:flags.includes("quota-chatgpt")?"chatgpt":"apiKey"},requiresOpenaiAuth:true});
  } else if (method === "account/rateLimits/read") {
    if (flags.includes("quota-unsupported")) {error(id,-32601);return;}
    if (flags.includes("quota-error")) {error(id,-32000);return;}
    if (flags.includes("quota-invalid-data")) {result(id,{rateLimits:{limitId:"codex",primary:{usedPercent:-7}}});return;}
    const now = Math.floor(Date.now()/1000);
    const rate = percent => ({limitId:"codex",primary:{usedPercent:percent,windowDurationMins:300,resetsAt:now+600},
      secondary:{usedPercent:10,windowDurationMins:10080,resetsAt:now+10000},private:"PRIVATE_QUOTA_SENTINEL"});
    if (flags.includes("quota-account-change")) notify("account/updated",{authMode:null});
    result(id,{rateLimits:rate(100),rateLimitsByLimitId:{codex:rate(100)},rateLimitResetCredits:{credits:[{id:"PRIVATE_RESET_ID"}]}});
    if (flags.includes("quota-reset")) setTimeout(()=>notify("account/rateLimits/updated",{rateLimits:rate(2)}),30);
  } else if (method === "thread/start") {
    if (params.sandbox !== "workspace-write" || params.approvalPolicy !== "on-request" || params.approvalsReviewer !== "user" || params.ephemeral !== false) {
      error(id,-32602);return;
    }
    save();
    if (flags.includes("lost-thread")) {process.exit(0); return;}
    result(id,threadResponse());
  } else if (method === "thread/resume") {
    if (params.threadId !== state.threadId) error(id,-32602);
    else {result(id,threadResponse());const running=active(); if(running) notify("item/started",{threadId:state.threadId,turnId:running.id,item:{id:"replayed-"+running.id,type:"commandExecution",status:"inProgress"}});}
  } else if (method === "turn/start") {
    if (params.threadId !== state.threadId || active()) {error(id,-32602);return;}
    const prompt = params.input?.[0]?.text;
    if (typeof prompt !== "string" || params.input[0].type !== "text") {error(id,-32602);return;}
    const turn = {id:"turn-"+(++state.turnSeq),status:"inProgress",items:[]};
    state.turns.push(turn); save();
    if (prompt === "timeout") return; // persisted admission, intentionally lost response.
    result(id,{turn});
    notify("turn/started",{threadId:state.threadId,turn});
    try { items(turn,prompt); } catch { finish(turn,"failed"); return; }
    if (prompt === "disconnect") {setTimeout(()=>process.exit(0),30); return;}
    if (prompt === "approve" || prompt === "approve-file" || prompt === "expire" ||
        (prompt === "hold" && flags.includes("review-hold"))) {
      const requestId="approval-wire-"+turn.id;
      pendingApproval={requestId,turn};
      notify("item/reasoning/summaryTextDelta",{threadId:state.threadId,turnId:turn.id,delta:"PRIVATE_REASONING_SENTINEL"});
      send({id:requestId,method:prompt==="approve-file"?"item/fileChange/requestApproval":"item/commandExecution/requestApproval",
        params:{threadId:state.threadId,turnId:turn.id,itemId:"approval-item",kind:"command",
          command:"echo synthetic-approval",cwd:process.cwd(),reason:"fixture approval request",
          ...(flags.includes("amendment") ? {proposedExecpolicyAmendment:["echo"]} : {}),
          grantRoot:prompt==="approve-file"?process.cwd():null}});
      return;
    }
    if (prompt === "hold") return;
    setTimeout(()=>finish(turn),30);
  } else if (method === "turn/steer") {
    const turn=active();
    if (flags.includes("no-steer")) {error(id,-32601);return;}
    if (flags.includes("lost-steer")) return;
    if (!turn || params.threadId !== state.threadId || params.expectedTurnId !== turn.id) {error(id,-32602);return;}
    result(id,{turnId:turn.id});
    if(params.input?.[0]?.text==="finish") setTimeout(()=>finish(turn),10);
  } else if (method === "turn/interrupt") {
    const turn=active();
    if (!turn || params.threadId!==state.threadId || params.turnId!==turn.id) {error(id,-32602);return;}
    if (flags.includes("lost-interrupt")) return; // deliberately no response or terminal event
    if (flags.includes("ack-only-interrupt")) {setTimeout(()=>result(id),10); return;}
    finish(turn,"interrupted");
    setTimeout(()=>result(id),10);
  } else if (id !== undefined) {
    error(id,-32601);
  }
});
