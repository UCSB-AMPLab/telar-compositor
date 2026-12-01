/**
 * An index.md holding the stock welcome block followed by the author's own
 * text: import stores the text as the welcome body, the homepage
 * editor shows it, and a publish writes the text alone.
 *
 * @version v1.5.0-beta
 */

import { describe, it, expect } from "vitest";
import { isV130WelcomeLiquidBlock, splitWelcomeLiquidBlock, V183_WELCOME_BLOCK } from "~/lib/v130-ingest.server";
import { parseIndexMd } from "~/lib/import.server";
import { buildIndexMd, indexMdForPublish } from "~/lib/publish.server";

const BLOCK =
  "{% assign lang = site.data.languages[site.telar_language] | default: site.data.languages.en %}\n\n" +
  "{{ lang.index_page.welcome | default: site.data.languages.en.index_page.welcome | markdownify }}";
const BLOCK_LINE =
  "{% assign lang = site.data.languages[site.telar_language] | default: site.data.languages.en %}";
const WELCOME_V180 =
  "{{ lang.index_page.welcome | default: site.data.languages.en.index_page.welcome | markdownify }}";
const WELCOME_V130 = "{{ lang.index_page.welcome | markdownify }}";
const FRONT = "---\nlayout: index\ntitle: Home\n---\n\n";
const TEXT = "Our museum welcomes you.";

describe("the stock welcome block with the author's text after it", () => {
  it("is not the stock block", () => {
    expect(isV130WelcomeLiquidBlock(`${BLOCK}\n\n${TEXT}`)).toBe(false);
    expect(isV130WelcomeLiquidBlock(BLOCK)).toBe(true);
  });

  it("is read as the author's text, without the block", () => {
    expect(parseIndexMd(`${FRONT}${BLOCK}\n\n${TEXT}\n`).welcome_body).toBe(TEXT);
  });

  const landing = (welcome_body: string | null) => ({
    stories_heading: null,
    stories_intro: null,
    objects_heading: null,
    objects_intro: null,
    welcome_body,
  });

  it("publishes the edited text alone, without the block", () => {
    const out = indexMdForPublish(`${FRONT}${BLOCK}\n\n${TEXT}\n`, landing("Changed words."));
    expect(out).toBe(`---\nlayout: index\ntitle: Home\n---\n\nChanged words.`);
  });

  it("publishes the block alone when the author clears the text", () => {
    const out = indexMdForPublish(`${FRONT}${BLOCK}\n\n${TEXT}\n`, landing(""));
    expect(out.endsWith(BLOCK)).toBe(true);
  });

  it("keeps the file's body byte for byte when no welcome body is stored", () => {
    const body = `${BLOCK}\n\n${TEXT}`;
    const out = indexMdForPublish(`${FRONT}${body}\n`, landing(null));
    expect(out.endsWith(`\n\n${body}`)).toBe(true);
  });

  it("keeps the block when the stored welcome is exactly the block", () => {
    const out = indexMdForPublish(`${FRONT}${BLOCK}\n\n${TEXT}\n`, landing(BLOCK));
    expect(out.endsWith(`\n\n${BLOCK}`)).toBe(true);
    expect(out).not.toContain(TEXT);
  });

  it("writes only the text after the block when the stored welcome carries both", () => {
    const out = indexMdForPublish(`${FRONT}${BLOCK}\n\n${TEXT}\n`, landing(`${BLOCK}\n\nStored words.`));
    expect(out.endsWith("\n\nStored words.")).toBe(true);
    expect(out).not.toContain("assign lang");
    expect(out).not.toContain("markdownify");
  });

  it("writes only the text after the block on a first publish", () => {
    const out = buildIndexMd(landing(`${BLOCK}\n\nStored words.`));
    expect(out.endsWith("\n\nStored words.")).toBe(true);
    expect(out).not.toContain("assign lang");
  });

  it("writes the stock block on a first publish when there is no author text", () => {
    for (const stored of [null, "", "   ", BLOCK]) {
      const out = buildIndexMd(landing(stored));
      expect(out.endsWith(`\n\n${V183_WELCOME_BLOCK}`)).toBe(true);
    }
  });

  it("recognises the template's block as the stock block", () => {
    expect(isV130WelcomeLiquidBlock(V183_WELCOME_BLOCK)).toBe(true);
    expect(splitWelcomeLiquidBlock(V183_WELCOME_BLOCK)).toEqual({ block: V183_WELCOME_BLOCK, rest: "" });
    expect(splitWelcomeLiquidBlock(`${V183_WELCOME_BLOCK}\n\n${TEXT}`)?.rest).toBe(TEXT);
  });

  it("writes the stock block when the author clears a plain-text welcome", () => {
    const out = indexMdForPublish(`${FRONT}Plain words.\n`, landing(""));
    expect(out).toBe(`${FRONT}${V183_WELCOME_BLOCK}`);
  });

  it("keeps a plain-text body when no welcome body is stored", () => {
    const out = indexMdForPublish(`${FRONT}Plain words.\n`, landing(null));
    expect(out).toBe(`${FRONT}Plain words.`);
  });

  it("reads a CRLF file with the block and author text", () => {
    const crlf = `${FRONT}${BLOCK}\n\n${TEXT}\n`.replace(/\n/g, "\r\n");
    expect(parseIndexMd(crlf).welcome_body).toBe(TEXT);
  });

  describe("a home page with the stock block, an image and a paragraph", () => {
    const COMMENT =
      "<!--\n  EN: Default welcome content for this page comes from your language\n  pack. To replace it with your own, delete the line that follows.\n  ES: ...\n-->";
    const REST = "![](https://example.org/image.png)\n\nThis TELAR website allows visitors ...";
    const authorText = "Welcome to our site.\n\n" + REST;
    const v180 = `${BLOCK_LINE}\n${COMMENT}\n\n${WELCOME_V180}\n\n${REST}\n`;
    const v130 = `${BLOCK_LINE}\n${COMMENT}\n\n${WELCOME_V130}\n\n${REST}\n`;

    it("v1.8.0 welcome line: author text only", () => {
      const out = indexMdForPublish(`${FRONT}${v180}`, landing(authorText));
      expect(out).toBe(`---\nlayout: index\ntitle: Home\n---\n\n${authorText}`);
    });

    it("v1.3.0 welcome line: author text only", () => {
      const out = indexMdForPublish(`${FRONT}${v130}`, landing(authorText));
      expect(out).toBe(`---\nlayout: index\ntitle: Home\n---\n\n${authorText}`);
    });

    it("empty welcome: the block is kept", () => {
      const out = indexMdForPublish(`${FRONT}${v180}`, landing(null));
      expect(out).toBe(`${FRONT}${v180.trim()}`);
    });

    it("CRLF file: author text only", () => {
      const crlf = `${FRONT}${v180}`.replace(/\n/g, "\r\n");
      const out = indexMdForPublish(crlf, landing(authorText));
      expect(out).toBe(`---\nlayout: index\ntitle: Home\n---\n\n${authorText}`);
    });
  });
});
