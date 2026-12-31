/**
 * Where an entry of the administrators' record points: the application, the
 * request from telar.org or the showcase project that an administrator
 * decided on, as the address of its page under /admin/review.
 *
 * An entry that gave instructor access names the request from telar.org it was
 * given for in `requestRef` (`telar:<id>`); that is a link to the request
 * though the entry is about a person.
 *
 * @version v1.6.0-beta
 */

export interface RequestLink {
  source: "application" | "telar" | "showcase";
  ref: string;
}

interface Entry {
  action: string;
  subjectType: string;
  subjectRef: string;
  requestRef: string | null;
}

const TELAR_REF = /^telar:(.+)$/;

/** The request an entry is about, or null for an entry that is about a person only. */
export function requestLinkOf(entry: Entry): RequestLink | null {
  if (entry.subjectType === "application" && /^\d{1,15}$/.test(entry.subjectRef)) {
    return { source: "application", ref: entry.subjectRef };
  }
  if (entry.subjectType === "telar_request") return { source: "telar", ref: entry.subjectRef };
  if (entry.subjectType === "showcase") return { source: "showcase", ref: entry.subjectRef };
  const telar = entry.action === "access_given" && entry.requestRef ? TELAR_REF.exec(entry.requestRef) : null;
  return telar ? { source: "telar", ref: telar[1] } : null;
}

export const reviewPath = (link: RequestLink): string => `/admin/review/${link.source}/${encodeURIComponent(link.ref)}`;
