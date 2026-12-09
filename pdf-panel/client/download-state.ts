export type DownloadPhase = "preparing" | "choosing" | "saving" | "saved" | "handed-off" | "cancelled" | "failed";
export type DownloadStatus = {
  id: string; name: string; phase: DownloadPhase; written: number; total: number;
  message: string; updatedAt: number; client: string;
};
export function downloadLabel(status?: DownloadStatus) {
  if (!status) return "PDF 下载：就绪";
  switch (status.phase) {
    case "preparing": return "PDF 下载：准备中";
    case "choosing": return "PDF 下载：等待选择保存位置";
    case "saving": return `PDF 下载：保存中 ${status.total ? Math.floor(status.written / status.total * 100) : 0}%`;
    case "saved": return "PDF 下载：已保存";
    case "handed-off": return "PDF 下载：已交给浏览器，待确认";
    case "cancelled": return "PDF 下载：已取消";
    case "failed": return "PDF 下载：失败";
  }
}
