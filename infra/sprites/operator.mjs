#!/usr/bin/env node
import { readFileSync,statSync } from "node:fs";
import { createPlan,evaluateGate,pinDigest } from "./plan.mjs";
import { offlineDemo } from "./fixture.mjs";
function readJson(path){
  if(typeof path!=="string"||!path||path.startsWith("-"))throw Error("A local JSON file is required.");
  const stat=statSync(path);
  if(!stat.isFile()||stat.size>1_000_000)throw Error("Invalid evidence/spec file.");
  return JSON.parse(readFileSync(path,"utf8"));
}
function main(args){
  // Deliberately no execute/apply/run, arbitrary operation, command, URL or auth input.
  if(args.length===1&&args[0]==="--offline-demo")return offlineDemo();
  if(args.length===3&&args[0]==="--dry-run"&&args[1]==="--spec"){
    const plan=createPlan(readJson(args[2]));
    return {...plan,planSha256:pinDigest(plan)};
  }
  if(args.length===7&&args[0]==="--verify"&&args[1]==="--spec"&&args[3]==="--evidence"&&args[5]==="--stage"){
    return evaluateGate(readJson(args[2]),readJson(args[4]),{stage:args[6]});
  }
  throw Error("Only --dry-run --spec FILE, --offline-demo, or --verify --spec FILE --evidence FILE --stage configure|bootstrap|extract|sealed are supported. No live execution or mutations.");
}
try{
  const result=main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
  if(result.decision&&result.decision!=="allow")process.exitCode=2;
}catch{
  // Do not echo user input, file contents, raw upstream errors or paths.
  process.stderr.write("Deployment kit rejected invalid input or an unsupported action. No live operation was attempted. See infra/sprites/README.md.\n");
  process.exitCode=1;
}
