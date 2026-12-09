import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, Text, TextInput, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { syncControl, syncStatus, setSyncMode, previewPull, applyPull, previewPush, applyPush, fileDifference, mappingSettings, saveMappingSettings, historyLabels, createHistoryLabel, type HistoryLabel, type PullPreview, type SyncStatus, type Mapping } from "../shared/contracts";

const labels = { add: "新增", update: "修改", delete: "删除", conflict: "两端冲突", local: "仅本地变化", remote: "仅远端变化" };
function displayError(value: unknown) {
  return (value instanceof Error ? value.message : String(value)).replace(/^Request failed:\s*/, "")
    .replace(/\s+requestType=plugin\.rpc\.invoke\.request code=\w+$/, "");
}
type Difference = { path: string; local: string | null; remote: string | null; localBytes: number | null; remoteBytes: number | null; binary: boolean; truncated: boolean };

export function OverleafPanel({ mapping, theme, disabled = false }: Pick<PluginScreenProps, "theme" | "layout"> & { mapping: Mapping; disabled?: boolean }) {
  const read = useRpc(syncStatus), control = useRpc(syncControl);
  const changeMode = useRpc(setSyncMode), preview = useRpc(previewPull), pull = useRpc(applyPull);
  const pushPreview = useRpc(previewPush), push = useRpc(applyPush), difference = useRpc(fileDifference);
  const readSettings = useRpc(mappingSettings), saveSettings = useRpc(saveMappingSettings);
  const readLabels = useRpc(historyLabels), addLabel = useRpc(createHistoryLabel);
  const [settingsVisible, setSettingsVisible] = useState(false), [gitVisible, setGitVisible] = useState(false), [labelsVisible, setLabelsVisible] = useState(false);
  const [remoteLabels, setRemoteLabels] = useState<HistoryLabel[] | null>(null), [labelName, setLabelName] = useState("");
  const [ignore, setIgnore] = useState(""), [savedIgnore, setSavedIgnore] = useState<string | null>(null);
  const [plan, setPlan] = useState<PullPreview | null>(null);
  const [choices, setChoices] = useState<Record<string, "remote" | "local">>(() => Object.create(null));
  const [selected, setSelected] = useState<string[]>([]);
  const [visible, setVisible] = useState(100);
  const [diff, setDiff] = useState<Difference | null>(null);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [error, setError] = useState(""), [pollError, setPollError] = useState(""), [notice, setNotice] = useState("");
  const [working, setBusy] = useState(false);
  const busy = working || disabled;
  const actionInFlight = useRef(false), sequence = useRef(0);
  const target = { mappingId: mapping.id };
  const legacyActive = !!status && ["starting", "running", "stopping"].includes(status.phase);
  const automatic = status?.automatic;
  const active = legacyActive || !!automatic?.enabled;
  const legacyError = status?.mode === "two-way" ? status.error : null;
  const currentPlan = plan ?? (automatic?.preview?.needsReview ? automatic.preview : null);
  const foreground = { color: theme.colors.foreground }, muted = { color: theme.colors.foregroundMuted };
  const card = { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12, padding: 16, gap: 12 };
  useEffect(() => {
    let live = true, pending = false;
    setPlan(null); setStatus(null); setError(""); setPollError(""); setNotice("");
    const refresh = async () => {
      if (pending || actionInFlight.current) return;
      pending = true; const request = ++sequence.current;
      try {
        const next = await read({ mappingId: mapping.id });
        if (live && request === sequence.current) { setStatus(next); setPollError(""); }
      } catch (value) { if (live && request === sequence.current) setPollError(displayError(value)); }
      finally { pending = false; }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 2500);
    return () => { live = false; ++sequence.current; clearInterval(timer); };
  }, [read, mapping.id]);
  useEffect(() => {
    let live = true; setSavedIgnore(null);
    void readSettings({ mappingId: mapping.id }).then(result => {
      if (live) { const value = result.ignorePatterns.join("\n"); setIgnore(value); setSavedIgnore(value); }
    }).catch(value => { if (live) setError(displayError(value)); });
    return () => { live = false; };
  }, [readSettings, mapping.id]);
  useEffect(() => { setPlan(null); }, [status?.mode]);
  useEffect(() => { setChoices(Object.create(null)); setSelected([]); setDiff(null); setVisible(100); }, [currentPlan?.token]);

  async function act(action: "save-settings" | "stop" | "refresh" | "mode-pull" | "mode-auto" | "preview-pull" | "preview-push" | "apply-pull" | "apply-push" | "read-labels" | "create-label") {
    if (actionInFlight.current || disabled) return;
    actionInFlight.current = true; setBusy(true); setError(""); setNotice("");
    const request = ++sequence.current;
    try {
      if (action === "read-labels") {
        setLabelsVisible(true);
        const next = await readLabels(target);
        if (request === sequence.current) setRemoteLabels(next);
      } else if (action === "create-label") {
        const next = await addLabel({ ...target, comment: labelName.trim() });
        if (request === sequence.current) {
          setRemoteLabels(previous => [next, ...(previous ?? []).filter(label => label.id !== next.id)]);
          setLabelName(""); setNotice(`已为远端版本 ${next.version} 添加 History 标签“${next.comment}”。`);
        }
      } else if (action === "save-settings") {
        await saveSettings({ mappingId: mapping.id, ignorePatterns: ignore.split("\n").map(line => line.trim()).filter(Boolean) });
        if (request === sequence.current) { setSavedIgnore(ignore); setPlan(null); setNotice("ignore 列表已保存，请重新检查同步变化。"); }
      } else if (action === "mode-pull" || action === "mode-auto") {
        const next = await changeMode({ ...target, mode: action === "mode-pull" ? "pull" : "auto-pull" });
        if (request === sequence.current) { setPlan(null); setStatus(next); }
      } else if (action === "preview-pull" || action === "preview-push") {
        setPlan(null);
        const next = await (action === "preview-pull" ? preview(target) : pushPreview(target));
        if (request === sequence.current) setPlan(next);
      } else if (action === "apply-pull" || action === "apply-push") {
        if (!currentPlan || currentPlan.operation !== (action === "apply-pull" ? "pull" : "push")) throw new Error("请先检查对应方向的变化。");
        const token = currentPlan.token;
        const acceptRemote = Object.keys(choices).filter(path => choices[path] === "remote");
        const keepLocal = Object.keys(choices).filter(path => choices[path] === "local");
        setPlan(null);
        const next = action === "apply-pull" ? await pull({ ...target, token, acceptRemote, keepLocal }) : await push({ ...target, token, paths: selected });
        if (request === sequence.current) {
          setStatus(next);
          setNotice(`${action === "apply-pull" ? "Pull" : "Push"} 已完成，更新 ${next.pullHistory?.applied ?? 0} 个文件；保留本地 ${next.pullHistory?.keptLocal ?? 0} 个。未选择的待处理文件保持原样，Git 历史已记录。`);
        }
      } else {
        const next = action === "refresh" ? await read(target) : await control({ ...target, action: "stop" });
        if (request === sequence.current) setStatus(next);
      }
    } catch (value) {
      if (request === sequence.current) {
        setError(displayError(value));
        if (action === "create-label") setRemoteLabels(null);
        if (action === "apply-pull" || action === "apply-push") {
          setStatus(current => current ? { ...current, pullHistory: null, automatic: { ...current.automatic, preview: null } } : current);
          try { const next = await read(target); if (request === sequence.current) setStatus(next); }
          catch { if (request === sequence.current) setNotice("无法读取最新同步结果，请刷新状态并检查保留的 Git 快照。"); }
        }
      }
    } finally { actionInFlight.current = false; setBusy(false); }
  }
  async function showDifference(path: string) {
    if (!currentPlan || actionInFlight.current) return;
    actionInFlight.current = true; setBusy(true); setError(""); const request = ++sequence.current;
    try {
      const next = await difference({ ...target, token: currentPlan.token, path });
      if (request === sequence.current) setDiff({ path, ...next });
    } catch (value) { if (request === sequence.current) setError(displayError(value)); }
    finally { actionInFlight.current = false; setBusy(false); }
  }
  function choose(path: string, value: "remote" | "local") {
    setChoices(previous => { const next = Object.assign(Object.create(null), previous); if (next[path] === value) delete next[path]; else next[path] = value; return next; });
  }
  function button(label: string, onPress: () => void, disabled = busy, primary = false) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={{ borderWidth: 1, borderColor: primary ? theme.colors.accent : theme.colors.border, backgroundColor: primary ? theme.colors.accent : theme.colors.surface1,
        paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, opacity: disabled ? 0.45 : 1 }}>
      <Text style={{ color: primary ? theme.colors.accentForeground : theme.colors.foreground, fontWeight: "600" }}>{label}</Text>
    </Pressable>;
  }
  const canPreview = !busy && !!status?.project && status.cli.available && !legacyActive && status.mode !== "two-way";
  return <View style={{ gap: 12 }}>
    <Text style={{ ...foreground, fontWeight: "600" }}>{!status ? "正在读取同步状态…" : legacyActive ? "旧版双向客户端仍在运行，请先停止" : status.mode === "two-way" ? "旧版双向配置（已停止）" : automatic?.running ? "正在自动检查远端…" : automatic?.enabled ? "自动 Pull 已开启 · Push 手动确认" : "手动同步"}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {button("Pull 检查", () => void act("preview-pull"), !canPreview, true)}
      {button("Push 检查", () => void act("preview-push"), !canPreview)}
      {button(automatic?.enabled ? "停止自动 Pull" : "开启自动 Pull", () => void act(automatic?.enabled ? "stop" : "mode-auto"), busy || !status?.project || legacyActive)}
      {button(labelsVisible ? "收起 History 标签" : "History 标签", () => { if (labelsVisible) setLabelsVisible(false); else void act("read-labels"); }, busy || !status?.project)}
      {button(settingsVisible ? "收起设置" : "设置", () => setSettingsVisible(value => !value))}
      {button(gitVisible ? "收起 Git 历史" : "Git 历史", () => setGitVisible(value => !value), busy || !status)}
      {button("打开 Overleaf", () => { void Linking.openURL(mapping.project.url).catch(() => setError("无法打开 Overleaf 项目。")); })}
      {legacyActive && button("停止旧版同步", () => void act("stop"))}
    </View>
    <Text style={muted}>Pull 先检查远端，已有本地文件的修改或删除等你确认；Push 仅上传你选中的文件。</Text>
    {!!automatic?.enabled && <Text style={muted}>约每 60 秒自动 Pull 新增文件，关闭页面后继续；待处理 {automatic.preview?.needsReview ?? 0} 项。</Text>}
    {automatic?.lastCheckAt && <Text style={muted}>上次自动检查：{new Date(automatic.lastCheckAt).toLocaleString()}</Text>}
    {status?.cli.error && <Text style={foreground} selectable>{status.cli.error}</Text>}
    {labelsVisible && <View style={card}>
      <Text style={{ ...foreground, fontSize: 18, fontWeight: "600" }}>Overleaf History 标签</Text>
      <Text style={muted}>标记读取到的最新 History 版本，不会上传本地文件。请先完成 Push；之后的远端修改不包含在标签中。</Text>
      <TextInput accessibilityLabel="History 标签名称" value={labelName} onChangeText={setLabelName} maxLength={200} editable={!busy}
        placeholder="例如：初次上传 / 实验更新 / 投稿版本" placeholderTextColor={theme.colors.foregroundMuted}
        style={{ ...foreground, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, padding: 12 }} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {button("为当前远端版本加标签", () => void act("create-label"), busy || !labelName.trim() || remoteLabels === null, true)}
        {button("刷新 History 标签", () => void act("read-labels"))}
      </View>
      {remoteLabels === null ? <Text style={muted}>{busy ? "正在读取标签…" : "标签尚未载入，请刷新标签列表。"}</Text> : !remoteLabels.length ? <Text style={muted}>远端暂无 History 标签。</Text> : remoteLabels.map(label => <View key={label.id} style={{ gap: 4 }}>
        <Text selectable style={foreground}>{label.comment}</Text>
        <Text style={muted}>远端版本 {label.version}{label.createdAt ? ` · ${new Date(label.createdAt).toLocaleString()}` : ""}</Text>
      </View>)}
    </View>}
    {settingsVisible && <View style={card}>
      <Text style={{ ...foreground, fontSize: 18, fontWeight: "600" }}>项目设置</Text>
      <Text style={muted} selectable>本地目录：{mapping.root}</Text>
      <Text style={foreground}>忽略列表（每行一条）</Text>
      <TextInput accessibilityLabel="项目忽略列表" value={ignore} onChangeText={setIgnore} editable={!busy && !!status && !active && savedIgnore !== null}
        multiline autoCapitalize="none" autoCorrect={false} placeholder="build/**" placeholderTextColor={theme.colors.foregroundMuted}
        style={{ ...foreground, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, padding: 12 }} />
      {button("保存忽略列表", () => void act("save-settings"), busy || !status || active || savedIgnore === null || ignore === savedIgnore)}
      <Text style={muted}>内置规则排除常见编译产物，这里追加排除规则。保存前请停止自动 Pull。</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {button("手动同步", () => void act("mode-pull"), busy || legacyActive || !status?.project || status.mode === "pull", status?.mode === "pull")}
        {button("刷新状态", () => void act("refresh"))}
      </View>
      {status?.mode === "two-way" && <Text style={muted}>旧版双向配置需先切换到手动同步或自动 Pull；正在运行时请先停止旧版同步。</Text>}
      {status?.associationError && <Text selectable style={foreground}>{status.associationError}</Text>}
      {status && <Text style={muted}>{status.cli.version ? `LeafRelay ${status.cli.version}` : "LeafRelay 尚不可用"}</Text>}
    </View>}
    {(error || pollError || legacyError || automatic?.error) && <View style={card}><Text accessibilityRole="alert" style={foreground} selectable>{error || pollError || legacyError || automatic?.error}</Text></View>}
    {!!notice && <Text style={foreground} selectable>{notice}</Text>}
    {currentPlan && status?.mode !== "two-way" && <View style={card}>
      <Text style={{ ...foreground, fontSize: 18, fontWeight: "600" }}>{currentPlan.operation === "push" ? "手动 Push 预览" : "Pull 待处理"}</Text>
      <Text style={muted}>{currentPlan.operation === "pull" ? `可直接新增 ${currentPlan.autoReady} · 等待人为处理 ${currentPlan.needsReview} · 仅本地变化 ${currentPlan.localOnly}` : `可选择上传 ${currentPlan.ready} · 冲突 ${currentPlan.conflicts} · 仅远端变化 ${currentPlan.localOnly}`}</Text>
      <Text style={muted}>{currentPlan.operation === "pull" ? "已有文件默认不改。逐项选择采用远端或保留本地，然后点击下方应用；未选择的文件继续等待。保留本地后可手动 Push。" : "只有你选中的本地变化会上传或删除远端文件。远端变化及冲突必须先在 Pull 列表处理。"}</Text>
      {currentPlan.changes.slice(0, visible).map(change => <View key={change.path} style={{ gap: 8, borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 10 }}>
        <Text selectable style={foreground}>{labels[change.kind]} · {change.path}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {button(`查看两端内容：${change.path}`, () => void showDifference(change.path))}
          {currentPlan.operation === "pull" && ["update", "delete", "conflict"].includes(change.kind) && <>
            {button(`采用远端：${change.path}`, () => choose(change.path, "remote"), busy, choices[change.path] === "remote")}
            {button(`保留本地：${change.path}`, () => choose(change.path, "local"), busy, choices[change.path] === "local")}
          </>}
          {currentPlan.operation === "push" && ["add", "update", "delete"].includes(change.kind)
            && button(`${selected.includes(change.path) ? "取消上传" : "选择上传"}：${change.path}`, () => setSelected(paths => paths.includes(change.path) ? paths.filter(path => path !== change.path) : [...paths, change.path]), busy, selected.includes(change.path))}
        </View>
      </View>)}
      {currentPlan.total > visible && button(`显示更多（共 ${currentPlan.total} 项）`, () => setVisible(value => value + 100))}
      {currentPlan.operation === "pull" ? button("备份并应用所选处理", () => void act("apply-pull"), busy || legacyActive || !currentPlan.autoReady && !Object.keys(choices).length, true)
        : button(`确认 Push（${selected.length} 个文件）`, () => void act("apply-push"), busy || legacyActive || !selected.length, true)}
      <Text style={muted}>操作前后保存独立 Git 快照；应用前重新检查两端。预览十分钟后失效，变化后需要重新检查。</Text>
    </View>}
    {diff && <View style={card}>
      <Text style={{ ...foreground, fontWeight: "600" }}>预览内容 · {diff.path}</Text>
      <Text style={muted}>本地 {diff.localBytes === null ? "不存在" : `${diff.localBytes} 字节`} · 远端 {diff.remoteBytes === null ? "不存在" : `${diff.remoteBytes} 字节`}</Text>
      {diff.binary ? <Text style={muted}>包含二进制内容，请结合本地与 Overleaf 文件检查后选择处理方式。</Text> : <>
        <Text style={{ ...foreground, fontWeight: "600" }}>本地</Text><Text selectable style={{ ...foreground, fontFamily: "monospace", fontSize: 12 }}>{diff.local ?? "（不存在）"}</Text>
        <Text style={{ ...foreground, fontWeight: "600" }}>Overleaf</Text><Text selectable style={{ ...foreground, fontFamily: "monospace", fontSize: 12 }}>{diff.remote ?? "（不存在）"}</Text>
        {diff.truncated && <Text style={muted}>内容较长，仅显示各版本前 16000 个字符。</Text>}
      </>}
      {button("关闭内容预览", () => setDiff(null))}
    </View>}
    {gitVisible && status && !status.pullHistory && <Text style={muted}>暂无同步 Git 历史；首次执行 Pull 或 Push 后记录。</Text>}
    {gitVisible && status?.pullHistory && <View style={card}>
      <Text style={{ ...foreground, fontWeight: "600" }}>同步 Git 历史 · {status.pullHistory.operation === "push" ? "Push 远端快照" : "Pull 本地快照"}</Text>
      <Text style={muted}>{status.pullHistory.status === "complete" ? "上次操作已完成" : status.pullHistory.status === "failed" ? "上次操作未完成，请检查已更新文件与备份" : "上次操作正在应用或被中断，请检查备份"} · 更新 {status.pullHistory.applied} 个文件</Text>
      <Text style={foreground} selectable>操作前：{status.pullHistory.before}</Text>
      {status.pullHistory.after && <Text style={foreground} selectable>操作后：{status.pullHistory.after}</Text>}
      <Text style={muted} selectable>{status.pullHistory.repository}</Text>
      <Text style={muted}>独立 Git 仓库，不更改原仓库的分支或暂存区。忽略文件和未保存的编辑内容不在备份中。手动写入仍无法锁住其他编辑器或远端协作者。</Text>
    </View>}
    {!!status?.logs.length && <View style={card}><Text style={{ ...foreground, fontWeight: "600" }}>旧版双向客户端日志</Text>
      {status.logs.map((log, index) => <Text key={`${log.time}-${index}`} selectable style={{ ...foreground, fontFamily: "monospace", fontSize: 12 }}>{log.time.slice(11, 19)} {log.text}</Text>)}
    </View>}
  </View>;
}
