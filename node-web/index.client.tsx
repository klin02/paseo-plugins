import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, Text, TextInput, View } from 'react-native';
import { useRpc, type PluginClientContext, type PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { browse, tabs, type Frame, type Action } from './shared';

function Panel({ theme, workspaceId }: PluginWorkspacePanelProps) {
  const call = useRpc(browse);
  const listTabs = useRpc(tabs);
  const [pages, setPages] = useState<{id:string,host:string}[]>([]);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [area, setArea] = useState({width: 900, height: 640});
  const current = useRef<string | undefined>(undefined);
  const mounted = useRef(false);
  const pending = useRef(false);
  const rpc = useRef(call);
  rpc.current = call;
  async function refreshTabs() {
    try {
      const available = await listTabs({workspaceId});
      setPages(available);
      if (!current.current || !available.some(page => page.id === current.current)) {
        const page = available[0];
        if (page && !active.current) {
          const next = await call({workspaceId, id:page.id, action:{kind:'frame'}});
          if (mounted.current) {
            current.current = page.id;
            setFrame(next);
            if (next) setUrl(next.url);
          }
        }
      }
    } catch {
      if (mounted.current) setError('页面列表读取失败，请稍后重试。');
    }
  }
  useEffect(() => {
    mounted.current = true;
    void refreshTabs();
    const timer = setInterval(() => {
      const id = current.current;
      if (active.current || pending.current) return;
      pending.current = true;
      void (async () => {
        const available = await listTabs({workspaceId});
        if (!mounted.current) return;
        setPages(available);
        const page = available.find(item => item.id === id) ?? available[0];
        if (!page) {
          current.current = undefined;
          setFrame(null);
          return;
        }
        const next = await rpc.current({workspaceId, id:page.id, action:{kind:'frame'}});
        if (mounted.current && !active.current) {
          current.current = page.id;
          setFrame(next);
          if (next) setUrl(next.url);
        }
      })().catch(() => {
        if (mounted.current) setError('未能连接浏览器，请点「页面列表」重试。');
      }).finally(() => { pending.current = false; });
    }, 1800);
    return () => { mounted.current = false; clearInterval(timer); };
  }, [workspaceId]);
  const active = useRef(false);
  async function run(action: Action, id = current.current) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await call({ workspaceId, id, action });
      if (!mounted.current) return;
      current.current = next?.id;
      setFrame(next);
      if (next) setUrl(next.url);
      if (action.kind === 'type' || !next || action.kind === 'frame') setText('');
      if (!next || action.kind === 'open') void refreshTabs();
    } catch (err) {
      setError(String(err).split('\n')[0].slice(0,220));
    } finally { active.current = false; setBusy(false); }
  }
  const c = theme.colors;
  const row = { flexDirection: 'row' as const, gap: 6, alignItems: 'center' as const };
  const input = { flex: 1, minWidth: 30, padding: 7, color: c.foreground, backgroundColor: c.surface1, borderRadius: 6 };
  const button = (title: string, action: Action) => (
    <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={busy} onPress={() => void run(action)}
      style={{padding: 7, backgroundColor: c.surface1, borderRadius: 6, opacity: busy ? 0.5 : 1}}>
      <Text style={{color: c.foreground}}>{title}</Text>
    </Pressable>
  );
  const open = {kind:'open',url, width: Math.round(Math.min(1600,Math.max(360,area.width))), height: Math.round(Math.min(1200,Math.max(240,area.height)))} as const;
  const width = frame ? Math.min(area.width,area.height*frame.ratio) : 0;
  return <View style={{flex:1, gap:8,padding:8, backgroundColor:c.surface0}}>
    <View style={{...row, flexWrap:'wrap'}}>
      <Pressable onPress={()=>void refreshTabs()}><Text style={{color:c.foreground}}>页面列表</Text></Pressable>
      {pages.map(page => <Pressable key={page.id} disabled={busy} onPress={()=>void run({kind:'frame'},page.id)}
        style={{padding:6,backgroundColor:c.surface1,borderRadius:6}}>
        <Text style={{color:c.foreground}}>{page.id===frame?.id?'● ':''}{page.host}</Text>
      </Pressable>)}
    </View>
    <View style={row}>
      {frame && button('后退',{kind:'back'})}
      <TextInput placeholder="主机 端口或网址" placeholderTextColor={c.foregroundMuted} value={url} onChangeText={setUrl} style={input}
        autoCapitalize="none" autoCorrect={false} onSubmitEditing={()=>void run(open)} />
      {button(busy ? '载入中' : '打开',open)}
    </View>
    <View style={{...row,flexWrap:'wrap'}}>
      {frame ? <>
        {button(frame.manual?'交给助手':'本人接管',{kind:'handoff',manual:!frame.manual})}{button('刷新画面',{kind:'frame'})}{button('重载网页',{kind:'reload'})}
        {button('上翻',{kind:'up'})}{button('下翻',{kind:'down'})}{button('关闭网页',{kind:'close'})}
      </> : <Text style={{color:c.foregroundMuted}}>在 主机 上打开网页。可直接输入端口号，例如 3000。</Text>}
    </View>
    {!!error && <Text selectable style={{color:c.foreground}}>{error}</Text>}
    <View style={{flex:1,alignItems:'center',justifyContent:'center'}} onLayout={({nativeEvent:{layout}})=>setArea({width:layout.width,height:layout.height})}>
      {frame && width > 0 && <View style={{width,height:width/frame.ratio}}>
        <Pressable accessibilityLabel="主机 网页" disabled={busy || !frame.manual}
          style={{width:'100%',height:'100%'}}
          onPressIn={({nativeEvent:e})=>void run({kind:'click',
            x:Math.max(0,Math.min(1,e.locationX/width)),
            y:Math.max(0,Math.min(1,e.locationY/(width/frame.ratio)))})}>
          <Image resizeMode="stretch" style={{width:'100%',height:'100%'}} source={{uri:`data:image/jpeg;base64,${frame.image}`}} />
        </Pressable>
      </View>}
    </View>
    {frame && !frame.manual && <Text style={{color:c.foregroundMuted}}>助手可填报。需要登录或检查时，点「本人接管」。</Text>}
    {frame?.manual && <View style={row}>
      <TextInput secureTextEntry autoCapitalize="none" autoCorrect={false} placeholder="点网页输入框，在这里键入后点输入" placeholderTextColor={c.foregroundMuted} value={text} onChangeText={setText} style={input}
        onSubmitEditing={()=>void run({kind:'type',text})}/>
      {button('输入',{kind:'type',text})}{button('清空',{kind:'erase'})}{button('回车',{kind:'enter'})}
    </View>}
  </View>;
}

export default function contribute(client: PluginClientContext) {
  return client.addWorkspacePanel({id:'web',title:'Node Web',icon:'Globe',Component:Panel});
}
