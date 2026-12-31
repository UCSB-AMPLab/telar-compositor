/**
 * The address that opens a person's mail program with a message started.
 *
 * Both parts go through `encodeURIComponent`, so an address or a subject that
 * carries `?`, `&`, or `=` is one value and cannot add a field such as `bcc`
 * to the message. A value with a comma, a semicolon, a space, a bracket or a
 * control character could name more than one recipient when a mail program
 * reads it, so it gets no link: the answer is null.
 *
 * @version v1.6.0-beta
 */

const ONE_RECIPIENT = /^[^\s,;<>"\u0000-\u001f\u007f]+$/;

/** A `mailto:` link to `address` with `subject` filled in; null when `address` is not a single recipient. */
export function mailLink(address: string, subject: string): string | null {
  if (!ONE_RECIPIENT.test(address)) return null;
  return `mailto:${encodeURIComponent(address)}?subject=${encodeURIComponent(subject)}`;
}
