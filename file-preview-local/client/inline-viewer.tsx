import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";
import { strings } from "../shared/i18n";
import { readImageRpc } from "../shared/preview";

const t = strings();
type Colors = PluginWorkspacePanelProps["theme"]["colors"];
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Shows a PDF or image inside the panel, with bytes fetched over plugin RPC (works remotely). */
export function InlineViewer(props: {
  workspaceId: string;
  path: string;
  kind: "image";
  colors: Colors;
  onBack: () => void;
}) {
  const { colors, path, onBack } = props;
  const [width, setWidth] = useState(0);
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t.back} onPress={onBack}>
          <Text style={{ color: colors.accent, paddingVertical: 4, paddingRight: 4 }}>‹ {t.back}</Text>
        </Pressable>
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground }}>
          {path.split("/").pop()}
        </Text>
      </View>
      <View style={{ flex: 1 }} onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}>
        {width > 0 && <ImageView {...props} width={width} />}
      </View>
    </View>
  );
}

function ImageView({ workspaceId, path, colors, width }: { workspaceId: string; path: string; colors: Colors; width: number }) {
  const readImage = useRpc(readImageRpc);
  const image = useQuery({
    queryKey: ["file-preview", "image", workspaceId, path],
    queryFn: async () => {
      let base64 = "";
      for (let offset = 0; ; ) {
        const chunk = await readImage({ workspaceId, path, offset });
        base64 += chunk.base64;
        if (chunk.done) return `data:${chunk.mime};base64,${base64}`;
        offset = chunk.next;
      }
    },
    staleTime: Infinity,
    gcTime: 60_000,
  });
  const [ratio, setRatio] = useState(1);
  useEffect(() => {
    if (image.data) Image.getSize(image.data, (w, h) => h > 0 && setRatio(w / h), () => {});
  }, [image.data]);

  if (!image.data) return <Status colors={colors} text={image.isError ? errorText(image.error) : t.loading} />;
  return (
    <ScrollView maximumZoomScale={4} minimumZoomScale={1} contentContainerStyle={{ padding: 8 }}>
      <Image source={{ uri: image.data }} resizeMode="contain" style={{ width: width - 16, aspectRatio: ratio }} />
    </ScrollView>
  );
}

function Status({ colors, text }: { colors: Colors; text: string }) {
  return <Text style={{ color: colors.foregroundMuted, padding: 12 }}>{text}</Text>;
}
