import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readPdfPosition, writePdfPosition } from "./server/pdf-position";
import { listPreviews, openPreview, stopServer } from "./server/preview";
import { closePdfs, pdfDownload, pdfInfo, pdfPage, pdfText, readImage } from "./server/remote";
import { listPreviewsRpc, openPreviewRpc, pdfDownloadRpc, pdfInfoRpc, pdfPageRpc, pdfPositionReadRpc, pdfPositionWriteRpc, pdfTextRpc, readImageRpc } from "./shared/preview";

export default function contribute(server: PluginServerContext) {
  server.handle(listPreviewsRpc, listPreviews);
  server.handle(openPreviewRpc, openPreview);
  server.handle(readImageRpc, readImage);
  server.handle(pdfInfoRpc, pdfInfo);
  server.handle(pdfPageRpc, pdfPage);
  server.handle(pdfTextRpc, pdfText);
  server.handle(pdfDownloadRpc, pdfDownload);
  server.handle(pdfPositionReadRpc, readPdfPosition);
  server.handle(pdfPositionWriteRpc, writePdfPosition);
  return () => {
    stopServer();
    closePdfs();
  };
}
