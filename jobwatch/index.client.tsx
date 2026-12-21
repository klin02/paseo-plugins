import type { PluginClientContext } from '@getpaseo/plugin/client';
import { row } from './shared/progress';
import { Card, LiveJobs, Shortcut } from './client/progress';

export default function contribute(client: PluginClientContext) {
  const removeRow = client.addTimelineRenderer({ kind: 'job-progress', version: 1, schema: row,
    Component: ({ item, theme, layout }) => <Card job={item.data} theme={theme} layout={layout} /> });
  const removeScreen = client.addScreen({ id: 'jobs', title: '运行中的任务', Component: LiveJobs });
  const removeShortcut = client.addComposerPillItem({ id: 'live', title: '任务进度', Component: props => <Shortcut {...props} client={client} /> });
  return () => { removeShortcut(); removeScreen(); removeRow(); };
}
