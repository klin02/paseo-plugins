import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSubscription, useWorkspaceLayout, type PluginClientContext, type PluginComposerPillItemProps, type PluginScreenProps } from '@getpaseo/plugin/client';
import { pinToChat } from './web';
import { ComposerPill, ScrollView } from '@getpaseo/plugin/client/ui';
import { active, type Row } from '../shared/progress';

const labels = { running: '进行中', done: '已完成', failed: '失败', blocked: '需处理', stopped: '已停止' };
type Props = Pick<PluginScreenProps, 'theme' | 'layout'> & { job: Row; openChild?: () => void };
function duration(sec: number) {
  if (sec < 60) return `${sec}秒`;
  const hours = Math.floor(sec / 3600);
  return `${hours ? `${hours}时` : ''}${Math.floor(sec / 60) % 60}分`;
}
export function Card({ job, theme, layout, openChild }: Props) {
  const [show, toggle] = useState(job.expanded);
  const c = theme.colors;
  const opinion = job.assessment;
  const opinionTone = opinion && { '正常': c.statusSuccess, '已恢复': c.statusSuccess,
    '关注': c.statusWarning, '证据不足': c.statusWarning, '异常': c.statusDanger }[opinion.level];
  const small = { fontSize: theme.fontSize?.sm ?? 12, color: c.foregroundMuted };
  const tone = { running: c.accent, done: c.statusSuccess, failed: c.statusDanger,
    blocked: c.statusWarning, stopped: c.foregroundMuted }[job.state];
  return <View style={{ marginVertical: 5, padding: layout.compact ? 10 : 14, gap: 7,
    borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
      <Text style={{ ...small, color: tone, fontWeight: '600' }}>{labels[job.state]}{job.percent != null ? ` · ${job.percent}%` : ''}</Text>
      <Text style={{ ...small, color: c.foreground, flexShrink: 1 }}>{job.job}</Text>
      <Text style={{ ...small, marginLeft: 'auto' }}>{new Date(job.time).toLocaleString()}</Text>
    </View>
    <Text selectable style={{ color: c.foreground, fontSize: theme.fontSize?.base ?? 14 }}>{job.summary}</Text>
    {job.percent != null && <View style={{ height: 4, borderRadius: 2, backgroundColor: c.surface2 }}>
      <View style={{ height: 4, borderRadius: 2, width: `${job.percent}%`, backgroundColor: tone }} />
    </View>}
    {job.experiments?.map((x, i) => <View key={`${x.name}-${i}`} style={{
      borderTopWidth: 1, borderColor: c.border, paddingTop: 6, gap: 4 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <Text selectable style={{ ...small, fontWeight: '600', color: c.foreground }}>{x.name}</Text>
        <Text selectable style={{ ...small, flexShrink: 1 }}>{x.stage}{x.percent != null ? ` · ${x.percent}%` : ''}</Text>
        <Text style={{ ...small, marginLeft: 'auto', color: { running: c.accent, done: c.statusSuccess,
          failed: c.statusDanger, blocked: c.statusWarning, stopped: c.foregroundMuted }[x.state] }}>{labels[x.state]}</Text>
      </View>
      <Text selectable style={small}>已用 {x.elapsedSec == null ? '未知' : duration(x.elapsedSec)}
        {x.state === 'running' ? `  ·  预计剩余 ${x.remainingSec == null ? '待估' : `约 ${duration(x.remainingSec)}`}` : ''}
        {x.state === 'running' && x.estimateBasis ? `（${x.estimateBasis}）` : ''}</Text>
    </View>)}
    {opinion && <Text selectable style={{ ...small, color: opinionTone }}>
      DSH · {opinion.level}：{opinion.reason}
    </Text>}
    {job.child && (openChild ? <Pressable accessibilityRole="button" onPress={openChild}>
      <Text style={{ ...small, color: c.accent }}>打开子会话明细 ↗</Text>
    </Pressable> : <Text style={small}>明细 · 子会话 {job.child.slice(0,8)}</Text>)}
    {!!job.detail && <Pressable accessibilityRole="button" onPress={() => toggle(!show)}>
      <Text style={small}>{show ? '收起明细 ▴' : '查看明细 ▾'}</Text>
    </Pressable>}
    {show && !!job.detail && <Text selectable style={{ ...small, color: c.foreground }}>{job.detail}</Text>}
  </View>;
}

function compactDuration(seconds?: number) {
  if (seconds == null) return '—';
  return `${Math.floor(seconds / 3600)}h${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}m`;
}

function PinnedJobs({ jobs, theme, open, first }: Pick<PluginComposerPillItemProps, 'theme'> & {
  jobs: Row[]; first: Row; open: () => void;
}) {
  const [folded, setFolded] = useState(false);
  const ref = useRef<View>(null);
  useLayoutEffect(() => pinToChat(ref.current), []);
  const c = theme.colors;
  const level = first.assessment?.level;
  const tone = level === '异常' ? c.statusDanger : level === '关注' || level === '证据不足' ? c.statusWarning : c.accent;
  const muted = { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 };
  const text = { ...muted, color: c.foreground };
  const lines = [first, ...jobs.filter(j => j !== first)].flatMap(j =>
    j.experiments?.map(x => ({ ...x, name: jobs.length > 1 ? `${j.job} · ${x.name}` : x.name })) ??
    [{ name: j.job, stage: j.summary, state: j.state, percent: j.percent }]);
  const visible = lines.filter(x => x.state !== 'done' && x.state !== 'stopped');
  const items = visible.length ? visible : lines;
  const timed = items.some(x => x.elapsedSec != null || x.remainingSec != null);
  const limit = 3;
  const nameWidth = timed ? '27%' : '33%';
  const time = new Date(first.time).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', hour12:false});
  return <View style={{ width: 0, height: 0, overflow: 'hidden' }}>
    <View ref={ref} testID="jobwatch-pinned" style={{ position: 'absolute', zIndex: 2, top: 10, right: 12,
      width: folded ? undefined : 358, maxWidth: '94%', borderWidth: 1, borderRadius: 12, borderColor: c.border,
      backgroundColor: c.surface1, paddingHorizontal: 10, paddingVertical: 6, gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="打开监控详情" onPress={open}
          style={{ flex: folded ? undefined : 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tone }} />
          <Text style={{ ...text, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{jobs.length === 1 ? first.job : `${jobs.length} 个任务`}</Text>
          <Text style={{ ...muted, color: tone }}>{level ? `DSH ${level}` : '监控中'}</Text>
        </Pressable>
        {!folded && <Text style={muted}>{time}</Text>}
        <Pressable accessibilityRole="button" accessibilityLabel={folded ? '展开进度卡' : '收起进度卡'}
          onPress={() => setFolded(!folded)} style={{ minWidth: 32, minHeight: 24, justifyContent: 'center' }}>
          <Text style={{ ...muted, textAlign: 'center' }}>{folded ? '展开' : '收起'}</Text>
        </Pressable>
      </View>
      {!folded && <Pressable accessibilityRole="button" accessibilityLabel="查看全部实验" onPress={open} style={{ gap: 4 }}>
        {timed && <View style={{ flexDirection: 'row' }}>
          <Text style={{ ...muted, width: nameWidth, marginRight: 6 }}>实验</Text>
          <Text style={{ ...muted, flex: 1 }}>阶段</Text>
          <Text style={{ ...muted, width: 53, textAlign: 'right' }}>已用</Text>
          <Text style={{ ...muted, width: 64, textAlign: 'right' }}>预计剩余</Text>
        </View>}
        {items.slice(0, limit).map((x, i) => <View key={i} style={{ flexDirection: 'row', alignItems: 'center', minHeight: 17 }}>
          <Text numberOfLines={1} style={{ ...text, width: nameWidth, marginRight: 6 }}>{x.name}</Text>
          <Text numberOfLines={1} style={{ ...muted, flex: 1, color: x.state === 'failed' ? c.statusDanger : x.state === 'blocked' ? c.statusWarning : c.foregroundMuted }}>{x.percent == null ? '' : `${x.percent}% `}{x.stage}</Text>
          {timed && <><Text style={{ ...text, width: 53, textAlign: 'right' }}>{compactDuration(x.elapsedSec)}</Text>
            <Text style={{ ...muted, width: 64, textAlign: 'right' }}>{x.state !== 'running' ? labels[x.state] : x.remainingSec == null ? '待估' : `≈${compactDuration(x.remainingSec)}`}</Text></>}
        </View>)}
        {items.length > limit && <Text style={muted}>另有 {items.length - limit} 项 · 查看全部 ↗</Text>}
        {first.assessment && level !== '正常' && <Text numberOfLines={2} style={{ ...muted, color: tone }}>{first.assessment.reason}</Text>}
      </Pressable>}
    </View>
  </View>;
}

function useJobs(agentId: string) {
  const [snapshot, set] = useState<{agentId: string; jobs: Row[]}>();
  const stream = useSubscription(active, { agentId }, set);
  return { jobs: snapshot?.agentId === agentId ? snapshot.jobs : [], error: stream.status === 'error' };
}
// Paseo headers belong to workspaces. Keep the shortcut scoped to the focused chat,
// including when several composers are mounted in split panes.
export function Shortcut({ client, agentId, workspaceId, layout, theme, openScreen }: PluginComposerPillItemProps & { client: PluginClientContext }) {
  const { jobs, error } = useJobs(agentId);
  const focused = useWorkspaceLayout(workspaceId, state => {
    const tab = state.tabs.find(t => t.id === state.focusedTabId);
    return tab?.panelId === 'paseo/agent' && tab.params.agentId === agentId;
  });
  const urgent = jobs.find(j => j.assessment?.level === '异常');
  const warning = jobs.find(j => ['关注', '证据不足'].includes(j.assessment?.level ?? ''));
  const first = urgent ?? warning ?? jobs[0];
  const count = jobs.reduce((n, j) => n + (j.experiments?.filter(x => x.state === 'running').length ?? 1), 0);
  const label = urgent ? '进度 · 异常' : warning ? '进度 · 关注' : `进度 · ${count || jobs.length}`;
  const title = first && `任务进度 · ${first.job} · ${first.summary}`;
  useEffect(() => {
    if (!focused || !title || error) return;
    const button = client.addHeaderButton({ id: `progress-${agentId}`, workspaceId, button: {
      title, icon: urgent ? 'TriangleAlert' : 'Activity', label,
      behavior: { kind: 'action', onPress: () => client.openScreen({ screenId: 'jobs', params: { agentId } }) },
    } });
    return () => button.remove();
  }, [client, workspaceId, agentId, focused, error, title, label, !!urgent]);
  if (!focused || !first || error) return null;
  const open = () => openScreen({ screenId: 'jobs', params: { agentId } });
  if (layout.platform !== 'web') return <ComposerPill icon="Activity" label={first.summary} onPress={open} />;
  return <PinnedJobs key={agentId} jobs={jobs} first={first} theme={theme} open={open} />;
}
export function LiveJobs({ params, theme, layout, navigation, host }: PluginScreenProps) {
  const { jobs, error } = useJobs(params.agentId);
  return <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 10 : 20 }}>
    {(error || !jobs.length) && <Text style={{ color: theme.colors.foregroundMuted }}>{error ? '进度连接已断开，请查看会话中的最后一次更新。' : '暂无活动更新，已结束的任务请查看会话记录。'}</Text>}
    {jobs.map(job => <Card key={job.job} job={job} layout={layout} theme={theme}
      openChild={navigation && job.child ? () => navigation.openAgent({ agentId: job.child!, serverId: host.id }) : undefined} />)}
  </ScrollView>;
}
