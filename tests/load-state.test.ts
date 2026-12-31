/**
 * The rules of the load counter: which state the figures give, which notice a
 * change of state gives, and how a median is read from grouped save times.
 *
 * @version v1.6.0-beta
 */

import { describe, expect, it } from "vitest";
import {
  BUSY_AT,
  HOUR_MS,
  MINUTE_MS,
  REFUSALS_BEGAN,
  SAVES_FOR_SLOW,
  TESTED,
  medianOf,
  messageFor,
  nextState,
  noticeText,
  roundSaveMs,
  toldAfter,
  type LastSent,
  type LoadFigures,
  type LoadState,
} from "../workers/load-state";

const NOW = Date.UTC(2031, 0, 10, 12);
const quiet: LoadFigures = { editing: 0, lastRefusedAt: null, saveMs: null, saves: 0 };

/** Plays states a minute apart from `NOW` and lists the notices, as minute:kind. */
function play(states: Array<[minute: number, state: LoadState]>): string[] {
  let told: LoadState = "normal";
  const sent: LastSent = {};
  const out: string[] = [];
  const end = states[states.length - 1][0];
  let state: LoadState = "normal";
  for (let minute = 0; minute <= end; minute++) {
    state = states.find(([at]) => at === minute)?.[1] ?? state;
    const now = NOW + minute * MINUTE_MS;
    const message = messageFor(told, state, sent, now);
    if (message) {
      sent[message] = now;
      out.push(`${minute}:${message}`);
    }
    told = toldAfter(told, state, message);
  }
  return out;
}

describe("nextState", () => {
  it("199 is normal, 200 is busy", () => {
    expect(BUSY_AT).toBe(200);
    expect(nextState({ ...quiet, editing: 199 }, NOW)).toBe("normal");
    expect(nextState({ ...quiet, editing: 200 }, NOW)).toBe("busy");
  });

  it("one refusal is refusing work for 10 minutes and not after", () => {
    const view = { ...quiet, lastRefusedAt: NOW };
    expect(nextState(view, NOW)).toBe("refusing");
    expect(nextState(view, NOW + 10 * MINUTE_MS - 1)).toBe("refusing");
    expect(nextState(view, NOW + 10 * MINUTE_MS)).toBe("normal");
    expect(nextState({ ...view, editing: 250 }, NOW + 10 * MINUTE_MS)).toBe("busy");
  });

  it("refusing work comes before busy", () => {
    expect(nextState({ ...quiet, editing: 400, lastRefusedAt: NOW }, NOW)).toBe("refusing");
  });

  it("slow saving is busy, once enough saves show it", () => {
    const slow = { ...quiet, saveMs: 501, saves: SAVES_FOR_SLOW };
    expect(nextState(slow, NOW, 500)).toBe("busy");
    expect(nextState({ ...slow, saveMs: 500 }, NOW, 500)).toBe("normal");
    expect(nextState({ ...slow, saves: SAVES_FOR_SLOW - 1 }, NOW, 500)).toBe("normal");
    expect(nextState(slow, NOW, null)).toBe("normal");
  });
});

describe("messageFor", () => {
  it("sends one message on entering busy, one on entering and one on leaving refusing work", () => {
    expect(play([[1, "busy"], [30, "normal"], [40, "normal"]])).toEqual(["1:busy"]);
    expect(play([[1, "refusing"], [30, "normal"], [40, "normal"]])).toEqual([
      "1:refusing",
      "30:refusing_ended",
    ]);
    expect(play([[1, "busy"], [5, "refusing"], [30, "busy"], [50, "normal"]])).toEqual([
      "1:busy",
      "5:refusing",
      "30:refusing_ended",
    ]);
  });

  it("sends a state's message at most once an hour while it flaps", () => {
    const flapping = Array.from({ length: 150 }, (_, i): [number, LoadState] => [
      i,
      i % 2 ? "normal" : "busy",
    ]);
    expect(play(flapping)).toEqual(["0:busy", "60:busy", "120:busy"]);

    const refusals = Array.from({ length: 13 }, (_, i): [number, LoadState] => [
      i * 10,
      i % 2 ? "normal" : "refusing",
    ]);
    expect(play(refusals)).toEqual([
      "0:refusing",
      "10:refusing_ended",
      "60:refusing",
      "70:refusing_ended",
      "120:refusing",
    ]);
  });

  it("sends a held end once the hour is over, so that the last notice is true", () => {
    expect(play([[0, "refusing"], [55, "normal"], [61, "refusing"], [75, "normal"], [130, "normal"]])).toEqual([
      "0:refusing",
      "55:refusing_ended",
      "61:refusing",
      "115:refusing_ended",
    ]);
  });

  it("sends no end for a beginning that was not sent", () => {
    expect(play([[0, "refusing"], [10, "normal"], [20, "refusing"], [35, "normal"], [200, "normal"]])).toEqual([
      "0:refusing",
      "10:refusing_ended",
    ]);
  });

  it("allows the same message again at exactly one hour", () => {
    expect(messageFor("normal", "busy", { busy: NOW }, NOW + HOUR_MS - 1)).toBeNull();
    expect(messageFor("normal", "busy", { busy: NOW }, NOW + HOUR_MS)).toBe("busy");
  });
});

describe("noticeText", () => {
  const url = "https://compositor.example/";

  it("names the figures and links to the load page", () => {
    const text = noticeText("busy", "busy", { ...quiet, editing: 212 }, url);
    expect(text).toContain("212 people are editing");
    expect(text).toContain(String(TESTED));
    expect(text).toContain("<https://compositor.example/r/load|Open System load>");
  });

  it("gives the save time when slow saving is the reason", () => {
    const text = noticeText("busy", "busy", { ...quiet, editing: 1, saveMs: 900, saves: 50 }, url);
    expect(text).toContain("900 ms");
    expect(text).toContain("1 person is editing");
  });

  it("says when refusals began in tests, and whether the end leaves it busy", () => {
    const view = { ...quiet, editing: 240 };
    expect(noticeText("refusing", "refusing", view, url)).toContain(
      `between ${REFUSALS_BEGAN[0]} and ${REFUSALS_BEGAN[1]}`,
    );
    expect(noticeText("refusing_ended", "busy", view, url)).toContain("still busy");
    expect(noticeText("refusing_ended", "normal", view, url)).not.toContain("busy");
  });

  it("carries no link without an address", () => {
    expect(noticeText("busy", "busy", quiet, undefined)).not.toContain("<");
  });
});

describe("save times", () => {
  it("rounds to two significant digits", () => {
    expect([0, 7.4, 63, 104, 105, 1449].map(roundSaveMs)).toEqual([0, 7, 63, 100, 110, 1400]);
  });

  it("reads a median from grouped values", () => {
    expect(medianOf([])).toBeNull();
    expect(medianOf([{ ms: 40, n: 1 }])).toBe(40);
    expect(medianOf([{ ms: 900, n: 1 }, { ms: 40, n: 3 }, { ms: 50, n: 1 }])).toBe(40);
    expect(medianOf([{ ms: 40, n: 1 }, { ms: 50, n: 1 }])).toBe(45);
  });
});
