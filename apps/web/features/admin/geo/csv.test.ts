import { describe, expect, it } from "vitest";
import { detectDelimiter, headerKey, parseCsv } from "./csv";

describe("parseCsv", () => {
  it("reads a French Excel export: BOM, semicolons, CRLF, quoted separators, doubled quotes and line breaks", () => {
    const text = '﻿code;nom;niveau\r\nMG11;"Analamanga; centre";region\r\n\r\nMG1101;"Tana ""Ville""\nligne 2";district\r\nX;Y;Z';
    const t = parseCsv(text);
    expect(t.delimiter).toBe(";");
    expect(t.headers).toEqual(["code", "nom", "niveau"]);
    expect(t.rows).toEqual([
      { line: 2, cells: ["MG11", "Analamanga; centre", "region"] },
      { line: 4, cells: ["MG1101", 'Tana "Ville"\nligne 2', "district"] },
      { line: 6, cells: ["X", "Y", "Z"] },
    ]);
    expect(t.unterminatedQuoteLine).toBeNull();
  });

  it("detects comma, tab and pipe separators, ignoring those inside quotes", () => {
    expect(detectDelimiter('a,"b;c;d",e\n1;2')).toBe(",");
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
    expect(detectDelimiter("a|b|c")).toBe("|");
    expect(detectDelimiter("single")).toBe(",");
  });

  it("handles old Mac line ends, trailing blank lines and a missing final line break", () => {
    expect(parseCsv("a\tb\r1\t2\r\r").rows).toEqual([{ line: 2, cells: ["1", "2"] }]);
    expect(parseCsv("a,b\n1,2").rows).toEqual([{ line: 2, cells: ["1", "2"] }]);
    expect(parseCsv("a,b\n,\n , \n").rows).toEqual([]);
  });

  it("reports a quote that never closes instead of failing", () => {
    const t = parseCsv('a,b\n1,"open\n2,3');
    expect(t.unterminatedQuoteLine).toBe(2);
    expect(t.rows).toEqual([{ line: 2, cells: ["1", "open\n2,3"] }]);
  });

  it("keeps a quote in the middle of a field as a literal character", () => {
    expect(parseCsv('a,b\nl\'"x",2').rows[0]?.cells).toEqual(["l'\"x\"", "2"]);
  });

  it("returns no header and no row for an empty file", () => {
    expect(parseCsv("")).toMatchObject({ headers: [], rows: [] });
  });
});

describe("headerKey", () => {
  it("drops accents, case and punctuation", () => {
    expect(headerKey("Code National (P-Code)")).toBe("codenationalpcode");
    expect(headerKey("Région")).toBe("region");
  });
});
