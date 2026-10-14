import { describe, expect, it } from "vitest";
import {
  attachMaxBytes,
  checkConverterUrl,
  deliveryMayIncludeProvisional,
  GotenbergPdfConverter,
  linkTtlHours,
  pdfConverterFromEnv,
  pdfServiceUrl,
  reportLinkUrl,
  signReportLink,
  verifyReportLink,
  type ExportDeps,
} from "../src";

const input = { fileName: "bulletin-v1.docx", content: Buffer.from("PK synthetic"), contentType: "application/octet-stream" };
const pdfAnswer = () => new Response(new Uint8Array(Buffer.from("%PDF-1.7 synthetic")), { status: 200, headers: { "content-type": "application/pdf" } });

describe("PDF converter URL (outbound check)", () => {
  it("accepts https anywhere and plain http only towards the internal network", () => {
    expect(checkConverterUrl("https://pdf.example.org/")).toBe("https://pdf.example.org");
    expect(checkConverterUrl("http://gotenberg:3000")).toBe("http://gotenberg:3000");
    expect(checkConverterUrl("http://127.0.0.1:3100/")).toBe("http://127.0.0.1:3100");
    expect(checkConverterUrl("http://localhost:3100")).toBe("http://localhost:3100");
    expect(checkConverterUrl("http://10.0.0.5:3000")).toBe("http://10.0.0.5:3000");
    expect(checkConverterUrl("http://172.20.1.2:3000")).toBe("http://172.20.1.2:3000");
    expect(checkConverterUrl("http://pdf.example.org")).toBeNull();
    expect(checkConverterUrl("http://pdf.example.org", { INTEGRATIONS_ALLOW_HTTP: "true" })).toBe("http://pdf.example.org");
  });

  it("refuses credentials, queries, other schemes and empty values", () => {
    expect(checkConverterUrl("https://user:pw@pdf.example.org")).toBeNull();
    expect(checkConverterUrl("https://pdf.example.org/?token=x")).toBeNull();
    expect(checkConverterUrl("ftp://gotenberg")).toBeNull();
    expect(checkConverterUrl("not a url")).toBeNull();
    expect(checkConverterUrl("")).toBeNull();
    expect(checkConverterUrl(undefined)).toBeNull();
    expect(pdfServiceUrl({})).toBeNull();
    expect(pdfConverterFromEnv({})).toBeNull();
    expect(pdfServiceUrl({ PDF_CONVERTER_URL: " http://gotenberg:3000/ " })).toBe("http://gotenberg:3000");
  });
});

describe("Gotenberg-compatible PDF client", () => {
  it("posts the file as multipart field 'files' to /forms/libreoffice/convert, without following redirects", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl: ExportDeps["fetch"] = async (url, init) => {
      calls.push({ url, init });
      return pdfAnswer();
    };
    const converter = pdfConverterFromEnv({ PDF_CONVERTER_URL: "http://gotenberg:3000" }, fetchImpl);
    const out = await converter!.convert(input);
    expect(out.subarray(0, 5).toString()).toBe("%PDF-");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://gotenberg:3000/forms/libreoffice/convert");
    expect(calls[0]!.init).toMatchObject({ method: "POST", redirect: "error" });
    const form = calls[0]!.init!.body as FormData;
    const file = form.get("files") as File;
    expect(file.name).toBe("bulletin-v1.docx");
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe("PK synthetic");
  });

  it("turns HTTP errors, non-PDF answers, network errors and timeouts into pdf_failed", async () => {
    const answer = (res: Response): ExportDeps["fetch"] => async () => res;
    await expect(new GotenbergPdfConverter({ url: "http://gotenberg:3000", fetch: answer(new Response("boom", { status: 503 })) }).convert(input)).rejects.toMatchObject({
      code: "pdf_failed",
      message: "PDF service answered HTTP 503",
    });
    await expect(new GotenbergPdfConverter({ url: "http://gotenberg:3000", fetch: answer(new Response("<html>", { status: 200 })) }).convert(input)).rejects.toMatchObject({
      code: "pdf_failed",
      message: "The PDF service did not return a PDF",
    });
    const refused: ExportDeps["fetch"] = async () => {
      throw new TypeError("connect ECONNREFUSED");
    };
    await expect(new GotenbergPdfConverter({ url: "http://gotenberg:3000", fetch: refused }).convert(input)).rejects.toMatchObject({
      code: "pdf_failed",
      message: expect.stringContaining("ECONNREFUSED"),
    });
    const slow: ExportDeps["fetch"] = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    await expect(new GotenbergPdfConverter({ url: "http://gotenberg:3000", fetch: slow, timeoutMs: 20 }).convert(input)).rejects.toMatchObject({
      code: "pdf_failed",
      message: "PDF service unreachable: timeout",
    });
  });

  it("reads the timeout from the environment within bounds", async () => {
    let seen: AbortSignal | undefined;
    const fetchImpl: ExportDeps["fetch"] = async (_u, init) => {
      seen = init?.signal ?? undefined;
      return pdfAnswer();
    };
    await pdfConverterFromEnv({ PDF_CONVERTER_URL: "https://pdf.example.org", PDF_CONVERTER_TIMEOUT_SECONDS: "1" }, fetchImpl)!.convert(input);
    expect(seen).toBeInstanceOf(AbortSignal);
  });
});

describe("signed download links", () => {
  const secret = "k".repeat(40);
  const runId = "6f1f0b8e-2a4c-4d5e-9f00-1234567890ab";
  const expiresAt = new Date("2026-01-20T00:00:00Z");

  it("builds a link that verifies until it expires, for that version and format only", () => {
    const url = new URL(reportLinkUrl("https://mdp.example.test/ignored", { runId, format: "pdf", expiresAt }, secret));
    expect(url.pathname).toBe(`/api/integrations/report-files/${runId}/pdf`);
    const exp = url.searchParams.get("exp");
    const sig = url.searchParams.get("sig");
    expect(exp).toBe(String(expiresAt.getTime() / 1000));
    const before = new Date("2026-01-19T23:59:00Z");
    expect(verifyReportLink({ runId, format: "pdf", exp, sig }, before, secret)).toEqual({ ok: true });
    expect(verifyReportLink({ runId, format: "pdf", exp, sig }, new Date("2026-01-20T00:00:01Z"), secret)).toEqual({ ok: false, reason: "expired" });
    expect(verifyReportLink({ runId, format: "docx", exp, sig }, before, secret)).toEqual({ ok: false, reason: "invalid" });
    expect(verifyReportLink({ runId: runId.replace("6f", "7f"), format: "pdf", exp, sig }, before, secret)).toEqual({ ok: false, reason: "invalid" });
    expect(verifyReportLink({ runId, format: "pdf", exp: String(Number(exp) + 3600), sig }, before, secret)).toEqual({ ok: false, reason: "invalid" });
    expect(verifyReportLink({ runId, format: "pdf", exp, sig }, before, "z".repeat(40))).toEqual({ ok: false, reason: "invalid" });
    expect(verifyReportLink({ runId, format: "pdf", exp, sig: null }, before, secret)).toEqual({ ok: false, reason: "invalid" });
    expect(verifyReportLink({ runId, format: "exe", exp, sig }, before, secret)).toEqual({ ok: false, reason: "invalid" });
  });

  it("needs a SECRET_KEY of 32 characters and is deterministic", () => {
    expect(() => signReportLink({ runId, format: "docx", expiresAt }, "short")).toThrow(/SECRET_KEY/);
    expect(signReportLink({ runId, format: "docx", expiresAt }, secret)).toEqual(signReportLink({ runId, format: "docx", expiresAt }, secret));
  });

  it("reads the lifetime and the attachment cap from the environment", () => {
    expect(linkTtlHours({})).toBe(168);
    expect(linkTtlHours({ REPORT_LINK_TTL_HOURS: "24" })).toBe(24);
    expect(linkTtlHours({ REPORT_LINK_TTL_HOURS: "0" })).toBe(168);
    expect(linkTtlHours({ REPORT_LINK_TTL_HOURS: "9999" })).toBe(168);
    expect(attachMaxBytes({})).toBe(8 * 1024 * 1024);
    expect(attachMaxBytes({ REPORT_MAIL_ATTACH_MAX_MB: "20" })).toBe(20 * 1024 * 1024);
    expect(attachMaxBytes({ REPORT_MAIL_ATTACH_MAX_MB: "-1" })).toBe(8 * 1024 * 1024);
  });
});

describe("safety rule on provisional figures", () => {
  it("lets provisional figures leave the platform only with the explicit permission of the distribution", () => {
    expect(deliveryMayIncludeProvisional(false, null)).toBe(true);
    expect(deliveryMayIncludeProvisional(true, null)).toBe(false);
    expect(deliveryMayIncludeProvisional(true, { allowProvisional: false })).toBe(false);
    expect(deliveryMayIncludeProvisional(true, { allowProvisional: true })).toBe(true);
  });
});
