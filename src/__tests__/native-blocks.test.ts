import { describe, expect, it } from "vitest";
import { blockInserts, insertNativeBlocks, nativeNode, rootContentSpans, type BlockInserts } from "../api/native-blocks.js";

// Synthetic draft: a linked paragraph with a footnote, a paywall, and opaque nodes
// standing in for shapes this release does not create.
const body = ' {\n "type":"doc","content":[' +
  '{"type":"paragraph","content":[{"type":"text","text":"Intro with "},{"type":"text","marks":[{"type":"link","attrs":{"href":"https://example.com/a"}}],"text":"a link"},{"type":"footnoteAnchor","attrs":{"number":1}}]},' +
  '{"type":"footnote","attrs":{"number":1},"content":[{"type":"paragraph","content":[{"type":"text","text":"Note"}]}]},' +
  '{"type":"paywall"},' +
  '{"type":"opaque_embed","attrs":{"id":9999999999999999999,"caption":"untouched"}},' +
  '{"type":"paragraph","content":[{"type":"opaque_inline","attrs":{"label":"@example"}},{"type":"text","text":" closing \\u0074ext \\"]},{ 👋"}]}' +
  ']}\n';
const yt = '{"type":"youtube2","attrs":{"videoId":"exampleVid1"}}';
const button = '{"type":"button","attrs":{"url":"https://example.com/subscribe","text":"Subscribe"}}';
const youtube = { type: "youtube", video_id: "exampleVid1" } as const;
const cta = { type: "button", text: "Subscribe", url: "https://example.com/subscribe" } as const;
const run = (source: string | null, inserts: BlockInserts) => insertNativeBlocks(source, blockInserts.parse(inserts), 2_000_000);

describe("typed native blocks", () => {
  it("maps validated inputs to the known attributes only", () => {
    expect(nativeNode(youtube)).toEqual({ type: "youtube2", attrs: { videoId: "exampleVid1" } });
    expect(nativeNode(cta)).toEqual({ type: "button", attrs: { url: "https://example.com/subscribe", text: "Subscribe" } });
  });
  it.each([
    { type: "youtube", video_id: "https://www.youtube.com/watch?v=exampleVid1" },
    { ...cta, url: "https://example.com/" + "\u754c".repeat(300) },
    { ...cta, text: "One\u2028Two" }, { ...cta, text: "Read\u202e" },
    { ...cta, url: "https:example.com" }, { ...cta, url: "https://example.com\\path" },
    { type: "youtube", video_id: "short" }, { type: "youtube", video_id: "exampleVid1", start: 10 },
    { type: "youtube", url: "https://youtu.be/exampleVid1" },
    { type: "button", text: "Go", url: "http://example.com" },
    { type: "button", text: "Go", url: "javascript:alert(1)" },
    { type: "button", text: "Go", url: "https://user:pass@example.com" },
    { type: "button", text: "Go", url: "https://example.com/a b" },
    { type: "button", text: "Go", url: "/relative" },
    { type: "button", text: "", url: "https://example.com" },
    { type: "button", text: "Two\nlines", url: "https://example.com" },
    { type: "button", text: " padded", url: "https://example.com" },
    { type: "button", text: "x".repeat(201), url: "https://example.com" },
    { type: "button", text: "Go", url: "https://example.com", action: "subscribe" },
    { type: "embedded_post", url: "https://example.substack.com/p/post" },
    { type: "mention", name: "example" },
    { type: "post", url: "http://example.substack.com/p/post" }, { type: "post", url: "https://example.substack.com/p/post?utm=1" },
    { type: "post", url: "https://example.substack.com/p/post#comments" }, { type: "post", url: "https://example.substack.com/archive" },
    { type: "post", url: "https://user:pass@example.substack.com/p/post" }, { type: "post", url: "https://127.0.0.1/p/post" },
    { type: "post", url: "https://example.substack.com/p/post", title: "Invented" },
    { type: "youtube2", attrs: { videoId: "exampleVid1" } },
  ])("rejects unsupported or unverified shape %j", block => {
    expect(blockInserts.safeParse([{ index: 0, block }]).success).toBe(false);
  });
  it.each([[[]], [Array.from({ length: 17 }, () => ({ index: 0, block: youtube }))], [[{ index: -1, block: youtube }]],
    [[{ index: 1.5, block: youtube }]], [[{ index: 10_001, block: youtube }]], [[{ index: 0, block: youtube, extra: true }]]])("rejects malformed insert lists (%#)", inserts => {
    expect(blockInserts.safeParse(inserts).success).toBe(false);
  });
});

describe("inserting native blocks", () => {
  it("refuses nested paywalls and normalizes the saved URL and preview", () => {
    const inserts = [{ index: 0, block: { ...cta, url: "https://EXAMPLE.com:443/a/../b" } }];
    const doc = (child: object) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [child] }] });
    expect(run(doc({ type: "paywall" }), inserts)).toBeUndefined();
    const result = run(doc({ type: "text", text: "a\u202eb" + "x".repeat(100000) }), inserts)!;
    expect(result.previews[0].next.text).toMatch(/^a b/);
    expect(result.previews[0].node.attrs).toMatchObject({ url: "https://example.com/b" });
    expect(JSON.parse(result.updated).content[0]).toEqual(result.previews[0].node);
  });
  it("splices new nodes and keeps every other byte, mark, paywall and opaque node", () => {
    const result = run(body, [{ index: 3, block: youtube }, { index: 5, block: cta }, { index: 0, block: cta }])!;
    const expected = body
      .replace('[{"type":"paragraph"', () => `[${button},{"type":"paragraph"`)
      .replace('{"type":"opaque_embed"', () => `${yt},{"type":"opaque_embed"`)
      .replace(/\]\}\n$/, () => `,${button}]}\n`);
    expect(result.updated).toBe(expected);
    expect(result.updated).toContain("9999999999999999999");
    expect(result.updated).toContain("\\u0074ext");
    const types = JSON.parse(result.updated).content.map((node: { type: string }) => node.type);
    expect(types).toEqual(["button", "paragraph", "footnote", "paywall", "youtube2", "opaque_embed", "paragraph", "button"]);
  });
  it("previews each insertion with its paywall side and bounded neighbors, in input order", () => {
    const { previews } = run(body, [{ index: 3, block: youtube }, { index: 2, block: cta }, { index: 0, block: cta }, { index: 5, block: youtube }])!;
    expect(previews).toEqual([
      { index: 3, node: { type: "youtube2", attrs: { videoId: "exampleVid1" } }, paywall: "after_paywall",
        previous: { type: "paywall", text: "" }, next: { type: "opaque_embed", text: "" } },
      { index: 2, node: { type: "button", attrs: { url: "https://example.com/subscribe", text: "Subscribe" } }, paywall: "before_paywall",
        previous: { type: "footnote", text: "Note" }, next: { type: "paywall", text: "" } },
      { index: 0, node: expect.objectContaining({ type: "button" }), paywall: "before_paywall",
        previous: { type: null, text: "" }, next: { type: "paragraph", text: "Intro with a link" } },
      { index: 5, node: expect.objectContaining({ type: "youtube2" }), paywall: "after_paywall",
        previous: { type: "paragraph", text: ' closing text "]},{ 👋' }, next: { type: null, text: "" } },
    ]);
  });
  it("keeps the input order of several blocks at one position", () => {
    const { updated } = run(body, [{ index: 2, block: cta }, { index: 2, block: youtube }])!;
    expect(updated).toBe(body.replace('{"type":"paywall"}', () => `${button},${yt},{"type":"paywall"}`));
  });
  it("bounds neighbor text without splitting surrogate pairs", () => {
    const long = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a" + "👋".repeat(40) }] }] });
    const { previews } = run(long, [{ index: 1, block: youtube }, { index: 0, block: youtube }])!;
    expect(previews[0].previous.text).toBe("👋".repeat(24));
    expect(previews[1].next.text).toBe("a" + "👋".repeat(23));
    expect(previews[1].paywall).toBe("no_paywall");
  });
  it("reports multiple paywalls instead of choosing a side", () => {
    const source = '{"type":"doc","content":[{"type":"paywall"},{"type":"paywall"}]}';
    expect(run(source, [{ index: 1, block: youtube }])!.previews[0].paywall).toBe("multiple_paywalls");
  });
  it("inserts into an empty content array and decodes escaped root keys", () => {
    expect(run('{"type":"doc","content":[ ]}', [{ index: 0, block: youtube }])!.updated).toBe(`{"type":"doc","content":[${yt} ]}`);
    const escaped = '{"cont\\u0065nt":[{"type":"paragraph"}],"type":"doc","attrs":{"content":[1]}}';
    expect(run(escaped, [{ index: 1, block: cta }])!.updated).toBe(`{"cont\\u0065nt":[{"type":"paragraph"},${button}],"type":"doc","attrs":{"content":[1]}}`);
  });
  it.each([
    [body, 1], // would separate a footnote from its paragraph
    [body, 6], // past the end
    [null, 0], ["", 0], ['{"type":"note","content":[]}', 0], ['{"type":"doc"}', 0], ['{"type":"doc","content":{}}', 0],
  ] as const)("refuses unsafe positions and unsupported documents (%#)", (source, index) => {
    expect(run(source, [{ index, block: youtube }])).toBeUndefined();
  });
  it.each([
    "{", '{"type":"doc","content":[1]}', '{"type":"doc","content":[{"content":[]}]}',
    '{"type":"doc","content":[],"content":[{"type":"paragraph"}]}',
    JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: "text" }] }),
  ])("throws for malformed or ambiguous documents %s", source => {
    expect(() => run(source, [{ index: 0, block: youtube }])).toThrow();
  });
  it("refuses a result over the body limit", () => {
    expect(insertNativeBlocks(body, blockInserts.parse([{ index: 0, block: youtube }]), body.length + 10)).toBeUndefined();
  });
  it("locates root content spans while skipping nested strings and containers", () => {
    const source = ' { "attrs" : { "content" : ["]"] } , "content" : [ {"a":"}"} , 12 ,"x" ] , "type":"doc" } ';
    const { elements } = rootContentSpans(source);
    expect(elements.map(([start, end]) => source.slice(start, end))).toEqual(['{"a":"}"}', "12", '"x"']);
  });
});
