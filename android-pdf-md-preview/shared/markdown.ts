export type PreviewSegment = { kind: "text"; text: string } | { kind: "link"; source: string; alt: string; label: string; markup: string } | { kind: "image"; source: string; alt: string; svg: boolean };
export type ParsedMarkdown = { segments: PreviewSegment[]; hasSvg: boolean; hasDocumentLink: boolean; definitions: string };

const MAX_LENGTH = 512 * 1024;
const MAX_IMAGES = 64;
const MAX_CANDIDATES = 512;
const unescape = (value: string) => value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1").replace(/&(?:amp|quot|apos|lt|gt|#(\d+)|#x([\da-f]+));/gi, (entity, decimal, hex) => {
  if (decimal || hex) {
    const point = Number.parseInt(decimal || hex, hex ? 16 : 10);
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  }
  return ({ "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">" } as Record<string, string>)[entity.toLowerCase()] ?? entity;
});
const labelKey = (label: string) => unescape(label).trim().replace(/\s+/g, " ").toLowerCase();
export const isSvgSource = (source: string) => /^data:image\/svg\+xml[;,]/i.test(source) || /^\s*<svg[\s>]/i.test(source) || /\.svg(?:[?#].*)?$/i.test(source);
const isLocalImage = (source: string) => !/^[a-z][a-z\d+.-]*:/i.test(source) && !source.startsWith("//") && /\.(?:png|jpe?g|gif|webp)(?:[?#].*)?$/i.test(source);
export const isExternalLink = (source: string) => /^https?:\/\/[^\s]+$/i.test(source);
export const isDocumentSource = (source: string) => !/^[a-z][a-z\d+.-]*:/i.test(source) && !source.startsWith("//") && /\.(?:pdf|md|markdown|mdown|mkd|svg|png|jpe?g|gif|webp)(?::\d+(?::\d+)?(?:-\d+)?)?(?:[?#].*)?$/i.test(source);

/** Rejoin links into their original Markdown block without losing inline formatting. */
export function markdownLink(segment: Extract<PreviewSegment, { kind: "link" }>, documentPath?: string, workspaceRoot?: string): string {
  let source = segment.source;
  if (isDocumentSource(source)) {
    const base = documentPath?.startsWith("/") ? documentPath.slice(0, documentPath.lastIndexOf("/")) || "/" : workspaceRoot;
    if (source.startsWith("/") || base?.startsWith("/")) {
      source = source.replace(/(?:#.*|\?[^/]*$)/, "").replace(/:\d+(?::\d+)?(?:-\d+)?$/, "");
      try { source = decodeURIComponent(source); } catch { /* Malformed URI escapes remain literal path characters. */ }
      const parts: string[] = [];
      for (const part of (source.startsWith("/") ? source : base + "/" + source).split("/")) {
        if (part === "..") parts.pop();
        else if (part && part !== ".") parts.push(part);
      }
      source = "/" + parts.map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase())).join("/");
      return "[" + segment.label + "](<" + source + ">)";
    }
  }
  return segment.markup[closingBracket(segment.markup, 0) + 1] === "(" ? segment.markup : "[" + segment.label + "](<" + source.replace(/</g, "%3C").replace(/>/g, "%3E") + ">)";
}

export const isLocalPdf = (source: string) => isDocumentSource(source) && /\.pdf(?::\d+(?::\d+)?(?:-\d+)?)?(?:[?#].*)?$/i.test(source);
export type MarkdownGroup = { kind: "text"; text: string; pdfLinks?: Extract<PreviewSegment, { kind: "link" }>[] } | Extract<PreviewSegment, { kind: "image" }>;

/** Keep block formatting intact; native PDF actions sit beside the rendered block. */
export function groupPreviewMarkdown(parsed: ParsedMarkdown, documentPath?: string, workspaceRoot?: string, popupPdf = false): MarkdownGroup[] {
  const groups: MarkdownGroup[] = [];
  for (const segment of parsed.segments) {
    if (segment.kind === "image") { groups.push(segment); continue; }
    const pdf = popupPdf && segment.kind === "link" && isLocalPdf(segment.source);
    const text = segment.kind === "link" ? pdf ? segment.label : markdownLink(segment, documentPath, workspaceRoot) : segment.text;
    let previous = groups[groups.length - 1];
    if (previous?.kind !== "text") { previous = { kind: "text", text: "" }; groups.push(previous); }
    previous.text += text;
    if (pdf && segment.kind === "link") {
      const links = previous.pdfLinks ??= [];
      if (!links.some((link) => link.source === segment.source)) links.push(segment);
    }
  }
  return groups;
}

// Keep balanced parentheses and escaped delimiters in CommonMark destinations.
function destination(text: string, offset: number): { source: string; end: number } | undefined {
  let i = offset;
  while (i < text.length && /\s/.test(text[i])) i++;
  const start = i;
  if (text[i] === "<") {
    const begin = ++i;
    while (i < text.length && i - start < 8192) {
      if (text[i] === "\\") { i += 2; continue; }
      if (text[i] === ">") return { source: unescape(text.slice(begin, i)), end: i + 1 };
      if (text[i] === "\n" || text[i] === "<") return;
      i++;
    }
    return;
  }
  let depth = 0;
  while (i < text.length && i - start < 8192) {
    const char = text[i];
    if (char === "\\") { i += 2; continue; }
    if (char === "(") { if (++depth > 32) return; }
    else if (char === ")") { if (!depth) break; depth--; }
    else if (/\s/.test(char)) break;
    i++;
  }
  if (i === start || depth) return;
  return { source: unescape(text.slice(start, i)), end: i };
}

function closingBracket(text: string, start: number): number {
  let depth = 0;
  for (let i = start + 1; i < text.length && i - start < 8192; i++) {
    if (text[i] === "\\") { i++; continue; }
    if (text[i] === "[") depth++;
    if (text[i] === "]") { if (!depth) return i; depth--; }
  }
  return -1;
}

function inlineEnd(text: string, start: number): { source: string; end: number } | undefined {
  const dest = destination(text, start);
  if (!dest) return;
  let i = dest.end;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] === '"' || text[i] === "'" || text[i] === "(") {
    const close = text[i] === "(" ? ")" : text[i];
    i++;
    while (i < text.length && i - start < 8192 && text[i] !== close) {
      if (text[i] === "\\") i++;
      i++;
    }
    if (text[i++] !== close) return;
    while (i < text.length && /\s/.test(text[i])) i++;
  }
  return text[i] === ")" ? { source: dest.source, end: i + 1 } : undefined;
}

function codeSpanEnd(text: string, start: number): number {
  let end = start + 1;
  while (text[end] === "`") end++;
  const run = text.slice(start, end);
  let close = text.indexOf(run, end);
  while (close >= 0 && (text[close - 1] === "`" || text[close + run.length] === "`")) close = text.indexOf(run, close + run.length);
  return close >= 0 ? close + run.length : end;
}

// Remove explicit container prefixes without consuming the indentation of their content.
function containerContent(line: string): string {
  let content = line;
  for (;;) {
    const next = content.replace(/^ {0,3}(?:>[ \t]?|(?:[-+*]|\d+[.)]) )/, "");
    if (next === content) return content;
    content = next;
  }
}
const htmlOpening = /<!--|<(pre|code|script|style|textarea)(?:\s|>)/i;
function htmlClosing(opening: RegExpExecArray): RegExp {
  return opening[1] ? new RegExp("</" + opening[1] + "\\s*>", "i") : /-->/;
}

// shortcut: full HTML, nested container layout, and multiline reference titles stay with the host.
/** Extract previews; all remaining Markdown stays with the host renderer. */
export function parsePreviewMarkdown(text: string): ParsedMarkdown {
  if (text.length > MAX_LENGTH) return { segments: [{ kind: "text", text }], hasSvg: false, hasDocumentLink: false, definitions: "" };
  const references = new Map<string, string>();
  const definitions: string[] = [];
  const protectedLines = new Set<number>();
  let fence: { char: string; length: number } | undefined;
  let offset = 0;
  let spanUntil = 0;
  let htmlEnd: RegExp | undefined;
  for (const line of text.split("\n")) {
    const content = containerContent(line);
    const opening = offset < spanUntil ? null : htmlOpening.exec(content);
    const marker = offset < spanUntil ? null : /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
    if (fence) {
      protectedLines.add(offset);
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
    } else if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      protectedLines.add(offset);
      fence = { char: marker[1][0], length: marker[1].length };
    } else if (htmlEnd || (opening && /^ {0,3}$/.test(content.slice(0, opening.index)))) {
      protectedLines.add(offset);
      if (!htmlEnd && opening) {
        htmlEnd = htmlClosing(opening);
        if (htmlEnd.test(content.slice(opening.index + opening[0].length))) htmlEnd = undefined;
      } else if (htmlEnd?.test(content)) htmlEnd = undefined;
    } else if (/^(?: {4}|\t)/.test(content)) protectedLines.add(offset);
    else {
      const definition = offset < spanUntil ? null : /^ {0,3}\[([^\]]+)\]:\s*/.exec(line);
      if (definition) {
        const dest = destination(line, definition[0].length);
        if (dest) {
          if (!references.has(labelKey(definition[1]))) references.set(labelKey(definition[1]), dest.source);
          definitions.push(line);
          protectedLines.add(offset);
        }
      }
    }
    if (!protectedLines.has(offset)) {
      let position = Math.max(offset, spanUntil);
      const lineEnd = offset + line.length;
      while (position < lineEnd) {
        if (text[position] === "\\") { position += 2; continue; }
        if (text[position] === "`") { spanUntil = codeSpanEnd(text, position); position = spanUntil; }
        else position++;
      }
    }
    offset += line.length + 1;
  }
  const segments: PreviewSegment[] = [];
  let last = 0;
  let images = 0;
  let candidates = 0;
  let lineStart = 0;
  const appendImage = (start: number, end: number, source: string, alt: string) => {
    if (start > last) segments.push({ kind: "text", text: text.slice(last, start) });
    segments.push({ kind: "image", source, alt: unescape(alt), svg: isSvgSource(source) });
    last = end;
    images++;
  };
  for (let i = 0; i < text.length && images < MAX_IMAGES && candidates < MAX_CANDIDATES;) {
    if (i === lineStart && protectedLines.has(lineStart)) {
      const next = text.indexOf("\n", i);
      if (next < 0) break;
      i = next + 1; lineStart = i; continue;
    }
    if (text[i] === "\n") { lineStart = ++i; continue; }
    if (text[i] === "\\") {
      if (text[i + 1] === "!" && text[i + 2] === "[") {
        const close = closingBracket(text, i + 2);
        const link = close >= 0 && text[close + 1] === "(" ? inlineEnd(text, close + 2) : undefined;
        if (link) { i = link.end; continue; }
        if (close >= 0) { i = close + 1; continue; }
      }
      i += 2; continue;
    }
    if (text[i] === "`") {
      candidates++;
      i = codeSpanEnd(text, i);
      lineStart = text.lastIndexOf("\n", i - 1) + 1;
      continue;
    }
    if (text[i] === "<") {
      const opening = /^(?:<!--|<(pre|code|script|style|textarea)(?:\s|>))/i.exec(text.slice(i));
      if (opening) {
        candidates++;
        const closing = htmlClosing(opening);
        const remainder = text.slice(i + opening[0].length);
        const end = closing.exec(remainder);
        i = end ? i + opening[0].length + end.index + end[0].length : text.length;
        lineStart = text.lastIndexOf("\n", i - 1) + 1;
        continue;
      }
    }
    // Raw SVG must be a standalone block, never an inline code example.
    if (text[i] === "<" && /^ {0,3}$/.test(text.slice(lineStart, i)) && /^<svg[\s>]/i.test(text.slice(i, i + 5))) {
      candidates++;
      const close = /<\/svg\s*>/gi;
      close.lastIndex = i;
      const match = close.exec(text);
      if (match) {
        const end = match.index + match[0].length;
        if (/^[ \t]*(?:\n|$)/.test(text.slice(end))) {
          appendImage(i, end, text.slice(i, end), "SVG diagram");
          i = end; lineStart = text.lastIndexOf("\n", i - 1) + 1; continue;
        }
      }
    }
    const image = text[i] === "!" && text[i + 1] === "[";
    const open = image ? i + 1 : i;
    if (text[open] === "[") {
      candidates++;
      const close = closingBracket(text, open);
      if (close >= 0) {
        const alt = text.slice(open + 1, close);
        let link: { source: string; end: number } | undefined;
        if (text[close + 1] === "(") link = inlineEnd(text, close + 2);
        else if (text[close + 1] === "[") {
          const refEnd = closingBracket(text, close + 1);
          if (refEnd >= 0) {
            const source = references.get(labelKey(text.slice(close + 2, refEnd) || alt));
            if (source) link = { source, end: refEnd + 1 };
          }
        } else {
          const source = references.get(labelKey(alt));
          if (source) link = { source, end: close + 1 };
        }
        if (link && image && (isSvgSource(link.source) || isLocalImage(link.source))) {
          appendImage(i, link.end, link.source, alt);
          i = link.end; lineStart = text.lastIndexOf("\n", i - 1) + 1; continue;
        }
        if (link && !image && !alt.includes("![") && (isDocumentSource(link.source) || isExternalLink(link.source))) {
          if (i > last) segments.push({ kind: "text", text: text.slice(last, i) });
          segments.push({ kind: "link", source: link.source, alt: unescape(alt), label: alt, markup: text.slice(i, link.end) });
          last = link.end; images++;
          i = link.end; lineStart = text.lastIndexOf("\n", i - 1) + 1; continue;
        }
        // Do not reinterpret an image nested in an ordinary link label.
        if (link) { i = link.end; continue; }
      }
    }
    i++;
  }
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return { segments, hasSvg: segments.some((segment) => segment.kind === "image" && segment.svg), hasDocumentLink: segments.some((segment) => segment.kind === "link" || (segment.kind === "image" && isDocumentSource(segment.source))), definitions: definitions.join("\n") };
}
