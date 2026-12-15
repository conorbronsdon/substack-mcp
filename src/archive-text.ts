import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

const skip = new Set(["script", "style", "noscript", "template", "iframe", "object", "svg", "canvas", "audio", "video", "head", "title"]);
const inline = new Set(["a", "b", "strong", "i", "em", "s", "span", "u", "code", "small", "sub", "sup", "mark", "del", "ins", "abbr"]);

/** One body is too large or too deeply nested to index. Callers treat it as unavailable text. */
export class ArchiveLimitError extends Error {
  constructor() { super("Archive body exceeds structure limits"); this.name = "ArchiveLimitError"; }
}

/** Decode entities and join inline runs without interpreting attributes or fetching content. */
export function archiveText(html: string): string | null {
  const chunks: string[] = [];
  let count = 0;
  function visit(node: DefaultTreeAdapterTypes.ChildNode, depth: number) {
    if (++count > 100_000 || depth > 200) throw new ArchiveLimitError();
    if ("value" in node) {
      chunks.push(node.value);
      return;
    }
    if (!("tagName" in node) || skip.has(node.tagName) ||
      node.attrs.some(a => a.name === "hidden" || (a.name === "aria-hidden" && a.value.toLowerCase() === "true"))) return;
    const boundary = !inline.has(node.tagName);
    if (boundary) chunks.push(" ");
    for (const child of node.childNodes) visit(child, depth + 1);
    if (boundary) chunks.push(" ");
  }
  for (const child of parseFragment(html).childNodes) visit(child, 0);
  return chunks.join("").replace(/\s+/g, " ").trim() || null;
}
