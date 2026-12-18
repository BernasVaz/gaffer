/**
 * The guard that keeps `restore-local` on this machine.
 *
 * A restore turns triggers off and writes stub users, so pointed at production it
 * would be the worst command in the repository. These checks are what make
 * "it cannot be pointed at production" true, and they live apart from the script
 * so a test can try to get round them.
 *
 * Three layers, because libpq has more than one way to choose a server:
 *
 * 1. {@link checkLocalUrl}: the connection string is a plain URL whose host is
 *    loopback and which has **no query string**. libpq reads `host=`,
 *    `hostaddr=` and `service=` from the query and lets them override the host
 *    in the URL, so a query string is refused outright rather than parsed.
 * 2. {@link withoutPgEnvironment}: psql runs with every `PG*` variable removed,
 *    so `PGHOST`, `PGHOSTADDR`, `PGSERVICE` and friends cannot redirect it.
 * 3. {@link EMPTINESS_ASSERTION}: once connected, and before anything is
 *    written, every table the restore fills must be empty. A restore belongs in
 *    a freshly reset local stack, and production never is one.
 */

/** Hosts a local stack is reached on. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Why a connection string is not allowed, or `null` if it is.
 *
 * Deliberately strict: anything that is not obviously a plain local URL is
 * refused, rather than parsed in the hope of understanding it the way libpq does.
 */
export function checkLocalUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a postgresql:// URL (key=value connection strings are not accepted)";
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    return `not a postgresql:// URL: ${url.protocol}`;
  }
  if (raw.includes("?") || url.search !== "") {
    return "has a query string, which libpq can use to choose another server";
  }
  if (url.hash !== "") return "has a fragment";
  if (!LOOPBACK_HOSTS.has(url.hostname))
    return `${url.hostname || "(no host)"} is not this machine`;
  return null;
}

/** The environment psql runs with: this one, minus every libpq `PG*` variable. */
export function withoutPgEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("PG")));
}

/** The tables a restore writes to, and which must all be empty before it does. */
export const RESTORED_TABLES = [
  "auth.users",
  "public.profiles",
  "public.matches",
  "public.feedback",
] as const;

/**
 * SQL that aborts unless every table the restore writes to is empty.
 *
 * Runs before `begin`, so a refusal leaves nothing written. It is the last
 * layer and the one that does not depend on how the connection was made: a
 * restore is only ever meant for a freshly reset local stack (`supabase db
 * reset`), and production is never empty. An earlier version checked
 * `inet_server_addr()` was loopback instead, but `supabase start` runs Postgres
 * in Docker, so behind the 127.0.0.1 port forward the server sees the
 * container's own address and every real restore was refused.
 */
export const EMPTINESS_ASSERTION = `do $guard$
declare
  found bigint;
begin
${RESTORED_TABLES.map(
  (table) => `  select count(*) into found from (select 1 from ${table} limit 1) as any_row;
  if found > 0 then
    raise exception 'refusing: ${table} is not empty. Restore only into a freshly reset local stack (supabase db reset).';
  end if;`,
).join("\n")}
end
$guard$;`;
