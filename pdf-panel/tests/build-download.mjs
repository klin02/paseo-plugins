import { build } from 'esbuild';
const result = await build({ stdin: {
  contents: 'export { savePdf } from "./client/web.ts"; export { downloadLabel } from "./client/download-state.ts";',
  resolveDir: process.cwd(),
}, bundle: true, write: false, format: 'iife', globalName: 'pdfDownloads', platform: 'browser',
  plugins: [{ name: 'host-stubs', setup(plugin) {
    plugin.onResolve({ filter: /^(react|react-native)$/ }, args => ({ path: args.path, namespace: 'host-stubs' }));
    plugin.onLoad({ filter: /.*/, namespace: 'host-stubs' }, args => ({ contents: args.path === 'react' ?
      'export const createElement=()=>{}; export const useEffect=()=>{}; export const useRef=()=>{};' :
      'export const Platform={OS:"web"};', loader: 'js' }));
  } }],
});
export const downloadScript = result.outputFiles[0].text;
