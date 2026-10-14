import { inflateRawSync } from "node:zlib";
import { fail } from "./errors";

/**
 * Archive-bomb protection of uploaded report templates (DOCX/XLSX are ZIP archives). Before any parser opens the file:
 * the central directory is read, the number of entries and the declared sizes are capped, and each entry is inflated
 * with a hard output limit, so that a lying header cannot make the server expand more than the cap.
 */

export const ZIP_MAX_ENTRIES = 1000;
export const ZIP_MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

const EOCD_SIG = 0x06054b50;
const CDH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const invalid = (message: string) => fail("invalid_template", "validation_failed", message);
const refuse = (message: string) => fail("archive_too_large", "validation_failed", message);

function findEndOfCentralDirectory(buf: Buffer): number {
  // The record is 22 bytes plus a comment of at most 65535 bytes, at the very end of the file.
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  return -1;
}

/**
 * Throws 422 `archive_too_large` beyond the limits (more than `maxEntries` entries or `maxBytes` once inflated) and
 * 422 `invalid_template` for anything but a plain ZIP (ZIP64, encryption, a method other than stored/deflate).
 * Returns the number of entries and the total inflated size.
 */
export function assertZipWithinLimits(buf: Buffer, opts: { maxEntries?: number; maxBytes?: number } = {}): { entries: number; bytes: number } {
  const maxEntries = opts.maxEntries ?? ZIP_MAX_ENTRIES;
  const maxBytes = opts.maxBytes ?? ZIP_MAX_UNCOMPRESSED_BYTES;
  if (buf.length < 22) throw invalid("The file is not a valid Office document");
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd < 0) throw invalid("The file is not a valid Office document");
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw invalid("ZIP64 archives are not accepted");
  if (total > maxEntries) throw refuse(`The archive has more than ${maxEntries} entries`);
  if (cdOffset + cdSize > eocd) throw invalid("The file is not a valid Office document");

  // Declared sizes first (cheap), then the real inflated sizes.
  const entries: { method: number; compressed: number; localOffset: number }[] = [];
  let declared = 0;
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CDH_SIG) throw invalid("The file is not a valid Office document");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const uncompressed = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    if (flags & 0x1) throw invalid("Encrypted archives are not accepted");
    if (method !== 0 && method !== 8) throw invalid("Unsupported compression method in the archive");
    if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) throw invalid("ZIP64 archives are not accepted");
    declared += uncompressed;
    if (declared > maxBytes) throw refuse(`The archive expands to more than ${Math.round(maxBytes / 1024 / 1024)} MB`);
    entries.push({ method, compressed, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }

  let actual = 0;
  for (const e of entries) {
    const l = e.localOffset;
    if (l + 30 > buf.length || buf.readUInt32LE(l) !== LFH_SIG) throw invalid("The file is not a valid Office document");
    const start = l + 30 + buf.readUInt16LE(l + 26) + buf.readUInt16LE(l + 28);
    const end = start + e.compressed;
    if (end > buf.length) throw invalid("The file is not a valid Office document");
    const data = buf.subarray(start, end);
    if (e.method === 0) {
      actual += data.length;
    } else {
      const room = maxBytes - actual;
      let out: Buffer;
      try {
        // maxOutputLength makes zlib stop (RangeError) instead of allocating past the remaining budget.
        out = inflateRawSync(data, { maxOutputLength: Math.max(1, room) });
      } catch (err) {
        if (err instanceof RangeError || (err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
          throw refuse(`The archive expands to more than ${Math.round(maxBytes / 1024 / 1024)} MB`);
        }
        throw invalid("The file is not a valid Office document");
      }
      actual += out.length;
    }
    if (actual > maxBytes) throw refuse(`The archive expands to more than ${Math.round(maxBytes / 1024 / 1024)} MB`);
  }
  return { entries: total, bytes: actual };
}
