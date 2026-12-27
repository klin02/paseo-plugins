import type { SidebarTab } from "./tab-state";

// The file list's width before it's resized.
export const defaultWidth = 280;

// The narrowest the file list gets, and the narrowest it leaves the diff beside it.
const narrowest = { fileList: 160, diff: 240 };

// The width the file list gets for the width wanted, in a panel of the width: no narrower than its
// narrowest, nor so wide it leaves the diff narrower than its own, unless the panel is too narrow
// for both.
export function fileListWidth(wanted: number, panel: number): number {
  return Math.max(narrowest.fileList, Math.min(wanted, panel - narrowest.diff));
}

// The width wanted once the file list is fit to what the sidebar's tab that shows lists, which
// takes the width given to show uncut: that width, for files, whose paths are read whole, and for
// commits, up to half the panel's, so that a long subject, which is prose, leaves the diff its
// half.
export function fittedWidth(fitting: number, panel: number, tab?: SidebarTab): number {
  return tab === "commits" ? Math.min(fitting, Math.floor(panel / 2)) : fitting;
}

// Where on the page a drag of the separator started, and the file list's width then.
export interface DragStart {
  x: number;
  width: number;
}

// The width wanted as a drag reaches `x` on the page: the width at its start and how far it's gone,
// or the width as it is without a drag.
export function draggedWidth(start: DragStart | null, width: number, x: number): number {
  return start === null ? width : start.width + x - start.x;
}
