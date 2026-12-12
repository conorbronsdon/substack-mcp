import { convertMarkdown, type PMNode } from "./markdown-to-prosemirror.js";

/** Local conversion shared with both public Note tools. Callers must reject diagnostics. */
export function prepareNote(body: string) {
  if (!body.trim()) return null;
  const conversion = convertMarkdown(body, "note");
  const bodyJson = {
    type: "doc" as const,
    attrs: { schemaVersion: "v1" as const },
    content: conversion.document.content,
  };
  return { conversion, bodyJson };
}

function escape(value: unknown) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

// Links and images are inert, including when the local HTML is opened while online.
function render(node: PMNode): string {
  const content = node.content?.map(render).join("") ?? "";
  switch (node.type) {
    case "text": {
      let text = escape(node.text);
      for (const mark of node.marks ?? []) {
        switch (mark.type) {
          case "bold": text = "<strong>" + text + "</strong>"; break;
          case "italic": text = "<em>" + text + "</em>"; break;
          case "strikethrough": text = "<s>" + text + "</s>"; break;
          case "code": text = "<code>" + text + "</code>"; break;
          case "link": text = "<u>" + text + "</u> <small>(" + escape(mark.attrs?.href) + ")</small>"; break;
        }
      }
      return text;
    }
    case "paragraph": return "<p>" + content + "</p>";
    case "heading": return "<h2>" + content + "</h2>";
    case "blockquote": return "<blockquote>" + content + "</blockquote>";
    case "hard_break": return "<br>";
    case "horizontal_rule": return "<hr>";
    case "code_block": return "<pre><code>" + content + "</code></pre>";
    case "bullet_list": return "<ul>" + content + "</ul>";
    case "ordered_list": return '<ol start="' + escape(node.attrs?.order ?? 1) + '">' + content + "</ol>";
    case "list_item": return "<li>" + content + "</li>";
    case "captionedImage": return "<figure>" + content + "</figure>";
    case "image2": return "<small>Image · " + escape(node.attrs?.src) +
      (node.attrs?.href ? " → " + escape(node.attrs.href) : "") + "</small>";
    case "caption": return "<figcaption>" + content + "</figcaption>";
    default: return content;
  }
}

export function renderNotePreview(content: PMNode[], url?: string) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline Note preview</title>
<style>
body{max-width:36rem;margin:3rem auto;padding:0 1rem;font:1.1rem/1.55 system-ui;color:#20242b;background:#faf9f5;overflow-wrap:anywhere}
header{font-size:.9rem;color:#854307;font-weight:650}
article{margin:1rem 0;padding:1.2rem 1.5rem;border:1px solid #d6d3ce;border-radius:1rem;background:white}
article>:first-child{margin-top:0}article>:last-child{margin-bottom:0}
small,footer{font-size:.9rem;color:#525b65}u{color:#155d88}
blockquote{border-left:.2rem solid #a64614;margin:1rem 0;padding-left:1rem}
figure,aside,pre{margin:1rem 0;background:#f5f5f4;padding:.8rem;border-radius:.5rem}
pre{white-space:pre-wrap}figcaption{font-size:.9rem}
</style></head><body><main>
<header>Offline Note preview · Unpublished</header>
<article>${content.map(render).join("")}${url ? "<aside>Link card · " + escape(url) + "</aside>" : ""}</article>
<footer>Approximate layout. No links, images or cards were fetched. Both Note tools publish immediately.</footer>
</main></body></html>`;
}
