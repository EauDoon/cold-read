import { digest, inspect, publish, rebuild, received, result, sources, verify } from "./delivery-model.mjs";
import { requireCase } from "./case-model.mjs";

const usage = `node scripts/delivery.mjs check --manifest M --cases CASES --files OUTBOX
node scripts/delivery.mjs pack --manifest M --cases CASES --files OUTBOX --expect-plan ID --out NEW.tar
node scripts/delivery.mjs rebuild --manifest M --cases CASES --expect-plan ID --expect-archive SHA256 --out NEW.tar
node scripts/delivery.mjs received --files EXTRACTED --expect-archive SHA256
node scripts/delivery.mjs verify --manifest M --cases CASES --archive FILE --expect-plan ID --expect-archive SHA256`;
const commands = {
  check:["manifest","cases","files"],
  pack:["manifest","cases","files","expect-plan","out"],
  rebuild:["manifest","cases","expect-plan","expect-archive","out"],
  received:["files","expect-archive"],
  verify:["manifest","cases","archive","expect-plan","expect-archive"]
};

function run([verb, ...args]) {
  if (!verb || ((verb === "--help" || verb === "-h") && !args.length)) { console.log(usage); return; }
  requireCase(Object.hasOwn(commands, verb), "unknown delivery command (use --help)");
  const opts = new Map();
  const keys = commands[verb];
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2);
    requireCase(args[i].startsWith("--") && keys.includes(key) && !opts.has(key) && args[i+1] && !args[i+1].startsWith("--"),
      "unknown, missing or repeated option (use --help)");
    opts.set(key, args[i+1]);
  }
  requireCase(keys.every((k) => opts.has(k)), "missing required option (use --help)");
  for (const key of ["expect-plan","expect-archive"]) {
    if (opts.has(key)) requireCase(digest(opts.get(key)), "invalid retained digest");
  }
  if (verb === "received") {
    const comparison = received(opts.get("files"), opts.get("expect-archive"));
    console.log(JSON.stringify(comparison));
    if (comparison.status === "different") process.exitCode = 2;
    return;
  }
  const members = sources(opts.get("manifest"), opts.get("cases"));
  const check = opts.has("files") ? inspect(members, opts.get("files")) : result(members, 0);
  if (check.status === "blocked") { console.log(JSON.stringify(check)); process.exitCode = 2; return; }
  if (verb === "check") { console.log(JSON.stringify(check)); return; }
  requireCase(check.planId === opts.get("expect-plan"), "delivery plan differs from retained pin");
  if (verb === "pack" || verb === "rebuild") {
    const archiveId = verb === "pack"
      ? publish(members, opts.get("files"), opts.get("out"))
      : rebuild(members, opts.get("out"), opts.get("expect-archive"));
    const status = verb === "pack" ? "packed" : "rebuilt";
    console.log(JSON.stringify({status, planId:check.planId, archiveId, files:members.length}));
  } else {
    const archiveId = opts.get("expect-archive");
    verify(members, opts.get("archive"), archiveId);
    console.log(JSON.stringify({status:"verified", planId:check.planId, archiveId, files:members.length}));
  }
}

try { run(process.argv.slice(2)); }
catch (e) {
  const message = e.code === "EEXIST" ? "archive destination already exists" :
    e.code || e.name !== "Error" ? "invalid or unavailable local input or destination" : e.message;
  console.error("delivery: " + message);
  process.exitCode = 1;
}
