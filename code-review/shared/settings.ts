import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

interface Range {
  min: number;
  max: number;
  default: number;
}

// The sizes Paseo's own font sizes take, the diff's as its code size and the rest of the panel's as its
// interface size, and the ones Better Diff's start at.
export const fontSizeRanges = {
  panel: { min: 10, max: 21, default: 13 },
  diff: { min: 9, max: 22, default: 13 },
} satisfies Record<string, Range>;

// The line lengths the settings take, in characters, and the one they start at.
export const lineLengthRange = { min: 20, max: 400, default: 80 } satisfies Range;

// The tab sizes the settings take, in columns, and the one they start at, a terminal's.
export const tabSizeRange = { min: 1, max: 16, default: 8 } satisfies Range;

function wholeNumber(range: Range) {
  return z.number().int().min(range.min).max(range.max);
}

// How diffs are laid out, which depends on the screen.
const layout = {
  // Removed lines above the added ones, beside them, or beside them where lines of lineLength fit.
  diffStyle: z.enum(["auto", "inline", "side by side"]),
  // How long a line the auto style has room for on each side before it shows a diff side by side,
  // such as the length the code wraps at.
  lineLength: wholeNumber(lineLengthRange),
  // Paseo doesn't pass its own font sizes on to plugins, so Better Diff has these.
  diffFontSize: wholeNumber(fontSizeRanges.diff),
  panelFontSize: wholeNumber(fontSizeRanges.panel),
};

// Those of the layout's settings that have been set.
const layoutSet = z.object(layout).partial();

export const enterBehaviorSchema = z.enum(["send", "newline"]);
export type EnterBehavior = z.infer<typeof enterBehaviorSchema>;

export function enterBehaviorOf(view: { enterBehavior?: EnterBehavior | undefined }): EnterBehavior {
  return view.enterBehavior ?? "send";
}

export const busySendBehaviorSchema = z.enum(["steer", "queue", "interrupt"]);
export type BusySendBehavior = z.infer<typeof busySendBehaviorSchema>;

export function busySendBehaviorOf(view: {
  busySendBehavior?: BusySendBehavior | undefined;
}): BusySendBehavior {
  return view.busySendBehavior ?? "steer";
}

export const reviewDiffModeSchema = z.enum(["inline", "auto", "split"]);
export type ReviewDiffMode = z.infer<typeof reviewDiffModeSchema>;

export function defaultDiffModeOf(view: {
  defaultDiffMode?: ReviewDiffMode | undefined;
}): ReviewDiffMode {
  return view.defaultDiffMode ?? "inline";
}

export const explanationPlacementSchema = z.enum(["inline", "beside"]);
export type DefaultExplanationPlacement = z.infer<typeof explanationPlacementSchema>;

export function defaultExplanationPlacementOf(view: {
  defaultExplanationPlacement?: DefaultExplanationPlacement | undefined;
}): DefaultExplanationPlacement {
  return view.defaultExplanationPlacement ?? "inline";
}

export function ignoreWhitespaceOf(view: {
  ignoreWhitespace?: boolean | undefined;
}): boolean {
  return view.ignoreWhitespace ?? true;
}

export interface VerificationDelegationConfig {
  enabled: boolean;
  /** "same" (default) | "profile:<name>" | "provider:<provider[/model]>" | "custom" */
  target: string;
  /** Used when target === "custom": either a profile name or provider[/model]. */
  custom: string;
}

export function verificationDelegationOf(view: {
  delegateVerificationTasks?: boolean | undefined;
  verificationSubagent?: string | undefined;
  verificationSubagentCustom?: string | undefined;
}): VerificationDelegationConfig {
  return {
    enabled: view.delegateVerificationTasks ?? true,
    target: view.verificationSubagent?.trim() || "same",
    custom: view.verificationSubagentCustom?.trim() ?? "",
  };
}

export function describeVerificationTarget(config: VerificationDelegationConfig): string {
  if (config.target === "same" || config.target.length === 0) {
    return "与当前对话相同的 AI";
  }

  if (config.target.startsWith("profile:")) {
    const name = config.target.slice("profile:".length).trim();

    return name.length > 0 ? `Profile「${name}」` : "与当前对话相同的 AI";
  }

  if (config.target.startsWith("provider:")) {
    const spec = config.target.slice("provider:".length).trim();

    return spec.length > 0 ? spec : "与当前对话相同的 AI";
  }

  if (config.target === "custom") {
    return config.custom.length > 0 ? config.custom : "与当前对话相同的 AI";
  }

  return config.target;
}

export function buildVerificationDelegationPrompt(
  config: VerificationDelegationConfig,
): string | null {
  if (!config.enabled) {
    return null;
  }

  const baseRule =
    "For long-running verification, build, compilation, lint, RTL/Verilog generation, or test tasks " +
    "(anything expected to take more than ~1 minute), avoid blocking this main interactive conversation with a foreground shell command. " +
    "Instead, offload the build/test task to a subagent (with `subscribe: true` when using Paseo `create_agent`, or a native subagent), " +
    "keep this main conversation idle/responsive to Code Review feedback while the subagent runs, avoid concurrent writes to the same directory, " +
    "and summarize the subagent's pass/fail outcome back into Code Review once it finishes.";

  if (config.target.startsWith("profile:")) {
    const profileName = config.target.slice("profile:".length).trim();

    if (profileName.length > 0) {
      return (
        `${baseRule} Configured subagent AI for build/test tasks: Paseo profile \`${profileName}\` ` +
        `(resolve \`${profileName}\` by exact name via \`list_profiles\`, then pass its \`provider\`/\`model\`, \`modeId\`, \`thinkingOptionId\`, \`systemPrompt\`, and \`options\` into \`create_agent\`).`
      );
    }
  }

  if (config.target.startsWith("provider:")) {
    const providerSpec = config.target.slice("provider:".length).trim();

    if (providerSpec.length > 0) {
      return (
        `${baseRule} Configured subagent AI for build/test tasks: \`${providerSpec}\` ` +
        `(if it specifies only a provider ID without a model, inspect available models/modes via \`inspect_provider\` / \`list_models\` first, then launch via Paseo \`create_agent\`).`
      );
    }
  }

  if (config.target === "custom" && config.custom.length > 0) {
    return (
      `${baseRule} Configured subagent AI for build/test tasks: \`${config.custom}\` ` +
      `(if it matches a Paseo profile name from \`list_profiles\`, copy that profile's settings into \`create_agent\`; otherwise treat it as a \`provider/model\` or provider ID and resolve via \`inspect_provider\`/\`list_models\`).`
    );
  }

  return (
    `${baseRule} Configured subagent AI for build/test tasks: use a subagent with the **same AI/model as this main conversation** ` +
    `(e.g., native subagent with \`Model: "inherit"\`, or Paseo \`create_agent\` using the same provider/model as this session).`
  );
}

export function buildVerificationFeedbackHint(
  config: VerificationDelegationConfig,
): string | null {
  if (!config.enabled) {
    return null;
  }

  const targetDesc = describeVerificationTarget(config);

  return `如本次修改涉及耗时较长的编译、构建、lint 或测试验证，请默认派给子代理（配置：${targetDesc}）异步执行，主对话先完成答复并保持可响应，待子代理回报后再同步最终结果。`;
}

// How diffs show whatever the screen, which the host keeps for every client's tabs and Better Diff's
// page in its settings.
export const viewSettings = defineSettings({
  id: "view",
  scope: "host",
  version: 1,
  schema: z.object({
    // How Enter behaves in review reply and comment boxes (default: Enter sends, Shift+Enter inserts a newline).
    enterBehavior: enterBehaviorSchema.optional(),
    // How review feedback is delivered while the target agent is running (default: "steer" to send directly into the active turn; falls back to queue if unsupported).
    busySendBehavior: busySendBehaviorSchema.optional(),
    // Default diff layout in the Code Review panel (default: "inline"; can still be toggled per session in the top bar).
    defaultDiffMode: reviewDiffModeSchema.optional(),
    // Default placement of AI explanation cards in the Code Review panel (default: "inline"; can still be toggled per session in the top bar).
    defaultExplanationPlacement: explanationPlacementSchema.optional(),
    // Whether Code Review ignores all whitespace changes by default (same as GitHub ?w=1; default: true).
    ignoreWhitespace: z.boolean().optional(),
    // Whether to instruct the main agent to delegate long build/lint/test verification tasks to a subagent (default: true).
    delegateVerificationTasks: z.boolean().optional(),
    // Which AI to use for delegated build/test subagents: "same" (default), "profile:<name>", "provider:<id>", or "custom".
    verificationSubagent: z.string().optional(),
    // Custom provider/model or profile name when verificationSubagent === "custom".
    verificationSubagentCustom: z.string().optional(),
    // How many columns apart the tab stops of a diff's lines are, the next of which a tab reaches.
    tabSize: wholeNumber(tabSizeRange).default(tabSizeRange.default),
    // Whether diffs leave out changes only to whitespace, which hunk and line actions then leave as
    // they are.
    hideWhitespace: z.boolean().default(false),
    // Whether the panel has the strip along its bottom of the keys that work where focus is.
    showKeys: z.boolean().default(true),
    // The layout the host kept for every client before each device kept its own, which nothing
    // changes any more: a device shows each of its settings as the host kept it until it's set
    // there.
    ...layoutSet.shape,
  }),
});

export type ViewValues = z.infer<typeof viewSettings.schema>;

// The layout's settings set on a device, which the app keeps there, for the tabs and Better Diff's
// page on it. The server never reads them.
export const layoutSettings = defineSettings({
  id: "layout",
  scope: "device",
  version: 1,
  schema: layoutSet,
});

export type DeviceLayout = z.infer<typeof layoutSet>;

// The layout a device shows, each of its settings as it is until it's set.
export const layoutValues = z.object({
  diffStyle: layout.diffStyle.default("auto"),
  lineLength: layout.lineLength.default(lineLengthRange.default),
  diffFontSize: layout.diffFontSize.default(fontSizeRanges.diff.default),
  panelFontSize: layout.panelFontSize.default(fontSizeRanges.panel.default),
});

export type LayoutValues = z.infer<typeof layoutValues>;
