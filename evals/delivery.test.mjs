import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

function cli(script, verb, options, code = 0) {
  const path = fileURLToPath(new URL("../scripts/" + script + ".mjs", import.meta.url));
  const args = Object.entries(options).flatMap(([k,v]) => ["--" + k, v]);
  const result = spawnSync(process.execPath, [path, verb, ...args], {encoding:"utf8",timeout:20000});
  assert.ifError(result.error);
  assert.equal(result.status, code, verb + "\n" + result.stderr + result.stdout);
  return code === 1 ? result.stderr : JSON.parse(result.stdout);
}
const sha = (b) => createHash("sha256").update(b).digest("hex");
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "cold-delivery-"));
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
  const run = (name, verb, opts = {}) => cli("case", verb, {case:join(cases,name),...opts});
  function seal(name, content, decision = "release") {
    run(name,"init", {rubric:put("rubric", {tier:"LITE", lenses:["all"],criteria:[
      {id:"intake", rule:"PRIVATE_RUBRIC Inspect the text."}, {id:"scope",rule:"Check the scope."}, {id:"date",rule:"Check the date."}
    ]})});
    run(name,"version",{artifact:put("artifact", content)});
    if (decision !== "open") {
      run(name,"handoff",{lens:"all"});
      const receipt = run(name,"template",{lens:"all"});
      receipt.reader = "PrivateReader";
      receipt.findings = receipt.findings.map(({criterion}) => ({criterion,status:"PASS",note:"PRIVATE_FINDING_NOTE"}));
      run(name,"receipt",{file:put("reader",receipt)});
      const {reportId} = run(name,"assess");
      run(name,"close",{file:put("closure",{operator:"PrivateOperator",reason:"PRIVATE_CLOSE_REASON",reportId,decision,acknowledgeNotes:false})});
    }
    return {name:name + ".md",case:name,tip:run(name,"audit").tip};
  }
  return {root,cases,files,put,delivery,check,pack,verify,descriptor,run,seal};
}

test("pack the complete approved folder, recover the case and independently read the same portable bytes", (t) => {
  const f = fixture(t);
  const first = Buffer.from("\uFEFFApproved memo \u2603\r\n");
  const second = Buffer.from("Second approved text\n" + "a".repeat(512));
  const a = f.seal("zeta", first);
  const b = f.seal("alpha", second);
  f.descriptor([a,b]);
  const outA = join(f.files,a.name);
  const outB = join(f.files,b.name);
  writeFileSync(outA, first); writeFileSync(outB, second);
  const ready = f.check();
  assert.equal(ready.status,"ready");
  const archive = join(f.root,"approved.tar");
  const packed = f.pack(ready.planId, archive);
  assert.equal(packed.archiveId, sha(readFileSync(archive)));
  assert.equal(f.verify(ready.planId, packed.archiveId, archive).status,"verified");
  const python = spawnSync("python3",["-c",`import sys,tarfile,pathlib
with tarfile.open(sys.argv[1], 'r:') as t:
    members=t.getmembers()
    assert [m.name for m in members] == ['alpha.md','zeta.md']
    for m in members:
        assert m.isfile() and (m.mode,m.uid,m.gid,m.mtime)==(0o644,0,0,0)
        assert t.extractfile(m).read() == (pathlib.Path(sys.argv[2])/m.name).read_bytes()`,archive,f.files],{encoding:"utf8"});
  assert.ifError(python.error); assert.equal(python.status,0,python.stderr);
  assert.doesNotMatch(readFileSync(archive).toString(), /PRIVATE_|PrivateOperator|PrivateReader/);
  assert.doesNotMatch(JSON.stringify([ready,packed]), /alpha|zeta|PRIVATE_|PrivateReader/);
  assert.match(f.pack(ready.planId, archive,1),/exists/);
  assert.match(f.pack(ready.planId, join(f.files,"wrong.tar"),1),/outside/);
  assert.match(f.pack(ready.planId, join(f.cases,"alpha","wrong.tar"),1),/outside/);
  const backup = join(f.root,"backup.json");
  f.run("alpha","backup",{file:backup});
  f.run("recovered","restore",{file:backup,"expect-tip":b.tip});
  f.descriptor([{...b,case:"recovered"},a]);
  chmodSync(outA,0o600);
  assert.equal(f.check().planId,ready.planId);
  const copy = join(f.root,"copy.tar");
  assert.deepEqual(f.pack(ready.planId,copy),packed);
  assert.deepEqual(readFileSync(copy),readFileSync(archive));
  rmSync(outA);
  assert.equal(f.verify(ready.planId,packed.archiveId,copy).status,"verified");
  assert.equal(f.run("zeta","audit").tip,a.tip);
  assert.equal(f.run("recovered","audit").tip,b.tip);
  f.descriptor([b,{...b,case:"recovered",name:"other.md"}]);
  assert.match(f.check(1),/duplicate source lineage/);
});

test("reject changed candidates, extra files, traversal, links and forged pins or archives without a partial output", (t) => {
  const f = fixture(t);
  const body = "Approved body.\n";
  const source = f.seal("memo",body);
  f.descriptor([source]);
  const out = join(f.files,source.name);
  writeFileSync(out,body);
  const {planId} = f.check();
  const clean = join(f.root,"clean.tar");
  const {archiveId} = f.pack(planId,clean);
  const blockedOut = join(f.root,"blocked.tar");
  const verifyAltered = (bytes) => {
    const bad = f.put("changed.tar",bytes);
    assert.match(f.verify(planId,archiveId,bad,1),/archive/);
    assert.match(f.verify(planId,sha(bytes),bad,1),/archive/);
  };
  const altered = Buffer.from(readFileSync(clean));
  altered[512] ^= 1;
  verifyAltered(altered);
  verifyAltered(Buffer.concat([readFileSync(clean),Buffer.alloc(512)]));
  verifyAltered(readFileSync(clean).subarray(0,1000));
  assert.match(f.verify("1".repeat(64),archiveId,clean,1),/plan/);
  const linkToArchive = join(f.root,"archive-link");
  symlinkSync(clean,linkToArchive);
  assert.match(f.verify(planId,archiveId,linkToArchive,1),/symlink/);
  writeFileSync(out,body.replace("Approved","Rejected"));
  writeFileSync(join(f.files,".PRIVATE_CASE"),"PRIVATE_DRAFT");
  mkdirSync(join(f.files,"unexpected"));
  const issues = f.pack(planId,blockedOut,2);
  assert.deepEqual(issues,{status:"blocked",slots:[{slot:1,status:"different"}],extra:2,planId:null});
  assert.equal(existsSync(blockedOut),false);
  rmSync(join(f.files,".PRIVATE_CASE")); rmSync(join(f.files,"unexpected"),{recursive:true}); rmSync(out);
  assert.equal(f.check(2).slots[0].status,"missing");
  const bytes = f.put("other",body);
  symlinkSync(bytes,out);
  assert.equal(f.check(2).slots[0].status,"unreadable");
  rmSync(out); copyFileSync(bytes,out);
  const renamed = {...source,name:"renamed.md"};
  f.descriptor([renamed]); renameSync(out,join(f.files,renamed.name));
  assert.match(f.pack(planId,blockedOut,1),/plan/);
  assert.equal(existsSync(blockedOut),false);
  for (const name of ["../memo",".memo","CON.md","folder/memo","memo."]) {
    f.descriptor([{...source,name}]);
    assert.match(f.check(1),/invalid manifest/);
  }
  f.descriptor([source,{...source,name:"MEMO.md"}]);
  assert.match(f.check(1),/duplicate output name/);
  f.descriptor([{...source,tip:"0".repeat(64)}]);
  assert.equal(f.check(2).slots[0].status,"source-tip-mismatch");
  for (const state of ["hold","open"]) {
    const entry = f.seal(state,body,state);
    f.descriptor([entry]);
    assert.equal(f.check(2).slots[0].status,"source-unreleased");
  }
  f.descriptor([source]);
  writeFileSync(join(f.cases,source.case,"00001.json"),"corrupt\n");
  assert.equal(f.check(2).slots[0].status,"source-invalid");
});
