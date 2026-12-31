import type { ReviewSection, SectionGitTarget } from "../../shared/ai-review";
import { sectionSourceCacheKey } from "./review-helpers";

export function reviewSectionKey(
  section: ReviewSection,
  override?: SectionGitTarget,
): readonly unknown[] {
  return [
    section.id,
    section.directory,
    sectionSourceCacheKey(section.source),
    section.files ?? [],
    section.git ?? {},
    override ?? {},
  ];
}
