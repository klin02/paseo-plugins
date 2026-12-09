import assert from "node:assert/strict";
import test from "node:test";
import { groupPreviewMarkdown, markdownLink, parsePreviewMarkdown } from "../shared/markdown.ts";

const images = (text: string) => parsePreviewMarkdown(text).segments.filter((segment) => segment.kind === "image");
test("extracts local image and SVG links while preserving ordinary markup", () => {
  const parsed = parsePreviewMarkdown("# Title\n**before** ![figure](./fig.svg) after [diagram](fig.svg#part)\n[regular](https://example.com) ![remote](https://example.com/a.png)");
  assert.equal(parsed.hasSvg, true);
  assert.deepEqual(images("![photo](images/picture.png)"), [{ kind: "image", source: "images/picture.png", alt: "photo", svg: false }]);
  assert.deepEqual(parsed.segments.filter((segment) => segment.kind === "text").map((segment) => segment.text), ["# Title\n**before** ", " after ", "\n", " ![remote](https://example.com/a.png)"]);
  assert.deepEqual(parsed.segments.filter((segment) => segment.kind === "link").map(({ source, alt }) => ({ source, alt })), [{ source: "fig.svg#part", alt: "diagram" }, { source: "https://example.com", alt: "regular" }]);
});
test("balanced and escaped destinations, labels, angle brackets, and titles", () => {
  assert.equal(images('![a [nested] label](./a(b).svg "title")')[0]?.source, "./a(b).svg");
  assert.equal(images(String.raw`![a\]b](./a\(b\).svg)`)[0]?.source, "./a(b).svg");
  assert.equal(images('![x](<./a b.svg> \'title\')')[0]?.source, "./a b.svg");
  assert.equal(images("![x](./a.svg?a=1&amp;b=2)")[0]?.source, "./a.svg?a=1&b=2");
});
test("resolves full, collapsed, and shortcut references with first definition winning", () => {
  const source = "![a][REF]\n[diagram][ref]\n![ref][]\n![ref]\n\n[ref]: <./images/a.svg> \"title\"\n[ref]: other.svg";
  assert.equal(images(source).length, 3);
  assert.ok(images(source).every((image) => image.source === "./images/a.svg"));
  assert.match(parsePreviewMarkdown(source).definitions, /images\/a.svg/);
});
test("preserves code examples including unmatched and nested fence markers", () => {
  const code = "`![x](a.svg)`\n``![x](b.svg)``\n```md\n![x](c.svg)\n``\n<svg></svg>\n```\n~~~svg\n<svg></svg>\n~~~\n    ![x](d.svg)\n\t![x](e.svg)\n\\![x](f.svg)";
  assert.equal(images(code).length, 0);
  assert.equal(images("```\n![x](a.svg)").length, 0);
  assert.equal(images("[![icon](a.svg)](https://example.com)").length, 0);
  assert.equal(images("\\![ref]\n[ref]: a.svg").length, 0);
});
test("standalone SVG and data URIs are supported without claiming inline code-like SVG", () => {
  assert.equal(images("before\n<svg width=\"2\">\n<path/>\n</svg>\nafter")[0]?.source, '<svg width="2">\n<path/>\n</svg>');
  assert.equal(images("<svg></svg> example").length, 0);
  assert.equal(images("example <svg></svg>").length, 0);
  assert.equal(images("![x](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)").length, 1);
  assert.equal(images('![x](<data:image/svg+xml,%3Csvg%3E%3C/svg%3E>)').length, 1);
});
test("keeps document-relative paths unmodified for server documentPath resolution", () => {
  assert.equal(images("![x](../assets/a.svg)")[0]?.source, "../assets/a.svg");
  assert.equal(images("![x](/absolute/a.svg)")[0]?.source, "/absolute/a.svg");
});
test("does not claim incomplete links, ordinary messages, or over-limit messages", () => {
  assert.equal(parsePreviewMarkdown("**hello** $x$").hasSvg, false);
  assert.equal(parsePreviewMarkdown("![x](a.svg").hasSvg, false);
  assert.equal(parsePreviewMarkdown("x".repeat(512 * 1024) + "![x](a.svg)").hasSvg, false);
  assert.equal(images("![x](a.svg) ".repeat(100)).length, 64);
});
test("reference definitions inside multiline code spans cannot create image requests", () => {
  assert.equal(images("`code\n[ref]: a.svg\n`\n![ref]").length, 0);
  assert.equal(images("> ```md\n> ![x](a.svg)\n> ```").length, 0);
  assert.equal(images("- ```md\n  ![x](a.svg)\n  ```").length, 0);
});
test("pathological malformed syntax has a candidate budget", () => {
  const start = performance.now();
  assert.equal(images("[".repeat(100_000)).length, 0);
  assert.ok(performance.now() - start < 2000);
});
test("preserves indented code inside blockquote and list containers", () => {
  for (const source of [">     ![example](not-a-real-file.svg)", "> >     ![example](a.svg)", "-     ![example](a.svg)", "> -     ![example](a.svg)"]) {
    assert.equal(images(source).length, 0, source);
  }
  assert.equal(images("> ![figure](a.svg)").length, 1);
  assert.equal(images("- ![figure](a.svg)").length, 1);
});
test("HTML comments and pre/code snippets never initiate image requests", () => {
  for (const source of ["<!-- ![x](a.svg) -->", "before <!-- ![x](a.svg) --> after", "<!--\n![x](a.svg)\n-->", "<pre>![x](a.svg)</pre>", "<code>![x](a.svg)</code>", "<pre>\n![x](a.svg)\n</pre>", "> <pre>\n> ![x](a.svg)\n> </pre>", "<pre>\n[ref]: a.svg\n</pre>\n![ref]"]) {
    assert.equal(images(source).length, 0, source);
  }
  assert.equal(images("<pre>![x](a.svg)</pre>\n![real](b.svg)")[0]?.source, "b.svg");
});
test("extracts only raster formats accepted by the daemon", () => {
  assert.equal(images("![x](a.bmp) ![x](a.avif)").length, 0);
  assert.equal(images("![x](a.png) ![x](a.jpeg) ![x](a.jpg) ![x](a.gif) ![x](a.webp)").length, 5);
});
test("extracts document links and references for separate preview tabs", () => {
  const parsed = parsePreviewMarkdown("[Report](../reports/a.pdf) [Notes][notes] [Image](./photo.png)\n\n[notes]: <./notes draft.md>");
  assert.equal(parsed.hasDocumentLink, true);
  assert.deepEqual(parsed.segments.filter((segment) => segment.kind === "link").map(({ source, alt }) => ({ source, alt })), [
    { source: "../reports/a.pdf", alt: "Report" },
    { source: "./notes draft.md", alt: "Notes" },
    { source: "./photo.png", alt: "Image" },
  ]);
  assert.equal(parsePreviewMarkdown("[figure](./figure.svg)").hasDocumentLink, true);
});
test("keeps unsupported links, code and unsafe schemes with the host renderer", () => {
  for (const text of ["[secret](javascript:alert(1))", "[file](file:///tmp/a.pdf)", "[remote](//example.com/a.pdf)", "[archive](a.zip)", "`[report](a.pdf)`", "```md\n[report](a.pdf)\n```", "\\[report](a.pdf)", "[![report](icon.svg)](a.pdf)"]) {
    assert.equal(parsePreviewMarkdown(text).hasDocumentLink, false, text);
  }
  assert.equal(parsePreviewMarkdown("[remote](https://example.com/a.pdf)").hasDocumentLink, true);
});
test("document extraction retains limits and incomplete Markdown", () => {
  assert.equal(parsePreviewMarkdown("[report](a.pdf").hasDocumentLink, false);
  assert.equal(parsePreviewMarkdown("x".repeat(512 * 1024) + "[report](a.pdf)").hasDocumentLink, false);
  assert.equal(parsePreviewMarkdown("[report](a.pdf) ".repeat(100)).segments.filter((segment) => segment.kind === "link").length, 64);
});
test("rejoining links retains headings, lists, tables and authored inline formatting", () => {
  const text = '# Read [**report**](report.pdf "Full report") now\n\n- Keep [notes](notes.md) together\n- Visit [site](https://example.com)\n\n| Document | Status |\n| --- | --- |\n| [diagram](diagram.svg) | Ready |';
  const parsed = parsePreviewMarkdown(text);
  assert.equal(parsed.segments.map((segment) => segment.kind === "text" ? segment.text : segment.kind === "link" ? markdownLink(segment) : "").join(""), text);
  assert.deepEqual(groupPreviewMarkdown(parsed), [{ kind: "text", text }]);
  assert.equal(images(text).length, 0);
  const link = parsed.segments.find((segment) => segment.kind === "link");
  assert.equal(link?.kind === "link" && link.label, "**report**");
  assert.equal(link?.kind === "link" && link.markup, '[**report**](report.pdf "Full report")');
});
test("grouped Markdown rewrites relative destinations without splitting its blocks", () => {
  const text = "# [Report](report.pdf) now\n\n- [Notes](./notes.md) and text\n\n| Figure |\n| --- |\n| [SVG](../diagram.svg) |\n";
  const parsed = parsePreviewMarkdown(text);
  const expected = "# [Report](</work/docs/report.pdf>) now\n\n- [Notes](</work/docs/notes.md>) and text\n\n| Figure |\n| --- |\n| [SVG](</work/diagram.svg>) |\n";
  assert.deepEqual(groupPreviewMarkdown(parsed, "/work/docs/readme.md"), [{ kind: "text", text: expected }]);
  const before = JSON.stringify(parsed);
  groupPreviewMarkdown(parsed, undefined, "/work");
  assert.equal(JSON.stringify(parsed), before);
  const groups = groupPreviewMarkdown(parsePreviewMarkdown("[PDF](a.pdf)\n![diagram](a.svg)\n[Notes](a.md)"), undefined, "/work");
  assert.deepEqual(groups.map((group) => group.kind), ["text", "image", "text"]);
});
test("reference links recompose inline with their authored labels", () => {
  const parsed = parsePreviewMarkdown("# [**Report**][ref]\n\n[ref]: <./report draft.pdf>\n");
  const link = parsed.segments.find((segment) => segment.kind === "link");
  assert.ok(link?.kind === "link");
  assert.equal(markdownLink(link), "[**Report**](<./report draft.pdf>)");
  assert.equal(markdownLink(link, "/workspace/docs/index.md"), "[**Report**](</workspace/docs/report%20draft.pdf>)");
});
test("document links normalize relative paths and line suffixes for host file routing", () => {
  for (const [source, documentPath, workspaceRoot, expected] of [
    ["../reports/./a%20b.pdf:12-15", "/work/docs/index.md", undefined, "/work/reports/a%20b.pdf"],
    ["./notes.md:2:4", undefined, "/work", "/work/notes.md"],
    ["./notes.md", "/index.md", undefined, "/notes.md"],
    ["/work/a(b).pdf#page=2", undefined, undefined, "/work/a%28b%29.pdf"],
  ]) {
    const parsed = parsePreviewMarkdown("[doc](<" + source + ">)");
    const link = parsed.segments.find((segment) => segment.kind === "link");
    assert.ok(link?.kind === "link", source);
    assert.equal(markdownLink(link, documentPath, workspaceRoot), "[doc](<" + expected + ">)");
  }
});

test('chat link rewriting follows a nested agent cwd', () => {
  const parsed = parsePreviewMarkdown('[PDF](reports/a.pdf)');
  const grouped = groupPreviewMarkdown(parsed, undefined, '/work/project');
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].kind, 'text');
  if (grouped[0].kind === 'text') assert.match(grouped[0].text, /\/work\/project\/reports\/a.pdf/);
});


test("native PDF actions keep heading, list and table structure in one Markdown block", () => {
  const text = "# Read [**report**](report.pdf) now\n\n- [Notes](notes.md)\n- [Appendix](appendix.pdf#p2)\n\n| Report | Status |\n| --- | --- |\n| [report](report.pdf) | Ready |";
  const groups = groupPreviewMarkdown(parsePreviewMarkdown(text), undefined, "/work", true);
  assert.equal(groups.length, 1);
  const group = groups[0];
  assert.equal(group.kind, "text");
  if (group.kind !== "text") return;
  assert.equal(group.text, "# Read **report** now\n\n- [Notes](</work/notes.md>)\n- Appendix\n\n| Report | Status |\n| --- | --- |\n| report | Ready |");
  assert.deepEqual(group.pdfLinks?.map(link => link.source), ["report.pdf", "appendix.pdf#p2"]);
  const external = groupPreviewMarkdown(parsePreviewMarkdown("[Remote](https://example.com/a.pdf)"), undefined, undefined, true);
  assert.deepEqual(external, [{ kind: "text", text: "[Remote](https://example.com/a.pdf)" }]);
});
