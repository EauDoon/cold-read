import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function cli(script, verb, options, code = 0) {
  const path = fileURLToPath(new URL("../../scripts/" + script + ".mjs", import.meta.url));
  const args = Object.entries(options).flatMap(([k,v]) => (Array.isArray(v) ? v : [v]).flatMap((item) => ["--" + k, item]));
  const result = spawnSync(process.execPath, [path, verb, ...args], {encoding:"utf8",timeout:20000});
  assert.ifError(result.error);
  assert.equal(result.status, code, verb + "\n" + result.stderr + result.stdout);
  return code === 1 ? result.stderr : JSON.parse(result.stdout);
}
export function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "cold-delivery-"));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const cases = join(root, "cases");
  const files = join(root, "outbox");
  mkdirSync(cases); mkdirSync(files);
  const manifest = join(root, "manifest.json");
  const put = (name, data) => {
    const path = join(root, name);
    writeFileSync(path, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
    return path;
  };
  const options = {manifest,cases};
  const delivery = (verb, opts = {}, code = 0) => cli("delivery", verb, {...options,...opts}, code);
  const check = (code = 0) => delivery("check", {files}, code);
  const pack = (plan, out, code = 0) => delivery("pack", {files,"expect-plan":plan,out}, code);
  const verify = (plan, archiveId, archive, code = 0) => delivery("verify", {"expect-plan":plan,"expect-archive":archiveId,archive}, code);
  const descriptor = (entries) => put("manifest.json", {format:"cold-read.delivery/1",entries});
  const run = (name, verb, opts = {}, code = 0) => cli("case", verb, {case:join(cases,name),...opts},code);
  function seal(name, content, decision = "release", reader = "PrivateReader") {
    run(name,"init", {rubric:put("rubric", {tier:"LITE", lenses:["all"],criteria:[
      {id:"intake", rule:"PRIVATE_RUBRIC Inspect the text."}, {id:"scope",rule:"Check the scope."}, {id:"date",rule:"Check the date."}
    ]})});
    run(name,"version",{artifact:put("artifact", content)});
    if (decision !== "open") {
      run(name,"handoff",{lens:"all"});
      const receipt = run(name,"template",{lens:"all"});
      receipt.reader = reader;
      receipt.findings = receipt.findings.map(({criterion}) => ({criterion,status:"PASS",note:"PRIVATE_FINDING_NOTE"}));
      run(name,"receipt",{file:put("reader",receipt)});
      const {reportId} = run(name,"assess");
      run(name,"close",{file:put("closure",{operator:"PrivateOperator",reason:"PRIVATE_CLOSE_REASON",reportId,decision,acknowledgeNotes:false})});
    }
    return {name:name + ".md",case:name,tip:run(name,"audit").tip};
  }
  return {root,cases,files,put,delivery,check,pack,verify,descriptor,run,seal};
}
