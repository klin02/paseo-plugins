import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactElement } from "react";
import { useContext, useEffect, useMemo, useState } from "react";
import { Text } from "react-native";

import { agoLabel } from "./ago";
import { FontSizesContext } from "./fonts";

// How many milliseconds apart how long ago something was is told again.
const toldEvery = 30_000;

interface AgoProps {
  // When it was, in milliseconds since 1970.
  since: number;
  theme: PluginTheme;
}

// How long ago something was, which stays true as time passes.
export function Ago({ since, theme }: AgoProps): ReactElement {
  const fonts = useContext(FontSizesContext);
  const [now, setNow] = useState(() => Date.now());

  const style = useMemo(
    () => ({ fontSize: fonts.small, color: theme.colors.foregroundMuted }),
    [theme, fonts],
  );

  useEffect(() => {
    const told = setInterval(() => {
      setNow(Date.now());
    }, toldEvery);

    return () => {
      clearInterval(told);
    };
  }, []);

  return (
    <Text selectable={false} style={style}>
      {agoLabel(now - since)}
    </Text>
  );
}
