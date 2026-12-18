import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { cli, fixture } from "./support/delivery-case.mjs";
import { inspect, sources } from "../scripts/delivery-model.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");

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
  writeFileSync(out,body);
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

test("delivery refuses a slot alias to approved bytes inside its outbox", (t) => {
  const f = fixture(t);
  const body = "Approved memo.\n";
  const source = f.seal("memo", body);
  const manifest = f.descriptor([source]);
  const slot = join(f.files, source.name);
  writeFileSync(slot, body);
  const { planId } = f.check();
  const reference = "reference.txt";
  writeFileSync(join(f.files, reference), body);
  const regular = { status: "blocked", slots: [{ slot: 1, status: "matched" }], extra: 1, planId: null };
  assert.deepEqual(f.check(2), regular);
  rmSync(slot);
  symlinkSync(reference, slot);
  const refused = { ...regular, slots: [{ slot: 1, status: "unreadable" }] };
  assert.deepEqual(f.check(2), refused);
  const archive = join(f.root, "delivery.tar");
  assert.deepEqual(f.pack(planId, archive, 2), refused);
  assert.equal(existsSync(archive), false);

  // The later inode check can also mark a slot unreadable. Observe the real open at this slot.
  const members = sources(manifest, f.cases);
  const open = t.mock.method(fs, "openSync");
  syncBuiltinESMExports();
  try {
    assert.deepEqual(inspect(members, f.files), refused);
    const attempts = open.mock.calls.filter((call) => call.arguments[0] === slot);
    assert.equal(attempts.length, 1);
    assert.ok(attempts[0].arguments[1] & fs.constants.O_NOFOLLOW);
    assert.equal(attempts[0].error?.code, "ELOOP");
  } finally {
    open.mock.restore();
    syncBuiltinESMExports();
  }
});

test("rebuild a lost archive from restored cases without an outbox, matching both retained pins", (t) => {
  const f = fixture(t);
  const entries = ["memo", "date"].map((name) => {
    const body = Buffer.from("\uFEFF" + name + " résumé\r\n");
    const entry = f.seal(name, body);
    writeFileSync(join(f.files, entry.name), body);
    return entry;
  });
  f.descriptor(entries);
  const { planId } = f.check();
  const original = join(f.root, "packed.tar");
  const { archiveId } = f.pack(planId, original);
  const bytes = readFileSync(original);
  rmSync(original);
  rmSync(f.files, { recursive: true });
  f.descriptor(entries.reverse().map((entry) => {
    const file = join(f.root, entry.case + ".backup");
    const name = entry.case + "-copy";
    f.run(entry.case, "backup", { file });
    f.run(name, "restore", { file, "expect-tip": entry.tip });
    return { ...entry, case: name };
  }));
  const out = join(f.root, "recovered.tar");
  const options = { "expect-plan": planId, "expect-archive": archiveId, out };
  for (const key of ["expect-plan", "expect-archive"]) {
    f.delivery("rebuild", { ...options, [key]: "0".repeat(64) }, 1);
    assert.equal(existsSync(out), false);
  }
  f.delivery("rebuild", { "expect-plan": planId, out }, 1);
  assert.deepEqual(f.delivery("rebuild", options), { status: "rebuilt", planId, archiveId, files: 2 });
  assert.deepEqual(readFileSync(out), bytes);
  assert.equal(f.verify(planId, archiveId, out).status, "verified");
  assert.match(f.delivery("rebuild", options, 1), /exists/);
  assert.deepEqual(readFileSync(out), bytes);
});

test("a recipient checks extracted files using only the original archive digest", (t) => {
  const f = fixture(t);
  const entries = ["zulu", "alpha"].map((name) => {
    const bytes = Buffer.from("\uFEFF" + name + " café\r\n");
    const entry = f.seal(name, bytes);
    writeFileSync(join(f.files, entry.name), bytes);
    return entry;
  });
  f.descriptor(entries);
  const archive = join(f.root, "packed.tar");
  f.pack(f.check().planId, archive);
  const digest = sha(readFileSync(archive));
  const folder = join(f.root, "recipient");
  mkdirSync(folder);
  const extracted = spawnSync("tar", ["-xf", archive, "-C", folder]);
  assert.equal(extracted.status, 0);
  const received = (code = 0, id = digest) => cli("delivery", "received", { files:folder, "expect-archive":id }, code);
  assert.deepEqual(received(), { status:"matched", files:2 });
  assert.deepEqual(received(2, "0".repeat(64)), { status:"different", files:2 });
  const original = join(folder, entries[0].name);
  const moved = join(folder, "renamed.md");
  const saved = readFileSync(original);
  renameSync(original, moved);
  assert.deepEqual(received(2), { status:"different", files:2 });
  writeFileSync(original, saved);
  assert.deepEqual(received(2), { status:"different", files:3 });
  rmSync(moved);
  writeFileSync(original, saved.toString().replace("\r\n", "\n"));
  assert.equal(received(2).status, "different");
  rmSync(original);
  assert.deepEqual(received(2), { status:"different", files:1 });
  writeFileSync(original, saved);
  assert.equal(received().status, "matched");
  assert.deepEqual(readFileSync(original), saved);
});
