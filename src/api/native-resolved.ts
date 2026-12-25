import { randomUUID } from "node:crypto";
import { z } from "zod";
import { publicReadOrigin, type PublicReader } from "./public-reader.js";

/**
 * Editor nodes whose attributes come from public Substack data. Attribute names and fixed
 * values follow drafts and published posts found in public repositories; see
 * docs/draft-changes.md for what is copied, what is fixed and what is left out.
 * A plan stores the resolved node in its receipt, so apply never fetches again.
 */
export const MAX_POST_EMBEDS = 4;
export const MAX_MENTIONS = 8;
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const control = /[\p{Cc}\p{Zl}\p{Zp}\p{Cf}\p{Cs}]/u;
const name = z.string().min(1).max(500);
const prose = z.string().max(2_000);
export const handleInput = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

function publicUrl(value: string): boolean {
  if (/[\s\\\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !!publicReadOrigin(url.origin);
  } catch { return false; }
}
const imageUrl = z.string().max(2_048).refine(publicUrl);
const postPath = /^\/p\/([A-Za-z0-9_-]{1,200})\/?$/;
/** The post slug of a public `https://host/p/slug` URL, or undefined. */
export function postSlug(value: string): string | undefined {
  if (!publicUrl(value)) return;
  const url = new URL(value);
  return url.search || url.hash ? undefined : url.pathname.match(postPath)?.[1];
}
export const postUrlInput = z.string().max(2_048).refine(value => postSlug(value) !== undefined, "Public HTTPS post URL such as https://example.substack.com/p/example-post, without a query or fragment");

const byline = z.object({ id, name, bio: prose.nullable(), photo_url: imageUrl.nullable(), is_guest: z.boolean(), bestseller_tier: count.nullable() }).strict();
export const postEmbedNode = z.object({ type: z.literal("digestPostEmbed"), attrs: z.object({
  nodeId: z.string().uuid(), caption: prose, cta: z.null(), showBylines: z.literal(true), showDescription: z.literal(true),
  showImage: z.literal(true), size: z.literal("sm"), isEditorNode: z.literal(true), title: name,
  publishedBylines: z.array(byline).max(20), post_date: z.string().datetime({ offset: true }), cover_image: imageUrl.nullable(), cover_image_alt: z.null(),
  canonical_url: postUrlInput, section_name: name.nullable(), video_upload_id: z.string().uuid().nullable(), id,
  type: z.enum(["newsletter", "podcast"]), reaction_count: count, comment_count: count, publication_id: id, publication_name: name,
  publication_logo_url: imageUrl.nullable(), belowTheFold: z.literal(false), youtube_url: z.null(), show_links: z.null(), feed_url: z.null(),
}).strict() }).strict();
export const mentionNode = z.object({ type: z.literal("substack_mentions"), attrs: z.object({
  name: name.refine(value => !control.test(value) && value.trim() === value), id, type: z.literal("user"), url: z.null(), photo_url: imageUrl.nullable(), uuid: z.string().uuid(),
}).strict() }).strict();
export type PostEmbedNode = z.output<typeof postEmbedNode>;
export type MentionNode = z.output<typeof mentionNode>;
/** Validates strictly but publishes a one-line schema, so tool definitions stay small for clients. */
function compact<T>(schema: z.ZodType<T>): z.ZodType<T> {
  return z.record(z.string(), z.unknown()).refine(value => schema.safeParse(value).success, "Not a node this release creates") as unknown as z.ZodType<T>;
}
export const compactPostEmbed = compact<PostEmbedNode>(postEmbedNode);
export const compactMention = compact<MentionNode>(mentionNode);
export const resolvedNodes = z.array(compact<PostEmbedNode | MentionNode>(z.discriminatedUnion("type", [postEmbedNode, mentionNode]))).min(1).max(MAX_MENTIONS);

/** Public lookups a plan may need. No publication or reader session is involved. */
export interface NativeResolver {
  postEmbed(url: string): Promise<PostEmbedNode>;
  mention(handle: string): Promise<MentionNode>;
}

const publicPost = z.object({
  id, title: name, type: z.enum(["newsletter", "podcast"]), audience: z.literal("everyone"), canonical_url: postUrlInput, publication_id: id,
  post_date: z.string(), cover_image: z.string().nullish(), section_name: name.nullish(), video_upload_id: z.string().nullish(),
  truncated_body_text: z.string().nullish(), description: z.string().nullish(), reaction_count: count, comment_count: count,
  publishedBylines: z.array(z.object({
    id, name, bio: z.string().nullish(), photo_url: z.string().nullish(), is_guest: z.boolean(), bestseller_tier: count.nullish(),
    publicationUsers: z.array(z.object({ publication_id: id.nullish(), publication: z.object({ id: id.nullish(), name: z.string().nullish(), logo_url: z.string().nullish(),
      subdomain: z.string().nullish(), custom_domain: z.string().nullish() }).nullish() })).max(200).nullish(),
  })).max(20),
});
function shorten(value: string): string { return Array.from(value).slice(0, 1_000).join(""); }

/** Build the embed from a post's public JSON. Optional images, bios and labels may be null; any other missing or unfamiliar field throws. */
export function postEmbedFrom(raw: unknown, requested: string, nodeId = randomUUID()): PostEmbedNode {
  const post = publicPost.parse(raw);
  const publication = post.publishedBylines.flatMap(author => author.publicationUsers ?? [])
    .find(link => link.publication?.id === post.publication_id)?.publication;
  // A slug alone is not unique: the post must be on the requested host, or on another address of the same publication.
  const requestedHost = new URL(requested).hostname, canonicalHost = new URL(post.canonical_url).hostname;
  const hosts = [publication?.subdomain && `${publication.subdomain}.substack.com`.toLowerCase(), publication?.custom_domain?.toLowerCase()];
  if (postSlug(post.canonical_url) !== postSlug(requested) ||
      (requestedHost !== canonicalHost && !(hosts.includes(requestedHost) && hosts.includes(canonicalHost)))) throw new Error("A different post was returned");
  return postEmbedNode.parse({ type: "digestPostEmbed", attrs: {
    nodeId, caption: shorten(post.truncated_body_text || post.description || ""), cta: null, showBylines: true, showDescription: true,
    showImage: true, size: "sm", isEditorNode: true, title: post.title,
    publishedBylines: post.publishedBylines.map(author => ({ id: author.id, name: author.name, bio: author.bio == null ? null : shorten(author.bio),
      photo_url: author.photo_url ?? null, is_guest: author.is_guest, bestseller_tier: author.bestseller_tier ?? null })),
    post_date: post.post_date, cover_image: post.cover_image ?? null, cover_image_alt: null, canonical_url: post.canonical_url,
    section_name: post.section_name ?? null, video_upload_id: post.video_upload_id ?? null, id: post.id, type: post.type,
    reaction_count: post.reaction_count, comment_count: post.comment_count, publication_id: post.publication_id,
    publication_name: publication?.name, publication_logo_url: publication?.logo_url ?? null,
    belowTheFold: false, youtube_url: null, show_links: null, feed_url: null,
  } });
}

export function nativeResolver(reader: Pick<PublicReader, "getPostJson" | "getProfile">): NativeResolver {
  return {
    postEmbed: async url => postEmbedFrom(await reader.getPostJson({ url }), url),
    mention: async handle => {
      const profile = await reader.getProfile({ handle });
      if (profile.handle.toLowerCase() !== handle.toLowerCase()) throw new Error("A different profile was returned");
      return mentionNode.parse({ type: "substack_mentions", attrs: { name: profile.name?.trim(), id: profile.id, type: "user", url: null, photo_url: profile.photo_url, uuid: randomUUID() } });
    },
  };
}
