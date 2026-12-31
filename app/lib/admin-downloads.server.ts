/**
 * The People and Sites lists of the administrator area as CSV files: every
 * row that matches the search and the filter, in the order of the list, with
 * the columns the list shows. Email addresses are not in either file, and the
 * address of a site is there only for a site that was published.
 *
 * The rows are read in pages of 500 by the same queries as the lists, so
 * 2,000 rows take four statements and no statement returns more than a page.
 *
 * @version v1.6.0-beta
 */

import {
  isFirstPage,
  listPeople,
  listSites,
  type ListPage,
  type PeopleFilter,
  type PersonRow,
  type SiteFilter,
  type SiteRow,
} from "~/lib/admin-lists.server";
import { csvFile, isoDay } from "~/lib/admin-csv";
import type { getDb } from "~/lib/db.server";

type Db = ReturnType<typeof getDb>;

/** How many rows one statement reads. */
export const DOWNLOAD_PAGE = 500;

async function readAll<Row>(read: (page: string | null) => Promise<ListPage<Row>>): Promise<Row[]> {
  const rows: Row[] = [];
  let page: string | null = null;
  do {
    const got: ListPage<Row> = await read(page);
    rows.push(...got.rows);
    // A cursor the list would not accept answers with the first page again.
    if (got.next !== null && isFirstPage(got.next)) throw new Error("A row of the list has a last edit that is not a date");
    page = got.next;
  } while (page !== null);
  return rows;
}

/** What a person can do: "superadmin" or "administrator", then "instructor", joined with ";"; empty for an author. */
function accessOf(r: PersonRow): string {
  return [r.role, r.instructor ? "instructor" : null].filter(Boolean).join(";");
}

export const PEOPLE_COLUMNS = ["name", "username", "access", "sites", "joined", "last_edited", "suspended"] as const;
export const SITE_COLUMNS = [
  "title", "address", "owner_username", "kind", "people", "objects", "last_edited", "last_published",
] as const;

export async function peopleCsv(db: Db, opts: { q: string; filter: PeopleFilter; now?: Date }): Promise<string> {
  const rows = await readAll((page) => listPeople(db, { ...opts, page, size: DOWNLOAD_PAGE }));
  return csvFile(
    PEOPLE_COLUMNS,
    rows.map((r) => [r.name, r.login, accessOf(r), r.sites, isoDay(r.joined), isoDay(r.lastEdited), r.suspended ? "yes" : "no"]),
  );
}

export async function sitesCsv(db: Db, opts: { q: string; filter: SiteFilter }): Promise<string> {
  const rows: SiteRow[] = await readAll((page) => listSites(db, { ...opts, page, size: DOWNLOAD_PAGE }));
  return csvFile(
    SITE_COLUMNS,
    rows.map((r) => [
      r.title, r.address, r.owner?.login, r.kind, r.people, r.objects, isoDay(r.lastEdited), isoDay(r.lastPublished),
    ]),
  );
}
