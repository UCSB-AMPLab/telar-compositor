/**
 * What the account page's instructor-access card shows, read from the
 * person's last application.
 *
 * The application row itself is read by the page's own batch, so this module
 * adds no round trip when the last application was not declined; for a
 * declined one it asks once whether access was removed afterwards. The date is
 * formatted here, in the reader's language, so that the page and its first
 * render agree.
 *
 * @version v1.6.0-beta
 */

import type { TeachInfo } from "~/components/features/account/TeachCard";
import { accessRemovedSince, type ApplicationRow } from "~/lib/applications.server";
import { mayCreateCourses } from "~/lib/course-gate.server";

type Db = Parameters<typeof accessRemovedSince>[0];

/**
 * The card's content for one person.
 *
 * `request` supplies the `notice` the address carries; the sentence it asks
 * for is shown only when the last application really was answered.
 */
export async function readTeachCard(
  db: Db,
  user: Parameters<typeof mayCreateCourses>[0] & { id: number },
  request: Request,
  uiLocale: string,
  lastApplication: ApplicationRow | null,
): Promise<TeachInfo> {
  const answered = lastApplication?.status === "approved" || lastApplication?.status === "declined";
  return {
    withdrawAnswered:
      answered && new URL(request.url).searchParams.get("notice") === "withdraw_answered",
    accessRemovedAfter:
      lastApplication?.status === "declined" && lastApplication.decided_at
        ? await accessRemovedSince(db, user.id, lastApplication.decided_at)
        : false,
    hasAccess: mayCreateCourses(user),
    application: lastApplication
      ? {
          status: lastApplication.status,
          note: lastApplication.note,
          email: lastApplication.email,
          sentOn: new Intl.DateTimeFormat(uiLocale, { dateStyle: "long" }).format(
            new Date(lastApplication.created_at),
          ),
        }
      : null,
  };
}
