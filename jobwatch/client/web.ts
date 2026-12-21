import { Platform, type View } from 'react-native';

// The composer track clips its children. Mount only our own view in the chat's
// stationary frame, below its tabs and above the transcript, never on document.body.
type Box = {
  parentElement: Box | null;
  clientHeight: number;
  clientWidth: number;
  appendChild(child: Box): void;
  getAttribute(name: string): string | null;
};
export function pinToChat(view: View | null) {
  if (Platform.OS !== 'web' || !view) return;
  const card = view as unknown as Box;
  const anchor = card.parentElement;
  if (!anchor) return;
  let frame: Box | undefined;
  for (let box = anchor.parentElement; box; box = box.parentElement) {
    if (box.getAttribute('data-testid') === 'workspace-pane-main') {
      if (!frame) return;
      break;
    }
    if (!box.parentElement) return; // No known pane: keep the normal header action.
    if (!frame && box.clientHeight >= 180 && box.clientWidth >= 240) frame = box;
  }
  if (!frame) return;
  frame.appendChild(card);
  return () => {
    if (card.parentElement === frame) anchor.appendChild(card);
  };
}
