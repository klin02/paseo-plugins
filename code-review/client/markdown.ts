// What stands for an image that says nothing of itself.
const unnamed = "image";

// Shows as nothing, and has what's on its sides start nothing together.
const joiner = "\u2060";

// Code, in which nothing's an image: fenced, up to a fence like the one it starts with, or the end, or
// in a line, up to as many backticks as it starts with.
const fenced =
  "^ {0,3}(?<fence>`{3,}|~{3,})[^\\n]*(?:\\n(?! {0,3}\\k<fence>)[^\\n]*)*(?:\\n {0,3}\\k<fence>)?";

const inLine = "(?<!`)(?<ticks>`+)(?!`)[^]*?[^`]\\k<ticks>(?!`)";

// A link of an image alone, but for where it goes, and an image up to its text, or all of that where it
// says nothing.
const linked = "\\[!\\[(?<linked>[^[\\]]*)\\]\\([^()]*\\)\\](?=\\()";
const image = "(?<![\\\\!])!\\[(?<unsaid>\\s*\\])?";

// The attributes of an HTML tag, and one that's an image, as GitHub writes those pasted into it, after
// the start of a link of that alone, where it's in one.
const value = "\"[^\"]*\"|'[^']*'|[^\\s\"'=<>`]+";
const attributes = `(?:\\s+[\\w:.-]+(?:\\s*=\\s*(?:${value}))?)*\\s*`;
const tag = `<img${attributes}\\/?>`;
const pasted = `(?<link><a${attributes}>\\s*(?=${tag}\\s*<\\/a\\s*>))?(?<pasted>${tag})`;

const images = new RegExp(`${fenced}|${inLine}|${linked}|${image}|${pasted}`, "gimu");

const attribute = new RegExp(`\\s(?<name>[\\w:.-]+)\\s*=\\s*(?<value>${value})`, "gu");

// What an image can start with, though it's not found here, as Paseo's Markdown writes a comment's HTML
// as Markdown before it shows it: an exclamation mark, or an entity of one, which HTML code has read,
// before a bracket, or what can leave one there, as a link or a comment in HTML, or an entity, and an
// image's tag.
const starts = /!(?=[[<&])|&(?:#0*33|#x0*21|excl);|<(?=img)/giu;

function said(text: string | undefined): string {
  return text === undefined || text.trim() === "" ? unnamed : text;
}

// The attributes of the HTML tag that have a value, by their names.
function attributesOf(found: string): Map<string, string> {
  const having = new Map<string, string>();

  for (const [, name, quoted] of found.matchAll(attribute)) {
    having.set(String(name).toLowerCase(), String(quoted).replaceAll(/^["']|["']$/gu, ""));
  }

  return having;
}

// A link to the image of the HTML tag, or what it says, in a link already, or where it's of none.
function pastedLink(found: string, link: string | undefined): string {
  const having = attributesOf(found);
  const source = having.get("src");
  const text = said(having.get("alt")).replaceAll(/[[\]\\]/gu, "\\$&");

  return source === undefined || link !== undefined
    ? `${link ?? ""}${text}`
    : `[${text}](<${source.replaceAll(/[<>\r\n]/gu, encodeURIComponent)}>)`;
}

// What takes the place of what the pattern found: a link to the image it's of, or of the link, or
// what's found, where it's code.
function linkFor({ 0: found, groups = {} }: RegExpExecArray): string {
  const { linked: text, link, pasted: html, unsaid } = groups;

  if (html !== undefined) {
    return pastedLink(html, link);
  }

  if (text !== undefined) {
    return `[${said(text)}]`;
  }

  if (found.startsWith("![")) {
    return unsaid === undefined ? "[" : `[${unnamed}]`;
  }

  return found;
}

// The Markdown with a link to each image in place of it, or where the image is all of a link, that
// link, so that nothing's loaded from anywhere as it shows, which would tell whoever wrote it who's
// reading it, and from where. Code stays as it is, but that nothing in it can be taken for an image,
// though it's wrongly taken for code here.
export function withoutImages(markdown: string): string {
  let end = 0;
  let shown = "";

  for (const found of markdown.matchAll(images)) {
    shown += markdown.slice(end, found.index) + linkFor(found);
    end = found.index + found[0].length;
  }

  return (shown + markdown.slice(end)).replaceAll(starts, `$&${joiner}`);
}
