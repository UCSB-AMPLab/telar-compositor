/**
 * The longest each field of an instructor application may be, in characters.
 * The form names the limit and the server checks it, so both read it from
 * here, and this module has nothing that only the server can load.
 *
 * @version v1.6.0-beta
 */

export const LIMITS = {
  name: 200,
  email: 320,
  institution: 300,
  plan: 5000,
  starts: 200,
} as const;
