import type { PluginServerContext, PluginHandlerContext } from "@getpaseo/plugin/server";
import { syncStatus, syncControl, loginTerminal, associateProject, setSyncMode, previewPull, applyPull, previewPush, applyPush, fileDifference, libraryStatus, accountLogin, accountLogout, addMapping, removeMapping, accountProjects, mappingSettings, saveMappingSettings, boundProjectDates, historyLabels, createHistoryLabel, type Project } from "./shared/contracts";
import { resolveDirectory, inspectProject, createAssociation, parseProjectLink } from "./server/project";
import { PullManager, writeMode } from "./server/pull";
import { AutomaticPull } from "./server/automatic";
import { writeRemote } from "./server/leafrelay";
import { listProjects } from "./server/projects";
import { MappingRegistry } from "./server/mappings";
import { listAccounts, loginAccount, logoutAccount, accountServer } from "./server/accounts";
import { SyncManager } from "./server/sync";
import { listHistoryLabels, createHistoryLabel as labelCurrentVersion } from "./server/labels";

export default function contribute(server: PluginServerContext) {
  const manager = new SyncManager();
  const mappings = new MappingRegistry();
  const pulls = new PullManager({ idle: (directory, project) => manager.assertPullIdle(directory, project),
    write: (project, changes) => writeRemote(project, changes, manager.executable) });
  const automatic = new AutomaticPull({ pulls, exclusive: (directory, operation) => manager.exclusive(directory, operation),
    validateRoot: async directory => {
      const mapping = (await mappings.list()).find(item => item.root === directory);
      if (!mapping) throw new Error("自动 Pull 目录尚未登记为项目对应关系，请先导入目录。");
      await mappings.resolve(mapping.id);
    },
  });
  let startupError: string | null = null;
  const startup = (async () => {
    const errors: string[] = [];
    try { await mappings.importAutomaticRoots(); }
    catch (error) { errors.push(error instanceof Error ? error.message : "无法导入原有项目目录。"); }
    try { await automatic.restore(); }
    catch (error) { errors.push(error instanceof Error ? error.message : "无法恢复自动 Pull。"); }
    startupError = errors.length ? errors.join("\n") : null;
  })();
  async function status(directory: string) {
    await startup;
    const current = await manager.status(directory), auto = automatic.status(directory);
    if (current.mode === "auto-pull" && startupError && !auto.error) auto.error = startupError;
    return { ...current, automatic: auto };
  }
  async function workspaceDirectory(input: { workspaceId?: string; mappingId?: string }, { paseo }: PluginHandlerContext) {
    if (!input.workspaceId || input.mappingId) throw new Error("请选择已有项目对应关系。旧入口需要工作区。 ");
    const workspace = await paseo.workspaces.ref(input.workspaceId).refresh();
    if (!workspace) throw new Error("当前工作区不可用。");
    return workspace.workspaceDirectory;
  }
  async function root(input: { workspaceId?: string; mappingId?: string; directory: string }, context: PluginHandlerContext) {
    if (input.mappingId) {
      if (input.workspaceId || input.directory) throw new Error("对应关系不能与工作区或相对目录混用。 ");
      return mappings.resolve(input.mappingId);
    }
    return resolveDirectory(await workspaceDirectory(input, context), input.directory);
  }
  async function exclusive<T>(input: { mappingId?: string }, directory: string, operation: () => Promise<T>) {
    return manager.exclusive(directory, async () => {
      if (input.mappingId) await mappings.resolve(input.mappingId);
      return operation();
    });
  }
  async function stopAccount(serverUrl: string) {
    const host = accountServer(serverUrl).host;
    for (const mapping of await mappings.list()) {
      if (new URL(mapping.project.serverUrl).host !== host) continue;
      await manager.exclusive(mapping.root, async () => {
        await automatic.stop(mapping.root);
        if (!mapping.error) await writeMode(mapping.root, "pull");
      });
    }
  }
  server.handle(libraryStatus, async () => {
    await startup;
    return { accounts: await listAccounts(), mappings: await mappings.list(), startupError };
  });
  server.handle(accountProjects, input => listProjects(input.serverUrl));
  server.handle(boundProjectDates, async () => {
    await startup;
    const registered = (await mappings.list()).filter(mapping => !mapping.error);
    const dates: { mappingId: string; lastUpdated: string | null }[] = [], errors: string[] = [];
    for (const serverUrl of new Set(registered.map(mapping => mapping.project.serverUrl))) {
      try {
        const group = registered.filter(item => item.project.serverUrl === serverUrl);
        const projects = new Map((await listProjects(serverUrl, group.map(mapping => mapping.project.id))).map(project => [project.id, project]));
        for (const mapping of group) dates.push({ mappingId: mapping.id, lastUpdated: projects.get(mapping.project.id)?.lastUpdated ?? null });
      } catch { errors.push(`无法更新 ${serverUrl} 的已绑定项目修改时间，请检查登录后刷新。`); }
    }
    return { dates, errors };
  });
  server.handle(mappingSettings, input => mappings.readIgnore(input.mappingId).then(ignorePatterns => ({ ignorePatterns })));
  server.handle(saveMappingSettings, async input => {
    const directory = await mappings.resolve(input.mappingId);
    return exclusive(input, directory, async () => {
      const current = await status(directory);
      if (current.automatic.enabled || ["starting", "running", "stopping"].includes(current.phase)) throw new Error("请先停止同步，再修改 ignore 列表。");
      if (!current.project) throw new Error("项目关联不可用，请重新导入目录。");
      await manager.assertPullIdle(directory, current.project);
      await mappings.writeIgnore(input.mappingId, input.ignorePatterns);
      automatic.clearPreview(directory);
      return {};
    });
  });
  async function labelOperation<T>(mappingId: string, operation: (project: Project) => Promise<T>) {
    await startup;
    const directory = await mappings.resolve(mappingId);
    return exclusive({ mappingId }, directory, async () => {
      const { project } = await inspectProject(directory);
      if (!project) throw new Error("项目关联不可用，请重新导入目录。");
      return operation(project);
    });
  }
  server.handle(historyLabels, input => labelOperation(input.mappingId, listHistoryLabels));
  server.handle(createHistoryLabel, input => labelOperation(input.mappingId, project => labelCurrentVersion(project, input.comment)));
  server.handle(accountLogin, async input => {
    await startup; await loginAccount(input.serverUrl, input.method === "password" ? { email: input.email, password: input.password } : { cookie: input.cookie });
    await stopAccount(input.serverUrl); return { serverUrl: accountServer(input.serverUrl).href };
  });
  server.handle(accountLogout, async input => {
    await startup; await logoutAccount(input.serverUrl);
    await stopAccount(input.serverUrl); return {};
  });
  server.handle(addMapping, async input => { await startup; return mappings.add(input); });
  server.handle(removeMapping, async input => {
    await startup;
    const mapping = (await mappings.list()).find(item => item.id === input.mappingId);
    if (!mapping) throw new Error("对应关系不存在，请刷新列表。");
    await manager.stop(mapping.root);
    await manager.exclusive(mapping.root, async () => {
      await automatic.stop(mapping.root);
      if (!mapping.error) await writeMode(mapping.root, "pull");
      await mappings.remove(mapping.id);
    });
    return {};
  });
  server.handle(associateProject, async (input, context) => {
    const directory = await createAssociation(await workspaceDirectory(input, context), input.directory, input.projectUrl, input.projectName);
    return status(directory);
  });
  server.handle(syncStatus, async (input, context) => status(await root(input, context)));
  server.handle(syncControl, async (input, context) => {
    const directory = await root(input, context);
    await startup;
    {
      await manager.stop(directory);
      await exclusive(input, directory, async () => {
        if (automatic.status(directory).enabled) { await automatic.stop(directory); await writeMode(directory, "pull"); }
      });
    }
    return status(directory);
  });
  server.handle(setSyncMode, async (input, context) => {
    const directory = await root(input, context);
    await startup;
    return exclusive(input, directory, async () => {
      const { project } = await inspectProject(directory);
      if (!project) throw new Error("请先关联 Overleaf 项目。");
      await manager.assertPullIdle(directory, project);
      if (input.mode === "auto-pull" && !(await mappings.list()).some(item => item.root === directory)) await mappings.add({ directory });
      await automatic.stop(directory);
      await writeMode(directory, input.mode);
      if (input.mode === "auto-pull") {
        try { await automatic.start(directory); }
        catch (error) { await writeMode(directory, "pull"); throw error; }
      }
      return status(directory);
    });
  });
  server.handle(previewPull, async (input, context) => {
    const directory = await root(input, context);
    return exclusive(input, directory, () => pulls.preview(directory));
  });
  server.handle(applyPull, async (input, context) => {
    const directory = await root(input, context);
    return exclusive(input, directory, async () => {
      try { await pulls.apply(directory, input.token, { acceptRemote: input.acceptRemote, keepLocal: input.keepLocal }); }
      finally { automatic.clearPreview(directory); }
      return status(directory);
    });
  });
  server.handle(previewPush, async (input, context) => {
    const directory = await root(input, context);
    return exclusive(input, directory, () => pulls.previewPush(directory));
  });
  server.handle(applyPush, async (input, context) => {
    const directory = await root(input, context);
    return exclusive(input, directory, async () => {
      try { await pulls.applyPush(directory, input.token, input.paths); }
      finally { automatic.clearPreview(directory); }
      return status(directory);
    });
  });
  server.handle(fileDifference, async (input, context) => pulls.difference(await root(input, context), input.token, input.path));
  server.handle(loginTerminal, async (input, context) => {
    if (!input.workspaceId || input.mappingId) throw new Error("请在 Overleaf 独立页面使用 Cookie 登录。 ");
    const directory = await root(input, context);
    const cli = await manager.cli();
    if (!cli.available) throw new Error(cli.error!);
    const { project } = await inspectProject(directory);
    const serverUrl = input.projectUrl ? parseProjectLink(input.projectUrl).serverUrl : project?.serverUrl ?? "https://www.overleaf.com/";
    const terminal = await context.paseo.terminals.create({
      workspaceId: input.workspaceId, cwd: directory, name: "Overleaf 登录",
      command: manager.executable, args: ["login", serverUrl],
    });
    return { terminalId: terminal.id };
  });
  return async () => { await startup; await automatic.dispose(); await manager.dispose(); pulls.dispose(); };
}
