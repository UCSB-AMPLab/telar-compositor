/**
 * The GitHub App installations the account page lists for a person.
 *
 * A failure of the GitHub API is a soft error: the list is empty, so the
 * reinstall prompt in the card's empty state stays reachable. The token is
 * never logged.
 *
 * @version v1.6.0-beta
 */

import { decrypt } from "~/lib/crypto.server";
import { listUserInstallations, type Installation } from "~/lib/github.server";

/**
 * The installations this person can manage.
 *
 * `/user/installations` returns every installation the token can reach,
 * including personal-account installations owned by other users who shared a
 * repository with this one, so those are dropped. Organization installations
 * stay: whether the person is an administrator of one cannot be told without
 * further calls, and a "Manage" link still leads to a useful GitHub page.
 */
export async function readInstallations(
  user: { encrypted_access_token: string; github_login: string },
  encryptionKey: string,
): Promise<Installation[]> {
  try {
    const token = await decrypt(user.encrypted_access_token, encryptionKey);
    const result = await listUserInstallations(token);
    return result.installations.filter(
      (inst) => inst.target_type === "Organization" || inst.account.login === user.github_login,
    );
  } catch {
    return [];
  }
}
