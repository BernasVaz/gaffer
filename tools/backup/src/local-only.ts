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
 * 3. {@link LOOPBACK_ASSERTION}: once connected, the server's own address is
 *    checked before anything is written, so the database itself confirms it is
 *    local.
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

/**
 * SQL that aborts unless the server psql actually reached is on loopback.
 *
 * Runs before `begin`, so a refusal leaves nothing written. A Unix-socket
 * connection reports no address; the URL check already requires TCP to a
 * loopback host, so no address here is refused too.
 */
export const LOOPBACK_ASSERTION = `do $guard$
begin
  if inet_server_addr() is null
     or not (inet_server_addr() <<= '127.0.0.0/8'::inet or inet_server_addr() = '::1'::inet) then
    raise exception 'refusing: the server is at %, not on loopback', coalesce(host(inet_server_addr()), 'a socket');
  end if;
end
$guard$;`;
