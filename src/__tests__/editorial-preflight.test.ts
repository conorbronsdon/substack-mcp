import { afterEach, describe, expect, it, vi } from "vitest";
import { preflightDraft } from "../utils/draft-preflight.js";
import { convertMarkdown } from "../utils/markdown-to-prosemirror.js";

const text = (value: string, marks: unknown[] = []) => ({ type: "text", text: value, marks });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const link = (href: unknown) => ({ type: "link", attrs: { href } });
const image = (alt: unknown, href: unknown = null) => ({ type: "image2", attrs: { alt, src: "https://substackcdn.com/example.jpg", href } });
const note = (type: string, number: number) => ({ type, attrs: { number } });
function review(...content: unknown[]) {
  return preflightDraft({ id: 42, draft_title: "Example", audience: "everyone",
    draft_body: JSON.stringify({ type: "doc", content }) }, 42);
}
afterEach(() => vi.unstubAllGlobals());

describe("editorial preflight", () => {
  it("identifies incomplete copy by block without echoing text or opening links", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const result = review(paragraph(text("Intro")),
      paragraph(text("Private [TK] example", [link("/example-private"), link("https://example.com")])),
      paragraph(text("Other [insert link] example")), image(" ", "/example-private"));
    expect(result.checks_passed).toBe(true);
    expect(result.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "review_link", message: expect.stringContaining("Blocks 2, 4.") }),
      expect.objectContaining({ code: "duplicate_link_marks", message: expect.stringContaining("Block 2.") }),
      expect.objectContaining({ code: "missing_image_alt", message: expect.stringContaining("Block 4.") }),
      expect.objectContaining({ code: "editorial_placeholder", message: expect.stringContaining("Blocks 2, 3.") }),
    ]));
    expect(JSON.stringify(result)).not.toContain("example-private");
    expect(JSON.stringify(result)).not.toContain("Private [TK]");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([undefined, null, "", "#", "mailto:", "example.com", "/relative", "file:///example"])
  ("flags link destinations requiring editor review (%#)", href => {
    expect(review(paragraph(text("Example", [link(href)]))).findings.map(f => f.code)).toContain("review_link");
  });

  it("leaves code, ordinary brackets, valid links and described images alone", () => {
    const result = review(
      { type: "code_block", content: [text("[TODO]")] }, { type: "codeBlock", content: [text("[TBD]")] },
      paragraph(text("[TK]", [{ type: "code" }]), text("TODO [example]")),
      ...["https://example.com", "http://example.com", "mailto:editor@example.com", "#chapter"].map(href =>
        paragraph(text("Example", [link(href)]))),
      image("A green notebook", "https://example.com"),
    );
    expect(result.findings).toEqual([]);
  });

  it("counts a duplicate reference and missing definition without reporting good pairs", () => {
    const result = review(paragraph(note("footnoteAnchor", 1)), note("footnote", 1),
      paragraph(note("footnoteAnchor", 2), note("footnoteAnchor", 2)), note("footnote", 2),
      paragraph(note("footnoteAnchor", 3)), note("footnote", 4));
    expect(result.findings.find(f => f.code === "footnote_pair")?.message).toContain("Blocks 3, 4, 5, 6.");
    const native = convertMarkdown("A claim[^a].\n\n[^a]: Supporting evidence.");
    expect(review(...native.document.content).findings).toEqual([]);
  });

  it("does not infer unpaired notes from a truncated scan", () => {
    const nodes = Array.from({ length: 10_001 }, () => paragraph());
    const result = review(...nodes, paragraph(note("footnoteAnchor", 2)));
    expect(result.counts.complete).toBe(false);
    expect(result.findings.map(f => f.code)).not.toContain("footnote_pair");
  });

  it("bounds locations and treats a nested paywall as a structural error", () => {
    const result = review(...Array.from({ length: 15 }, () => paragraph(text("[TBD]"))),
      { type: "blockquote", content: [{ type: "paywall" }] });
    expect(result.findings.find(f => f.code === "editorial_placeholder")?.message).toContain("Blocks 1, 2, 3, 4, 5 and 10 more.");
    expect(result.findings.find(f => f.code === "nested_paywall")?.severity).toBe("error");
    expect(result.checks_passed).toBe(false);
    expect(review(paragraph(text("Intro")), { type: "paywall" }, paragraph(text("Body"))).findings).toEqual([]);
  });
});
