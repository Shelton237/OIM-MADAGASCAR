import PizZip from "pizzip";

/** Fixed timestamp written in every archive entry: part of what makes two generations byte-identical (R-RP-3). */
export const FIXED_ZIP_DATE = new Date(Date.UTC(2000, 0, 1, 0, 0, 0));

/**
 * Rewrites an OOXML archive with a canonical layout: entries sorted by name ([Content_Types].xml first), a fixed
 * modification date and one compression setting. The package content is untouched.
 */
export function normalizeZip(input: Buffer | Uint8Array): Buffer {
  const src = new PizZip(input);
  const names = Object.keys(src.files)
    .filter((n) => !src.files[n]!.dir)
    .sort((a, b) => {
      if (a === "[Content_Types].xml") return -1;
      if (b === "[Content_Types].xml") return 1;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  const out = new PizZip();
  for (const name of names) {
    out.file(name, src.files[name]!.asUint8Array(), { date: FIXED_ZIP_DATE, createFolders: false, binary: true });
  }
  return out.generate({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, platform: "UNIX" });
}

/** True when the buffer looks like an OOXML package (ZIP) with a content types part. */
export function isOoxml(buf: Buffer): boolean {
  try {
    return new PizZip(buf).file("[Content_Types].xml") !== null;
  } catch {
    return false;
  }
}

const MAIN_PART: Record<"docx" | "xlsx" | "pptx", RegExp> = {
  docx: /^word\/document\.xml$/,
  xlsx: /^xl\/workbook\.xml$/,
  pptx: /^ppt\/presentation\.xml$/,
};

/** True when the package holds the main part of the given format (a .pptx renamed .docx is refused early). */
export function isOoxmlOf(buf: Buffer, format: "docx" | "xlsx" | "pptx"): boolean {
  try {
    const zip = new PizZip(buf);
    return zip.file("[Content_Types].xml") !== null && Object.keys(zip.files).some((n) => MAIN_PART[format].test(n));
  } catch {
    return false;
  }
}
