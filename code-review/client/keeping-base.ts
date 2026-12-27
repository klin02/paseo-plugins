import type { Bases } from "../shared/kept-base";
import type { Picked } from "./comparison";
import { pickedWith } from "./picker";
import type { KeptBase } from "./picker";

// How long after the host answers what it's told of the bases is still taken as its telling of the
// one kept, in milliseconds, rather than of what another client kept since.
const toldWithin = 10_000;

// What a tab had its workspace keep, or forget, and what it had picked as it did.
export interface Keeping {
  kept: KeptBase;
  picked: Picked;
}

// Whether the bases the tab is told of now have the one kept, at `answered` as the host answered.
// It answers before Paseo tells of it, and until then the default base is still the one before it.
// It may never tell of it, as where another client forgets it at once, so the wait has an end. One
// forgotten is none to wait for, as the tab goes on with what it picked.
export function isTold(
  { branch, base }: KeptBase,
  answered: number,
  bases: Bases,
  now: number,
): boolean {
  return bases[branch] === base && now - answered <= toldWithin;
}

// What the tab picks once it's told of the base kept: the default one, which that is then, in place
// of the base it had picked as it kept it, but not of one picked since.
export function onceTold(now: Picked, { picked }: Keeping): Picked {
  return now.base === picked.base ? pickedWith(now, "base", "default") : now;
}
