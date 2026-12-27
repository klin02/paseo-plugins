import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import type { ReactElement } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import { fetchedRpc } from "../shared/comparison";
import type { Comparison } from "./comparison";
import { baseTip, fetchedQuery } from "./fetched";
import { WholeTip } from "./shortcut-tip";

interface FetchedTipProps {
  directory: string;
  // The name, whole, with the key that opens its picker.
  text: string;
  // What's compared, for the tip of its base's name, and none for the head's.
  comparison: Comparison | undefined;
  // Whether the pointer is over the name, and not pressing it.
  resting: boolean;
  style: StyleProp<ViewStyle>;
  theme: PluginTheme;
}

// What one of the two names says once the pointer rests on it: the name, whole, and under the
// base's, that it isn't known to be the pull request's, where it's there in place of that, and when it
// was last fetched, as far as that's known.
export function FetchedTip({
  directory,
  text,
  comparison,
  resting,
  style,
  theme,
}: FetchedTipProps): ReactElement {
  const base = comparison?.base ?? null;
  const { data } = useQuery(fetchedQuery(directory, base, resting, useRpc(fetchedRpc)));

  return (
    <WholeTip
      text={text}
      detail={baseTip(comparison, data)}
      resting={resting}
      style={style}
      theme={theme}
    />
  );
}
