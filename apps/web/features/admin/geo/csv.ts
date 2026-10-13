/**
 * Small RFC 4180 CSV reader for the reference imports (no dependency). Handles a UTF-8 byte order mark, quoted
 * fields with doubled quotes, separators and line breaks inside quotes, CRLF / LF / CR line ends, and detects the
 * separator (`;` as written by a French Excel, `,`, tab or `|`).
 */

export interface CsvRow {
  /** 1-based physical line of the file where the record starts (the header is line 1). */
  line: number;
  cells: string[];
}

export interface CsvTable {
  headers: string[];
  rows: CsvRow[];
  delimiter: string;
  /** Line where a quoted field opened and never closed (the rest of the file was read into it), or null. */
  unterminatedQuoteLine: number | null;
}

export const CSV_DELIMITERS = [";", ",", "\t", "|"] as const;

/** Most frequent candidate separator outside quotes on the first record; `,` when none appears. */
export function detectDelimiter(text: string): string {
  const counts = new Map<string, number>(CSV_DELIMITERS.map((d) => [d, 0]));
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '"') {
      if (inQuotes && text[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && (c === "\n" || c === "\r")) break;
    if (!inQuotes && counts.has(c)) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let best = ",";
  let bestCount = 0;
  for (const [d, n] of counts) {
    if (n > bestCount) {
      best = d;
      bestCount = n;
    }
  }
  return best;
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Parses the whole text. Records whose cells are all blank are skipped; the first record is the header. */
export function parseCsv(input: string, options: { delimiter?: string } = {}): CsvTable {
  const text = stripBom(input);
  const delimiter = options.delimiter ?? detectDelimiter(text);
  const records: CsvRow[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let quoteOpenedAt = 0;
  let line = 1;
  let recordLine = 1;

  const endField = () => {
    cells.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    if (cells.some((c) => c.trim() !== "")) records.push({ line: recordLine, cells });
    cells = [];
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (c === "\n" || (c === "\r" && text[i + 1] !== "\n")) line++;
        field += c;
      }
      continue;
    }
    if (c === '"' && field.trim() === "") {
      // A quote opens a quoted field only at its start (spaces before it are dropped); elsewhere it is literal.
      field = "";
      inQuotes = true;
      quoteOpenedAt = line;
    } else if (c === delimiter) {
      endField();
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRecord();
      line++;
      recordLine = line;
    } else {
      field += c;
    }
  }
  const unterminatedQuoteLine = inQuotes ? quoteOpenedAt : null;
  if (field !== "" || cells.length > 0) endRecord();

  const [head, ...rows] = records;
  return { headers: (head?.cells ?? []).map((h) => h.trim()), rows, delimiter, unterminatedQuoteLine };
}

/** Key used to compare header names and enumerated values: no accents, lower case, letters and digits only. */
export function headerKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}
