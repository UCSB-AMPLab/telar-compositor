/**
 * Notices to the team, posted to one Slack channel through an incoming webhook.
 *
 * A notice tells the team about something that has already happened, so a
 * failure to send one must not change it: `postNotice` answers false and never
 * throws. Anyone who has the webhook's address can post to the channel, and a
 * failed request can carry the address in its error message, so a log line
 * names only the kind of error or the status.
 *
 * The app and the workers both send notices, so this module imports nothing.
 *
 * @version v1.6.0-beta
 */

/** How long Slack has to answer. */
const LIMIT_MS = 10_000;

/** Posts `text`, in Slack's own markup. True only when Slack accepted it. */
export async function postNotice(
  env: Pick<Env, "SLACK_WEBHOOK_URL">,
  text: string,
): Promise<boolean> {
  if (!env.SLACK_WEBHOOK_URL) return false;
  try {
    const answer = await fetch(env.SLACK_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(LIMIT_MS),
    });
    if (!answer.ok) console.error(`[slack] notice refused: ${answer.status}`);
    return answer.ok;
  } catch (err) {
    console.error(`[slack] notice not sent: ${err instanceof Error ? err.name : "unknown error"}`);
    return false;
  }
}
