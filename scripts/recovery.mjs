#!/usr/bin/env node
import { parseArgs } from "node:util";
import { requireCase } from "./case-model.mjs";
import { makeUpdate, advanceBackup, catchUp, planUpdates } from "./backup-update.mjs";
import { assemble, checkpoint, scan } from "./recovery-model.mjs";

const help = `Offline recovery from damaged case replicas
  node scripts/recovery.mjs delta (--base OLD_BACKUP | --base-events COUNT) --expect-base SHA --target NEW_BACKUP --expect-target SHA --out NEW_DELTA
  node scripts/recovery.mjs advance --base OLD_BACKUP --expect-base SHA --delta UPDATE --expect-delta SHA --expect-target SHA --out NEW_BACKUP
  node scripts/recovery.mjs catch-up --base OLD_BACKUP --expect-base SHA --expect-target SHA --out NEW_BACKUP UPDATE SHA [UPDATE SHA ...]
  node scripts/recovery.mjs plan-updates --base OLD_BACKUP --expect-base SHA --expect-target SHA UPDATE SHA [UPDATE SHA ...]
  node scripts/recovery.mjs checkpoint --case HEALTHY
  node scripts/recovery.mjs scan --replica A --replica B --genesis SHA --tip SHA --events COUNT
  node scripts/recovery.mjs assemble --replica A --replica B --genesis SHA --tip SHA --events COUNT --expect-plan SHA --out NEW_BACKUP [--expect-backup SHA]
  node scripts/case.mjs restore --case NEW_DIR --file NEW_BACKUP --expect-tip SHA`;

function run([command,...args]) {
  if (!command || command === "--help" || command === "-h") return help;
  if (command === "delta" || command === "advance") {
    const fields = ["expect-base","expect-target","out",...(command === "delta" ? ["target"] : ["delta","expect-delta"])];
    const keys = [...fields, "base", ...(command === "delta" ? ["base-events"] : [])];
    const options = Object.fromEntries(keys.map(name => [name,{type:"string"}]));
    const {values,tokens} = parseArgs({args,options,tokens:true});
    requireCase(tokens.length === fields.length + 1 && fields.every(name => values[name]?.trim()) &&
      (values.base?.trim() || values["base-events"]?.trim()), "provide each update option once and choose one base");
    return command === "delta" ? makeUpdate(values) : advanceBackup(values);
  }
  if (command === "catch-up" || command === "plan-updates") {
    const fields = ["base","expect-base","expect-target"];
    if (command === "catch-up") fields.push("out");
    const options = Object.fromEntries(fields.map(name => [name,{type:"string"}]));
    const {values,positionals,tokens} = parseArgs({args,options,tokens:true,allowPositionals:true});
    requireCase(fields.every(name => values[name]?.trim() && tokens.filter(t => t.name === name).length === 1),
      "provide each required option once (see --help)");
    if (command === "plan-updates") {
      const plan = planUpdates(values,positionals);
      if (plan.status !== "ready") process.exitCode = 2;
      return plan;
    }
    return catchUp(values,positionals);
  }
  if (command === "checkpoint") {
    const {values,tokens} = parseArgs({args,options:{case:{type:"string"}},tokens:true});
    requireCase(values.case?.trim() && tokens.length === 1, "provide one healthy case directory");
    return checkpoint(values.case);
  }
  requireCase(["scan","assemble"].includes(command), "unknown command (see --help)");
  const keys = ["genesis","tip","events",...(command === "assemble" ? ["expect-plan","out"] : [])];
  const options = Object.fromEntries(keys.map((key) => [key,{type:"string"}]));
  if (command === "assemble") options["expect-backup"] = {type:"string"};
  options.replica = {type:"string",multiple:true};
  const { values:v,tokens } = parseArgs({args,options,tokens:true});
  requireCase(keys.every((k) => v[k]?.trim() && tokens.filter((t) => t.name === k).length === 1) &&
    v.replica?.every((p) => p.trim()) && /^[1-9]\d{0,2}$/.test(v.events), "missing, repeated or invalid option (see --help)");
  requireCase(tokens.filter((t) => t.name === "expect-backup").length <= 1, "repeated backup fingerprint");
  const result = scan(v.replica,v.genesis,v.tip,Number(v.events));
  if (result.report.status === "blocked") process.exitCode = 2;
  if (command === "scan" || process.exitCode === 2) return result.report;
  return assemble(result,v["expect-plan"],v.out,v["expect-backup"]);
}

try {
  const output = run(process.argv.slice(2));
  console.log(typeof output === "string" ? output : JSON.stringify(output,null,2));
} catch (e) {
  console.error("cold-read recovery:",e.code || e.name !== "Error" ? "invalid or unavailable local input or destination" : e.message);
  process.exitCode = 1;
}
