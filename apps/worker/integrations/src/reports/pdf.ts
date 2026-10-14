import { fail } from "../errors";
import type { FetchLike } from "../urls";

/**
 * Optional PDF copy of a generated report (ADR-0020). The conversion is done by a separate service behind the
 * PdfConverter interface; the only implementation is a Gotenberg-compatible HTTP client (LibreOffice in its own
 * container): POST {PDF_CONVERTER_URL}/forms/libreoffice/convert with the file as multipart field "files", answer
 * application/pdf. PDF_CONVERTER_URL empty (or rejected by the URL check) = no PDF: the Reports screen hides the format.
 */

export const PDF_MIME = "application/pdf";
export const DEFAULT_PDF_TIMEOUT_MS = 120_000;
/** Largest PDF accepted back from the converter. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

export interface PdfInput {
  fileName: string;
  content: Buffer;
  contentType: string;
}

/** Converts an office file (DOCX, XLSX) to PDF. Throws a 422 `pdf_failed` error with a short reason on any failure. */
export interface PdfConverter {
  convert(input: PdfInput): Promise<Buffer>;
}

const PRIVATE_V4 = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^127\./];

/**
 * Outbound check of the converter URL. https is always accepted; plain http only towards a service of the internal
 * network: loopback, a single-label host name (a Docker Compose service such as `gotenberg`), a private IPv4 address,
 * or when INTEGRATIONS_ALLOW_HTTP=true. No credentials, query or fragment in the URL. Returns the base URL without a
 * trailing slash, or null when the value is empty or refused.
 */
export function checkConverterUrl(raw: string | undefined, env: Record<string, string | undefined> = process.env): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname;
  const internal = host === "localhost" || host === "[::1]" || !host.includes(".") || PRIVATE_V4.some((re) => re.test(host));
  if (url.protocol === "https:" || (url.protocol === "http:" && (internal || env.INTEGRATIONS_ALLOW_HTTP === "true"))) {
    return url.toString().replace(/\/+$/, "");
  }
  return null;
}

/** Base URL of the conversion service (PDF_CONVERTER_URL), or null when PDF is disabled. */
export function pdfServiceUrl(env: Record<string, string | undefined> = process.env): string | null {
  return checkConverterUrl(env.PDF_CONVERTER_URL, env);
}

/** Gotenberg-compatible client (route /forms/libreoffice/convert). Redirects are refused; the answer must be a PDF. */
export class GotenbergPdfConverter implements PdfConverter {
  constructor(private readonly opts: { url: string; fetch?: FetchLike; timeoutMs?: number }) {}

  async convert(input: PdfInput): Promise<Buffer> {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(input.content)], { type: input.contentType }), input.fileName);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS);
    const doFetch = this.opts.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
    try {
      let res: Response;
      try {
        res = await doFetch(`${this.opts.url}/forms/libreoffice/convert`, { method: "POST", body: form, signal: controller.signal, redirect: "error" });
      } catch (err) {
        const reason = (err as Error).name === "AbortError" ? "timeout" : (err as Error).message;
        throw fail("pdf_failed", "validation_failed", `PDF service unreachable: ${reason}`.slice(0, 300));
      }
      if (!res.ok) throw fail("pdf_failed", "validation_failed", `PDF service answered HTTP ${res.status}`);
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > MAX_PDF_BYTES) throw fail("pdf_failed", "validation_failed", "PDF too large");
      let out: Buffer;
      try {
        out = Buffer.from(await res.arrayBuffer());
      } catch (err) {
        const reason = (err as Error).name === "AbortError" ? "timeout" : (err as Error).message;
        throw fail("pdf_failed", "validation_failed", `PDF service answer unreadable: ${reason}`.slice(0, 300));
      }
      if (out.length > MAX_PDF_BYTES) throw fail("pdf_failed", "validation_failed", "PDF too large");
      if (out.subarray(0, 5).toString("latin1") !== "%PDF-") throw fail("pdf_failed", "validation_failed", "The PDF service did not return a PDF");
      return out;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Converter configured by the environment (PDF_CONVERTER_URL, PDF_CONVERTER_TIMEOUT_SECONDS), or null when disabled. */
export function pdfConverterFromEnv(env: Record<string, string | undefined> = process.env, fetchImpl?: FetchLike): PdfConverter | null {
  const url = pdfServiceUrl(env);
  if (!url) return null;
  const seconds = Number(env.PDF_CONVERTER_TIMEOUT_SECONDS);
  const timeoutMs = Number.isFinite(seconds) && seconds >= 5 && seconds <= 600 ? seconds * 1000 : DEFAULT_PDF_TIMEOUT_MS;
  return new GotenbergPdfConverter({ url, fetch: fetchImpl, timeoutMs });
}

/** One-shot conversion through the Gotenberg client (kept for callers that hold a URL rather than a converter). */
export async function convertToPdf(input: PdfInput, opts: { url: string; fetch?: FetchLike; timeoutMs?: number }): Promise<Buffer> {
  return new GotenbergPdfConverter(opts).convert(input);
}
