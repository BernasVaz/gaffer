/**
 * Delete rows the end-to-end suite wrote to the real project.
 *
 * The cloud suite runs against production on purpose — a local copy cannot tell
 * you whether the hosted auth service, the real publication and a websocket over
 * the internet behave. The cost is test identities, test matches and test
 * feedback sitting beside real ones.
 *
 * ```bash
 * SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node tools/backup/src/purge-test-rows.ts --dry-run
 * SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node tools/backup/src/purge-test-rows.ts --delete
 * ```
 *
 * **It deletes only what a test marked at the time it was written.** It does not
 * guess from a name that looks synthetic, or a date, or a pattern — a purge that
 * infers what is disposable is a purge that eventually throws away somebody's
 * feedback. Rows with no marker are never touched, which means anything written
 * before marking existed has to be dealt with by hand, and that is the right way
 * round.
 *
 * A test identity is two rows: a `profiles` row, which carries the marker, and
 * the `auth.users` row behind it, which is Supabase's and carries nothing of
 * ours. So the marker is read from the profile and the deletion is done on the
 * user, through the auth admin API: every table here references `auth.users`
 * with `on delete cascade` (feedback, profiles, a match's home seat) or `set
 * null` (a match's away seat), so deleting the user takes the rest with it.
 * Feedback and matches are still deleted first, explicitly, so the output says
 * what went and a match is never left half-owned by a deleted player.
 *
 * The profile is deleted last, by the cascade, and only once its user is gone.
 * If a run stops halfway, every identity it did not finish still carries its
 * marker, and the next run picks it up.
 *
 * Dry run by default. `--delete` is required, and deletion is not reversible —
 * take a backup first (`export.ts`).
 */
import process from "node:process";

import { TEST_MARKER } from "@gaffer/shared";

const url = process.env["SUPABASE_URL"];
const key = process.env["SUPABASE_SERVICE_KEY"];
const doDelete = process.argv.includes("--delete");

if (!url || !key) {
  console.error("set SUPABASE_URL and SUPABASE_SERVICE_KEY");
  process.exit(1);
}

const headers = { apikey: key, Authorization: `Bearer ${key}` };

async function ask(path: string): Promise<Array<Record<string, unknown>>> {
  const response = await fetch(`${url}/rest/v1/${path}`, { headers });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as Array<Record<string, unknown>>;
}

async function remove(path: string): Promise<number> {
  const response = await fetch(`${url}/rest/v1/${path}`, {
    method: "DELETE",
    headers: { ...headers, Prefer: "return=representation" },
  });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return ((await response.json()) as unknown[]).length;
}

/* Identities first, found by the marker on their profile; everything else is
   found through them. */
const marked = await ask(`profiles?select=id,display_name&display_name=like.${TEST_MARKER}:*`);
const ids = marked.map((row) => row["id"] as string);

/* They go into URLs below, so they had better be what they claim to be. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const odd = ids.filter((id) => !UUID.test(id));
if (odd.length > 0) {
  console.error(`not a user id: ${odd.join(", ")}`);
  process.exit(1);
}

console.log(`test identities: ${ids.length}`);
for (const row of marked) console.log(`  ${String(row["display_name"])}`);

if (ids.length === 0) {
  console.log("nothing marked — nothing to purge");
  process.exit(0);
}

const inList = `(${ids.join(",")})`;
const matches = await ask(
  `matches?select=id,home_user,away_user&or=(home_user.in.${inList},away_user.in.${inList})`,
);
const feedback = await ask(`feedback?select=id&author=in.${inList}`);

console.log(`their matches:   ${matches.length}`);
console.log(`their feedback:  ${feedback.length}`);

/* A match a test shares with somebody unmarked is half a real player's. Neither
   deleting it nor leaving it is this tool's call, so it stops and names it. */
const marks = new Set(ids);
const shared = matches.filter(
  (row) =>
    !marks.has(row["home_user"] as string) ||
    (row["away_user"] !== null && !marks.has(row["away_user"] as string)),
);
if (shared.length > 0) {
  console.error(`\n${shared.length} match(es) are shared with an unmarked player:`);
  for (const row of shared) console.error(`  ${String(row["id"])}`);
  console.error("deal with these by hand first; nothing has been deleted");
  process.exit(1);
}

if (!doDelete) {
  console.log("\ndry run — pass --delete to actually remove these");
  process.exit(0);
}

console.log(`\nfeedback removed: ${await remove(`feedback?author=in.${inList}`)}`);
console.log(
  `matches removed:  ${await remove(`matches?or=(home_user.in.${inList},away_user.in.${inList})`)}`,
);

/* The users, one at a time: the admin API has no bulk delete. Deleting the user
   cascades to its profile, which is what clears the marker. */
let users = 0;
for (const id of ids) {
  const response = await fetch(`${url}/auth/v1/admin/users/${id}`, { method: "DELETE", headers });
  if (!response.ok) {
    throw new Error(
      `auth user ${id}: ${response.status} ${await response.text()} — ` +
        `${users} removed so far; run again to finish, the rest are still marked`,
    );
  }
  users += 1;
}
console.log(`users removed:    ${users} (and their profiles, by cascade)`);

const left = await ask(`profiles?select=id&id=in.${inList}`);
if (left.length > 0) {
  console.error(`${left.length} marked profile(s) are still there — run again`);
  process.exit(1);
}
