// What git status's fields say besides the files it lists in a group: the branch HEAD names, the
// commit it's at, and the files with merge conflicts.

// The header git status has, with --branch, for the branch HEAD names, by its name, or "(detached)"
// while it names a commit.
const branchHeader = "# branch.head ";

// What HEAD names while it names a commit, as git status's header has it.
export const detached = "(detached)";

// The branch HEAD names, as git status's header names it.
export function branchOf(fields: readonly string[]): string {
  const header = fields.find((field) => field.startsWith(branchHeader));

  // Stryker disable next-line OptionalChaining,StringLiteral: git status with --branch always has the header.
  return header?.slice(branchHeader.length) ?? "";
}

// The header git status starts with, with --branch, which names the commit HEAD is at, or
// "(initial)" while it has none.
const headHeader = "# branch.oid ";

// The commit HEAD is at, as git status's header names it: none while it has none.
export function headOf(fields: readonly string[]): string | null {
  const header = fields.find((field) => field.startsWith(headHeader));
  // Stryker disable next-line OptionalChaining: git status with --branch always has the header.
  const oid = header?.slice(headHeader.length);

  return oid === "(initial)" ? null : (oid ?? null);
}

// The paths of the files with merge conflicts git status's fields list: each after ten fields. The
// field after a renamed or copied file's is its original path, whatever it starts with.
export function unmergedOf(fields: readonly string[]): string[] {
  const paths: string[] = [];
  const left = fields.values();

  for (const field of left) {
    if (field.startsWith("2 ")) {
      left.next();
    } else if (field.startsWith("u ")) {
      paths.push(field.split(" ").slice(10).join(" "));
    }
  }

  return paths;
}
