import { describe, expect, it } from "vitest";
import { toAdminUnit, toFormFields, toFormSummary } from "./endpoints";

describe("ingestion adapters", () => {
  it("maps a unit to the filter shape, national code first", () => {
    expect(toAdminUnit({ id: "u", level: "district", parentId: "r", name: "Mahajanga I", nationalCode: "D01", iomCode: "I1" })).toEqual({
      id: "u",
      code: "D01",
      name: "Mahajanga I",
      level: "district",
      parentId: "r",
    });
    expect(toAdminUnit({ id: "u", level: "region", parentId: null, name: "Boeny", iomCode: "I2" }).code).toBe("I2");
  });

  it("names a form by its asset uid and its latest version", () => {
    expect(toFormSummary({ id: "uuid", assetUid: "aX", name: "FMR", versions: [{ number: 3 }, { number: 2 }] })).toEqual({ id: "aX", name: "FMR", version: "v3" });
  });

  it("keeps questions only and attaches the choices of their list", () => {
    const fields = toFormFields({
      fields: [
        { path: "g", name: "g", kind: "group", type: "begin_group" },
        { path: "g/mode", name: "mode", kind: "question", type: "select_one", label: { fr: "Mode" }, choiceList: "modes" },
        { path: "g/ok", name: "ok", kind: "question", type: "select_one", choiceList: "yn" },
        { path: "age", name: "age", kind: "question", type: "integer" },
      ],
      choices: [
        { listName: "modes", name: "bus", label: { fr: "Bus" } },
        { listName: "modes", name: "air", label: { fr: "Avion" } },
        { listName: "yn", name: "yes" },
        { listName: "yn", name: "no" },
      ],
    });
    expect(fields.map((f) => [f.key, f.type])).toEqual([
      ["g/mode", "select_one"],
      ["g/ok", "yesno"],
      ["age", "integer"],
    ]);
    expect(fields[0]?.choices?.map((c) => c.key)).toEqual(["bus", "air"]);
  });
});
