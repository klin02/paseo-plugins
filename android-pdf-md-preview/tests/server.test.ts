import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PreviewService, containedFile } from "../server/preview.ts";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><style>.box { fill: red }</style><rect class="box" width="100" height="50"/></svg>';

function pdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>',
    '<< /Length 31 >>\nstream\n1 0 0 rg 0 0 200 100 re f\nendstream',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Contents 6 0 R >>',
    '<< /Length 31 >>\nstream\n0 0 1 rg 0 0 100 200 re f\nendstream',
  ];
  let text = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(text)); text += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const start = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) text += `${String(offset).padStart(10, '0')} 00000 n \n`;
  return text + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
}

test('real PDF and SVG rendering, document-relative images, caching and bounds', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'preview-test-'));
  const root = join(parent, 'workspace');
  const service = new PreviewService();
  try {
    await mkdir(join(root, 'docs'), { recursive: true });
    await mkdir(join(root, 'assets'));
    await writeFile(join(root, 'docs', 'readme.md'), '![](../assets/figure.svg)');
    await writeFile(join(root, 'assets', 'figure.svg'), svg);
    await writeFile(join(root, 'two pages.pdf'), pdf());
    await writeFile(join(parent, 'outside.svg'), svg);
    await symlink(join(parent, 'outside.svg'), join(root, 'escape.svg'));
    const info = await service.info(root, 'two pages.pdf');
    assert.equal(info.pages, 2);
    assert.deepEqual(info.sizes, [{ width: 200, height: 100 }, { width: 100, height: 200 }]);
    const a = await service.page(root, { path: 'two pages.pdf', page: 1, width: 640, version: info.version });
    const b = await service.page(root, { path: 'two pages.pdf', page: 2, width: 640, version: info.version });
    assert.deepEqual([a.width, a.height], [640, 320]);
    assert.deepEqual([b.width, b.height], [640, 1280]);
    const densePdf = await service.page(root, { path: 'two pages.pdf', page: 2, width: 1920, version: info.version });
    assert.ok(Math.abs(densePdf.width - 1920) <= 1);
    assert.equal(densePdf.height, 3840);
    assert.notEqual(a.uri, b.uri);
    const input = { source: '../assets/figure.svg', documentPath: join(root, 'docs', 'readme.md'), width: 640 };
    const rendered = await service.image(root, input);
    assert.deepEqual([rendered.width, rendered.height], [640, 320]);
    const denseSvg = await service.image(root, { ...input, width: 1920 });
    assert.deepEqual([denseSvg.width, denseSvg.height], [1920, 960]);
    assert.equal((await service.image(root, input)).uri, rendered.uri);
    const base64 = await service.image(root, { source: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, width: 640 });
    assert.equal(base64.uri, rendered.uri);
    const data = await service.image(root, { source: 'data:image/svg+xml,' + encodeURIComponent(svg), width: 640 });
    assert.equal(data.uri, rendered.uri);
    await writeFile(join(root, 'assets', 'image.png'), Buffer.from(rendered.uri.split(',')[1], 'base64'));
    const raster = await service.image(root, { source: 'assets/image.png', width: 320 });
    assert.deepEqual([raster.width, raster.height], [320, 160]);
    await assert.rejects(containedFile(root, '../outside.svg'), /inside the active workspace/);
    await assert.rejects(containedFile(root, 'escape.svg'), /inside the active workspace/);
    await assert.rejects(service.image(root, { source: 'https://example.com/x.svg', width: 640 }), /Remote SVG/);
    await assert.rejects(service.page(root, { path: 'two pages.pdf', page: 999, width: 640, version: info.version }));
    await writeFile(join(root, 'two pages.pdf'), (await readFile(join(root, 'two pages.pdf'))).toString() + '\n');
    await assert.rejects(service.page(root, { path: 'two pages.pdf', page: 1, width: 640, version: info.version }), /changed/);
  } finally { await service.close(); await rm(parent, { recursive: true, force: true }); }
});

test('SVG rejects active content, entities and external resource access', async () => {
  const service = new PreviewService();
  try {
    for (const child of [
      '<script>alert(1)</script>', '<foreignObject/>', '<image href="file:///etc/passwd"/>',
      '<use href="https://example.com/a.svg#id"/>', '<rect style="fill: url(file:///etc/passwd)"/>',
      '<style>@import url(https://example.com/a.css);</style>', '<rect onclick="x()"/>',
    ]) {
      await assert.rejects(service.image(process.cwd(), { source: `<svg xmlns="http://www.w3.org/2000/svg">${child}</svg>`, width: 640 }), /disabled/);
    }
  } finally { await service.close(); }
});
