import { expect, test, type Page, type Request } from "@playwright/test";

import { TEST_MARKER, testDisplayName } from "@gaffer/shared";

/**
 * A signed-in stranger reads nothing of anybody else's, straight through the API.
 *
 * The UI already refuses a stranger who opens somebody else's match link
 * (async.spec.ts). That proves the screen behaves; it does not prove the
 * database does, because a page that renders nothing can sit on top of a
 * response full of rows. This asks the database directly, with the stranger's
 * own token, for the three things a tester could care about: another player's
 * match, their profile, and their feedback. The answer has to be empty. Then
 * it tries to write: to rewrite that match's log, and to file feedback in
 * another player's name. Both have to fail.
 *
 * Every identity here is marked (`testDisplayName`), and the one feedback row is
 * written by a marked identity, so `purge-test-rows` removes everything it
 * leaves behind. The write probes are refused by design; if one ever wrongly
 * succeeded, it would only have changed this test's own marked rows.
 *
 * The token and key are taken from the app's own request as it saves the
 * player's name, rather than read from config. So this checks the credentials
 * a real tester's browser holds, against whichever project the build points at.
 */

/** What the app sent: the project's REST root, and the player's credentials. */
interface Credentials {
  rest: string;
  headers: Record<string, string>;
}

/** Sign in with a marked name, and keep the credentials the app used to do it. */
async function enterAs(page: Page, name: string): Promise<Credentials> {
  await page.goto("./?online=1");
  await page.getByLabel("Display name").fill(testDisplayName(name));

  const saved = page.waitForRequest(
    (request: Request) =>
      request.url().includes("/rest/v1/profiles") && request.method() === "POST",
  );
  await page.getByRole("button", { name: /I understand/ }).click();
  const request = await saved;
  await expect(page.getByText(/Signed in as/)).toBeVisible();

  const sent = request.headers();
  const apikey = sent["apikey"];
  const authorization = sent["authorization"];
  expect(apikey, "the app sent no apikey").toBeTruthy();
  expect(authorization, "the app sent no user token").toMatch(/^Bearer /);

  return {
    rest: request.url().slice(0, request.url().indexOf("/rest/v1/") + "/rest/v1/".length),
    headers: { apikey: apikey!, authorization: authorization! },
  };
}

/** Read rows as somebody, through PostgREST, and insist the read itself worked. */
async function read(as: Credentials, path: string): Promise<unknown[]> {
  const response = await fetch(`${as.rest}${path}`, { headers: as.headers });
  expect(response.status, `${path} was refused outright rather than filtered`).toBe(200);
  return (await response.json()) as unknown[];
}

/** Send a write as somebody, through PostgREST, and hand back what came back. */
async function write(
  as: Credentials,
  method: "PATCH" | "POST",
  path: string,
  body: unknown,
  prefer: "return=representation" | "return=minimal",
): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${as.rest}${path}`, {
    method,
    headers: {
      ...as.headers,
      "content-type": "application/json",
      prefer,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text === "" ? null : (JSON.parse(text) as unknown) };
}

/** The user id inside a bearer token, so the probe can name whose row it asks for. */
function userId(as: Credentials): string {
  const payload = as.headers["authorization"]!.slice("Bearer ".length).split(".")[1]!;
  const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as {
    sub?: string;
  };
  expect(claims.sub, "the token names no user").toBeTruthy();
  return claims.sub!;
}

test("a signed-in stranger reads and writes nothing of anyone else's", async ({ browser }) => {
  test.slow();

  const contexts = await Promise.all([1, 2, 3].map(() => browser.newContext()));
  const [home, away, stranger] = await Promise.all(contexts.map((context) => context.newPage()));

  const homeAs = await enterAs(home!, "Probe-Home");
  const awayAs = await enterAs(away!, "Probe-Away");
  const strangerAs = await enterAs(stranger!, "Probe-Stranger");

  /* A match with both seats taken. An open match is readable by anybody signed
     in, on purpose: the link is a bearer invitation (ADR 0028). Once the seat is
     filled it belongs to its two players and nobody else. */
  await home!.getByRole("button", { name: /Start a match/ }).click();
  const link = await home!.getByLabel("Invite link").inputValue();
  const matchId = new URL(link).searchParams.get("match");
  expect(matchId, "the invite link names no match").toBeTruthy();

  await away!.goto(link);
  await expect(away!.getByRole("grid")).toBeVisible();
  await expect(home!.getByTestId("turn-state")).toHaveText(/Your turn/, { timeout: 20_000 });

  /* A feedback row by the home player, so "no feedback is readable" is asked of
     a table that has something in it. The body carries the marker too. */
  await home!.getByRole("button", { name: /Flag moment/ }).click();
  await home!.getByRole("button", { name: /^Balance$/ }).click();
  await home!.getByPlaceholder(/What happened/).fill(`${TEST_MARKER} rls probe ${Date.now()}`);
  const feedbackSent = home!.waitForResponse(
    (response) =>
      response.url().includes("/rest/v1/feedback") && response.request().method() === "POST",
  );
  await home!.getByRole("button", { name: /^Save note$/ }).click();
  expect((await feedbackSent).ok(), "the probe's feedback row was not written").toBe(true);

  const homeId = userId(homeAs);
  const awayId = userId(awayAs);

  /* Positive controls: the token works, and a player sees their own things.
     Without these, an empty answer could just mean a broken request. */
  expect(await read(strangerAs, `profiles?select=id&id=eq.${userId(strangerAs)}`)).toHaveLength(1);
  expect(await read(homeAs, `matches?select=id&id=eq.${matchId}`)).toHaveLength(1);
  expect(await read(awayAs, `profiles?select=id&id=eq.${homeId}`)).toHaveLength(1);

  /* The probes. */
  expect(await read(strangerAs, `matches?select=id&id=eq.${matchId}`), "match").toEqual([]);
  expect(
    await read(strangerAs, `matches?select=id&or=(home_user.eq.${homeId},away_user.eq.${awayId})`),
    "matches by player",
  ).toEqual([]);
  expect(await read(strangerAs, `profiles?select=id&id=eq.${homeId}`), "home profile").toEqual([]);
  expect(await read(strangerAs, `profiles?select=id&id=eq.${awayId}`), "away profile").toEqual([]);
  expect(await read(strangerAs, `feedback?select=id&author=eq.${homeId}`), "feedback").toEqual([]);
  expect(await read(strangerAs, "feedback?select=id"), "any feedback").toEqual([]);

  /* Feedback has no select policy at all, so even its author reads none of it. */
  expect(await read(homeAs, "feedback?select=id"), "own feedback").toEqual([]);

  /* And writes. Cheating protection rests on these more than on the reads: a
     stranger who could rewrite a match's log, or speak for another player in
     the feedback table, could do real harm. Anything that wrongly succeeded
     would only touch this test's own marked rows. */
  const before = (await read(
    homeAs,
    `matches?select=log_version,command_log&id=eq.${matchId}`,
  )) as Array<{
    log_version: number;
    command_log: unknown;
  }>;
  expect(before).toHaveLength(1);

  const patched = await write(
    strangerAs,
    "PATCH",
    `matches?id=eq.${matchId}`,
    {
      command_log: [],
      log_version: before[0]!.log_version + 1,
    },
    "return=representation",
  );
  expect(patched.json, "a stranger changed another pair's match").toEqual([]);

  const after = await read(homeAs, `matches?select=log_version,command_log&id=eq.${matchId}`);
  expect(after, "the match changed under a stranger's write").toEqual(before);

  /* return=minimal, as the app sends it. With return=representation the
     RETURNING clause needs a select policy, which feedback has none of, so the
     request would fail with 42501 even if the insert policy had a hole, and the
     probe could never see one. With minimal, a hole shows as 201 and one marked
     row by a marked identity, which the purge removes. */
  const forged = await write(
    strangerAs,
    "POST",
    "feedback",
    {
      author: homeId,
      kind: "note",
      body: `${TEST_MARKER} forged by the rls probe`,
      meta: {},
    },
    "return=minimal",
  );
  expect(forged.status, "a stranger wrote feedback in another player's name").toBe(403);
  expect((forged.json as { code?: string } | null)?.code).toBe("42501");

  await Promise.all(contexts.map((context) => context.close()));
});
