import type { PluginServerContext } from '@getpaseo/plugin/server';
import { active, publish, type Row } from './shared/progress';

export default function contribute(server: PluginServerContext) {
  // Only the live shortcut is ephemeral. Timeline cards survive reconnects.
  const live = new Map<string, Map<string, Row>>();
  const listeners = new Map<string, Set<() => void>>();
  server.handle(active, ({ agentId }, { push }) => {
    const send = () => {
      const jobs = Array.from(live.get(agentId)?.values() ?? []);
      void push({ agentId, jobs }).catch(() => {});
    };
    const group = listeners.get(agentId) ?? new Set();
    listeners.set(agentId, group);
    group.add(send);
    send();
    return () => {
      group.delete(send);
      if (!group.size) listeners.delete(agentId);
    };
  });
  server.handle(publish, async ({ agentId, child, job, update }, { paseo }) => {
    const main = paseo.agents.ref(agentId);
    const target = child ? paseo.agents.ref(child) : null;
    const [parent, sub] = await Promise.all([main.refresh(), target?.refresh()]);
    if (!parent || parent.agent.archivedAt) throw new Error('Missing or archived main chat');
    if (child && (!sub || sub.agent.archivedAt || child === agentId ||
        sub.agent.workspaceId !== parent.agent.workspaceId ||
        sub.agent.labels?.['paseo.parent-agent-id'] !== agentId)) {
      throw new Error('Detail destination must be a live direct child in the same workspace');
    }
    const id = `progress-${job}`;
    const item = { type: 'plugin' as const, id, kind: 'job-progress', version: 1 };
    const { detail, ...status } = update;
    const data: Row = { ...status, job, time: Date.now(), expanded: false,
      ...(child ? { child } : detail ? { detail } : {}) };
    await main.timeline.append({ ...item, data });
    const jobs = live.get(agentId) ?? new Map<string, Row>();
    if (data.state === 'running') jobs.set(job, data);
    else jobs.delete(job);
    if (jobs.size) live.set(agentId, jobs);
    else live.delete(agentId);
    listeners.get(agentId)?.forEach(send => send());
    if (target) {
      await target.timeline.append({ ...item, data: { ...update, job, time: data.time, expanded: true } });
    }
    return { main: true, detail: !!target };
  });
  return () => { listeners.clear(); live.clear(); };
}
