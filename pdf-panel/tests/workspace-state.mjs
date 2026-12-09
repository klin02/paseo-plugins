import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Run the production bridge with controlled hook lifetimes and iframe messages.
const result = await build({ stdin: {
  contents: 'export { WebReader } from "./client/web"; export { PdfPanel } from "./client/pdf-panel";', resolveDir: process.cwd(),
}, bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'host-stubs', setup(plugin) {
    plugin.onResolve({ filter: /^(react|react-native|react\/jsx-runtime|@getpaseo\/plugin\/client|@getpaseo\/plugin\/client\/ui)$/ }, args => ({ path: args.path, namespace: 'host-stubs' }));
    plugin.onResolve({ filter: /shared\/download$/ }, () => ({ path: 'download', namespace: 'host-stubs' }));
    plugin.onResolve({ filter: /viewer\.generated$/ }, () => ({ path: 'viewer', namespace: 'host-stubs' }));
    plugin.onLoad({ filter: /.*/, namespace: 'host-stubs' }, args => ({ contents:
      args.path === 'react' ? 'export const {createElement,useEffect,useRef}=globalThis.pdfHooks;' :
      args.path === 'react-native' ? 'export const Platform={OS:"web"}; export const Text=()=>{};' :
      args.path === 'react/jsx-runtime' ? 'export const jsx=(type,props,key)=>({type,props,key});' :
      args.path === '@getpaseo/plugin/client' ? 'export const useFileBytes=()=>({status:"loading"}),useFileUrl=()=>({status:"loading"}),useRpc=()=>()=>Promise.resolve();' :
      args.path === '@getpaseo/plugin/client/ui' ? 'export const DocumentFrame=()=>{},Loading=()=>{};' :
      args.path === 'download' ? 'export const logDownload={};' : 'export const viewerHtml="";', loader: 'js' }));
  } }],
});
let effects, refs, cursor;
globalThis.pdfHooks = {
  useRef(initial) { const index = cursor++; return refs[index] ??= { current: initial }; },
  useEffect(effect) { effects.push(effect); },
  createElement(type, props) { return { type, props }; },
};
const listeners = new Set();
globalThis.window = {
  addEventListener(type, listener) { listeners.add(listener); },
  removeEventListener(type, listener) { listeners.delete(listener); },
};
const { WebReader, PdfPanel } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
const positions = new Map();
let target = 'workspace-a';
// Paseo's useStableEvent keeps its identity while retargeting its callback at render.
const setState = value => positions.set(target, value);
const position = page => ({ page, left: 0, top: 500, scale: '1.25', rotation: 0 });
function mount(saved) {
  refs = []; effects = []; cursor = 0;
  const element = WebReader({ name: 'same.pdf', initialPosition: saved,
    onPosition: setState, onDownloadStatus() {}, foreground: '#eee', background: '#222' });
  const messages = [];
  const frame = { postMessage(value) { messages.push(value); } };
  element.props.ref.current = { contentWindow: frame };
  const cleanup = effects.map(effect => effect()).filter(Boolean);
  for (const listener of listeners) listener({ source: frame, data: { type: 'pdf-ready' } });
  assert.equal(messages.at(-1)?.type, 'pdf-load', 'ready reader receives a load message');
  assert.deepEqual(messages.at(-1).position, saved, 'bridge sends the saved position on reader readiness');
  return {
    report(value) { for (const listener of listeners) listener({ source: frame, data: { type: 'pdf-position', position: value } }); },
    unmount() { cleanup.forEach(cleanup => cleanup()); },
  };
}
const a = mount(position(2));
a.report(position(6));
assert.equal(positions.get('workspace-a').page, 6);
a.report(position(7));
// Host updates its stable setter before the old keyed child's cleanup runs.
target = 'workspace-b';
a.unmount();
await new Promise(resolve => setTimeout(resolve, 250));
assert.equal(positions.has('workspace-b'), false, 'A cleanup must not write A position into B');
assert.equal(positions.get('workspace-a').page, 7, 'quick switch preserves A latest page');
const b = mount(position(3));
b.report(position(4));
a.report(position(8)); // queued messages from the removed iframe must be ignored
assert.equal(positions.get('workspace-a').page, 7);
assert.equal(positions.get('workspace-b').page, 4);
target = 'workspace-a';
b.unmount();
assert.equal(positions.get('workspace-a').page, 7);
const { readerKey, readSavedPosition } = await import('../client/position.ts');
const key = readerKey('host', 'workspace-a', '/same.pdf');
const saved = { readerKey: key, position: position(7) };
assert.deepEqual(readSavedPosition(saved, key), position(7));
assert.equal(readSavedPosition(saved, readerKey('host', 'workspace-b', '/same.pdf')), undefined);
assert.equal(readSavedPosition(saved, readerKey('other-host', 'workspace-a', '/same.pdf')), undefined);
assert.equal(readSavedPosition(saved, readerKey('host', 'workspace-a', '/other.pdf')), undefined);
assert.equal(readSavedPosition({ path: '/same.pdf', position: position(7) }, key), undefined);
assert.notEqual(readerKey('a:b', 'c', '/same.pdf'), readerKey('a', 'b:c', '/same.pdf'));
// Exercise the production panel's owner validation, remount key and state writer.
function panel(workspaceId, state) {
  const writes = [];
  const props = { host: { id: 'host' }, workspaceId, file: { path: '/same.pdf', name: 'same.pdf' },
    theme: { colors: { foreground: '#eee', surface0: '#222' } },
    tab: { state, setState(value) { writes.push(value); } } };
  const element = PdfPanel(props);
  return { key: element.key, bridge: element.type(element.props).props, writes };
}
const panelA = panel('workspace-a', saved);
const panelB = panel('workspace-b', saved);
assert.notEqual(panelA.key, panelB.key);
assert.deepEqual(panelA.bridge.initialPosition, position(7));
assert.equal(panelB.bridge.initialPosition, undefined, 'panel rejects another workspace saved position');
const rejected = mount(panelB.bridge.initialPosition);
rejected.unmount();
panelA.bridge.onPosition(position(9));
assert.deepEqual(panelA.writes[0], { readerKey: key, path: '/same.pdf', position: position(9) });
assert.equal(panelB.writes.length, 0);
panelB.bridge.onPosition(position(3));
assert.equal(panelA.writes.length, 1);
assert.equal(panelA.writes[0].position.page, 9);
assert.deepEqual(panelB.writes[0], { readerKey: readerKey('host', 'workspace-b', '/same.pdf'),
  path: '/same.pdf', position: position(3) });
assert.deepEqual(panel('workspace-b', panelB.writes[0]).bridge.initialPosition, position(3));
console.log('PASS: workspace switching, retargeted host setter, immediate position persistence, stale iframe messages');
