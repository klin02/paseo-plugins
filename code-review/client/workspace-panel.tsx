import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, Loading, useToast } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { enterBehaviorOf, layoutSettings, viewSettings } from "../shared/settings";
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
  },
});

// Defaults to the AI-driven multi-subdirectory review panel; allows switching into local Better
// Diff view for the workspace or a selected subdirectory (strictly local, never touching GitHub).
export function ChangesPanel({ workspaceId, tab, theme }: PluginWorkspacePanelProps): ReactElement {
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const settings = usePanelSettings();
  const [mode, setMode] = useState<"ai" | "git">("ai");
  const [gitSubdir, setGitSubdir] = useState<string | undefined>(undefined);

  if (directory === null || settings === undefined) {
    return <Loading />;
  }

  const { view, layout } = settings;
  const gitDirectory = joinSubdir(directory, gitSubdir);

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
                onSwitchToLocalGit={(subdir) => {
                  setGitSubdir(subdir);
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
                  <Text
                    style={{ fontSize: 12, color: theme.colors.foregroundMuted, flexShrink: 1 }}
                    numberOfLines={1}
                  >
                    本地 Git 视图（纯本地，不发 GitHub）: {gitDirectory}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <KeptReplies key={`${workspaceId}:${gitDirectory}`} workspace={workspaceId}>
                    <KeptReview workspace={workspaceId} tab={tab}>
                      {(review) => (
                        <Changes
                          workspace={workspaceId}
                          directory={gitDirectory}
                          layout={layout}
                          hideWhitespace={view.hideWhitespace}
                          review={review}
                          tab={tab}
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
