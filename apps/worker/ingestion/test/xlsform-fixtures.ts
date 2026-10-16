import { readFileSync } from "node:fs";

/**
 * Synthetic XLSForms with the structure of the DTM questionnaires (same sheets, columns, question names and choice
 * lists as the forms shared by IOM; the enumerator list holds fictitious codes `enum_01`...). They are the input of
 * the parser, import and preset tests, and of the synthetic submission generator; no real submission or person
 * appears anywhere in them.
 */
export const FIXTURES = new URL("./fixtures/xlsform/", import.meta.url);
export const fmrFile = () => readFileSync(new URL("fmr-synthetic.xlsx", FIXTURES));
export const fmsFile = () => readFileSync(new URL("fms-synthetic.xlsx", FIXTURES));
