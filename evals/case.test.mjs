import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/case.mjs", import.meta.url));
const full = JSON.parse(readFileSync(new URL("../review/rubric.json", import.meta.url)));
const lite = { tier: "LITE", lenses: ["all"], criteria: full.criteria.map(({ id, rule }) => ({ id, rule })) };

function workspace(t, rubric = lite) {
  const root = mkdtempSync(join(tmpdir(), "cold-case-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "case");
  function file(name, value) {
    const path = join(root, name);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  }
  function run(command, args = [], code = 0, target = dir) {
    const result = spawnSync(process.execPath, [cli, command, "--case", target, ...args], { encoding: "utf8" });
    assert.equal(result.status, code, command + " " + result.stderr + " " + result.stdout);
    return code === 1 ? result.stderr : JSON.parse(result.stdout);
  }
  run("init", ["--rubric", file("rubric", "\uFEFF" + JSON.stringify(rubric)), ...(rubric.lenses.includes("brief") ? ["--request", file("brief", "private original request")] : [])]);
  run("version", ["--artifact", file("draft", "Evidence total 3 on Monday")]);
  function receipt(lens, reader, fail) {
    const r = run("template", ["--lens", lens]);
    r.reader = reader;
    r.findings = r.findings.map(({ criterion }) => ({ criterion, status: "PASS", note: "operator kept the inputs" }));
    if (fail) r.findings[0] = { criterion: r.findings[0].criterion, status: "FAIL", note: "wrong total", quote: "total 3" };
    return r;
  }
  return { root, dir, file, run, receipt };
}

test("a manual LITE review survives early assessment, retries, close and verified restore", (t) => {
  const { dir, root, file, run, receipt } = workspace(t);
  const early = run("preview");
  assert.equal(early.finalized, false);
  assert.match(run("assess", [], 1), /missing receipts/);
  const fresh = receipt("all", "Reader", false);
  const imported = ["--file", file("receipt", fresh)];
  assert.match(run("receipt", imported, 1), /no recorded handoff/);
  const packet = run("handoff", ["--lens", "all"]);
  assert.deepEqual(Object.keys(packet).sort(), ["artifact","lens","rubric"]);
  const issued = run("audit");
  run("handoff", ["--lens","all"]);
  assert.deepEqual(run("audit"), issued);
  run("receipt", imported);
  const afterImport = run("audit");
  run("receipt", imported);
  assert.deepEqual(run("audit"), afterImport);
  assert.match(run("audit", ["--expect-tip",issued.tip], 1), /differs/);
  const { reportId, report } = run("assess");
  assert.equal(report.verdict, "CLEAN");
  const closing = { reportId, operator: "OperatorA", decision: "release", reason: "Private closure note", acknowledgeNotes: false };
  run("close", ["--file", file("close", closing)]);
  assert.equal(run("status").next, "closed");
  assert.deepEqual(run("inspect", ["--round","1"]).closure, closing);
  const ledger = run("ledger");
  assert.equal(ledger.decision, "release");
  assert.doesNotMatch(JSON.stringify(ledger), /Private closure|Evidence total|Reader|OperatorA/);
  const { tip, events } = run("audit");
  const saved = join(root, "backup.json");
  assert.match(run("backup", ["--file",join(dir, "nested")],1), /outside/);
  assert.equal(run("backup", ["--file",saved]).tip, tip);
  run("backup", ["--file",saved],1);
  run("restore", ["--file",saved],1);
  const target = join(root,"restored");
  run("restore", ["--file",saved,"--expect-tip",tip],0,target);
  assert.deepEqual(run("audit",[],0,target), { verified: true, events, tip });
  assert.deepEqual(run("ledger",[],0,target), ledger);
  assert.equal(run("history").length,events);
});

test("FULL case freezes the brief, validates quoted failures, retains both rounds and binds operator recomputes", (t) => {
  const { file, run, receipt } = workspace(t, full);
  function evidence(artifactId, matchesArtifact = true) {
    return { artifactId, criterion: "sum", executionId: matchesArtifact ? "RecheckedCalc" : "FirstCalc", note: "operator worksheet",
      matchesArtifact, inputs: "two plus two", method: "manual addition", result: "four" };
  }
  let prior;
  for (const round of [1,2]) {
    if (round === 2) {
      run("version", ["--artifact", file("same", "Evidence total 3 on Monday")],1);
      run("version", ["--artifact", file("revised", "Evidence total 4 on Monday")]);
    }
    for (const [index,lens] of full.lenses.entries()) {
      const handoff = run("handoff", ["--lens",lens]);
      if (lens === "brief") assert.deepEqual(Object.keys(handoff).sort(), ["artifact","request"]);
      else assert.ok(!Object.hasOwn(handoff,"request"));
      assert.doesNotMatch(JSON.stringify(handoff), /wrong total|Reader1/);
      const r = receipt(lens, "Reader" + round + index, round === 1 && index === 0);
      if (round === 2 && index === 0) run("receipt", ["--file",file("reuse",{ ...r,reader:"Reader10" })],1);
      if (round === 1 && index === 0) {
        const bad = structuredClone(r);
        bad.findings[0].quote = "never in draft";
        run("receipt", ["--file",file("badquote",bad)],1);
      }
      run("receipt", ["--file", file("r",r)]);
    }
    const state = run("status");
    assert.match(run("assess",[],1), /missing paid numeric/);
    const e = evidence(state.artifactId, round === 2);
    if (prior) run("evidence", ["--file",file("stale",evidence(prior))],1);
    run("evidence", ["--file", file("unknown",{ ...e, script: "process.exit(88)" })],1);
    run("evidence", ["--file",file("record",e)]);
    const { reportId, report } = run("assess",[], round === 1 ? 2 : 0);
    const close = { reportId, decision:"release", operator:"Operator", reason:"verified in worksheet", acknowledgeNotes:false };
    if (round === 1) {
      assert.equal(report.verdict,"BLOCKED");
      assert.equal(report.numericRunHistory, undefined); // Execution IDs already live in the case journal.
      assert.ok(report.unchecked.some((item) => item.note.includes("differs from the artifact")));
      run("close", ["--file",file("close",close)],1);
    } else {
      assert.equal(report.regression.fixed,1);
      assert.equal(report.verdict,"CLEAN");
      assert.equal(run("inspect", ["--round","1"]).artifactId,prior);
      run("close", ["--file",file("close",close)]);
      assert.equal(run("ledger").rounds.length,2);
    }
    prior = state.artifactId;
  }
});

test("incomplete work can be closed explicitly on hold; journal damage fails closed", (t) => {
  const { dir, root, run, file } = workspace(t);
  const { reportId } = run("preview");
  const hold = { reportId, decision:"hold", operator:"Reviewer", reason:"missing receipt", acknowledgeNotes:true };
  run("close", ["--file", file("hold",hold)]);
  const bookmark = run("audit");
  assert.equal(run("ledger").decision,"hold");
  const saved = join(root,"backup");
  run("backup", ["--file",saved]);
  const bundle = JSON.parse(readFileSync(saved));
  bundle.events[1].data.artifact = "changed";
  run("restore",["--file",file("damaged",bundle)],1,join(root,"badrestore"));
  rmSync(join(dir, "00003.json"));
  assert.match(run("audit",["--expect-tip",bookmark.tip],1), /differs/);
  rmSync(join(dir,"00001.json"));
  assert.match(run("audit",[],1), /gap/);
});

test("audit refuses an event alias to the same valid bytes inside its journal", (t) => {
  const { dir, run } = workspace(t);
  const first = join(dir, "00001.json");
  const pending = ".pending-" + randomUUID();
  const verified = run("audit");
  copyFileSync(first, join(dir, pending));
  assert.deepEqual(run("audit"), verified);
  rmSync(first);
  symlinkSync(pending, first);
  const diagnostic = run("audit", [], 1);
  assert.match(diagnostic, /^cold-read case: ELOOP:/);
  assert.ok(diagnostic.includes(first));
});

test("concurrent dispatch with a pinned tip has one winner and creates a replayable journal",async (t) => {
  const { dir, run } = workspace(t);
  const tip = run("audit").tip;
  const execute = () => new Promise((resolve,reject) => {
    const child = spawn(process.execPath,[cli,"handoff","--case",dir,"--lens","all","--expect-tip",tip],{stdio:"ignore"});
    child.once("error",reject);
    child.once("exit",resolve);
  });
  const statuses = await Promise.all([execute(),execute(),execute()]);
  assert.deepEqual(statuses.sort(),[0,1,1]);
  assert.equal(run("audit").events,3);
});

