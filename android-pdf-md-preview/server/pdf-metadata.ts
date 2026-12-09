export function pdfPageSizes(text: string, pages: number) {
  const sizes = new Map<number, { width: number; height: number }>();
  for (const match of text.matchAll(/^Page(?:\s+(\d+))?\s+size:\s+([\d.]+) x ([\d.]+) pts/gm)) {
    const page = Number(match[1] ?? 1);
    sizes.set(page, { width: Number(match[2]), height: Number(match[3]) });
  }
  for (const match of text.matchAll(/^Page(?:\s+(\d+))?\s+rot:\s+(-?\d+)/gm)) {
    const size = sizes.get(Number(match[1] ?? 1));
    if (size && Math.abs(Number(match[2]) % 180) === 90) [size.width, size.height] = [size.height, size.width];
  }
  return Array.from({ length: pages }, (_, index) => {
    const size = sizes.get(index + 1);
    if (!size || !Number.isFinite(size.width + size.height) || Math.min(size.width, size.height) <= 0) throw new Error(`Could not read dimensions for PDF page ${index + 1}.`);
    return size;
  });
}
