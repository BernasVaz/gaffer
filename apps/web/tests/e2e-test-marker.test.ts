import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Every identity an online spec creates carries the test marker.
 *
 * The online suites run against the real project, and `purge-test-rows` deletes
 * only what a test marked when it wrote it (tools/backup/src/purge-test-rows.ts).
 * An unmarked name is a test player that stays in production for good: "Mobile"
 * and "Light" did exactly that on 18 Dec 2026. So a spec that types a display
 * name must type `testDisplayName(...)`. The only exception is a name that is
 * never submitted, and that exception has to say so in a comment on the line
 * above, so the reason is visible where the name is.
 */
describe("online specs mark the players they create", () => {
  const dir = resolve(process.cwd(), "e2e-online");
  const specs = readdirSync(dir).filter((name) => name.endsWith(".ts"));

  it("has specs to check", () => {
    expect(specs.length).toBeGreaterThan(0);
  });

  it.each(specs)("%s types only marked display names", (file) => {
    const lines = readFileSync(resolve(dir, file), "utf8").split("\n");
    const unmarked: string[] = [];

    lines.forEach((line, index) => {
      const fill = /getByLabel\(\s*["']Display name["']\s*\)\.fill\(\s*(.*)$/.exec(line);
      if (fill === null) return;
      if (fill[1]!.startsWith("testDisplayName(")) return;
      if (/unmarked on purpose/.test(lines[index - 1] ?? "")) return;
      unmarked.push(`${file}:${index + 1}: ${line.trim()}`);
    });

    expect(unmarked, "use testDisplayName(), or say why the name is never submitted").toEqual([]);
  });
});
