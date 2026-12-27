import type { PluginTab, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, processColor } from "react-native";

import {
  aiReviewGitReposRpc,
  type GitRepoTargetInput,
  type WorkspaceGitRepo,
} from "../shared/ai-review";
import { pickable } from "../shared/comparison";
import {
  busySendBehaviorOf,
  enterBehaviorOf,
  layoutSettings,
  verificationDelegationOf,
  viewSettings,
} from "../shared/settings";
import type { LayoutValues, ViewValues } from "../shared/settings";
import { AiReviewPanel } from "./ai-review/ai-review-panel";
import { EnterBehaviorContext } from "./ai-review/annotation-card";
import { parseManualGitTargetInput } from "./ai-review/review-helpers";
import { Changes } from "./changes";
import { TabSizeContext } from "./diff-styles";
import { FontSizesProvider } from "./font-sizes";
import { KeptReplies } from "./kept-replies";
import { KeptReview } from "./kept-review";
import { KeysShownContext } from "./key-hints";
import { layoutOf, noLayout, settingsOf, viewDefaults } from "./settings";
import { SyntaxColorsProvider } from "./syntax-colors";
import { startingTab } from "./tab-state";
import { tintOf } from "./tints";
import { readStorageJson, writeStorageJson } from "./web";

interface PanelSettings {
  view: ViewValues;
  layout: LayoutValues;
}

// The host's settings and this device's layout, once both are read.
function usePanelSettings(): PanelSettings | undefined {
  const toast = useToast();
  const view = settingsOf(useSettings(viewSettings), viewDefaults, toast.error);
  const device = settingsOf(useSettings(layoutSettings), noLayout, toast.error);

  return view === undefined || device === undefined
    ? undefined
    : { view: view.values, layout: layoutOf(device.values, view.values) };
}

function joinSubdir(base: string, subdir: string | undefined): string {
  if (subdir === undefined || subdir === "" || subdir === ".") {
    return base;
  }

  if (subdir.startsWith("/")) {
    return subdir;
  }

  const trimmedBase = base.replace(/\/+$/u, "");
  const trimmedSub = subdir.replace(/^\.\//u, "").replace(/^\/+/u, "");

  return `${trimmedBase}/${trimmedSub}`;
}

type JsonObject = Record<string, Parameters<PluginTab["setState"]>[0]>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function manualTargetsStorageKey(workspaceId: string): string {
  return `code-review:git-targets:v1:${workspaceId}`;
}

function scopedTabForTarget(
  tab: PluginTab,
  scopeKey: string,
  seed?: { pickedBase?: string | undefined; pickedHead?: string | undefined },
): PluginTab {
  const rawState: JsonObject = isJsonObject(tab.state) ? tab.state : {};
  const byDir: JsonObject = isJsonObject(rawState["gitByDir"]) ? rawState["gitByDir"] : {};
  let initialState = byDir[scopeKey];

  if (initialState === undefined) {
    const parsedBase =
      seed?.pickedBase !== undefined ? pickable.safeParse(seed.pickedBase) : undefined;
    const parsedHead =
      seed?.pickedHead !== undefined ? pickable.safeParse(seed.pickedHead) : undefined;
    const validBase = parsedBase?.success === true ? parsedBase.data : undefined;
    const validHead = parsedHead?.success === true ? parsedHead.data : undefined;

    // Default to the same branch/worktree state as the AI review section with the Commits list
    // open so individual commits can be inspected right away (Better Diff auto-selects uncommitted
    // changes if present, or the branch commits when clean).
    initialState = {
      ...startingTab,
      ...(validBase !== undefined ? { base: validBase } : {}),
      ...(validHead !== undefined ? { head: validHead } : {}),
      sidebarTab: "commits",
      ...(validHead !== undefined && validHead !== "worktree" ? { selected: "commits" } : {}),
    };
  }

  return {
    ...tab,
    state: initialState,
    setState: (next) => {
      tab.setState({
        ...rawState,
        gitByDir: {
          ...byDir,
          [scopeKey]: next,
        },
      });
    },
  };
}

const barStyles = StyleSheet.create({
  wrap: {
    borderBottomWidth: 1,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    borderWidth: 1,
    flexShrink: 0,
  },
  smallBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
    flexShrink: 0,
  },
  repoList: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  repoChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
  },
  repoLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  repoMeta: {
    fontSize: 11,
  },
  tag: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 3,
    fontSize: 10,
    fontWeight: "700",
  },
  addRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 6,
  },
  addInput: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    borderWidth: 1,
    fontSize: 12,
  },
});

// Defaults to the AI-driven multi-subdirectory review panel; allows switching into local Better
// Diff view using AI-specified sub-repo / worktree / branch targets (with zero blind NFS worktree
// scanning) plus on-demand custom worktree paths and shallow top-level repo discovery.
export function ChangesPanel({ workspaceId, tab, theme }: PluginWorkspacePanelProps): ReactElement {
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const settings = usePanelSettings();
  const listGitRepos = useRpc(aiReviewGitReposRpc);
  const toast = useToast();

  const [mode, setMode] = useState<"ai" | "git">("ai");
  const [aiTargets, setAiTargets] = useState<readonly GitRepoTargetInput[]>([]);
  const [manualTargets, setManualTargets] = useState<GitRepoTargetInput[]>(() => {
    const saved = readStorageJson<GitRepoTargetInput[]>(manualTargetsStorageKey(workspaceId));

    return Array.isArray(saved) ? saved : [];
  });
  const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null);
  const [preferredTargetIndex, setPreferredTargetIndex] = useState<number | null>(null);
  const [scanTopLevel, setScanTopLevel] = useState(false);
  const [addingPath, setAddingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState("");

  useEffect(() => {
    const saved = readStorageJson<GitRepoTargetInput[]>(manualTargetsStorageKey(workspaceId));

    setManualTargets(Array.isArray(saved) ? saved : []);
  }, [workspaceId]);

  const combinedTargets = useMemo(
    () => [...aiTargets, ...manualTargets],
    [aiTargets, manualTargets],
  );
  const shouldScanWorkspace = scanTopLevel || combinedTargets.length === 0;

  const reposQuery = useQuery({
    queryKey: [
      "ai-code-review",
      "git-repos",
      directory ?? "",
      combinedTargets,
      shouldScanWorkspace,
    ],
    queryFn: () =>
      listGitRepos({
        workspaceDirectory: directory ?? "",
        targets: combinedTargets,
        scanWorkspace: shouldScanWorkspace,
      }),
    enabled: mode === "git" && directory !== null,
  });

  const repos = reposQuery.data?.repos ?? [];

  const activeRepo = useMemo<WorkspaceGitRepo | undefined>(() => {
    if (repos.length === 0) {
      return undefined;
    }

    if (selectedRepoId !== null) {
      const exact = repos.find((r) => r.id === selectedRepoId);

      if (exact !== undefined) {
        return exact;
      }
    }

    if (
      preferredTargetIndex !== null &&
      preferredTargetIndex >= 0 &&
      preferredTargetIndex < repos.length
    ) {
      return repos[preferredTargetIndex];
    }

    return repos[0];
  }, [repos, selectedRepoId, preferredTargetIndex]);

  const fallbackDir = useMemo(() => {
    if (directory === null) {
      return "";
    }

    const first = combinedTargets[preferredTargetIndex ?? 0] ?? combinedTargets[0];

    return first !== undefined ? joinSubdir(directory, first.worktree ?? first.directory) : directory;
  }, [directory, combinedTargets, preferredTargetIndex]);

  const gitDirectory = activeRepo?.directory ?? fallbackDir;
  const scopeKey = activeRepo?.id ?? gitDirectory;

  const scopedTab = useMemo(
    () =>
      scopeKey.length > 0
        ? scopedTabForTarget(tab, scopeKey, {
            pickedBase: activeRepo?.pickedBase,
            pickedHead: activeRepo?.pickedHead,
          })
        : tab,
    [tab, scopeKey, activeRepo?.pickedBase, activeRepo?.pickedHead],
  );

  function addManualTarget(): void {
    const parsed = parseManualGitTargetInput(pathDraft);

    if (parsed === null) {
      return;
    }

    const keyOf = (t: GitRepoTargetInput) =>
      `${t.worktree ?? t.directory}|${t.baseBranch ?? ""}|${t.branch ?? ""}`;
    const next = [
      parsed,
      ...manualTargets.filter((existing) => keyOf(existing) !== keyOf(parsed)),
    ].slice(0, 12);

    setManualTargets(next);
    writeStorageJson(manualTargetsStorageKey(workspaceId), next);
    setSelectedRepoId(null);
    setPreferredTargetIndex(aiTargets.length);
    setPathDraft("");
    setAddingPath(false);
    toast.show(`已添加目标路径：${parsed.worktree ?? parsed.directory}`, { variant: "info" });
  }

  if (directory === null || settings === undefined) {
    return <Loading />;
  }

  const { view, layout } = settings;
  const activeChipBg = tintOf(processColor(theme.colors.accent), 0.14) ?? theme.colors.surface0;
  const aiTagBg = tintOf(processColor(theme.colors.accent), 0.16) ?? theme.colors.surface1;

  return (
    <FontSizesProvider settings={layout}>
      <TabSizeContext value={view.tabSize}>
        <SyntaxColorsProvider theme={theme}>
          <KeysShownContext value={view.showKeys}>
            <EnterBehaviorContext value={enterBehaviorOf(view)}>
              {mode === "ai" ? (
                <AiReviewPanel
                  workspaceId={workspaceId}
                  workspaceDirectory={directory}
                  hideWhitespace={view.hideWhitespace}
                  busySendBehavior={busySendBehaviorOf(view)}
                  delegationConfig={verificationDelegationOf(view)}
                  onSwitchToLocalGit={(ctx) => {
                    const nextTargets = ctx?.targets ?? [];

                    setAiTargets(nextTargets);
                    setSelectedRepoId(null);
                    setPreferredTargetIndex(ctx?.preferredIndex ?? 0);
                    setScanTopLevel(nextTargets.length === 0 && manualTargets.length === 0);
                    setMode("git");
                  }}
                  theme={theme}
                />
              ) : (
                <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
                  <View
                    style={[
                      barStyles.wrap,
                      {
                        backgroundColor: theme.colors.surface1,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <View style={barStyles.row}>
                      <Pressable
                        accessibilityRole="button"
                        style={[
                          barStyles.btn,
                          {
                            borderColor: theme.colors.accent,
                            backgroundColor: theme.colors.surface0,
                          },
                        ]}
                        onPress={() => {
                          setMode("ai");
                        }}
                      >
                        <Icon name="MessageSquare" size={13} color={theme.colors.accent} />
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: "600",
                            color: theme.colors.accent,
                          }}
                        >
                          返回 AI 解释评审
                        </Text>
                      </Pressable>

                      {repos.length > 0 ? (
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          style={{ flexGrow: 0, flexShrink: 1 }}
                        >
                          <View style={barStyles.repoList}>
                            {repos.map((repo) => {
                              const selected = repo.id === activeRepo?.id;

                              return (
                                <Pressable
                                  key={repo.id}
                                  accessibilityRole="button"
                                  style={[
                                    barStyles.repoChip,
                                    {
                                      borderColor: selected
                                        ? theme.colors.accent
                                        : theme.colors.border,
                                      backgroundColor: selected
                                        ? activeChipBg
                                        : theme.colors.surface0,
                                    },
                                  ]}
                                  onPress={() => {
                                    setSelectedRepoId(repo.id);
                                  }}
                                >
                                  <Icon
                                    name="GitBranch"
                                    size={12}
                                    color={
                                      selected ? theme.colors.accent : theme.colors.foregroundMuted
                                    }
                                  />
                                  {repo.fromAi === true ? (
                                    <Text
                                      style={[
                                        barStyles.tag,
                                        {
                                          backgroundColor: aiTagBg,
                                          color: theme.colors.accent,
                                        },
                                      ]}
                                    >
                                      AI
                                    </Text>
                                  ) : null}
                                  <Text
                                    style={[
                                      barStyles.repoLabel,
                                      {
                                        color: selected
                                          ? theme.colors.accent
                                          : theme.colors.foreground,
                                      },
                                    ]}
                                    numberOfLines={1}
                                  >
                                    {repo.label}
                                  </Text>
                                  <Text
                                    style={[
                                      barStyles.repoMeta,
                                      { color: theme.colors.foregroundMuted },
                                    ]}
                                    numberOfLines={1}
                                  >
                                    ({repo.requestedRefLabel ?? repo.branch})
                                  </Text>
                                  {repo.isWorktree === true ? (
                                    <Text
                                      style={[
                                        barStyles.repoMeta,
                                        { color: theme.colors.foregroundMuted },
                                      ]}
                                    >
                                      ·WT
                                    </Text>
                                  ) : null}
                                </Pressable>
                              );
                            })}
                          </View>
                        </ScrollView>
                      ) : (
                        <Text
                          style={{
                            fontSize: 12,
                            color: theme.colors.foregroundMuted,
                            flexShrink: 1,
                          }}
                          numberOfLines={1}
                        >
                          {reposQuery.isPending
                            ? "正在读取目标 Git 仓库…"
                            : `本地 Git: ${gitDirectory}`}
                        </Text>
                      )}

                      <View style={{ flex: 1 }} />

                      <Pressable
                        accessibilityRole="button"
                        style={[
                          barStyles.smallBtn,
                          {
                            borderColor: addingPath ? theme.colors.accent : theme.colors.border,
                            backgroundColor: theme.colors.surface0,
                          },
                        ]}
                        onPress={() => {
                          setAddingPath((open) => !open);
                        }}
                      >
                        <Icon name="FolderPlus" size={12} color={theme.colors.foregroundMuted} />
                        <Text style={{ fontSize: 11, color: theme.colors.foreground }}>
                          指定路径
                        </Text>
                      </Pressable>

                      {!shouldScanWorkspace ? (
                        <Pressable
                          accessibilityRole="button"
                          style={[
                            barStyles.smallBtn,
                            {
                              borderColor: theme.colors.border,
                              backgroundColor: theme.colors.surface0,
                            },
                          ]}
                          onPress={() => {
                            setScanTopLevel(true);
                          }}
                        >
                          <Icon name="Search" size={12} color={theme.colors.foregroundMuted} />
                          <Text style={{ fontSize: 11, color: theme.colors.foreground }}>
                            扫描顶层子仓
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>

                    {addingPath ? (
                      <View style={barStyles.addRow}>
                        <TextInput
                          value={pathDraft}
                          onChangeText={setPathDraft}
                          onSubmitEditing={addManualTarget}
                          placeholder="输入 worktree/子仓路径（支持相对或绝对路径，可选 @ base..branch，例如 worktrees/wt/XiangShan @ origin/master..feat/x）"
                          placeholderTextColor={theme.colors.foregroundMuted}
                          style={[
                            barStyles.addInput,
                            {
                              borderColor: theme.colors.border,
                              backgroundColor: theme.colors.surface0,
                              color: theme.colors.foreground,
                            },
                          ]}
                        />
                        <Pressable
                          accessibilityRole="button"
                          style={[
                            barStyles.smallBtn,
                            {
                              borderColor: theme.colors.accent,
                              backgroundColor: theme.colors.accent,
                            },
                          ]}
                          onPress={addManualTarget}
                        >
                          <Text
                            style={{
                              fontSize: 11,
                              fontWeight: "600",
                              color: theme.colors.surface0,
                            }}
                          >
                            打开
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>

                  <View style={{ flex: 1 }}>
                    <KeptReplies key={`${workspaceId}:${scopeKey}`} workspace={workspaceId}>
                      <KeptReview workspace={workspaceId} tab={scopedTab}>
                        {(review) => (
                          <Changes
                            key={scopeKey}
                            workspace={workspaceId}
                            directory={gitDirectory}
                            layout={layout}
                            hideWhitespace={view.hideWhitespace}
                            review={review}
                            tab={scopedTab}
                            theme={theme}
                          />
                        )}
                      </KeptReview>
                    </KeptReplies>
                  </View>
                </View>
              )}
            </EnterBehaviorContext>
          </KeysShownContext>
        </SyntaxColorsProvider>
      </TabSizeContext>
    </FontSizesProvider>
  );
}
