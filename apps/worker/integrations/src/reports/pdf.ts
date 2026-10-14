import { fail } from "../errors";
import type { FetchLike } from "../urls";

/**
 * Optional PDF copy of a generated report, converted by a Gotenberg service (LibreOffice in its own container,
 * ADR-0021): POST {GOTENBERG_URL}/forms/libreoffice/convert with the file as multipart field "files", answer
 * application/pdf. GOTENBERG_URL empty = no PDF (the Reports screen then hides the format). The service is internal to
 * the Docker network: plain http to it is expected, nothing leaves the server.
 */

export const PDF_MIME = "application/pdf";
const DEFAULT_TIMEOUT_MS = 120_000;
/** Largest PDF accepted back from the converter. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

/** Base URL of the conversion service, or null when PDF is disabled. */
export function pdfServiceUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.GOTENBERG_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Converts a DOCX or XLSX file to PDF. Throws a 422 `pdf_failed` error with a short reason on any failure. */
export async function convertToPdf(
  input: { fileName: string; content: Buffer; contentType: string },
  opts: { url: string; fetch?: FetchLike; timeoutMs?: number },
): Promise<Buffer> {
  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(input.content)], { type: input.contentType }), input.fileName);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await (opts.fetch ?? ((u, i) => fetch(u, i)))(`${opts.url}/forms/libreoffice/convert`, { method: "POST", body: form, signal: controller.signal, redirect: "error" });
  } catch (err) {
    throw fail("pdf_failed", "validation_failed", `PDF service unreachable: ${(err as Error).name === "AbortError" ? "timeout" : (err as Error).message}`.slice(0, 300));
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw fail("pdf_failed", "validation_failed", `PDF service answered HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_PDF_BYTES) throw fail("pdf_failed", "validation_failed", "PDF too large");
  const out = Buffer.from(await res.arrayBuffer());
  if (out.length > MAX_PDF_BYTES) throw fail("pdf_failed", "validation_failed", "PDF too large");
  if (out.subarray(0, 5).toString("latin1") !== "%PDF-") throw fail("pdf_failed", "validation_failed", "The PDF service did not return a PDF");
  return out;
}
