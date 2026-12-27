import type { PluginTab, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View, processColor } from "react-native";

import { aiReviewGitReposRpc } from "../shared/ai-review";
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
import { Changes } from "./changes";
import { TabSizeContext } from "./diff-styles";
import { FontSizesProvider } from "./font-sizes";
import { KeptReplies } from "./kept-replies";
import { KeptReview } from "./kept-review";
import { KeysShownContext } from "./key-hints";
import { layoutOf, noLayout, settingsOf, viewDefaults } from "./settings";
import { SyntaxColorsProvider } from "./syntax-colors";
import { tintOf } from "./tints";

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

function scopedTabForDirectory(tab: PluginTab, directory: string): PluginTab {
  const rawState: JsonObject = isJsonObject(tab.state) ? tab.state : {};
  const byDir: JsonObject = isJsonObject(rawState["gitByDir"]) ? rawState["gitByDir"] : {};

  return {
    ...tab,
    state: byDir[directory],
    setState: (next) => {
      tab.setState({
        ...rawState,
        gitByDir: {
          ...byDir,
          [directory]: next,
        },
      });
    },
  };
}

const barStyles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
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
  hint: {
    fontSize: 11,
    flexShrink: 1,
  },
});

// Defaults to the AI-driven multi-subdirectory review panel; allows switching into local Better
// Diff view across all discovered sub-repositories (strictly local, never touching GitHub).
export function ChangesPanel({ workspaceId, tab, theme }: PluginWorkspacePanelProps): ReactElement {
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const settings = usePanelSettings();
  const listGitRepos = useRpc(aiReviewGitReposRpc);
  const [mode, setMode] = useState<"ai" | "git">("ai");
  const [gitSubdir, setGitSubdir] = useState<string | undefined>(undefined);
  const [reviewDirs, setReviewDirs] = useState<readonly string[]>([]);

  const reposQuery = useQuery({
    queryKey: ["ai-code-review", "git-repos", directory ?? "", reviewDirs],
    queryFn: () =>
      listGitRepos({
        workspaceDirectory: directory ?? "",
        extraDirectories: [...reviewDirs],
      }),
    enabled: mode === "git" && directory !== null,
  });

  const repos = reposQuery.data?.repos ?? [];

  const resolvedTarget = useMemo(() => {
    if (directory === null) {
      return { dir: "", activeRepo: undefined };
    }

    const wantedDir = gitSubdir !== undefined ? joinSubdir(directory, gitSubdir) : undefined;

    if (wantedDir !== undefined) {
      const exact = repos.find((r) => r.directory === wantedDir || r.relativePath === gitSubdir);

      if (exact !== undefined) {
        return { dir: exact.directory, activeRepo: exact };
      }

      if (repos.length === 0) {
        return { dir: wantedDir, activeRepo: undefined };
      }
    }

    const firstDirty = repos.find((r) => r.dirtyCount > 0 || r.aheadCount > 0);
    const chosen = firstDirty ?? repos[0];

    if (chosen !== undefined) {
      return { dir: chosen.directory, activeRepo: chosen };
    }

    return { dir: wantedDir ?? directory, activeRepo: undefined };
  }, [directory, gitSubdir, repos]);

  const scopedTab = useMemo(
    () => (resolvedTarget.dir.length > 0 ? scopedTabForDirectory(tab, resolvedTarget.dir) : tab),
    [tab, resolvedTarget.dir],
  );

  if (directory === null || settings === undefined) {
    return <Loading />;
  }

  const { view, layout } = settings;
  const gitDirectory = resolvedTarget.dir;
  const activeRepo = resolvedTarget.activeRepo;
  const activeChipBg = tintOf(processColor(theme.colors.accent), 0.14) ?? theme.colors.surface0;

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
                  onSwitchToLocalGit={(subdir, dirs) => {
                    setGitSubdir(subdir);
                    setReviewDirs(dirs ?? []);
                    setMode("git");
                  }}
                  theme={theme}
                />
              ) : (
                <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
                  <View
                    style={[
                      barStyles.row,
                      {
                        backgroundColor: theme.colors.surface1,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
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
                            const selected = repo.directory === gitDirectory;

                            return (
                              <Pressable
                                key={repo.directory}
                                accessibilityRole="button"
                                style={[
                                  barStyles.repoChip,
                                  {
                                    borderColor: selected
                                      ? theme.colors.accent
                                      : theme.colors.border,
                                    backgroundColor: selected ? activeChipBg : theme.colors.surface0,
                                  },
                                ]}
                                onPress={() => {
                                  setGitSubdir(repo.relativePath);
                                }}
                              >
                                <Icon
                                  name="GitBranch"
                                  size={12}
                                  color={
                                    selected ? theme.colors.accent : theme.colors.foregroundMuted
                                  }
                                />
                                <Text
                                  style={[
                                    barStyles.repoLabel,
                                    {
                                      color: selected
                                        ? theme.colors.accent
                                        : theme.colors.foreground,
                                    },
                                  ]}
                                >
                                  {repo.relativePath}
                                </Text>
                                <Text
                                  style={[
                                    barStyles.repoMeta,
                                    { color: theme.colors.foregroundMuted },
                                  ]}
                                >
                                  ({repo.branch})
                                </Text>
                                {repo.dirtyCount > 0 ? (
                                  <Text
                                    style={[
                                      barStyles.repoMeta,
                                      { color: theme.colors.statusWarning, fontWeight: "700" },
                                    ]}
                                  >
                                    · {String(repo.dirtyCount)}改
                                  </Text>
                                ) : null}
                                {repo.aheadCount > 0 ? (
                                  <Text
                                    style={[
                                      barStyles.repoMeta,
                                      { color: theme.colors.statusSuccess, fontWeight: "700" },
                                    ]}
                                  >
                                    ↑{String(repo.aheadCount)}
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
                          ? "正在扫描子目录 Git 仓库…"
                          : `本地 Git: ${gitDirectory}`}
                      </Text>
                    )}

                    {activeRepo !== undefined &&
                    activeRepo.dirtyCount === 0 &&
                    activeRepo.aheadCount === 0 ? (
                      <Text
                        style={[barStyles.hint, { color: theme.colors.foregroundMuted }]}
                        numberOfLines={1}
                      >
                        工作区干净 · 点左栏 Commits 顶部 Base 可切基准分支看提交
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ flex: 1 }}>
                    <KeptReplies key={`${workspaceId}:${gitDirectory}`} workspace={workspaceId}>
                      <KeptReview workspace={workspaceId} tab={scopedTab}>
                        {(review) => (
                          <Changes
                            key={gitDirectory}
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
