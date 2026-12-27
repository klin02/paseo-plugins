// Why comments weren't sent, or posted, as said of one and of several.
export type LeftWords<Why extends string> = Readonly<Record<Why, readonly [string, string]>>;

// What's said, after what was sent or posted of a review, of the comments that weren't, by why, in the
// order the reasons are given in.
export function leftSaid<Why extends string>(
  left: readonly Why[],
  reasons: readonly Why[],
  words: LeftWords<Why>,
): string[] {
  return reasons.flatMap((reason) => {
    const count = left.filter((each) => each === reason).length;
    const [one, several] = words[reason];

    if (count === 0) {
      return [];
    }

    return [
      count === 1 ? `1 comment wasn't, as ${one}.` : `${count} comments weren't, as ${several}.`,
    ];
  });
}
