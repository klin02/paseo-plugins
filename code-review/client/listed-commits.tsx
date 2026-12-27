import { useRpc } from "@getpaseo/plugin/client";
import { useQueries } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { useEffect, useState } from "react";

import { changedRpc, commitsRpc } from "../shared/comparison";
import {
  changedQueries,
  changedTogether,
  listedSection,
  listsOnTo,
  morePages,
  pageQueries,
  readTogether,
} from "./commit-lists";
import type { CommitSection, ListedSection, PagesAsked } from "./commit-lists";
import { sectionsOf, selectedListedIn } from "./compared-model";
import type { Compared } from "./compared-model";
import type { CommitGroup, SectionName } from "./groups";
import type { Pages } from "./tab-state";

// The pages of commits each group of commits was asked for, and what hears a group asked for more.
export interface ListedPages {
  pages: Pages;
  onPagesAsked: (group: CommitGroup, asked: PagesAsked) => void;
}

// What was read of a group last, while it reads it again, as of another base, or none is read.
function useLastRead<T>(read: T | undefined): T | undefined {
  const [last, setLast] = useState<T>();
  const now = read ?? last;

  if (now !== last) {
    setLast(now);
  }

  return now;
}

// One of the groups of commits, if there is one, with the commits it lists, the newest first, read
// while it's expanded: as many as it lists at first, and a hundred more each time it's asked for
// more, a page at a time, so that those it lists stay while more are read, until it lists other
// commits, as of another base. Those it listed last stay until the others are all read, as do how
// many files each changes, which are counted a page at a time too, apart from them, so they're
// listed without waiting. It's asked for more of them while the commit selected in it, or
// an end of the range that is, which it lists as read, isn't among them, as once commits land on top
// of it.
function useListedGroup(
  directory: string,
  section: CommitSection | undefined,
  collapsed: readonly SectionName[],
  { asked, onAsked, selected }: GroupPages,
): ListedSection | undefined {
  const listCommits = useRpc(commitsRpc);
  const countChanged = useRpc(changedRpc);

  const read = useQueries({
    queries: pageQueries(directory, section, asked, collapsed, listCommits),
    combine: readTogether,
  });

  const counted = useQueries({
    queries: changedQueries(directory, section, asked, collapsed, countChanged),
    combine: changedTogether,
  });

  const shown = useLastRead(read);
  const changed = useLastRead(counted);

  useEffect(() => {
    if (section !== undefined && listsOnTo(read, selected)) {
      onAsked(morePages(section, asked));
    }
  }, [section, read, selected, asked, onAsked]);

  return section === undefined
    ? undefined
    : listedSection(section, shown, changed, collapsed, () => {
        onAsked(morePages(section, asked));
      });
}

// The pages of commits a group of commits was asked for, if it was, what hears it asked for more,
// and the commit selected in it, or both ends of the range that is, by their hashes, where it lists
// them, as read.
interface GroupPages {
  asked: PagesAsked | undefined;
  onAsked: (asked: PagesAsked) => void;
  selected: readonly string[];
}

// Each of the groups of commits with the commits it lists: the head's own, and those new on the
// base, where there are any.
function useListedSections(
  directory: string,
  compared: Compared | undefined,
  collapsed: readonly SectionName[],
  { pages, onPagesAsked }: ListedPages,
): ListedSection[] {
  const sections = sectionsOf(compared);

  function pagesOf(group: CommitGroup): GroupPages {
    return {
      asked: pages[group] ?? undefined,
      onAsked: (asked) => {
        onPagesAsked(group, asked);
      },
      selected: selectedListedIn(compared, group),
    };
  }

  const own = useListedGroup(
    directory,
    sections.find(({ group }) => group === "commits"),
    collapsed,
    pagesOf("commits"),
  );

  const newOnBase = useListedGroup(
    directory,
    sections.find(({ group }) => group === "newOnBase"),
    collapsed,
    pagesOf("newOnBase"),
  );

  return [own, newOnBase].flatMap((listed) => listed ?? []);
}

interface ListedCommitsProps extends ListedPages {
  directory: string;
  // What the tab compares, as read, once it is.
  compared: Compared | undefined;
  collapsed: readonly SectionName[];
  children: (sections: ListedSection[]) => ReactElement;
}

// The groups of commits of what the tab compares, each with the commits it lists, for what's
// rendered with them.
export function ListedCommits({
  directory,
  compared,
  collapsed,
  pages,
  onPagesAsked,
  children,
}: ListedCommitsProps): ReactElement {
  return (
    <>{children(useListedSections(directory, compared, collapsed, { pages, onPagesAsked }))}</>
  );
}
