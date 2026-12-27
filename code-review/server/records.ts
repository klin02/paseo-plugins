import type { z } from "zod";

// What git printed of each of several things, as one after another of its fields, each as many: one
// that hasn't them all is left out, as what follows the last's last field is.
export function recordsOf<Record>(
  fields: readonly string[],
  size: number,
  record: z.ZodType<Record>,
): Record[] {
  return Array.from({ length: Math.floor(fields.length / size) }, (_, index) =>
    record.parse(fields.slice(index * size, (index + 1) * size)),
  );
}
