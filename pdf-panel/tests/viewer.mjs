import assert from 'node:assert/strict';
import { downloadScript } from './build-download.mjs';
import { readPosition } from '../client/position.ts';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

assert.ok(process.env.PDF_TEST_PLAYWRIGHT, 'Set PDF_TEST_PLAYWRIGHT to the absolute path of a Playwright module');
const { chromium } = await import(pathToFileURL(process.env.PDF_TEST_PLAYWRIGHT));

// A small real PDF fixture, including mixed page widths and selectable text.
for (const [count, name] of [[8, 'before'], [9, 'after'], [3, 'short']]) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (let i = 0; i < count; i++) {
    const page = objects.length + 1, stream = page + 1;
    kids.push(page + ' 0 R');
    let text = Array.from({length: 30}, (_, row) => `BT /F1 12 Tf 45 ${737-row*21} Td (${name} page ${i+1} row ${row}: SEARCHABLE REBUILD TEXT) Tj ET`).join('\n');
    text += '\n0 0.7 0 RG 450 110 100 15 re S BT /F1 12 Tf 450 113 Td (Figure 1 / [23]) Tj ET';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${i%2 ? 650 : 612} 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${stream} 0 R >>`, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
  }
  for (let i = 0; i < count; i++) {
    const annotation = objects.length + 1;
    objects[3 + i * 2] = objects[3 + i * 2].replace('/Resources', `/Annots [${annotation} 0 R] /Resources`);
    objects.push(`<< /Type /Annot /Subtype /Link /Rect [450 110 550 125] /Border [0 0 0] /Dest [${kids[1]} /XYZ 0 600 null] >>`);
  }
  objects[1] = `<< /Type /Pages /Count ${count} /Kids [${kids.join(' ')}] >>`;
  if (name !== 'short') {
    const root = objects.length + 1, first = root + 1, child = root + 2, second = root + 3;
    objects[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${root} 0 R /Names << /Dests << /Names [(chapter-three) [${kids[2]} /Fit]] >> >> >>`;
    objects.push(`<< /Type /Outlines /First ${first} 0 R /Last ${second} 0 R /Count 3 >>`,
      `<< /Title (Chapter 1) /Parent ${root} 0 R /First ${child} 0 R /Last ${child} 0 R /Next ${second} 0 R /Count 1 /Dest [${kids[0]} /Fit] >>`,
      `<< /Title (Section 1.1) /Parent ${first} 0 R /Dest [${kids[1]} /Fit] >>`,
      `<< /Title (Chapter 2) /Parent ${root} 0 R /Prev ${first} 0 R /Dest (chapter-three) >>`);
  }

  let pdf = '%PDF-1.4\n', offsets = [0];
  objects.forEach((object, i) => { offsets.push(pdf.length); pdf += `${i+1} 0 obj\n${object}\nendobj\n`; });
  const start = pdf.length;
  pdf += `xref\n0 ${objects.length+1}\n0000000000 65535 f \n`;
  pdf += offsets.slice(1).map(offset => String(offset).padStart(10,'0') + ' 00000 n \n').join('');
  pdf += `trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  await writeFile('tests/' + name + '.pdf', pdf);
}
const html = await readFile('tests/viewer.generated.html', 'utf8');
const wrapper = '<!doctype html><body style="margin:0"><iframe sandbox="allow-scripts allow-same-origin allow-downloads allow-popups" src="about:blank" style="width:100vw;height:100vh;border:0"></iframe><script>window.positions=[];window.ready=false;addEventListener("message",e=>{if(e.source!==document.querySelector("iframe").contentWindow)return;if(e.data.type==="pdf-position")positions.push(e.data.position);if(e.data.type==="pdf-ready")ready=true;});</script>';
const server = createServer((request, response) => { response.setHeader('Content-Type', 'text/html'); response.end(wrapper); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath: process.env.PDF_TEST_CHROMIUM, headless: true, args: ['--no-sandbox', '--disable-gpu', '--disable-software-rasterizer'], ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  page.on('console', m => { if (m.type() === 'error') console.error(m.text()); });
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.addScriptTag({ content: downloadScript });
  await page.evaluate(() => {
    // Exercise the same app-window download function used by the React panel.
    window.downloadEvents = [];
    window.showSaveFilePicker = undefined;
    window.addEventListener('message', event => {
      if (event.source !== document.querySelector('iframe').contentWindow || event.data?.type !== 'pdf-download') return;
      void pdfDownloads.savePdf('paper.pdf', event.data.bytes, status => {
        downloadEvents.push(status); event.source.postMessage({ type: 'pdf-download-status', status }, '*');
      }, event.data.error);
    });
  });
  async function mount() {
    await page.evaluate(html => { window.ready = false; document.querySelector('iframe').srcdoc = html; }, html);
    await page.waitForFunction(() => window.ready);
    return page.frames()[1];
  }
  let frame = await mount();
  const send = async (name, position) => {
    const bytes = name === 'invalid' ? [1,2,3] : [...await readFile('tests/' + name + '.pdf')];
    await page.evaluate(({ bytes, position }) => {
      document.querySelector('iframe').contentWindow.postMessage({ type: 'pdf-load', bytes: new Uint8Array(bytes), position }, '*');
    }, { bytes, position });
  };
  const loaded = async (word) => {
    await frame.waitForFunction(() => document.querySelector('#status').hidden, null, { timeout: 15000 }).catch(async error => { console.error('viewer status:', await frame.locator('#status').textContent()); throw error; });
    await frame.waitForFunction(word => document.querySelector('.textLayer')?.textContent.includes(word), word);
  };
  const last = () => page.evaluate(() => window.positions.at(-1));
  assert.equal(readPosition({ page: 1, left: 0, top: 0, scale: '25', rotation: 0 })?.scale, '25');
  assert.equal(readPosition({ page: 1, left: 0, top: 0, scale: '26', rotation: 0 }), undefined);
  const requested = { page: 4, top: 550, left: 0, scale: '1.25', rotation: 0 };
  await send('before', requested);
  await loaded('before');
  async function checkLinkAlignment() {
    const pageNumber = await frame.locator('#page').inputValue();
    const link = frame.locator(`[data-page-number="${pageNumber}"] .linkAnnotation > a`);
    await link.waitFor({ state: 'attached' });
    const geometry = await link.evaluate(anchor => {
      const page = anchor.closest('.page');
      const canvas = page.querySelector('.canvasWrapper canvas');
      const c = canvas.getBoundingClientRect(), a = anchor.getBoundingClientRect();
      const width = Number(page.dataset.pageNumber) % 2 === 0 ? 650 : 612;
      const expected = { x: c.left + 450 / width * c.width, y: c.top + (792 - 125) / 792 * c.height,
        width: 100 / width * c.width, height: 15 / 792 * c.height };
      return { actual: { x: a.left, y: a.top, width: a.width, height: a.height }, expected };
    });
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(geometry.actual[key] - geometry.expected[key]) < 1,
        'PDF link ' + key + ' must align with rendered rectangle: ' + JSON.stringify(geometry));
    }
  }
  await checkLinkAlignment();
  assert.equal(await frame.locator('#container').getAttribute('title'), null, 'no hover zoom tooltip');
  await frame.locator('#container').evaluate(element => { element.scrollTop += 180; });
  await page.waitForTimeout(300);
  const reportsBeforeScroll = await page.evaluate(() => positions.length);
  await frame.locator('#container').evaluate(async element => {
    for (let index = 0; index < 20; index++) {
      element.scrollTop += 1;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  await page.waitForTimeout(250);
  const scrollReports = await page.evaluate(start => positions.length - start, reportsBeforeScroll);
  assert.ok(scrollReports > 0 && scrollReports <= 5, 'scroll coordinates are coalesced: ' + scrollReports);
  const before = await last();
  assert.equal(before.page, 4);
  assert.equal(before.scale, '1.25');
  await send('after');
  await loaded('after');
  const after = await last();
  assert.equal(after.page, before.page);
  assert.equal(after.scale, before.scale);
  assert.ok(Math.abs(after.top - before.top) <= 2, JSON.stringify({ before, after }));
  // Zoom around a fixed point inside page 4, without zooming the host UI.
  const anchor = { x: 400, y: 350 };
  async function anchorPoint() {
    return frame.evaluate(({ x, y }) => {
      const rect = document.querySelector('[data-page-number="4"]').getBoundingClientRect();
      return { x: (x - rect.left) / rect.width, y: (y - rect.top) / rect.height };
    }, anchor);
  }
  const oldAnchor = await anchorPoint();
  async function zoomWheel(deltaY, deltaMode = 0) {
    const canceled = await frame.locator('#container').evaluate((element, { anchor, deltaY, deltaMode }) =>
      !element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true,
        deltaY, deltaMode, clientX: anchor.x, clientY: anchor.y })), { anchor, deltaY, deltaMode });
    assert.equal(canceled, true, 'Ctrl+wheel must prevent host/browser zoom');
    await page.waitForTimeout(250);
  }
  await zoomWheel(-100);
  assert.ok(Number((await last()).scale) > Number(after.scale));
  const newAnchor = await anchorPoint();
  assert.ok(Math.abs(oldAnchor.x - newAnchor.x) < 0.003, 'horizontal pointer anchor ' + JSON.stringify({oldAnchor,newAnchor}));
  assert.ok(Math.abs(oldAnchor.y - newAnchor.y) < 0.003, 'vertical pointer anchor ' + JSON.stringify({oldAnchor,newAnchor}));
  await checkLinkAlignment();
  const zoomedPosition = await last();
  await send('before'); await loaded('before');
  assert.equal((await last()).scale, zoomedPosition.scale, 'wheel zoom survives rebuild');
  await zoomWheel(100);
  assert.ok(Number((await last()).scale) < Number(zoomedPosition.scale));
  await checkLinkAlignment();
  const beforeLine = Number((await last()).scale);
  await zoomWheel(-3, 1);
  assert.ok(Number((await last()).scale) > beforeLine, 'line-mode wheel zoom');
  const realWheelScale = Number((await last()).scale);
  await frame.locator('#container').hover({ position: { x: 400, y: 300 } });
  await page.keyboard.down('Control');
  try { await page.mouse.wheel(0, -80); } finally { await page.keyboard.up('Control'); }
  await page.waitForTimeout(300);
  assert.ok(Number((await last()).scale) > realWheelScale, 'real Ctrl+wheel input zooms the PDF');
  const beforeScroll = await frame.locator('#container').evaluate(element => element.scrollTop);
  const scrollingScale = (await last()).scale;
  await frame.locator('#container').hover({ position: { x: 400, y: 300 } });
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(250);
  assert.ok(await frame.locator('#container').evaluate(element => element.scrollTop) > beforeScroll);
  assert.equal((await last()).scale, scrollingScale, 'ordinary wheel only scrolls');
  const selectionPage = await frame.locator('#page').inputValue();
  const textLayer = frame.locator(`[data-page-number="${selectionPage}"] .textLayer`).filter({ hasText: 'SEARCHABLE' });
  await textLayer.scrollIntoViewIfNeeded();
  const selection = await textLayer.evaluate(element => {
    const selection = window.getSelection(); const range = document.createRange();
    range.selectNodeContents(element); selection.removeAllRanges(); selection.addRange(range); return selection.toString();
  });
  assert.ok(selection.includes('SEARCHABLE'), 'Selected text: ' + JSON.stringify(selection));
  await frame.locator('#search').fill('SEARCHABLE');
  await frame.waitForFunction(() => /\d+\/\d+/.test(document.querySelector('#matches').textContent));
  await frame.locator('#container').evaluate(element => { element.scrollTop += 150; });
  await page.waitForTimeout(300);
  const searchedPosition = await last();
  await send('after');
  await loaded('after');
  await page.waitForTimeout(500);
  assert.equal((await last()).top, searchedPosition.top, 'search must not override restoration');
  assert.equal(await frame.locator('#search').inputValue(), '');
  await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({ type: 'pdf-load', error: 'Temporary read error' }, '*'));
  await frame.waitForFunction(() => document.querySelector('#status').textContent.includes('Temporary'));
  await send('after');
  await frame.waitForFunction(() => document.querySelector('#status').hidden);

  await frame.locator('#page').fill('7');
  await frame.locator('#page').dispatchEvent('change');
  await page.waitForTimeout(300);
  await send('short');
  await loaded('short');
  assert.equal((await last()).page, 3);
  const shortPosition = await last();
  await send('invalid');
  await frame.waitForFunction(() => document.querySelector('#status').textContent.includes('failed'));
  const downloadEvent = page.waitForEvent('download');
  await frame.locator('#download').click();
  const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), 'paper.pdf');
  const downloaded = await readFile(await download.path());
  assert.deepEqual(downloaded, await readFile('tests/short.pdf'), 'download must match the displayed valid PDF');
  await page.waitForFunction(() => window.downloadEvents.at(-1)?.phase === 'handed-off');
  const notice = frame.getByRole('button', { name: 'PDF 下载状态，点击关闭', exact: true });
  await notice.waitFor({ state: 'visible' });
  assert.match(await notice.textContent(), /已交给浏览器/);
  const currentDownload = await page.evaluate(() => window.downloadEvents.at(-1));
  await notice.click();
  assert.equal(await notice.isVisible(), false, 'one click dismisses the notice');
  async function sendDownloadStatus(status) {
    await page.evaluate(status => document.querySelector('iframe').contentWindow.postMessage({ type: 'pdf-download-status', status }, '*'), status);
    await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  }
  await sendDownloadStatus({ ...currentDownload, phase: 'saved', message: 'saved' });
  assert.equal(await notice.isVisible(), false, 'same download stays dismissed on completion');
  await sendDownloadStatus({ ...currentDownload, id: 'next-download', phase: 'saving', written: 50, total: 100 });
  await notice.waitFor({ state: 'visible' });
  assert.match(await notice.textContent(), /50%/);
  await notice.click();
  await sendDownloadStatus({ ...currentDownload, id: 'next-download', phase: 'saving', written: 90, total: 100 });
  assert.equal(await notice.isVisible(), false, 'progress cannot reopen a dismissed notice');
  await sendDownloadStatus({ ...currentDownload, id: 'failed-download', phase: 'failed', message: 'Error: disk full' });
  await notice.waitFor({ state: 'visible' });
  assert.match(await notice.textContent(), /disk full/);
  await notice.click();
  // A separate PDF tab starts without the first tab's status.
  await page.evaluate(html => {
    const frame = document.createElement('iframe'); frame.id = 'other-pdf'; frame.srcdoc = html; document.body.append(frame);
  }, html);
  const otherFrame = page.frames().find(candidate => candidate !== frame && candidate !== page.mainFrame());
  await otherFrame.waitForSelector('#download-status', { state: 'attached' });
  assert.equal(await otherFrame.locator('#download-status').isVisible(), false, 'notice stays in its own PDF tab');
  // Separate workspace previews of the same bytes must keep independent page/zoom state.
  await page.evaluate(bytes => {
    window.otherPositions = [];
    window.addEventListener('message', event => {
      if (event.source === document.querySelector('#other-pdf')?.contentWindow && event.data?.type === 'pdf-position') {
        otherPositions.push(event.data.position);
      }
    });
    document.querySelector('#other-pdf').contentWindow.postMessage({ type: 'pdf-load', bytes: new Uint8Array(bytes),
      position: { page: 6, left: 0, top: 500, scale: '0.75', rotation: 0 } }, '*');
  }, [...await readFile('tests/before.pdf')]);
  await otherFrame.waitForFunction(() => document.querySelector('#status').hidden);
  await otherFrame.locator('#page').fill('5');
  await otherFrame.locator('#page').dispatchEvent('change');
  await page.waitForFunction(() => otherPositions.at(-1)?.page === 5);
  const otherPosition = await page.evaluate(() => otherPositions.at(-1));
  assert.equal(otherPosition.scale, '0.75');
  assert.deepEqual(await last(), shortPosition, 'other workspace flipping must not change first preview');
  await frame.locator('#page').fill('2');
  await frame.locator('#page').dispatchEvent('change');
  await page.waitForFunction(() => positions.at(-1)?.page === 2);
  assert.deepEqual(await page.evaluate(() => otherPositions.at(-1)), otherPosition,
    'first workspace flipping must not change other preview');
  // Recompile both while at different positions.
  await send('before'); await loaded('before');
  assert.equal((await last()).page, 2);
  await page.evaluate(bytes => document.querySelector('#other-pdf').contentWindow.postMessage({
    type: 'pdf-load', bytes: new Uint8Array(bytes) }, '*'), [...await readFile('tests/after.pdf')]);
  await otherFrame.waitForFunction(() => document.querySelector('.textLayer')?.textContent.includes('after'));
  await otherFrame.waitForFunction(() => document.querySelector('#status').hidden);
  assert.equal(await otherFrame.locator('#page').inputValue(), '5');
  assert.equal(await otherFrame.locator('#zoom').inputValue(), '0.75');
  assert.equal((await last()).page, 2);
  await page.evaluate(() => document.querySelector('#other-pdf').remove());
  await send('short'); await loaded('short');
  await frame.locator('#page').fill(String(shortPosition.page));
  await frame.locator('#page').dispatchEvent('change');
  await page.waitForFunction(page => positions.at(-1)?.page === page, shortPosition.page);

  const diagnostics = await page.evaluate(async () => {
    const events = [];
    const bytes = new Uint8Array(2 * 1024 * 1024 + 17);
    const report = event => { events.push(event); };
    const writes = [];
    let closed = false;
    window.showSaveFilePicker = async () => ({ createWritable: async () => ({
      write: async chunk => writes.push(chunk.length), close: async () => { closed = true; }, abort: async () => {},
    }) });
    await pdfDownloads.savePdf('large.pdf', bytes, report);
    const saved = events.at(-1);
    const progress = events.filter(event => event.phase === 'saving').map(event => event.written);
    window.showSaveFilePicker = async () => { throw new DOMException('Cancelled', 'AbortError'); };
    await pdfDownloads.savePdf('cancel.pdf', bytes, report);
    const cancelled = events.at(-1);
    let aborted = false;
    window.showSaveFilePicker = async () => ({ createWritable: async () => ({
      write: async () => { throw new Error('disk full'); }, close: async () => {}, abort: async () => { aborted = true; },
    }) });
    await pdfDownloads.savePdf('disk-full.pdf', bytes, report);
    const failed = events.at(-1);
    window.showSaveFilePicker = async () => ({ createWritable: async () => ({
      write: async () => {}, close: async () => { throw new Error('flush failed'); }, abort: async () => {},
    }) });
    await pdfDownloads.savePdf('flush.pdf', bytes, report);
    const flushFailed = events.at(-1);
    await pdfDownloads.savePdf('not-ready.pdf', undefined, report);
    const notReady = events.at(-1);
    window.showSaveFilePicker = undefined;
    return { saved, progress, writes, closed, cancelled, failed, aborted, flushFailed, notReady };
  });
  assert.equal(diagnostics.saved.phase, 'saved'); assert.equal(diagnostics.closed, true);
  assert.deepEqual(diagnostics.writes, [1024 * 1024, 1024 * 1024, 17]);
  assert.deepEqual(diagnostics.progress, [0, 1024 * 1024, 2 * 1024 * 1024, 2 * 1024 * 1024 + 17]);
  assert.equal(diagnostics.cancelled.phase, 'cancelled');
  assert.equal(diagnostics.failed.phase, 'failed'); assert.match(diagnostics.failed.message, /disk full/);
  assert.equal(diagnostics.aborted, true); assert.equal(diagnostics.flushFailed.phase, 'failed');
  assert.equal(diagnostics.notReady.phase, 'failed');

  // A blocked save picker must fall back without silently reporting success.
  await page.evaluate(() => { window.showSaveFilePicker = async () => { throw new DOMException('blocked by client', 'SecurityError'); }; });
  const fallbackDownload = page.waitForEvent('download');
  await frame.locator('#download').click(); await fallbackDownload;
  await page.waitForFunction(() => window.downloadEvents.at(-1)?.message.includes('SecurityError'));
  assert.equal(await page.evaluate(() => window.downloadEvents.at(-1).phase), 'handed-off');
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({ createWritable: async () => {
      throw new DOMException('Failed to execute createWritable on FileSystemFileHandle', 'NotAllowedError');
    } });
  });
  const writerDeniedDownload = page.waitForEvent('download');
  await frame.locator('#download').click();
  const writerFallback = await writerDeniedDownload;
  assert.equal(writerFallback.suggestedFilename(), 'paper.pdf');
  assert.deepEqual(await readFile(await writerFallback.path()), await readFile('tests/short.pdf'));
  await page.waitForFunction(() => window.downloadEvents.at(-1)?.phase === 'handed-off'
    && window.downloadEvents.at(-1)?.message.includes('NotAllowedError'));
  // An exception while starting the browser download must be visible as a failure.
  const anchorFailure = await page.evaluate(async () => {
    const original = URL.createObjectURL;
    URL.createObjectURL = () => { throw new Error('browser refused blob'); };
    window.showSaveFilePicker = undefined;
    const events = [];
    try { await pdfDownloads.savePdf('blocked.pdf', new Uint8Array([1]), status => events.push(status)); }
    finally { URL.createObjectURL = original; }
    return events.at(-1);
  });
  assert.equal(anchorFailure.phase, 'failed'); assert.match(anchorFailure.message, /browser refused blob/);
  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  await send('after');
  await loaded('after');
  assert.equal((await last()).page, shortPosition.page);
  // Two updates arriving before the first parse finishes must keep the newest document.
  await send('before'); await send('short');
  await loaded('short');
  assert.equal(await frame.locator('#pages').textContent(), '/ 3');
  const saved = await last();
  frame = await mount();
  await send('after', saved);
  await loaded('after');
  assert.equal((await last()).page, saved.page);
  await frame.getByRole('button', { name: '章节大纲', exact: true }).click();
  await frame.getByRole('button', { name: 'Chapter 2', exact: true }).click();
  await frame.waitForFunction(() => document.querySelector('#page').value === '3');
  await frame.getByRole('button', { name: 'Section 1.1', exact: true }).click();
  await frame.waitForFunction(() => document.querySelector('#page').value === '2');
  const branch = frame.locator('#outline details').first();
  await branch.locator('summary').click({ position: { x: 3, y: 10 } });
  assert.equal(await frame.getByRole('button', { name: 'Section 1.1', exact: true }).isVisible(), false);
  await branch.locator('summary').click({ position: { x: 3, y: 10 } });
  assert.equal(await frame.getByRole('button', { name: 'Section 1.1', exact: true }).isVisible(), true);
  await send('before'); await loaded('before');
  assert.equal(await frame.locator('#outline').isVisible(), true, 'outline stays open through rebuild');
  await frame.getByRole('button', { name: 'Chapter 2', exact: true }).click();
  await frame.waitForFunction(() => document.querySelector('#page').value === '3');
  await checkLinkAlignment();
  await page.screenshot({ path: 'tests/outline-wide.png' });
  await frame.locator('[data-page-number="3"] .linkAnnotation > a').click();
  await frame.waitForFunction(() => document.querySelector('#page').value === '2');

  await page.setViewportSize({ width: 420, height: 740 });
  await page.waitForTimeout(300);
  assert.ok(await frame.locator('#container').isVisible());
  await page.screenshot({ path: 'tests/compact.png' });
  await send('short'); await loaded('short');
  await frame.waitForFunction(() => document.querySelector('#outline-items').textContent.includes('未包含章节大纲'));
  await frame.getByRole('button', { name: '章节大纲', exact: true }).click();
  assert.equal(await frame.locator('#outline').isVisible(), false);

  assert.deepEqual(errors, []);
  const result = { passed: true, preserved: { before, after }, checks: ['page and intra-page position', 'zoom', 'selectable text', 'search', 'shorter PDF', 'invalid intermediate PDF recovery', 'rapid updates', 'saved view on remount', 'compact layout', 'search does not move restored view', 'same-byte read-error recovery', 'supported zoom persistence range', 'valid download after failed update', 'Ctrl+wheel zoom in/out', 'zoom pointer anchor', 'line-mode wheel', 'real Ctrl+wheel input', 'wheel zoom survives rebuild', 'ordinary wheel scroll', 'PDF outline tree', 'named destination navigation', 'nested outline navigation', 'outline expand/collapse', 'outline survives rebuild', 'missing outline message', 'link overlay aligned to canvas at multiple zooms', 'no hover zoom tooltip', 'in-page reference link navigation', 'download handed off without false success', 'save progress and close confirmation', 'save cancelled', 'disk write and flush errors', 'download before PDF ready', 'blocked picker falls back with reason', 'browser start error surfaced', 'PDF-tab download notice', 'click dismisses status', 'dismissal survives progress and completion', 'new download shows status again', 'download notice isolated between PDF tabs', 'viewer iframe isolation during flipping and rebuilds (bridge lifecycle tested separately)', 'scroll position reports coalesced before host persistence'], errors };
  await writeFile('tests/result.json', JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
} finally { await browser.close(); server.close(); }
