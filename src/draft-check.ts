import { readBoundedFile } from "./utils/bounded-file.js";
import { convertMarkdown } from "./utils/markdown-to-prosemirror.js";
import { preflightBody } from "./utils/draft-preflight.js";

const usage = "Usage: substack-mcp drafts check <post.md> [--strict]\nOffline Markdown body review only. No Substack account, network calls or file writes. Exit 1 on unsupported Markdown or errors, and also on warnings with --strict. Exit 2 for invalid input.";

export async function checkFile(args: string[], io: { out(value: string): void; error(value: string): void }) {
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) { io.out(usage); return 0; }
  const result = { format_version: 1, command: "drafts check", write_attempts: 0 };
  const invalid = (code: string, message: string) => {
    io.error(JSON.stringify({ ...result, ok: false, code, message }));
    return 2;
  };
  const [path, flag] = args;
  if (!path || path.startsWith("-") || args.length > 2 || (flag !== undefined && flag !== "--strict")) {
    return invalid("invalid_arguments", usage);
  }
  let body;
  try { body = await readBoundedFile(path, 1024 * 1024); }
  catch { return invalid("invalid_input_file", "Choose a regular UTF-8 Markdown file up to 1 MiB."); }
  if (!body.trim()) return invalid("empty_body", "Provide nonblank Markdown.");
  let conversion;
  try { conversion = convertMarkdown(body); }
  catch { return invalid("conversion_failed", "Check Markdown structure and size, including the 200,000 character limit."); }
  const { counts, findings, checks_passed } = preflightBody(JSON.stringify(conversion.document));
  const strict = flag === "--strict";
  const ok = checks_passed && !conversion.unsupported_nodes.length && !(strict && findings.length);
  io.out(JSON.stringify({
    ...result, ok, strict, counts, findings, unsupported_nodes: conversion.unsupported_nodes,
    limitations: "Body only. Review title, audience, links, embeds and rendering in Substack. No publication was accessed.",
  }, null, 2));
  return ok ? 0 : 1;
}
