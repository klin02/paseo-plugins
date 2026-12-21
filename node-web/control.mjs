import { createHostClient } from '@getpaseo/client/node';
import { readFile, realpath, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function connect() {
  const home = process.env.PASEO_HOME || join(homedir(), '.paseo');
  const status = JSON.parse(execFileSync('paseo', ['daemon', 'status', '--json'], {encoding:'utf8'}));
  if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(status.listen)) throw Error('Expected a loopback Paseo daemon');
  const client = createHostClient(status.listen, {
    clientId:`node-web-${process.pid}`, clientType:'cli', appVersion:'0.21.1',
    localCredential: async () => {
      try { return (await readFile(join(home, 'local-credential'), 'utf8')).trim(); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      }
    },
    reconnect:{enabled:false},
  });
  await client.connect();
  return client;
}
export function controller(client, workspaceId) {
  const call = (name, params) => client.invokePluginRpc('node-web', `node-web.${name}`, {workspaceId, ...params});
  return {
    tabs: () => call('tabs', {}),
    open: url => call('browse', {action:{kind:'open',url,width:1200,height:800}}),
    browse: (id, action) => call('browse', {id,action}),
    assist: (id, origin, action) => call('assist', {id, origin, action}),
    async upload(id, origin, selector, file) {
      const root = await realpath(process.cwd());
      const path = await realpath(file);
      if (!path.startsWith(root+sep)) throw Error('请使用当前目录内的文件');
      const info = await stat(path);
      if (!info.isFile() || info.size > 10_000_000) throw Error('请选择 10 MB 内的文件');
      return call('assist', {id, origin, action:{kind:'upload',selector,name:basename(path),data:await readFile(path,'base64')}});
    },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [workspaceId, cmd, id, origin, selector, filename] = process.argv.slice(2);
  const client = await connect();
  const web = controller(client, workspaceId);
  try {
    if (cmd === 'tabs') console.log(await web.tabs());
    else if (cmd === 'open') {
      const page = await web.open(id);
      console.log(page.id, new URL(page.url).host, page.manual);
    } else if (cmd === 'upload') console.log(await web.upload(id, origin, selector, filename));
    else if (cmd === 'return') console.log((await web.browse(id,{kind:'handoff',manual:true})).manual);
    else if (cmd === 'fill') console.log(await web.assist(id,origin,{kind:cmd,selector,value:await new Response(process.stdin).text()}));
    else if (cmd === 'inspect' || cmd === 'click') console.log(await web.assist(id,origin,{kind:cmd,selector}));
    else throw Error('workspaceId tabs|open|upload|return|inspect|fill|click');
  } finally { await client.close(); }
}
