/**
 * Load a backup into the **local** Supabase stack, and check it all arrived.
 *
 * A backup nobody has restored is a hope, not a backup. This is the rehearsal:
 * it takes the files `export.ts` wrote, loads them into the Postgres that
 * `supabase start` runs on this machine, and compares row counts with the files.
 * Run it after taking a backup that matters, such as before a freeze or a wave.
 *
 * ```bash
 * supabase start                       # applies the repo's migrations to an empty local stack
 * supabase db reset                    # if it has been used: start from empty again
 * node tools/backup/src/restore-local.ts ~/gaffer-backups 2026-12-18T19-35-47-003Z
 * ```
 *
 * The second argument is the timestamp in the backup's file names. A backup from
 * before `profiles` was exported is still loaded, without names.
 *
 * **It refuses anything but a database on this machine.** The connection string
 * defaults to the local stack's (`supabase status` prints it), may be overridden
 * with `DATABASE_URL`, and must be a plain URL to `127.0.0.1` or `localhost` with
 * no query string. psql runs without any `PG*` environment variable, and the
 * server's own address is checked before anything is written (`local-only.ts`).
 * There is no flag to get round that, because restoring over production is the
 * one mistake a restore tool must not be able to make.
 *
 * `auth.users` belongs to Supabase and is not in the backup. Every id the tables
 * mention gets a stub user (anonymous, no email) so the foreign keys hold. On a
 * real recovery those users would sign in as new people: an anonymous identity
 * lives in one browser's storage, and nothing on our side can give it back
 * (ADR 0030). That is why this is a rehearsal and a count, not a recovery plan
 * for identities.
 *
 * Triggers are switched off for the load (`session_replication_role = replica`),
 * because the guards on `matches` and `feedback` exist to stop a client writing a
 * finished match or someone else's row, and a restore writes exactly that. That
 * needs the local superuser, which is another reason this only runs locally.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { checkLocalUrl, LOOPBACK_ASSERTION, withoutPgEnvironment } from "./local-only.ts";

const LOCAL_DEFAULT = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const database = process.env["DATABASE_URL"] ?? LOCAL_DEFAULT;
const [dirArg, stampArg] = process.argv.slice(2);

if (!dirArg || !stampArg) {
  console.error("usage: restore-local.ts <backup dir> <timestamp in the file names>");
  process.exit(1);
}
const dir: string = dirArg;
const stamp: string = stampArg;

const refusal = checkLocalUrl(database);
if (refusal !== null) {
  console.error(`refusing DATABASE_URL: ${refusal}. This only ever restores locally.`);
  process.exit(1);
}

/** The tables in load order: what is pointed at before what points at it. */
const TABLES = ["profiles", "matches", "feedback"] as const;

/** One table's rows from the backup, or none if this backup predates it. */
function rowsOf(table: string): Array<Record<string, unknown>> | null {
  const file = join(dir, `${table}-${stamp}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as Array<Record<string, unknown>>;
}

const loaded = Object.fromEntries(TABLES.map((table) => [table, rowsOf(table)]));
if (loaded["matches"] === null || loaded["feedback"] === null) {
  console.error(`no matches-${stamp}.json or feedback-${stamp}.json in ${dir}`);
  process.exit(1);
}
if (loaded["profiles"] === null)
  console.log("no profiles file in this backup — loading without names");

/* Every player the tables mention, so each gets a stub user. */
const users = new Set<string>();
for (const row of loaded["profiles"] ?? []) users.add(row["id"] as string);
for (const row of loaded["matches"]!) {
  users.add(row["home_user"] as string);
  if (row["away_user"] !== null) users.add(row["away_user"] as string);
}
for (const row of loaded["feedback"]!) users.add(row["author"] as string);

/**
 * A dollar-quoted SQL literal.
 *
 * The backup holds text testers typed, so it is never spliced into SQL as-is: it
 * goes in whole, as one JSON document inside a dollar quote whose tag appears
 * nowhere in it, and Postgres parses it as data.
 */
function literal(text: string): string {
  let tag = "backup";
  while (text.includes(`$${tag}$`)) tag += "_";
  return `$${tag}$${text}$${tag}$`;
}

const sql = [
  "\\set ON_ERROR_STOP on",
  LOOPBACK_ASSERTION,
  "begin;",
  "set local session_replication_role = replica;",
  `insert into auth.users (id, aud, role, is_anonymous, created_at, updated_at)
     select id::uuid, 'authenticated', 'authenticated', true, now(), now()
       from json_array_elements_text(${literal(JSON.stringify([...users]))}::json) as id
   on conflict (id) do nothing;`,
  ...TABLES.filter((table) => loaded[table] !== null).map(
    (table) =>
      `insert into public.${table}
         select * from json_populate_recordset(null::public.${table}, ${literal(
           JSON.stringify(loaded[table]),
         )}::json);`,
  ),
  "commit;",
  ...TABLES.map((table) => `select '${table}', count(*) from public.${table};`),
].join("\n");

const run = spawnSync("psql", [database, "--quiet", "--no-psqlrc", "-At", "-F", "\t"], {
  input: sql,
  encoding: "utf8",
  env: withoutPgEnvironment(process.env),
});
if (run.status !== 0) {
  console.error(run.stderr || run.stdout || "psql failed");
  process.exit(1);
}

/* The rehearsal's whole verdict: does each table hold what the file holds? */
const counts = new Map(
  run.stdout
    .trim()
    .split("\n")
    .map((line) => line.split("\t") as [string, string]),
);

let ok = true;
console.log(`stub users: ${users.size}`);
for (const table of TABLES) {
  const expected = loaded[table]?.length ?? 0;
  const actual = Number(counts.get(table) ?? -1);
  const same = actual === expected;
  ok &&= same;
  console.log(`${table.padEnd(9)} file ${expected}, database ${actual}${same ? "" : "  MISMATCH"}`);
}

if (!ok) {
  console.error("\nthe restore does not match the backup — was the local database empty first?");
  process.exit(1);
}
console.log("\nrestored and counted: every row in the backup is in the local database");
