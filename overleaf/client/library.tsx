import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { libraryStatus, accountLogin, accountLogout, accountProjects, addMapping, removeMapping, boundProjectDates, type Mapping, type RemoteProject } from "../shared/contracts";
import { OverleafPanel } from "./overleaf";

export function OverleafLibrary({ theme, layout, host }: PluginScreenProps) {
  const read = useRpc(libraryStatus), login = useRpc(accountLogin), logout = useRpc(accountLogout);
  const loadProjects = useRpc(accountProjects), readDates = useRpc(boundProjectDates);
  const add = useRpc(addMapping), remove = useRpc(removeMapping);
  const [accounts, setAccounts] = useState<Array<{ serverUrl: string; email: string | null }>>([]);
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [serverUrl, setServerUrl] = useState("https://www.overleaf.com/");
  const [loginExpanded, setLoginExpanded] = useState(false);
  const [loginMethod, setLoginMethod] = useState<"cookie" | "password">("cookie");
  const [email, setEmail] = useState(""), [password, setPassword] = useState("");
  const [projectsVisible, setProjectsVisible] = useState(100);
  const [projects, setProjects] = useState<RemoteProject[]>([]), [projectsServer, setProjectsServer] = useState("");
  const [projectsError, setProjectsError] = useState(""), [projectsLoading, setProjectsLoading] = useState(false), [projectsRevision, setProjectsRevision] = useState(0);
  const [binding, setBinding] = useState(false);
  const [dateState, setDateState] = useState<{ key: string; values: Record<string, string | null>; loading: boolean; error: string }>({ key: "", values: {}, loading: false, error: "" });
  const mappingKey = mappings.map(mapping => mapping.id).join("\n");
  const dates = dateState.key === mappingKey ? dateState.values : {};
  const datesLoading = dateState.key !== mappingKey || dateState.loading;
  const datesError = dateState.key === mappingKey ? dateState.error : "";
  const [configuring, setConfiguring] = useState(false);
  const [cookie, setCookie] = useState(""), [projectUrl, setProjectUrl] = useState("");
  const [directory, setDirectory] = useState(""), [projectName, setProjectName] = useState(""), [ignore, setIgnore] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const inFlight = useRef(false), generation = useRef(0);
  const foreground = { color: theme.colors.foreground }, muted = { color: theme.colors.foregroundMuted };
  const card = { borderWidth: 1, borderColor: theme.colors.border, borderRadius: 12, padding: 16, gap: 12 };
  const inputStyle = { ...foreground, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, padding: 12 };
  async function refresh() {
    const request = generation.current;
    const result = await read({}); if (request !== generation.current) return; setAccounts(result.accounts); setMappings(result.mappings); if (result.startupError) setError(result.startupError);
  }
  useEffect(() => {
    const current = ++generation.current;
    setBinding(false); setDateState({ key: "", values: {}, loading: false, error: "" }); setConfiguring(false); setCookie(""); setPassword(""); setProjects([]); setProjectsServer(""); setAccounts([]); setMappings([]); setError("");
    void read({}).then(result => { if (current === generation.current) { setAccounts(result.accounts); setMappings(result.mappings); if (result.startupError) setError(result.startupError); } })
      .catch(() => { if (current === generation.current) setError("无法读取账号和项目对应关系，请刷新重试。"); });
    return () => { ++generation.current; };
  }, [read, host.id]);
  useEffect(() => {
    if (!accounts.some(account => account.serverUrl === projectsServer)) setProjectsServer(accounts[0]?.serverUrl ?? "");
  }, [accounts, projectsServer]);
  useEffect(() => {
    let live = true;
    setProjects([]); setProjectsVisible(100); setProjectsError("");
    if (!binding || !projectsServer) { setProjectsLoading(false); return; }
    setProjectsLoading(true);
    void loadProjects({ serverUrl: projectsServer }).then(result => { if (live) setProjects(result); })
      .catch(() => { if (live) setProjectsError("无法读取项目列表，请检查登录或网络后刷新。也可在下方手动填写项目链接。"); })
      .finally(() => { if (live) setProjectsLoading(false); });
    return () => { live = false; };
  }, [loadProjects, binding, projectsServer, projectsRevision]);
  useEffect(() => {
    let live = true;
    if (!mappings.length) { setDateState({ key: mappingKey, values: {}, loading: false, error: "" }); return; }
    setDateState(previous => ({ key: mappingKey, values: previous.key === mappingKey ? previous.values : {}, loading: true, error: "" }));
    void readDates({}).then(result => {
      if (live) setDateState({ key: mappingKey, values: Object.fromEntries(result.dates.map(item => [item.mappingId, item.lastUpdated])), loading: false, error: result.errors.join("\n") });
    }).catch(() => { if (live) setDateState(previous => ({ ...previous, loading: false, error: "无法读取已绑定项目修改时间，请刷新重试。" })); });
    return () => { live = false; };
  }, [readDates, mappings, mappingKey]);
  function openBinding(origin = projectsServer || accounts[0]?.serverUrl || "") {
    setProjectsServer(origin); setBinding(true); setConfiguring(false); setError(""); setNotice("");
    setProjectsRevision(value => value + 1);
  }
  function configure(project?: RemoteProject) {
    setProjectUrl(project?.url ?? ""); setProjectName(project?.name ?? ""); setDirectory(""); setIgnore("");
    setBinding(false); setConfiguring(true); setError("");
  }
  const displayedMappings = [...mappings].sort((a, b) => (dates[b.id] ? Date.parse(dates[b.id]!) : 0) - (dates[a.id] ? Date.parse(dates[a.id]!) : 0));
  const displayDate = (value: string | null | undefined) => value ? new Date(value).toLocaleString() : "未知";
  async function act(operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(""); setNotice("");
    try { await operation(); await refresh(); }
    catch (value) { setError(value instanceof Error ? value.message.replace(/^Request failed:\s*/, "") : "操作失败，请重试。"); }
    finally { inFlight.current = false; setBusy(false); }
  }
  function button(label: string, action: () => void, disabled = busy, primary = false) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={action}
      style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: primary ? theme.colors.accent : theme.colors.border,
        backgroundColor: primary ? theme.colors.accent : theme.colors.surface1, opacity: disabled ? 0.45 : 1 }}>
      <Text style={{ color: primary ? theme.colors.accentForeground : theme.colors.foreground, fontWeight: "600" }}>{label}</Text>
    </Pressable>;
  }
  const field = (label: string, value: string, update: (value: string) => void, placeholder: string, secret = false, multiline = false) => <View style={{ gap: 6 }}>
    <Text style={foreground}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={update} editable={!busy} secureTextEntry={secret}
      multiline={multiline} autoCapitalize="none" autoCorrect={false} placeholder={placeholder} placeholderTextColor={theme.colors.foregroundMuted} style={inputStyle} />
  </View>;
  const mappingForm = <View style={card}>
      <Text style={{ ...foreground, fontSize: 18, fontWeight: "600" }}>{projectName ? `绑定项目：${projectName}` : "绑定项目或导入目录"}</Text>
      {field("Overleaf 项目链接", projectUrl, setProjectUrl, "https://www.overleaf.com/project/…")}
      {field("本地绝对目录", directory, setDirectory, "/home/user/papers/my-paper")}
      {field("项目名称（可选）", projectName, setProjectName, "我的论文")}
      {field("忽略列表（每行一条，可选）", ignore, setIgnore, "build/**\n*.log", false, true)}
      <Text style={muted}>新关联要求目录为空。已有 .overleaf/settings.json 的目录可直接导入；导入时保留原有 ignore、检查点和历史。</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {button("确认绑定项目", () => void act(async () => { await add({ directory: directory.trim(), projectUrl: projectUrl.trim(), projectName: projectName.trim(), ignorePatterns: ignore.split("\n").map(line => line.trim()).filter(Boolean) }); setConfiguring(false); setDirectory(""); setProjectUrl(""); setProjectName(""); setIgnore(""); }), busy || !directory.trim() || !projectUrl.trim(), true)}
        {button("导入已有目录", () => void act(async () => { await add({ directory: directory.trim() }); setConfiguring(false); setDirectory(""); }), busy || !directory.trim())}
      </View>
      <Text style={muted}>添加后默认手动同步，可在项目中启用自动 Pull。Push 始终手动；修改或删除本地文件前逐项确认。</Text>
    </View>;
  if (binding) return <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 28, gap: 18, maxWidth: 1000, width: "100%" }}>
    {button("返回已绑定项目", () => setBinding(false))}
    <View style={card}>
      <Text style={{ ...foreground, fontSize: 22, fontWeight: "600" }}>选择要绑定的项目</Text>
      <Text style={muted}>选择一个项目后设置本地目录。仅列出项目元数据，选择前不会下载或同步项目文件。</Text>
      {accounts.map(account => button(`选择账号：${account.serverUrl}`, () => { setProjectsServer(account.serverUrl); setProjectsRevision(value => value + 1); }, busy, projectsServer === account.serverUrl))}
      <Text style={muted}>{projectsServer || "请先返回主页登录账号，或手动填写项目链接。"}</Text>
      {projectsLoading && <Text style={muted}>正在读取项目…</Text>}
      {!!projectsError && <Text accessibilityRole="alert" style={foreground}>{projectsError}</Text>}
      {projectsServer && !projectsLoading && !projectsError && !projects.length && <Text style={muted}>此账号尚未返回项目。</Text>}
      {projects.slice(0, projectsVisible).map(project => {
        const bound = mappings.some(item => item.project.id === project.id && item.project.serverUrl === project.serverUrl);
        return <View key={project.id} style={{ gap: 8, borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 10 }}>
          <Text style={{ ...foreground, fontWeight: "600" }}>{project.name}</Text>
          <Text style={muted}>修改时间：{displayDate(project.lastUpdated)}</Text>
          {button(`${bound ? "已绑定" : "绑定此项目"}：${project.name}`, () => configure(project), busy || bound, !bound)}
        </View>;
      })}
      {projects.length > projectsVisible && button(`显示更多项目（共 ${projects.length} 个）`, () => setProjectsVisible(value => value + 100))}
      {button("刷新候选项目", () => setProjectsRevision(value => value + 1), busy || projectsLoading || !projectsServer)}
      {button("手动填写链接或导入目录", () => configure())}
    </View>
  </ScrollView>;
  if (configuring) return <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 28, gap: 18, maxWidth: 1000, width: "100%" }}>
    {button("返回已绑定项目", () => setConfiguring(false))}
    {!!error && <Text accessibilityRole="alert" style={foreground}>{error}</Text>}
    {mappingForm}
  </ScrollView>;
  return <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 28, gap: 18, maxWidth: 1000, width: "100%" }}>
    <View style={{ gap: 6 }}><Text style={{ ...foreground, fontSize: 26, fontWeight: "700" }}>Overleaf</Text>
      <Text style={muted}>仅显示已绑定的项目。</Text>
      <Text style={muted}>当前主机：{host.label} · 目录位于这台主机，无需选择工作区。</Text></View>
    {!!error && <Text accessibilityRole="alert" selectable style={foreground}>{error}</Text>}
    {!!notice && <Text selectable style={foreground}>{notice}</Text>}
    <View style={card}>
      <Text style={{ ...foreground, fontSize: 18, fontWeight: "600" }}>账号登录</Text>
      {accounts.map(account => <View key={account.serverUrl} style={{ gap: 8 }}>
        <Text style={foreground} selectable>{account.email ?? "已保存登录会话"} · {account.serverUrl}</Text>
        {button(`绑定此账号的项目：${account.serverUrl}`, () => openBinding(account.serverUrl))}
        {button(`退出账号：${account.serverUrl}`, () => void act(async () => { await logout({ serverUrl: account.serverUrl }); setNotice("已移除此主机保存的账号会话，并停止对应项目的自动 Pull。"); }))}
      </View>)}
      {!accounts.length && <Text style={muted}>尚未保存账号。支持邮箱密码或浏览器 Cookie 登录。</Text>}
      {!!accounts.length && button(loginExpanded ? "收起登录表单" : "登录其他账号", () => setLoginExpanded(value => !value))}
      {(!accounts.length || loginExpanded) && <>
      {field("Overleaf 服务器", serverUrl, setServerUrl, "https://www.overleaf.com/")}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {button("Cookie 登录", () => { setLoginMethod("cookie"); setPassword(""); }, busy, loginMethod === "cookie")}
        {button("邮箱密码登录", () => { setLoginMethod("password"); setCookie(""); }, busy, loginMethod === "password")}
      </View>
      {loginMethod === "cookie" ? field("浏览器 Cookie", cookie, setCookie, "粘贴请求头 Cookie 的值", true) : <>
        {field("Overleaf 邮箱", email, setEmail, "you@example.com")}
        {field("Overleaf 密码", password, setPassword, "密码", true)}
      </>}
      <Text style={muted}>{loginMethod === "cookie" ? "在浏览器登录 Overleaf，打开开发者工具的 Network，刷新后选中同站请求，复制 Request Headers 中 Cookie 的完整值。" : "邮箱密码通过 LeafRelay 提交给所选服务器；密码不会持久保存。若遇到验证码、SSO 或二次验证，请在浏览器完成登录后改用 Cookie。"}会话保存在当前主机的 LeafRelay 配置中，不会写入项目或 Git 历史。</Text>
      {button(loginMethod === "cookie" ? "使用 Cookie 登录" : "使用邮箱密码登录", () => void act(async () => {
        const credentials = loginMethod === "cookie" ? { cookie } : { email: email.trim(), password };
        setCookie(""); setPassword("");
        const result = await login({ serverUrl: serverUrl.trim(), method: loginMethod, ...credentials });
        await refresh(); setProjectsServer(result.serverUrl); setLoginExpanded(false);
        setNotice("登录成功。点击绑定项目，选择要管理的 Overleaf 项目。");
      }), busy || !serverUrl.trim() || (loginMethod === "cookie" ? !cookie.trim() : !email.trim() || !password), true)}
      <Text style={muted}>账号列表表示已保存的会话；会话过期后需重新登录。每个服务器保存一个账号，重新登录会覆盖该服务器的会话。登录成功或退出账号后，会停止该服务器各项目的自动 Pull。</Text>
      </>}
    </View>
    <View style={card}>
      <Text style={{ ...foreground, fontSize: 18, fontWeight: "600" }}>已绑定项目</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {button("绑定项目", () => openBinding(), busy, true)}
        {button("导入已有目录", () => configure())}
      </View>
      {!mappings.length && <Text style={muted}>还没有绑定项目。点击“绑定项目”选择一个项目，或导入已有目录。</Text>}
      {!!mappings.length && <Text style={muted}>{datesLoading ? "正在读取修改时间…" : datesError ? "部分项目的修改时间不可用，其顺序暂无法确定。" : "按远端修改时间从新到旧排列，未知时间位于末尾。"}</Text>}
      {!!datesError && <Text accessibilityRole="alert" selectable style={foreground}>{datesError}</Text>}
      {(!datesLoading || Object.keys(dates).length > 0) && displayedMappings.map(mapping => <View key={mapping.id} testID={`overleaf-project-${mapping.id}`} style={{ gap: 8, paddingTop: 10, borderTopWidth: 1, borderColor: theme.colors.border }}>
        <Text style={{ ...foreground, fontWeight: "600" }}>{mapping.project.name}</Text>
        <Text style={muted}>修改时间：{displayDate(dates[mapping.id])}</Text>
        <Text style={muted} selectable>{mapping.project.url}</Text><Text style={foreground} selectable>→ {mapping.root}</Text>
        {!!mapping.error && <Text style={foreground} selectable>{mapping.error}</Text>}
        {!mapping.error && <OverleafPanel mapping={mapping} theme={theme} layout={layout} disabled={busy} />}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {button(`移除对应关系：${mapping.project.name}`, () => setPendingRemove(mapping.id))}
        </View>
        {pendingRemove === mapping.id && <View style={{ gap: 8 }}><Text style={muted}>移除会停止此目录的自动 Pull，保留本地文件、项目关联和 Git 历史。</Text>
          {button("确认移除对应关系", () => void act(async () => { await remove({ mappingId: mapping.id }); setPendingRemove(null); }))}
          {button("取消移除", () => setPendingRemove(null))}</View>}
      </View>)}
      {button("刷新账号和项目", () => void act(async () => {}))}
    </View>
    {button("打开 Overleaf 网站", () => { void Linking.openURL(serverUrl).catch(() => setError("无法打开网站，请检查服务器地址。")); })}
  </ScrollView>;
}
