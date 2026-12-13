import { readBoundedFile } from "./utils/bounded-file.js";
import { prepareNote, renderNotePreview } from "./utils/note-preview.js";

const usage = "Usage: substack-mcp notes preview <note.md> [--url <https-url>] [--html]\nOffline. Prints private Note JSON or inert HTML. Does not fetch links, save a draft or publish. Both MCP Note tools publish immediately.";

export async function runNotes(args: string[], io = {
  out: (text: string) => console.log(text), error: (text: string) => console.error(text),
}): Promise<number> {
  if (["--help", "-h", "preview --help", "preview -h"].includes(args.join(" "))) {
    io.out(usage);
    return 0;
  }
  const fail = (code: string, message: string, extra = {}) => {
    io.error(JSON.stringify({ format_version: 1, ok: false, code, message, write_attempts: 0, ...extra }));
    return 2;
  };
  const [action, path, ...flags] = args;
  if (action !== "preview" || !path || path.startsWith("-")) return fail("invalid_arguments", usage);
  let url: string | undefined;
  let html = false;
  while (flags.length) {
    const flag = flags.shift();
    if (flag === "--html" && !html) html = true;
    else if (flag === "--url" && !url) {
      url = flags.shift();
      if (!url || url.length > 4096 || !URL.canParse(url)) return fail("invalid_url", usage);
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || /\s/.test(url)) return fail("invalid_url", usage);
    } else return fail("invalid_arguments", usage);
  }
  let body;
  try { body = await readBoundedFile(path, 1024 * 1024); }
  catch { return fail("invalid_input_file", "Choose a regular UTF-8 Markdown file up to 1 MiB."); }
  let note;
  try { note = prepareNote(body); }
  catch { return fail("conversion_failed", "Cannot convert this Note. Check Markdown structure and size."); }
  if (!note) return fail("empty_body", "Provide nonblank Note text.");
  const issues = note.conversion.unsupported_nodes;
  if (issues.length) return fail("unsupported_markdown", "Remove unsupported Markdown before publishing.",
    { unsupported_nodes: issues.slice(0, 100), unsupported_count: issues.length });
  io.out(html ? renderNotePreview(note.bodyJson.content, url) : JSON.stringify({
    format_version: 1, command: "notes preview", ok: true, write_attempts: 0, body_json: note.bodyJson,
    attachment_url: url ?? null, message: "Offline preview only. Both Note tools publish immediately. No card was fetched.",
  }, null, 2));
  return 0;
}
