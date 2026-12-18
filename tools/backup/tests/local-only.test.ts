import { describe, expect, it } from "vitest";

import {
  checkLocalUrl,
  EMPTINESS_ASSERTION,
  RESTORED_TABLES,
  withoutPgEnvironment,
} from "../src/local-only.ts";

describe("restore-local only ever reaches this machine", () => {
  it.each([
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    "postgresql://postgres:postgres@localhost:54322/postgres",
    "postgres://postgres@[::1]:54322/postgres",
  ])("accepts the local stack: %s", (url) => {
    expect(checkLocalUrl(url)).toBeNull();
  });

  it.each([
    // The bypass QA found: libpq takes host= from the query over the URL's host.
    "postgresql://postgres:x@127.0.0.1:54322/postgres?host=db.example-prod.invalid",
    "postgresql://postgres:x@127.0.0.1:54322/postgres?hostaddr=203.0.113.7",
    "postgresql://postgres:x@127.0.0.1:54322/postgres?service=prod",
    "postgresql://postgres:x@127.0.0.1:54322/postgres?servicefile=/tmp/pg_service.conf",
    "postgresql://postgres:x@127.0.0.1:54322/postgres?sslmode=require",
    "postgresql://postgres:x@127.0.0.1:54322/postgres?",
    "postgresql://postgres:x@127.0.0.1:54322/postgres#x",
    "postgresql://postgres:x@db.abcdefgh.supabase.co:5432/postgres",
    "postgresql://postgres:x@127.0.0.1.example.com:5432/postgres",
    "postgresql:///postgres?host=/var/run/postgresql",
    "postgresql:///postgres",
    "host=127.0.0.1 port=54322 dbname=postgres",
    "mysql://root@127.0.0.1/db",
  ])("refuses %s", (url) => {
    expect(checkLocalUrl(url)).not.toBeNull();
  });

  it("strips every libpq variable from psql's environment and keeps the rest", () => {
    const env = withoutPgEnvironment({
      PATH: "/usr/bin",
      HOME: "/home/me",
      PGHOST: "db.example-prod.invalid",
      PGHOSTADDR: "203.0.113.7",
      PGSERVICE: "prod",
      PGSERVICEFILE: "/tmp/pg_service.conf",
      PGPASSWORD: "secret",
      PGDATABASE: "postgres",
    });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/me" });
  });

  it.each(RESTORED_TABLES)("refuses to write unless %s is empty", (table) => {
    expect(EMPTINESS_ASSERTION).toContain(`from ${table} limit 1`);
    expect(EMPTINESS_ASSERTION).toContain(`'refusing: ${table} is not empty.`);
  });

  it("covers every table the restore writes to", () => {
    expect([...RESTORED_TABLES].sort()).toEqual(
      ["auth.users", "public.feedback", "public.matches", "public.profiles"].sort(),
    );
  });
});
