/**
 * Apply the Prisma migrations to the database DATABASE_URL points at.
 *
 * Runs on every deploy, before the server starts (see "start" in
 * package.json), so a deploy never serves code whose schema is missing. Safe to
 * run again: migrations already recorded in _prisma_migrations are skipped.
 *
 * The live database was created with `prisma db push`, which writes the tables
 * but no migration history. `prisma migrate deploy` refuses to touch a database
 * like that (error P3005, "schema is not empty"), so the migrations that
 * predate this script are recorded as applied first, which is Prisma's own
 * baseline step, and the rest are applied normally.
 *
 * Nothing here prints DATABASE_URL: the output is redacted before it is logged.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const backendDir = join(dirname(fileURLToPath(import.meta.url)), "..");

// Shipped before this script existed. The live database already has their
// tables and indexes, created by `prisma db push`.
const ALREADY_IN_PLACE = [
  "20260829132910_init",
  "20260830000006_add_auth",
  "20260830152938_add_tailored_resume",
  "20260830154234_cascade_tailored_resume_delete",
  "20260901011807_add_report",
];

function redact(text) {
  return (text ?? "").replace(/postgres(ql)?:\/\/\S+/gi, "postgresql://<redacted>");
}

// Prefer the CLI installed next to this project; fall back to npx so the step
// still works on a host that installed only production dependencies.
function prisma(args) {
  const local = join(backendDir, "node_modules", ".bin", "prisma");
  const [command, argv] = existsSync(local)
    ? [local, args]
    : ["npx", ["--yes", "prisma@7", ...args]];
  const result = spawnSync(command, argv, {
    cwd: backendDir,
    encoding: "utf8",
  });
  const output = redact(`${result.stdout ?? ""}${result.stderr ?? ""}`).trim();
  if (output) console.log(output);
  return { ok: result.status === 0, output };
}

if (!process.env.DATABASE_URL) {
  console.log("[migrate] DATABASE_URL is not set; skipping migrations.");
  process.exit(0);
}

console.log("[migrate] applying migrations");
let applied = prisma(["migrate", "deploy"]);

// P3005 is Prisma's "the database schema is not empty" error: it means the
// tables are there but no migration was ever recorded as applied.
if (!applied.ok && /P3005|schema is not empty/i.test(applied.output)) {
  console.log(
    "[migrate] database has tables but no migration history; recording the migrations it already has as applied",
  );
  for (const name of ALREADY_IN_PLACE) {
    if (!existsSync(join(backendDir, "prisma", "migrations", name))) continue;
    console.log(`[migrate] baseline ${name}`);
    if (!prisma(["migrate", "resolve", "--applied", name]).ok) process.exit(1);
  }
  applied = prisma(["migrate", "deploy"]);
}

if (!applied.ok) {
  console.error(
    "[migrate] migrations failed; not starting the server against a schema it cannot use.",
  );
  process.exit(1);
}
console.log("[migrate] schema is up to date.");
