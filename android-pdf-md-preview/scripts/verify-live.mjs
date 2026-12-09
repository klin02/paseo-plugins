import { createHostClient } from '@getpaseo/client/node';
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const home=process.env.PASEO_HOME ?? process.env.HOME+'/.paseo';
const agentId=process.argv[2];
if(!agentId) throw new Error('Usage: node scripts/verify-live.mjs <agent-id> (run from plugin root)');
const sdkVersion=JSON.parse(await readFile('node_modules/@getpaseo/plugin/package.json','utf8')).version;
const client=createHostClient('127.0.0.1:6768',{clientId:'preview-plugin-verification',clientType:'cli',appVersion:sdkVersion,localCredential:async()=> (await readFile(home+'/local-credential','utf8')).trim(),reconnect:{enabled:false}});
try {
 await client.connect();
 const catalog=await client.getPluginCatalog();
 const own=catalog.find(x=>x.id==='android-pdf-md-preview');
 assert.ok(own,'Plugin must be present in the live catalog');
 await mkdir('.tmp',{recursive:true});
 await writeFile('.tmp/client-bundle.js',own.clientBundle);
 const runtime = {
  '@getpaseo/plugin': require('@getpaseo/plugin'),
  '@getpaseo/plugin/client': {},
  '@getpaseo/plugin/client/ui': {},
  '@tanstack/react-query': {},
  react: require('react'),
  'react/jsx-runtime': require('react/jsx-runtime'),
  'react-native': {Platform:{OS:'android'},AppState:{addEventListener:()=>({remove(){}})}},
  zod: require('zod'),
 };
 const factory=vm.runInNewContext(own.clientBundle,{setTimeout,clearTimeout}, {timeout:3000});
 const plugin=factory(name=> {assert.ok(name in runtime,'Disallowed runtime import '+name);return runtime[name];});
 runtime['react-native'].Platform.OS='web';
 const stopWeb=plugin.default(new Proxy({}, {get(){throw new Error('Desktop must not register native preview contributions');}}));
 stopWeb();
 runtime['react-native'].Platform.OS='android';
 console.log('web client: no native panels or timeline transforms registered');
 const panels=[], transformers=[], renderers=[], documentPanels=[];
 const tabRequests=[];
 const remove=plugin.default({
  rpc: (contract,input) => client.invokePluginRpc('android-pdf-md-preview',contract.name,input),
  addWorkspacePanel: value => {documentPanels.push(value);return ()=>{};},
  addCommandCenterItem: ()=>()=>{},
  openPanel: (id,options) => tabRequests.push({id,options}),
  addFilePanel: value => {panels.push(value);return ()=>{};},
  addTimelineTransformer: value => {transformers.push(value);return ()=>{};},
  addTimelineRenderer: value => {renderers.push(value);return ()=>{};},
 });
 assert.equal(panels.length,3); assert.equal(transformers.length,2); assert.equal(renderers.length,1);
 assert.ok(documentPanels.some(x=>x.id==='preview-documents'),'Recovery panel must register synchronously before the list RPC');
 for(const transform of transformers) {
  assert.equal(transform.transform({item:{text:'ordinary **Markdown**'},phase:'complete'}),undefined);
  assert.equal(transform.transform({item:{text:'>     ![code](missing.svg)'},phase:'complete'}),undefined);
  const output=transform.transform({item:{text:'![figure](examples/assets/diagram.svg)'},phase:'streaming'});
  assert.equal(output.items[0].data.phase,'streaming');
  assert.equal(output.items[0].kind,'svg-message');
 }
 await new Promise(resolve=>setTimeout(resolve,100));
 console.log('live client bundle imports/registrations/transforms passed',{bytes:own.clientBundle.length,panels:panels.map(x=>x.id)});
 const target={agentId};
 const path=process.cwd()+'/examples/preview-demo.pdf';
 const info=await client.invokePluginRpc('android-pdf-md-preview','preview.pdf.info',{...target,path});
 console.log('live pdf info',info);
 const doc=await client.invokePluginRpc('android-pdf-md-preview','preview.document.open',{...target,source:path});
 const same=await client.invokePluginRpc('android-pdf-md-preview','preview.document.open',{...target,source:path});
 assert.equal(doc.id,same.id);
 const md=await client.invokePluginRpc('android-pdf-md-preview','preview.document.open',{...target,source:process.cwd()+'/examples/README.md'});
 assert.notEqual(doc.id,md.id);
 const content=await client.invokePluginRpc('android-pdf-md-preview','preview.document.read',{...target,path:md.path});
 assert.match(content.text, /Preview smoke test/);
 const restored=await client.invokePluginRpc('android-pdf-md-preview','preview.document.list',{});
 assert.ok(restored.some(x=>x.id===doc.id));
 console.log('live stable document tabs',{pdf:doc.id,markdown:md.id,restored:restored.length});
 const launch=panels[0].Component({file:{path},workspaceId:doc.workspaceId});
 await launch.props.open({...target,source:path});
 await launch.props.open({...target,source:path});
 await launch.props.open({...target,source:md.path});
 assert.equal(tabRequests.length,3);
 assert.equal(tabRequests[0].id,tabRequests[1].id);
 assert.notEqual(tabRequests[0].id,tabRequests[2].id);
 assert.equal(documentPanels.filter(panel=>panel.id===doc.id).length,1);
 assert.equal(documentPanels.filter(panel=>panel.id===md.id).length,1);
 console.log('live document-tab controller: repeat focuses once, distinct document creates second tab; restoration deduped');
 remove();
 const coldPanels=[]; let coldLists=0;
 const stopCold=plugin.default({
  rpc: (contract,input) => {
   if(contract.name==='preview.document.list' && coldLists++===0) return Promise.reject(new Error('Simulated cold-start transport not ready'));
   return client.invokePluginRpc('android-pdf-md-preview',contract.name,input);
  },
  addWorkspacePanel: value => {coldPanels.push(value);return ()=>{};},
  addCommandCenterItem: ()=>()=>{}, openPanel: ()=>{},
  addFilePanel: ()=>()=>{}, addTimelineTransformer: ()=>()=>{}, addTimelineRenderer: ()=>()=>{},
 });
 try {
  assert.ok(coldPanels.some(x=>x.id==='preview-documents'));
  const deadline=Date.now()+6000;
  while(!coldPanels.some(x=>x.id===doc.id) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(coldLists>=2,'A failed cold-start list must retry');
  assert.ok(coldPanels.some(x=>x.id===doc.id),'Persisted PDF must register without reopening its source');
  assert.ok(coldPanels.some(x=>x.id===md.id));
  assert.equal(coldPanels.filter(x=>x.id===doc.id).length,1);
  console.log('live cold client: first list transport fails; retry restores persisted PDF/MD IDs without source clicks');
 } finally {stopCold();}
 await mkdir('.tmp',{recursive:true});
 for(const page of [1,2]) {
  const image=await client.invokePluginRpc('android-pdf-md-preview','preview.pdf.page',{...target,path,version:info.version,page,width:1920});
  await writeFile('.tmp/page-'+page+'.png',Buffer.from(image.uri.split(',')[1],'base64'));
  console.log('live pdf page',{page,width:image.width,height:image.height,dataLength:image.uri.length});
 }
 for (const source of ['./assets/diagram.svg','./assets/raster.png']) {
  const image=await client.invokePluginRpc('android-pdf-md-preview','preview.image',{...target,source,documentPath:process.cwd()+'/examples/README.md',width:1920});
  await writeFile('.tmp/'+(source.endsWith('svg')?'svg':'raster')+'.png',Buffer.from(image.uri.split(',')[1],'base64'));
  console.log('live markdown image',{source,width:image.width,height:image.height,dataLength:image.uri.length});
 }
 try {await client.invokePluginRpc('android-pdf-md-preview','preview.image',{...target,source:'/etc/passwd',width:1920});throw Error('outside path unexpectedly allowed')}catch(e){if(!String(e).includes('inside the active workspace'))throw e;console.log('live rejected outside workspace');}
}finally{await client.close()}
