import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync,
  rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assemble, scan } from "../scripts/recovery-model.mjs";
import { cli, fixture } from "./support/delivery-case.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const sourceBackup = fileURLToPath(new URL("./support/withdrawn-2.7.json",import.meta.url));
const retained = JSON.parse(readFileSync(sourceBackup));
const index = (seq) => String(seq).padStart(5,"0") + ".json";
const raw = (event) => JSON.stringify(event) + "\n";
const pins = (checkpoint) => ({genesis:checkpoint.genesis,tip:checkpoint.tip,events:String(checkpoint.events)});
function copies(f,source) {
  const result = [join(f.root,"copyA"),join(f.root,"copyB")];
  for (const dir of result) {
    mkdirSync(dir,{mode:0o700});
    for (const file of readdirSync(source)) copyFileSync(join(source,file),join(dir,file));
  }
  return result;
}

test("recover an exact legacy withdrawal from complementary damaged copies and keep the release blocked", (t) => {
  const f = fixture(t);
  f.run("original","restore",{file:sourceBackup,"expect-tip":retained.tip});
  const original = join(f.cases,"original");
  const checkpoint = cli("recovery","checkpoint",{case:original});
  const [a,b] = copies(f,original);
  rmSync(join(a,index(2)));
  writeFileSync(join(b,index(4)),Buffer.from([255,254,0,10]));
  const changed = {...retained.events[4],time:"2020-01-01T00:00:00.000Z"};
  writeFileSync(join(a,index(5)),raw(changed));
  for (const dir of [a,b]) cli("case","audit",{case:dir},1);
  const opts = {replica:[a,b],...pins(checkpoint)};
  const plan = cli("recovery","scan",opts);
  assert.equal(plan.status,"recoverable");
  assert.deepEqual(plan.repairs,[
    {sequence:2,available:[2],damaged:[],missing:[1]},
    {sequence:4,available:[1],damaged:[2],missing:[]},
    {sequence:5,available:[2],damaged:[1],missing:[]}
  ]);
  assert.doesNotMatch(JSON.stringify(plan),/PRIVATE|copyA|copyB|Reader|\.json/);
  assert.equal(cli("recovery","scan",{...opts,replica:[b,a]}).planId,plan.planId);
  const out = join(f.root,"recovered.backup");
  const build = {...opts,"expect-plan":plan.planId,out};
  cli("recovery","assemble",{...build,"expect-backup":"0".repeat(64)},1);
  cli("recovery","assemble",{...build,"expect-plan":"0".repeat(64)},1);
  assert.equal(existsSync(out),false);
  const installed = cli("recovery","assemble",{...build,"expect-backup":checkpoint.backupId});
  assert.equal(sha(readFileSync(out)),installed.backupId);
  cli("recovery","assemble",build,1);
  const healthy = join(f.root,"original.backup");
  f.run("original","backup",{file:healthy});
  assert.deepEqual(readFileSync(out),readFileSync(healthy));
  const hydrated=f.run("restored","restore",{file:out,"expect-tip":retained.tip});
  assert.equal(hydrated.decision,"withdrawn");
  assert.deepEqual(f.run("restored","ledger"),f.run("original","ledger"));
  const py=spawnSync("python3",["-c",`import hashlib,pathlib,sys
src,dst=map(pathlib.Path,sys.argv[1:])
def events(d): return {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in d.iterdir()}
assert len(events(src))==7 and events(src)==events(dst)`,original,join(f.cases,"restored")],{encoding:"utf8"});
  assert.ifError(py.error); assert.equal(py.status,0,py.stderr);
  assert.equal(existsSync(join(a,index(2))),false);
  assert.deepEqual(readFileSync(join(b,index(4))),Buffer.from([255,254,0,10]));
  f.descriptor([{case:"restored",name:"memo.txt",tip:retained.tip}]);
  assert.equal(f.check(2).slots[0].status,"source-withdrawn");
  const staged = scan([a,b],opts.genesis,opts.tip,7);
  writeFileSync(join(b,index(4)),"different damage");
  const late = join(f.root,"late.backup");
  assert.throws(() => assemble(staged,plan.planId,late),/changed/);
  assert.equal(existsSync(late),false);
  assert.equal(readdirSync(f.root).some((n)=>n.startsWith(".pending-")),false);
  cli("recovery","assemble",{...build,out:late},1);
  assert.equal(existsSync(late),false);
});

test("advance an earlier backup across a terminal withdrawal using only later events", (t) => {
  const f = fixture(t);
  f.run("whole","restore",{file:sourceBackup,"expect-tip":retained.tip});
  const target = join(f.root,"full.backup");
  f.run("whole","backup",{file:target});
  const base = join(f.root,"earlier.backup");
  const events = retained.events.slice(0,-1);
  writeFileSync(base,raw({format:retained.format,tip:events.at(-1).digest,events}),{mode:0o600});
  const baseId = sha(readFileSync(base)), targetId = sha(readFileSync(target));
  const delta = join(f.root,"transfer.json"), out = join(f.root,"advanced.backup");
  const fixed = {base,"expect-base":baseId,"expect-target":targetId};
  const sent = cli("recovery","delta",{...fixed,target,out:delta});
  const transfer = JSON.parse(readFileSync(delta));
  assert.deepEqual(transfer.events,[retained.events.at(-1)]);
  assert.equal(receiptHash(delta),sent.deltaId);
  const receive = {...fixed,delta,"expect-delta":sent.deltaId,out};
  cli("recovery","advance",{...receive,"expect-target":baseId},1);
  cli("recovery","advance",{...receive,base:target,"expect-base":targetId},1);
  cli("recovery","delta",{...fixed,target:base,"expect-target":baseId,out},1);
  const shortened = join(f.root,"incomplete.json");
  writeFileSync(shortened,raw({...transfer,events:[]}));
  cli("recovery","advance",{...receive,delta:shortened,"expect-delta":receiptHash(shortened)},1);
  assert.equal(existsSync(out),false);
  const receipt = cli("recovery","advance",receive);
  assert.equal(receipt.eventsAdded,1);
  assert.equal(receipt.backupId,targetId);
  assert.deepEqual(readFileSync(out),readFileSync(target));
  cli("recovery","advance",receive,1);
  f.run("advanced","restore",{file:out,"expect-tip":retained.tip});
  f.descriptor([{case:"advanced",name:"memo.txt",tip:retained.tip}]);
  assert.equal(f.check(2).slots[0].status,"source-withdrawn");
  assert.equal(receiptHash(base),baseId);
  function receiptHash(file) { return sha(readFileSync(file)); }
});

test("no majority, alternate encoding, missing link, invalid transition, unsafe source or older pin can produce a backup", (t) => {
  const f = fixture(t);
  f.run("legacy","restore",{file:sourceBackup,"expect-tip":retained.tip});
  const original = join(f.cases,"legacy");
  const [a,b] = copies(f,original);
  const opts = {replica:[original,a,b],...pins(cli("recovery","checkpoint",{case:original}))};
  const out = join(f.root,"never.backup");
  function blocked(overrides,code) {
    const data = cli("recovery","assemble",{...opts,...overrides,out,"expect-plan":"0".repeat(64)},2);
    assert.equal(data.planId,null);
    assert.ok(data.issues.some((i) => i.code === code),JSON.stringify(data));
    assert.equal(existsSync(out),false);
  }
  blocked({tip:"0".repeat(64)},"pin-mismatch");
  blocked({genesis:"0".repeat(64)},"pin-mismatch");
  blocked({events:"6",tip:retained.events[5].digest},"later-events");
  const seq=2, event = retained.events[seq-1], path=join(a,index(seq));
  const {digest,...body}=event;
  const fork={...body,data:{artifact:"ANOTHER_VALID_DRAFT"}};
  writeFileSync(path,raw({...fork,digest:sha(JSON.stringify(fork))}));
  blocked({},"conflicting-events");
  writeFileSync(path,raw({digest,...body}));
  blocked({},"ambiguous-encoding");
  writeFileSync(path,JSON.stringify(event,null,2)+"\n");
  blocked({},"ambiguous-encoding");
  const wrongSequence = {...body,seq:3};
  writeFileSync(path,raw({...wrongSequence,digest:sha(JSON.stringify(wrongSequence))}));
  blocked({},"misnumbered");
  rmSync(path); rmSync(join(b,index(seq)));
  blocked({replica:[a,b]},"no-valid-copy");
  const link=join(f.root,"linked");
  symlinkSync(b,link);
  cli("recovery","scan",{...opts,replica:[a,link]},1);
  cli("recovery","scan",{...opts,replica:[a,a]},1);
  symlinkSync(join(original,index(seq)),path);
  cli("recovery","scan",opts,1);
  rmSync(path); writeFileSync(path,"");
  truncateSync(path,41*1024*1024);
  cli("recovery","scan",opts,1);
  rmSync(path); chmodSync(a,0o755);
  cli("recovery","scan",opts,1); chmodSync(a,0o700);
  const safe = cli("recovery","scan",opts);
  for (const forbidden of [join(a,"recovered.backup"),join(original,"out"),join(f.root,"00001.json")]) {
    cli("recovery","assemble",{...opts,"expect-plan":safe.planId,out:forbidden},1);
    assert.equal(existsSync(forbidden),false);
  }
  const alt=join(f.root,"partial");
  mkdirSync(alt,{mode:0o700});
  mkdirSync(join(f.root,"partial2"),{mode:0o700});
  copyFileSync(join(original,index(1)),join(alt,index(1)));
  const illegal={...body,kind:"withdraw",data:{}};
  const impossible=sha(JSON.stringify(illegal));
  writeFileSync(join(alt,index(2)),raw({...illegal,digest:impossible}));
  blocked({replica:[alt,join(f.root,"partial2")],events:"2",tip:impossible},"invalid-journal");
});

test("an open reconstructed case can resume its ordinary lifecycle", (t) => {
  const f=fixture(t);
  const entry=f.seal("inflight","A synthetic draft.","open");
  const dir=join(f.cases,"inflight"), [a,b]=copies(f,dir);
  rmSync(join(a,index(1))); rmSync(join(b,index(2)));
  const checkpoint=cli("recovery","checkpoint",{case:dir});
  const opts={replica:[a,b],...pins(checkpoint)};
  const {planId}=cli("recovery","scan",opts);
  const file=join(f.root,"open.backup");
  cli("recovery","assemble",{...opts,"expect-plan":planId,out:file});
  f.run("resumed","restore",{file,"expect-tip":entry.tip});
  const packet=f.run("resumed","handoff",{lens:"all","expect-tip":entry.tip});
  assert.equal(packet.artifact,"A synthetic draft.");
  assert.equal(f.run("resumed","audit").events,3);
  assert.equal(f.run("inflight","audit").events,2);
});
