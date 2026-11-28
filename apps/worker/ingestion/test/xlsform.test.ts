import { describe, expect, it } from "vitest";
import { normalisationConfigSchema } from "@mdp/shared";
import { deriveSchema } from "../src/derive";
import { extractPlace, getValue, normaliseSubject, normaliseTime, roundGeopoints, stripExcludedFields, subjectJson } from "../src/normalise";
import { matchingPresets, proposeNormalisation, resolveExpression } from "../src/presets";
import { NORMALISATION_PRESETS } from "../src/presets/normalisation-presets";
import { SITE_PRESETS } from "../src/presets/sites";
import { syntheticFmrSubmissions, syntheticFmsSubmissions } from "../src/synthetic";
import { cellText, externalListSource, parseXlsform, XlsformError } from "../src/xlsform";
import { buildSchemaIndex, idStringOf, offlineAssetUid, xlsformVersionId } from "../src/forms";
import { fmrFile, fmsFile } from "./xlsform-fixtures";


describe("XLSForm reader (ADR-0023)", () => {
  it("converts the FMR workbook to the KoBo content shape: translations, groups, selects, settings", async () => {
    const parsed = await parseXlsform(fmrFile());
    expect(parsed.idString).toBe("4211d471-acb1-45ec-909b-7affdd939480");
    expect(parsed.version).toBe("0.1");
    expect(parsed.defaultLanguage).toBe("French(fr)");
    expect(parsed.languages).toEqual(["French(fr)", "English(en)"]);
    expect(parsed.content.translations).toEqual(["French(fr)", "English(en)"]);
    const survey = parsed.content.survey ?? [];
    const site = survey.find((r) => r.name === "m0641_fmr_fmp_code");
    expect(site).toMatchObject({ type: "select_one", select_from_list_name: "nom_fmp", required: true });
    expect(site?.label).toEqual(["Nom du FMP", expect.any(String)]);
    const consent = survey.find((r) => r.name === "m3085_ki_consent");
    expect(consent?.type).toBe("select_one");
    expect(survey.filter((r) => r.type === "begin_group").map((r) => r.name)).toEqual(["metadata", "meta_adm_pcode", "mobility", "demographics"]);
    expect(survey.filter((r) => r.type === "end_group")).toHaveLength(4);
    const men = survey.find((r) => r.name === "m2589_fmr_num_men_enter");
    expect(men).toMatchObject({ type: "integer", relevant: "${type_mouvement}='entree'" });
    const multi = survey.find((r) => r.name === "m2551_fmr_nationalities_group");
    expect(multi).toMatchObject({ type: "select_multiple", select_from_list_name: "nationalities" });
    expect((parsed.content.settings as Record<string, unknown>).id_string).toBe(parsed.idString);
    const choices = parsed.content.choices ?? [];
    expect(choices.filter((c) => c.list_name === "nom_fmp").map((c) => c.name)).toEqual([
      "port_intl", "quai_orange", "parckage_aranta", "aeroport_mjn", "parckage_sanfily", "parckage_tsongobory", "tle_aeroport", "port_laka",
    ]);
    expect(choices.find((c) => c.list_name === "type_mouvement" && c.name === "entree")?.label).toEqual(["Entrée", null]);
  });

  it("derives a schema the platform can version: paths, data types, labels per language", async () => {
    const parsed = await parseXlsform(fmrFile());
    const schema = deriveSchema(parsed.content);
    const byPath = new Map(schema.fields.map((f) => [f.path, f]));
    expect(byPath.get("metadata/m1650_loc_gps_coords")?.dataType).toBe("geopoint");
    expect(byPath.get("metadata/m1855_meta_assessment_date")?.dataType).toBe("date");
    expect(byPath.get("metadata/meta_adm_pcode/m0303_meta_adm1_pcode")).toMatchObject({ dataType: "select_one", choiceList: "region", conditional: true });
    expect(byPath.get("demographics/type_mouvement")?.label).toEqual({ fr: "Type de mouvement" });
    expect(byPath.get("demographics/nb_personnes_saisie")?.dataType).toBe("calculate");
    const index = buildSchemaIndex(schema);
    expect(index.choiceLabels("metadata/m0641_fmr_fmp_code", "port_intl")[0]).toBe("Port International (Port Be) - Majunga");
  });

  it("reads the FMS workbook with its repeat group and reports the lists to complete from KoBo", async () => {
    const parsed = await parseXlsform(fmsFile());
    expect(parsed.idString).toBe("cb3fdd7e-e7f7-4473-ae9a-0ec76dd71829");
    const schema = deriveSchema(parsed.content);
    const byPath = new Map(schema.fields.map((f) => [f.path, f]));
    expect(byPath.get("socio_demographie/famille_repondant")?.kind).toBe("repeat");
    expect(byPath.get("socio_demographie/famille_repondant/age_lien_repondant")).toMatchObject({ dataType: "integer", repeatPath: "socio_demographie/famille_repondant" });
    expect(byPath.get("fin/contact_enumerateur")?.dataType).toBe("text");
    expect(byPath.get("itineraire/test_vih")?.dataType).toBe("select_one");
    // Administrative lists are stand-ins read from an attached file in KoBo (`search('fktliste')`).
    const issues = Object.fromEntries(parsed.choiceListIssues.map((i) => [i.listName, i]));
    expect(issues.region).toMatchObject({ reason: "external", source: "fktliste" });
    expect(issues.district?.reason).toBe("external");
    expect(issues.commune?.reason).toBe("external");
    expect(issues.fokontany?.reason).toBe("external");
    expect(issues.region?.questions).toEqual(expect.arrayContaining(["meta_adm_pcode/m0303_meta_adm1_pcode", "mobilite/region_residence"]));
    expect(issues.nom_fmp).toBeUndefined();
    expect(parsed.warnings).toEqual([]);
  });

  it("refuses files that are not XLSForms, with a stable code", async () => {
    await expect(parseXlsform(Buffer.from("not a workbook"))).rejects.toMatchObject({ code: "invalid_file" } satisfies Partial<XlsformError>);
  });

  it("flattens cell values and recognises external lists", () => {
    expect(cellText({ richText: [{ text: "Nom " }, { text: "du FMP" }] } as never)).toBe("Nom du FMP");
    expect(cellText({ formula: "A1", result: 3 } as never)).toBe("3");
    expect(cellText(" x ")).toBe("x");
    expect(externalListSource("minimal autocomplete search('fktliste', 'matches', 'region', ${a})")).toBe("fktliste");
    expect(externalListSource("minimal")).toBeNull();
  });

  it("derives a provisional asset uid and a version id from the file", async () => {
    const parsed = await parseXlsform(fmrFile());
    expect(offlineAssetUid(parsed.idString)).toBe("xlsform-4211d471-acb1-45ec-909b-7affdd939480");
    expect(xlsformVersionId(parsed)).toMatch(/^xlsform-0\.1-[0-9a-f]{8}$/);
    expect(idStringOf(parsed.content)).toBe(parsed.idString);
    expect(idStringOf({ settings: [{ id_string: "abc" }] })).toBe("abc");
    expect(idStringOf({})).toBeNull();
  });
});

describe("normalisation presets (ADR-0004: a correspondence table, no hard-coded questionnaire)", () => {
  it("recognises the FMR register and proposes a group configuration with counts by direction, sex and age", async () => {
    const schema = deriveSchema((await parseXlsform(fmrFile())).content);
    expect(matchingPresets(schema).map((p) => p.key)).toEqual(["dtm-fmr"]);
    const proposal = proposeNormalisation(schema)!;
    expect(proposal.key).toBe("dtm-fmr");
    const n = proposal.normalisation;
    expect(n.time.field).toBe("metadata/m1855_meta_assessment_date");
    expect(n.place).toMatchObject({
      regionField: "metadata/meta_adm_pcode/m0303_meta_adm1_pcode", districtField: "metadata/meta_adm_pcode/m0304_meta_adm2_pcode",
      communeField: "metadata/meta_adm_pcode/m0305_meta_adm3_pcode", siteField: "metadata/m0641_fmr_fmp_code", geopointField: "metadata/m1650_loc_gps_coords",
    });
    expect(n.subject.kind).toBe("group");
    expect(n.subject.countField).toBe(
      "sum(demographics/m2589_fmr_num_men_enter, demographics/m2590_fmr_num_women_enter, demographics/m2591_fmr_num_boys_enter, demographics/m2592_fmr_num_girls_enter, demographics/m2589_fmr_num_men_leave, demographics/m2590_fmr_num_women_leave, demographics/m2591_fmr_num_boys_leave, demographics/m2592_fmr_num_girls_leave)",
    );
    expect(n.subject.attributes.direction).toBe("demographics/type_mouvement");
    expect(Object.keys(n.subject.breakdowns)).toEqual(["sex", "ageGroup", "direction"]);
    expect(n.excludeFields).toEqual(["nom_enumerateur", "contact_enumerateur", "info"]);
    expect(n.geopointPrecision).toBe(3);
    expect(n.duplicateKey).toContain("metadata/m0641_fmr_fmp_code");
    expect(n.rules.map((r) => r.field)).toEqual(["demographics/m2567_fmr_num_nationality", "demographics/m0701_fmr_num_nation_ind"]);
    expect(proposal.unresolved).toEqual([]);
    // The proposal is a valid configuration as the API validates it.
    expect(normalisationConfigSchema.safeParse(n).success).toBe(true);
  });

  it("recognises the FMS survey and excludes the health and enumerator questions before any data arrives", async () => {
    const schema = deriveSchema((await parseXlsform(fmsFile())).content);
    const proposal = proposeNormalisation(schema)!;
    expect(proposal.key).toBe("dtm-fms");
    const n = proposal.normalisation;
    expect(n.subject.kind).toBe("individual");
    expect(n.subject.countField).toBeUndefined();
    expect(n.subject.attributes).toMatchObject({
      sex: "demographics/sexe_repondant", ageGroup: "demographics_n/groupe_age_voyageur", familySize: "count(socio_demographie/famille_repondant)",
      nationality: "mobilite/pays_nationalite", interviewed: "selection/entretien_possible",
    });
    expect(n.excludeFields).toEqual(expect.arrayContaining(["test_vih", "date_test_vih", "antecedent_sante", "antecedent_autre", "contact_enumerateur", "nom_enumerateur", "info"]));
    // Version 1.0 of the survey asks the name, the telephone and the WhatsApp number of the respondent.
    expect(n.excludeFields).toEqual(expect.arrayContaining(["nom_repondant", "tel_repondant", "whatsapp_repondant"]));
    expect(n.place.siteField).toBe("metadata/m0641_fmr_fmp_code");
    expect(n.place.geopointField).toBe("fin/m1650_loc_gps_coords");
    expect(n.rules[0]).toMatchObject({ kind: "range", field: "demographics/age_repondant", min: 15, max: 110 });
    expect(proposal.unresolved).toEqual([]);
  });

  it("proposes nothing for an unknown questionnaire and leaves unresolved names visible", () => {
    const other = deriveSchema({ survey: [{ type: "text", name: "foo" }], choices: [] });
    expect(proposeNormalisation(other)).toBeNull();
    const byName = new Map([["a", ["g/a"]], ["g/a", ["g/a"]], ["b", ["g/b"]], ["g/b", ["g/b"]], ["dup", ["x/dup", "y/dup"]]]);
    expect(resolveExpression(byName, "sum(a, b)")).toBe("sum(g/a, g/b)");
    expect(resolveExpression(byName, "sum(a, zzz)")).toBeNull();
    expect(resolveExpression(byName, "dup")).toBeNull();
    expect(resolveExpression(byName, "g/a")).toBe("g/a");
    for (const p of NORMALISATION_PRESETS) expect(p.excludeFields).toContain("nom_enumerateur");
  });
});

describe("synthetic DTM submissions and the proposed configuration, end to end without a database", () => {
  it("normalises an FMR record: head count summed over the 8 counters, breakdowns, site, date, exclusion, rounded GPS", async () => {
    const schema = deriveSchema((await parseXlsform(fmrFile())).content);
    const cfg = proposeNormalisation(schema)!.normalisation;
    const rows = syntheticFmrSubmissions(schema, { assetUid: "xlsform-fmr", version: "v1", count: 40, seed: 7 });
    expect(rows).toHaveLength(40);
    expect(new Set(rows.map((r) => r._uuid)).size).toBe(40);
    const r = rows.find((x) => x["demographics/type_mouvement"] === "entree")!;
    const men = Number(r["demographics/m2589_fmr_num_men_enter"]);
    const women = Number(r["demographics/m2590_fmr_num_women_enter"]);
    const boys = Number(r["demographics/m2591_fmr_num_boys_enter"]);
    const girls = Number(r["demographics/m2592_fmr_num_girls_enter"]);
    expect(getValue(r, cfg.subject.countField)).toBe(men + women + boys + girls);
    const subject = normaliseSubject(r, cfg.subject);
    expect(subject).toMatchObject({ kind: "group", count: men + women + boys + girls, attributes: { direction: "entree" } });
    expect(subject.breakdowns).toEqual({
      sex: { male: men + boys, female: women + girls },
      ageGroup: { adult: men + women, child: boys + girls },
      // The leave counters are skipped (relevant) on an entry record: the category is absent rather than 0.
      direction: { in: men + women + boys + girls },
    });
    expect(subjectJson(subject)._breakdowns).toEqual(subject.breakdowns);
    const time = normaliseTime(r, cfg.time, new Date(), new Date("2026-04-15T00:00:00Z"));
    expect(time.date).toBe(r["metadata/m1855_meta_assessment_date"]);
    expect(time.flags).toEqual([]);
    const index = buildSchemaIndex(schema);
    const place = extractPlace(r, cfg.place, index.choiceLabels);
    expect(place.parts.region).toBe(r["metadata/meta_adm_pcode/m0303_meta_adm1_pcode"]);
    expect(place.site).toBe(index.choiceLabels("metadata/m0641_fmr_fmp_code", r["metadata/m0641_fmr_fmp_code"] as string)[0]);
    expect(place.point).not.toBeNull();
    // Personal data of the enumerator is gone; coordinates keep three decimals.
    const stored = roundGeopoints(stripExcludedFields(r, cfg.excludeFields), cfg.geopointPrecision ?? null, [cfg.place.geopointField!]);
    expect(stored).not.toHaveProperty("metadata/nom_enumerateur");
    expect(String(stored["metadata/m1650_loc_gps_coords"])).toMatch(/^-?\d+\.\d{1,3} -?\d+\.\d{1,3} 8\.0 4\.0$/);
    expect(stored._geolocation).toEqual((r._geolocation as number[]).map((v) => Math.round(v * 1000) / 1000));
    expect(r["metadata/m1650_loc_gps_coords"]).not.toBe(stored["metadata/m1650_loc_gps_coords"]);
  });

  it("normalises an FMS record: one person, family repeat counted, sensitive answers removed", async () => {
    const schema = deriveSchema((await parseXlsform(fmsFile())).content);
    const cfg = proposeNormalisation(schema)!.normalisation;
    const rows = syntheticFmsSubmissions(schema, { assetUid: "xlsform-fms", version: "v1", count: 150, seed: 11 });
    const withFamily = rows.find((x) => Array.isArray(x["socio_demographie/famille_repondant"]) && (x["socio_demographie/famille_repondant"] as unknown[]).length > 1)!;
    expect(withFamily).toBeDefined();
    const subject = normaliseSubject(withFamily, cfg.subject);
    expect(subject.count).toBe(1);
    expect(subject.attributes.familySize).toBe(String((withFamily["socio_demographie/famille_repondant"] as unknown[]).length));
    expect(subject.attributes.sex).toBe(withFamily["demographics/sexe_repondant"]);
    const stored = stripExcludedFields(withFamily, cfg.excludeFields);
    for (const k of ["itineraire/test_vih", "itineraire/date_test_vih", "itineraire/antecedent_sante", "fin/contact_enumerateur", "metadata/nom_enumerateur", "fin/info"]) {
      expect(stored).not.toHaveProperty(k);
    }
    expect(stored).toHaveProperty("itineraire/episode_toux");
    expect(stored).toHaveProperty("mpox/connais_mpox");
    // Non-respondents carry the observation-only block.
    const refused = rows.find((x) => x["metadata/m3085_ki_consent"] === "no")!;
    expect(refused["demographics_n/groupe_age_voyageur"]).toBeDefined();
    expect(normaliseSubject(refused, cfg.subject).attributes.ageGroup).toBe(refused["demographics_n/groupe_age_voyageur"]);
  });

  it("ships the monitoring points of both forms under one site each, with the codes of each form as aliases", () => {
    const preset = SITE_PRESETS.find((p) => p.key === "dtm-fmp-madagascar")!;
    expect(preset.sites).toHaveLength(8);
    const aliases = preset.sites.flatMap((s) => s.aliases ?? []);
    for (const code of ["port_intl", "port_be", "mjn_port", "mjn_aranta", "aeroport_mjn", "mjn_aeroport", "quai_orange", "parckage_aranta", "parckage_sanfily", "parckage_tsongobory", "tle_aeroport", "port_laka"]) {
      expect(aliases).toContain(code);
    }
    expect(new Set(preset.sites.map((s) => s.code)).size).toBe(8);
    for (const s of preset.sites) expect(Math.abs(s.latitude) <= 90 && Math.abs(s.longitude) <= 180).toBe(true);
  });
});
