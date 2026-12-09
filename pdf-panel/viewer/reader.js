import { downloadLabel } from "../client/download-state.ts";
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EventBus, PDFViewer, PDFLinkService, PDFFindController } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';

const $ = id => document.getElementById(id);
const workerUrl = URL.createObjectURL(new Blob([PDF_WORKER_SOURCE], { type: 'text/javascript' }));
GlobalWorkerOptions.workerSrc = workerUrl;
class OfflineData {
  async fetch({ kind, filename }) {
    const encoded = PDF_ASSETS[kind + '/' + filename];
    if (!encoded) throw new Error('Missing PDF asset: ' + filename);
    return Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  }
}
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2, externalLinkRel: 'noopener noreferrer nofollow' });
const findController = new PDFFindController({ eventBus, linkService });
const viewer = new PDFViewer({ container: $('container'), viewer: $('viewer'), eventBus,
  linkService, findController, textLayerMode: 1, annotationMode: 1 });
linkService.setViewer(viewer);
let loadingTask, pendingTask, doc, latestBytes, loadedBytes, currentPosition, restoring = false, sequence = 0;
let fileError = false, parseError = false;
let downloadNoticeId, dismissedDownloadId;
$('download-status').onclick = () => {
  dismissedDownloadId = downloadNoticeId;
  $('download-status').hidden = true;
};
let positionTimer, lastReportedPosition, lastReportTime = -Infinity;
function report(position, immediate = false) {
  currentPosition = position;
  clearTimeout(positionTimer);
  const send = () => {
    lastReportedPosition = currentPosition;
    lastReportTime = performance.now();
    parent.postMessage({ type: 'pdf-position', position: currentPosition }, '*');
  };
  // Paseo persists the whole layout per update; coalesce scroll coordinates inside this frame.
  const changedView = !lastReportedPosition || ['page', 'scale', 'rotation'].some(key =>
    lastReportedPosition[key] !== position[key]);
  const wait = 200 - (performance.now() - lastReportTime);
  if (immediate || changedView || wait <= 0) send();
  else positionTimer = setTimeout(send, wait);
}
function status(text = '') { $('status').textContent = text; $('status').hidden = !text; }
$('outline-toggle').onclick = () => {
  const open = $('outline').hidden;
  $('outline').hidden = !open;
  $('outline-toggle').setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('outline-open', open);
};
function showOutline(items) {
  function tree(entries) {
    const list = document.createElement('ul');
    for (const item of entries) {
      const row = document.createElement('li');
      const link = document.createElement(item.url ? 'a' : 'button');
      link.textContent = item.title || '未命名章节';
      if (item.url) linkService.addLinkAttributes(link, item.url, item.newWindow);
      else {
        link.type = 'button';
        link.disabled = !item.dest;
        link.onclick = event => {
          event.preventDefault();
          void linkService.goToDestination(item.dest);
        };
      }
      if (item.items?.length) {
        const branch = document.createElement('details');
        const heading = document.createElement('summary');
        branch.open = true; heading.append(link);
        branch.append(heading, tree(item.items)); row.append(branch);
      } else row.append(link);
      list.append(row);
    }
    return list;
  }
  $('outline-items').replaceChildren(items?.length ? tree(items) : '此 PDF 未包含章节大纲。');
}
function updateZoom() {
  const scale = String(viewer.currentScaleValue);
  const select = $('zoom');
  const custom = select.querySelector('[data-custom]');
  custom?.remove();
  if (![...select.options].some(option => option.value === scale)) {
    const option = new Option(Math.round(viewer.currentScale * 100) + '%', scale);
    option.dataset.custom = 'true'; select.add(option);
  }
  select.value = scale;
}
eventBus.on('updateviewarea', ({ location }) => {
  $('page').value = viewer.currentPageNumber;
  updateZoom();
  if (restoring || !doc) return;
  report({ page: location.pageNumber, left: location.left, top: location.top,
    scale: String(viewer.currentScaleValue), rotation: viewer.pagesRotation });
});
eventBus.on('updatefindmatchescount', ({ matchesCount }) => {
  $('matches').textContent = matchesCount.total ? `${matchesCount.current}/${matchesCount.total}` : '';
});
eventBus.on('updatefindcontrolstate', ({ state }) => {
  if (state === 1) $('matches').textContent = 'No matches';
});
async function load(bytes, saved, sourceBytes) {
  const ticket = ++sequence;
  status('Updating PDF…');
  // Keep the current document visible if a compiler briefly writes an incomplete PDF.
  const previousPending = pendingTask;
  const task = getDocument({ data: bytes, isEvalSupported: false, useWorkerFetch: false,
    BinaryDataFactory: OfflineData, cMapUrl: 'offline/', cMapPacked: true,
    standardFontDataUrl: 'offline/', wasmUrl: 'offline/', useSystemFonts: true });
  pendingTask = task;
  if (previousPending) void previousPending.destroy();
  try {
    const next = await task.promise;
    if (ticket !== sequence) return;
    const restore = currentPosition || saved;
    restoring = true;
    const previousDoc = doc;
    doc = next;
    loadedBytes = sourceBytes;
    loadingTask = task;
    pendingTask = undefined;
    linkService.setDocument(next);
    viewer.setDocument(next);
    $('outline-items').textContent = '正在读取章节大纲…';
    void next.getOutline().then(items => {
      if (doc === next) showOutline(items);
    }).catch(() => {
      if (doc === next) $('outline-items').textContent = '章节大纲读取失败。';
    });
    if (previousDoc) void previousDoc.loadingTask.destroy();
    await viewer.firstPagePromise;
    await viewer.pagesPromise;
    if (loadingTask !== task) return;
    viewer.pagesRotation = restore?.rotation || 0;
    viewer.currentScaleValue = restore?.scale || 'page-width';
    const page = Math.min(next.numPages, Math.max(1, restore?.page || 1));
    viewer.scrollPageIntoView({ pageNumber: page,
      destArray: [null, { name: 'XYZ' }, restore?.left || 0, restore?.top ?? null, null],
      allowNegativeOffset: true });
    // Layout/scroll events triggered by restoration must not overwrite the saved view.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (loadingTask !== task) return;
    restoring = false;
    $('pages').textContent = '/ ' + next.numPages;
    $('page').max = next.numPages;
    $('page').value = page;
    updateZoom();
    if (ticket === sequence) { parseError = false; status(); }
    if (restore) report({ ...restore, page }, true);
    viewer.update();
    // A fresh search would scroll away from the restored position.
    $('search').value = ''; $('matches').textContent = '';
  } catch (error) {
    if (ticket !== sequence) return;
    restoring = false;
    parseError = true;
    status('PDF update failed: ' + error.message + '. Waiting for the next file update.');
  } finally {
    if (pendingTask === task) pendingTask = undefined;
    if (loadingTask !== task) await task.destroy();
  }
}
function find(type = 'again', previous = false) {
  eventBus.dispatch('find', { source: window, type, query: $('search').value,
    phraseSearch: true, caseSensitive: false, entireWord: false,
    highlightAll: true, findPrevious: previous, matchDiacritics: false });
}
$('search').addEventListener('input', () => find(''));
$('search').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); find('again', event.shiftKey); }
});
$('findprev').onclick = () => find('again', true);
$('findnext').onclick = () => find();
$('page').onchange = () => { if (doc) viewer.currentPageNumber = Math.min(doc.numPages, Math.max(1, Number($('page').value) || 1)); };
$('prev').onclick = () => { if (doc) viewer.currentPageNumber = Math.max(1, viewer.currentPageNumber - 1); };
$('next').onclick = () => { if (doc) viewer.currentPageNumber = Math.min(doc.numPages, viewer.currentPageNumber + 1); };
$('zoom').onchange = () => { if (doc) viewer.currentScaleValue = $('zoom').value; };
$('in').onclick = () => { if (doc) viewer.increaseScale(); };
$('out').onclick = () => { if (doc) viewer.decreaseScale(); };
$('container').addEventListener('wheel', event => {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  if (!doc || restoring || !Number.isFinite(event.deltaY) || !event.deltaY) return;
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
    event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? $('container').clientHeight : 1;
  const page = document.elementFromPoint(event.clientX, event.clientY)?.closest('.page');
  const rect = page?.getBoundingClientRect();
  const point = rect && [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
  viewer.updateScale({ scaleFactor: Math.exp(Math.max(-0.5, Math.min(0.5, -event.deltaY * unit * 0.002))),
    origin: [event.clientX, event.clientY], drawingDelay: 150 });
  // Centering margins change at the overflow threshold; keep the page point fixed too.
  if (point) {
    const next = page.getBoundingClientRect();
    $('container').scrollLeft += next.left + point[0] * next.width - event.clientX;
    $('container').scrollTop += next.top + point[1] * next.height - event.clientY;
  }
}, { passive: false });

$('download').onclick = () => {
  parent.postMessage({ type: 'pdf-download', bytes: loadedBytes?.slice(),
    error: loadedBytes ? undefined : 'PDF 尚未加载完成，请等待后重试。' }, '*');
};
window.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault(); $('search').focus(); $('search').select();
  }
});
new ResizeObserver(() => {
  if (doc && !restoring) { viewer.currentScaleValue = viewer.currentScaleValue; viewer.update(); }
}).observe($('container'));
window.addEventListener('message', event => {
  if (event.source !== parent) return;
  if (event.data?.type === 'pdf-download-status') {
    const state = event.data.status;
    if (!state || typeof state.id !== 'string' || typeof state.message !== 'string') return;
    downloadNoticeId = state.id;
    if (state.id === dismissedDownloadId) return;
    const notice = $('download-status');
    notice.textContent = `${downloadLabel(state)} · ${state.name}\n${state.message}\n点击关闭`;
    notice.dataset.phase = state.phase;
    notice.hidden = false;
    return;
  }
  if (event.data?.type !== 'pdf-load') return;
  const data = event.data;
  document.body.style.setProperty('--fg', data.foreground || '#eeeeee');
  document.body.style.setProperty('--bg', data.background || '#292929');
  if (data.error) { fileError = true; status(data.error); return; }
  if (fileError) { fileError = false; if (!parseError && !restoring) status(); }
  if (!(data.bytes instanceof Uint8Array)) return;
  if (latestBytes && latestBytes.length === data.bytes.length && latestBytes.every((value, i) => value === data.bytes[i])) return;
  latestBytes = data.bytes;
  void load(data.bytes.slice(), data.position, data.bytes);
});
window.addEventListener('pagehide', () => {
  clearTimeout(positionTimer);
  void pendingTask?.destroy(); void loadingTask?.destroy(); URL.revokeObjectURL(workerUrl);
});
parent.postMessage({ type: 'pdf-ready' }, '*');
