/**
 * The value of a field that starts from what the page gives and is then the
 * author's to change: a choice stays until the page gives a different value.
 *
 * The page's new value is taken while rendering, not in an effect. An effect
 * also runs after the first render, where it would put back a choice made
 * before it, and the form would then submit the value the author had changed.
 *
 * `given` is compared by identity, so it must be a string, a number or a
 * boolean, not an object made on each render.
 *
 * @version v1.6.0-beta
 */

import { useState } from "react";

export function useValueFromPage<T extends string | number | boolean>(given: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(given);
  const [taken, setTaken] = useState<T>(given);
  if (taken !== given) {
    setTaken(given);
    setValue(given);
  }
  return [value, setValue];
}
