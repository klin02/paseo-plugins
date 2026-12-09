export type Position = { page: number; left: number; top: number; scale: string; rotation: number };
export function readPosition(value: unknown): Position | undefined {
  if (!value || typeof value !== "object") return;
  const v = value as Position;
  if (!Number.isInteger(v.page) || v.page < 1 || !Number.isFinite(v.left) ||
      !Number.isFinite(v.top) || typeof v.scale !== "string" ||
      !(v.scale === "auto" || v.scale === "page-width" || v.scale === "page-fit" ||
        Number.isFinite(Number(v.scale)) && Number(v.scale) >= 0.1 && Number(v.scale) <= 25) ||
      ![0, 90, 180, 270].includes(v.rotation)) return;
  return { page: v.page, left: v.left, top: v.top, scale: v.scale, rotation: v.rotation };
}

export function readerKey(hostId: string, workspaceId: string, path: string): string {
  return JSON.stringify([hostId, workspaceId, path]);
}
export function readSavedPosition(value: unknown, key: string): Position | undefined {
  if (!value || typeof value !== "object") return;
  const saved = value as { readerKey?: unknown; position?: unknown };
  return saved.readerKey === key ? readPosition(saved.position) : undefined;
}
