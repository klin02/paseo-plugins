import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useSettings, useWorkspace } from "@getpaseo/plugin/client";
import { Loading, useToast } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";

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
import { TabSizeContext } from "./diff-styles";
import { FontSizesProvider } from "./font-sizes";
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

// Unified local AI-explained Code Review panel with built-in per-commit branch inspection per
// subdirectory section (strictly local, never touching GitHub).
export function ChangesPanel({ workspaceId, theme }: PluginWorkspacePanelProps): ReactElement {
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const settings = usePanelSettings();

  if (directory === null || settings === undefined) {
    return <Loading />;
  }

  const { view, layout } = settings;

  return (
    <FontSizesProvider settings={layout}>
      <TabSizeContext value={view.tabSize}>
        <SyntaxColorsProvider theme={theme}>
          <KeysShownContext value={view.showKeys}>
            <EnterBehaviorContext value={enterBehaviorOf(view)}>
              <AiReviewPanel
                workspaceId={workspaceId}
                workspaceDirectory={directory}
                hideWhitespace={view.hideWhitespace}
                busySendBehavior={busySendBehaviorOf(view)}
                delegationConfig={verificationDelegationOf(view)}
                theme={theme}
              />
            </EnterBehaviorContext>
          </KeysShownContext>
        </SyntaxColorsProvider>
      </TabSizeContext>
    </FontSizesProvider>
  );
}
