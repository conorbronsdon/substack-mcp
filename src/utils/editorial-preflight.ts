// Editorial diagnostics use one-based top-level block numbers. Never echo a
// destination, paragraph, alt text, or arbitrary mark attributes in findings.
const messages = {
  missing_image_alt: "Review images without alternative text. Describe meaningful images and leave purely decorative ones empty.",
  review_link: "Check a missing, relative or unsupported link destination. Prefer absolute HTTP(S) or mailto links for email.",
  duplicate_link_marks: "One text run has multiple link marks. Check which destination the reader should open.",
  editorial_placeholder: "Check possible unfinished copy marked [TK], [TODO], [TBD] or [INSERT LINK].",
  nested_paywall: "Move the paywall out of nested content and verify the free preview in Substack.",
  footnote_pair: "Check footnote numbering. Each positive number should have one reference and one matching note.",
} as const;
type Code = keyof typeof messages;
type RecordNode = Record<string, unknown>;
const record = (v: unknown): v is RecordNode => !!v && typeof v === "object" && !Array.isArray(v);

function needsReview(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return true;
  if (/^#[^\s#]+$/.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password) return true;
    if (url.protocol === "mailto:") return !url.pathname;
    return url.protocol !== "https:" && url.protocol !== "http:";
  } catch { return true; }
}

export function editorialChecks() {
  const locations = new Map<Code, Set<number>>();
  const references = new Map<number, { anchors: number[]; notes: number[] }>();
  function flag(code: Code, block: number) {
    const blocks = locations.get(code) ?? new Set<number>();
    blocks.add(block);
    locations.set(code, blocks);
  }
  function visit(node: RecordNode, depth: number, block: number, inCode: boolean) {
    const attrs = record(node.attrs) ? node.attrs : {};
    if (node.type === "image2") {
      if (typeof attrs.alt !== "string" || !attrs.alt.trim()) flag("missing_image_alt", block);
      if (attrs.href != null && needsReview(attrs.href)) flag("review_link", block);
    }
    if (node.type === "text") {
      let links = 0;
      let code = inCode;
      if (Array.isArray(node.marks)) for (const mark of node.marks) {
        if (!record(mark)) continue;
        if (mark.type === "code") code = true;
        if (mark.type === "link") {
          links++;
          if (!record(mark.attrs) || needsReview(mark.attrs.href)) flag("review_link", block);
        }
      }
      if (links > 1) flag("duplicate_link_marks", block);
      if (!code && typeof node.text === "string" && /\[(?:TK|TODO|TBD|INSERT LINK)\]/i.test(node.text)) {
        flag("editorial_placeholder", block);
      }
    }
    if (node.type === "paywall" && depth !== 1) flag("nested_paywall", block);
    if (node.type === "footnote" || node.type === "footnoteAnchor") {
      const n = attrs.number;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return flag("footnote_pair", block);
      const pair = references.get(n) ?? { anchors: [], notes: [] };
      (node.type === "footnote" ? pair.notes : pair.anchors).push(block);
      references.set(n, pair);
    }
  }
  function finish(complete: boolean, add: (severity: "error" | "warning", code: string, message: string) => void) {
    if (complete) for (const { anchors, notes } of references.values()) {
      if (anchors.length !== 1 || notes.length !== 1) {
        for (const block of [...anchors, ...notes]) flag("footnote_pair", block);
      }
    }
    for (const [code, blocks] of locations) {
      const first = [...blocks].sort((a,b) => a-b).slice(0, 5);
      const extra = blocks.size > first.length ? " and " + (blocks.size - first.length) + " more" : "";
      const where = (blocks.size === 1 ? "Block " : "Blocks ") + first.join(", ") + extra;
      add(code === "nested_paywall" ? "error" : "warning", code, where + ". " + messages[code]);
    }
  }
  return { visit, finish };
}
