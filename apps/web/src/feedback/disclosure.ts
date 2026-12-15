/**
 * What the app tells a player about where their feedback goes.
 *
 * Every line that makes a privacy promise reads its wording from here, so the
 * "My feedback" panel and the end-of-match rating cannot drift apart or
 * contradict each other. The promise has to be true of the build it is in:
 *
 * - With `ASYNC_MULTIPLAYER` on, `submit.ts` sends each flag and rating to the
 *   feedback table as it is given. The row is keyed to the browser's persistent
 *   anonymous-auth id, which online play links to a display name, and its meta
 *   carries the match, the build, and the user agent, screen size, theme and
 *   language. So the wording names the link to the player id and never calls
 *   the feedback anonymous.
 * - With it off, `send()` returns false and an item only waits in this
 *   browser's storage, so the wording says nothing is sent.
 */

/**
 * Whether this build sends feedback anywhere.
 *
 * A function rather than a constant so a test can stub the flag either way and
 * see the wording change, which is the point of the tests that pin it.
 */
export function sendsFeedback(): boolean {
  return import.meta.env.VITE_ASYNC_MULTIPLAYER === "true";
}

/** What travels with a piece of feedback on a build that sends it. */
export const WHAT_IS_SENT =
  "linked to this browser's player ID (the one your online name uses), with the match, the build, and your browser, screen size and language";

/** The device-only promise, for a build that sends nothing. */
export const NOTHING_SENT = "nothing is sent anywhere";

/**
 * The line under the end-of-match rating: where a rating and its note go.
 *
 * `sends` is a parameter so both wordings can be tested from one build.
 */
export function ratingLine(sends: boolean): string {
  return sends
    ? `Your rating and anything you add are sent to us, ${WHAT_IS_SENT}, to help improve the game.`
    : `Your rating stays on this device — ${NOTHING_SENT}.`;
}
