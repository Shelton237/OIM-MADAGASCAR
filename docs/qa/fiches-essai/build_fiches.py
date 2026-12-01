"""Builds the nine test questionnaires (XLSForm) for the three demonstration projects.
Usage: python3 -I build_fiches.py <fixtures dir> <output dir>
Question names shared with the DTM register and survey are kept identical so the platform recognises them.
All content is fictitious configuration: no real person, no real answer."""
import re
import sys
from collections import OrderedDict

import openpyxl

FIX, OUT = sys.argv[1], sys.argv[2]
FR = "label::French(fr)"
HINT = "hint::French(fr)"
COLS = ["type", "name", FR, HINT, "required", "relevant", "constraint", "constraint_message", "calculation", "appearance"]


def fixture_lists(name):
    wb = openpyxl.load_workbook(f"{FIX}/{name}-synthetic.xlsx")
    ws = wb["choices"]
    out = OrderedDict()
    for row in ws.iter_rows(min_row=2, values_only=True):
        if row[0]:
            out.setdefault(row[0], []).append((str(row[1]), str(row[2])))
    return out


FMR, FMS = fixture_lists("fmr"), fixture_lists("fms")


def dedupe(items):
    seen, out = set(), []
    for n, l in items:
        if n not in seen:
            seen.add(n)
            out.append((n, l))
    return out


REGIONS = ["Alaotra-Mangoro", "Ambatosoa", "Amoron'i Mania", "Analamanga", "Analanjirofo", "Androy", "Anosy", "Atsimo-Andrefana",
           "Atsimo-Atsinanana", "Atsinanana", "Betsiboka", "Boeny", "Bongolava", "Diana", "Fitovinany", "Haute Matsiatra", "Ihorombe",
           "Itasy", "Melaky", "Menabe", "Sava", "Sofia", "Vakinankaratra", "Vatovavy"]
slug = lambda s: re.sub(r"[^a-z0-9]+", "_", s.lower().replace("'", "")).strip("_")

LISTS = {
    "nom_fmp": FMR["nom_fmp"],
    "enumerateur": [(f"agent_{i:02d}", f"Agent {i:02d}") for i in range(1, 11)],
    "transport_types": FMR["transport_types"],
    "nationalities": dedupe(FMR["nationalities"]),
    "type_mouvement": FMR["type_mouvement"],
    "yes_no": FMR["yes_no"],
    "sexe_repondant": [("homme", "Homme"), ("femme", "Femme")],
    "pays": dedupe(FMS["pays"]),
    "raison_deplacement": FMS["raison_deplacement"],
    "oui_non_pas_sur": FMS["oui_non_pas_sur"],
    "source_information_fiable": FMS["source_information_fiable"],
    "region": [(slug(r), r) for r in REGIONS],
    "oui_non_nsp": [("oui", "Oui"), ("non", "Non"), ("ne_sait_pas", "Ne sait pas")],
    "duree_sejour": [("moins_1j", "Moins d'un jour"), ("1_7j", "1 à 7 jours"), ("8_21j", "8 à 21 jours"), ("plus_21j", "Plus de 21 jours")],
    "lieux_mpox": [("rdc", "République démocratique du Congo"), ("burundi", "Burundi"), ("ouganda", "Ouganda"), ("rwanda", "Rwanda"),
                   ("kenya", "Kenya"), ("tanzanie", "Tanzanie"), ("mozambique", "Mozambique"), ("comores", "Comores"), ("mayotte", "Mayotte"),
                   ("autre_afrique", "Autre pays d'Afrique"), ("hors_afrique", "Pays hors d'Afrique"), ("aucun", "Aucun : n'a pas quitté Madagascar")],
    "lieux_ebola": [("rdc", "République démocratique du Congo"), ("ouganda", "Ouganda"), ("soudan_sud", "Soudan du Sud"), ("guinee", "Guinée"),
                    ("sierra_leone", "Sierra Leone"), ("liberia", "Liberia"), ("autre_afrique", "Autre pays d'Afrique"),
                    ("hors_afrique", "Pays hors d'Afrique"), ("aucun", "Aucun : n'a pas quitté Madagascar")],
    "symptomes_mpox": [("s_fievre", "Fièvre"), ("s_eruption", "Éruption cutanée"), ("s_ganglions", "Ganglions gonflés"),
                       ("s_maux_tete", "Maux de tête"), ("s_douleurs", "Douleurs musculaires"), ("s_aucun", "Aucun symptôme")],
    "symptomes_ebola": [("s_fievre", "Fièvre"), ("s_vomissements", "Vomissements"), ("s_diarrhee", "Diarrhée"),
                        ("s_saignements", "Saignements inexpliqués"), ("s_fatigue", "Fatigue intense"), ("s_aucun", "Aucun symptôme")],
    "nature_contact": [("foyer", "Vit sous le même toit"), ("soins", "A donné des soins"), ("contact_physique", "Contact physique direct"),
                       ("animal", "Contact avec un animal malade ou mort"), ("aucun", "Aucun contact connu"), ("ne_sait_pas", "Ne sait pas")],
    "exposition_ebola": [("soins", "A donné des soins à un malade"), ("funerailles", "A participé à des funérailles"),
                         ("contact_physique", "Contact physique avec un malade"), ("fluides", "Contact avec des fluides corporels"),
                         ("aucune", "Aucune exposition connue"), ("ne_sait_pas", "Ne sait pas")],
    "orientation": [("centre_sante", "Orienté vers un centre de santé"), ("isolement", "Placé en isolement"), ("aucune", "Aucune orientation")],
    "transmission_vih": [("rapports_non_proteges", "Rapports sexuels non protégés"), ("sang", "Contact avec du sang contaminé"),
                         ("mere_enfant", "De la mère à l'enfant"), ("materiel_injection", "Matériel d'injection partagé"),
                         ("ne_sait_pas", "Ne sait pas"), ("autre_reponse", "Autre réponse")],
}

YES = "${%s}='yes'"


def q(type_, name, label="", hint="", required="", relevant="", constraint="", cmsg="", calc="", appearance=""):
    return dict(zip(COLS, [type_, name, label, hint, required, relevant, constraint, cmsg, calc, appearance]))


def header(extra_note=None):
    rows = [
        q("start", "m2682_meta_date_auto"),
        q("begin_group", "metadata", "Point de suivi"),
        q("select_one nom_fmp", "m0641_fmr_fmp_code", "Point de suivi", required="true"),
        q("date", "m1855_meta_assessment_date", "Date de l'observation", required="true", constraint=".<=today()", cmsg="La date ne peut pas être dans le futur."),
        q("select_one enumerateur", "nom_enumerateur", "Agent de collecte", required="true"),
        q("geopoint", "m1650_loc_gps_coords", "Position GPS", hint="Facultatif pendant les essais sur ordinateur."),
        q("end_group", ""),
    ]
    return rows


def counters():
    rows = [q("select_one type_mouvement", "type_mouvement", "Sens du mouvement", required="true")]
    for side, rel in (("enter", "${type_mouvement}='entree'"), ("leave", "${type_mouvement}='sortie' or ${type_mouvement}='transit'")):
        for code, label in (("m2589_fmr_num_men", "Hommes"), ("m2590_fmr_num_women", "Femmes"), ("m2591_fmr_num_boys", "Garçons"), ("m2592_fmr_num_girls", "Filles")):
            rows.append(q("integer", f"{code}_{side}", label, required="true", relevant=rel, constraint=".>=0 and .<=500", cmsg="Entre 0 et 500."))
    rows.append(q("calculate", "nb_personnes_saisie", relevant="${type_mouvement}='entree'",
                  calc="${m2589_fmr_num_men_enter}+${m2590_fmr_num_women_enter}+${m2591_fmr_num_boys_enter}+${m2592_fmr_num_girls_enter}"))
    rows.append(q("calculate", "nb_personnes_saisie_sortie", relevant="${type_mouvement}='sortie' or ${type_mouvement}='transit'",
                  calc="${m2589_fmr_num_men_leave}+${m2590_fmr_num_women_leave}+${m2591_fmr_num_boys_leave}+${m2592_fmr_num_girls_leave}"))
    return rows


def register(group_label, extra=()):
    """Level 1: one record per observed group, same questions as the flow register."""
    return header() + [
        q("begin_group", "mobility", "Déplacement"),
        q("select_one transport_types", "m0646_fmr_mode_transport", "Moyen de transport", required="true"),
        q("select_one nationalities", "pays_provenance", "Pays de provenance", required="true", appearance="minimal autocomplete"),
        q("select_one region", "region_provenance", "Région de provenance", required="true", relevant="${pays_provenance}='madagascar'", appearance="minimal autocomplete"),
        q("select_one nationalities", "pays_destination", "Pays de destination", required="true", appearance="minimal autocomplete"),
        q("select_one region", "region_destination", "Région de destination", required="true", relevant="${pays_destination}='madagascar'", appearance="minimal autocomplete"),
        *extra,
        q("end_group", ""),
        q("begin_group", "demographics", group_label, appearance="field-list"),
        *counters(),
        q("end_group", ""),
    ]


AGE_BAND = "if(${age_repondant}<1,'moins_1',if(${age_repondant}<5,'1_4',if(${age_repondant}<15,'5_14',if(${age_repondant}<50,'15_49','50_plus'))))"


def person(consent_label):
    """Shared start of the individual forms: agreement, sex, age and the ministry's age band."""
    return header() + [
        q("select_one yes_no", "entretien_possible", consent_label, required="true"),
        q("begin_group", "profil", "Profil", relevant=YES % "entretien_possible"),
        q("select_one sexe_repondant", "sexe_repondant", "Sexe", required="true"),
        q("integer", "age_repondant", "Âge en années révolues", hint="0 pour un enfant de moins d'un an.", required="true", constraint=".>=0 and .<=120", cmsg="Entre 0 et 120."),
        q("calculate", "tranche_age", calc=AGE_BAND),
    ]


def trip(places_list):
    return [
        q("select_one pays", "pays_residence", "Pays de résidence habituelle", required="true", appearance="minimal autocomplete"),
        q("select_one type_mouvement", "type_mouvement", "Sens du mouvement", required="true"),
        q("select_one transport_types", "m0646_fmr_mode_transport", "Moyen de transport", required="true"),
        q(f"select_multiple {places_list}", "lieux_21j", "Pays ou territoires traversés au cours des 21 derniers jours", required="true",
          constraint="not(selected(., 'aucun') and count-selected(.)>1)", cmsg="« Aucun » ne se combine pas avec une autre réponse."),
        q("select_one pays", "pays_prochaine_destination", "Pays de destination", required="true", appearance="minimal autocomplete"),
        q("select_one region", "region_prochaine_destination", "Région de destination", required="true", relevant="${pays_prochaine_destination}='madagascar'", appearance="minimal autocomplete"),
        q("select_one duree_sejour", "duree_sejour", "Durée prévue du séjour", required="true"),
        q("select_one raison_deplacement", "raison_1er_deplacement", "Motif principal du voyage", required="true"),
        q("end_group", ""),
    ]


def identity():
    return [
        q("begin_group", "identite", "Identité (questions à déclarer « champs exclus » dans la plateforme)", relevant=YES % "entretien_possible"),
        q("text", "nom_repondant", "Nom et prénom", hint="Essais : nom inventé, par exemple « Essai Rakoto ».", required="true"),
        q("text", "tel_repondant", "Téléphone", hint="Essais : numéro fictif, par exemple 000 00 000 00."),
        q("select_one region", "region_sejour", "Région de séjour", required="true", appearance="minimal autocomplete"),
        q("text", "commune_sejour", "Commune de séjour", required="true"),
        q("text", "quartier_sejour", "Quartier ou fokontany de séjour"),
        q("end_group", ""),
    ]


FORMS = OrderedDict()

# ----------------------------------------------------------------------------------------------- Mpox
FORMS["ads-mpox-registre"] = ("Mpox 1 - Registre des flux", register("Personnes observées dans le groupe"))

FORMS["ads-mpox-tri"] = ("Mpox 2 - Fiche courte de tri", person("La personne accepte de répondre à quelques questions (moins de deux minutes, anonyme)") + trip("lieux_mpox") + [
    q("begin_group", "sante", "Signes et contacts, 21 derniers jours", relevant=YES % "entretien_possible"),
    q("select_one yes_no", "fievre_21j", "Fièvre au cours des 21 derniers jours", required="true"),
    q("select_one yes_no", "eruption_21j", "Éruption cutanée au cours des 21 derniers jours", required="true"),
    q("select_one yes_no", "ganglions_21j", "Ganglions gonflés au cours des 21 derniers jours", required="true"),
    q("select_one oui_non_pas_sur", "en_contact_pers_malade", "Contact avec une personne malade", required="true"),
    q("select_one yes_no", "connais_mpox", "A déjà entendu parler du mpox", required="true"),
    q("calculate", "fiche_approfondie", calc="if(${fievre_21j}='yes' or ${eruption_21j}='yes' or ${ganglions_21j}='yes' or ${en_contact_pers_malade}='oui' or not(selected(${lieux_21j}, 'aucun')),'yes','no')"),
    q("note", "note_approfondie", "Signe, contact ou passage hors de Madagascar : remplir la fiche approfondie mpox.", relevant=YES % "fiche_approfondie"),
    q("end_group", ""),
])

FORMS["ads-mpox-approfondie"] = ("Mpox 3 - Fiche approfondie", person("La personne accepte l'entretien approfondi") + [q("end_group", "")] + identity() + [
    q("begin_group", "clinique", "Signes, contact et itinéraire", relevant=YES % "entretien_possible"),
    q("select_multiple symptomes_mpox", "symptomes_present", "Symptômes présentés", required="true",
      constraint="not(selected(., 's_aucun') and count-selected(.)>1)", cmsg="« Aucun symptôme » ne se combine pas avec une autre réponse."),
    q("date", "date_debut_symptomes", "Date de début des symptômes", relevant="not(selected(${symptomes_present}, 's_aucun'))", constraint=".<=today()", cmsg="La date ne peut pas être dans le futur."),
    q("select_one nature_contact", "nature_contact", "Nature du contact avec une personne ou un animal malade", required="true"),
    q("date", "date_contact", "Date du dernier contact", relevant="${nature_contact}!='aucun' and ${nature_contact}!='ne_sait_pas'", constraint=".<=today()", cmsg="La date ne peut pas être dans le futur."),
    q("select_multiple lieux_mpox", "lieux_21j", "Pays ou territoires traversés au cours des 21 derniers jours", required="true",
      constraint="not(selected(., 'aucun') and count-selected(.)>1)", cmsg="« Aucun » ne se combine pas avec une autre réponse."),
    q("select_one oui_non_nsp", "vaccin_mpox", "Vacciné contre le mpox", required="true"),
    q("select_one yes_no", "consent_recontact", "Accepte d'être recontacté par les services de santé", required="true"),
    q("end_group", ""),
])

# ----------------------------------------------------------------------------------------------- Ebola
FORMS["ads-ebola-registre"] = ("Ebola 1 - Registre des flux", register("Personnes observées dans le groupe", extra=[
    q("select_one yes_no", "provenance_epidemie", "Le groupe vient d'un pays où une épidémie est déclarée", required="true"),
]))

FORMS["ads-ebola-tri"] = ("Ebola 2 - Fiche courte de tri", person("La personne accepte de répondre à quelques questions (moins de deux minutes, anonyme)") + trip("lieux_ebola") + [
    q("begin_group", "sante", "Signes et expositions, 21 derniers jours", relevant=YES % "entretien_possible"),
    q("select_multiple symptomes_ebola", "symptomes_21j", "Symptômes au cours des 21 derniers jours", required="true",
      constraint="not(selected(., 's_aucun') and count-selected(.)>1)", cmsg="« Aucun symptôme » ne se combine pas avec une autre réponse."),
    q("select_one oui_non_pas_sur", "en_contact_pers_malade", "Contact avec une personne malade ou décédée", required="true"),
    q("select_one yes_no", "funerailles_21j", "A participé à des funérailles", required="true"),
    q("select_one yes_no", "soins_malade_21j", "A donné des soins à un malade", required="true"),
    q("decimal", "temperature", "Température mesurée, en degrés Celsius", hint="Facultatif.", constraint=".>=30 and .<=45", cmsg="Entre 30 et 45."),
    q("calculate", "fiche_approfondie", calc="if(not(selected(${symptomes_21j}, 's_aucun')) or ${en_contact_pers_malade}='oui' or ${funerailles_21j}='yes' or ${soins_malade_21j}='yes' or not(selected(${lieux_21j}, 'aucun')),'yes','no')"),
    q("note", "note_approfondie", "Signe, exposition ou passage hors de Madagascar : remplir la fiche approfondie Ebola.", relevant=YES % "fiche_approfondie"),
    q("end_group", ""),
])

FORMS["ads-ebola-approfondie"] = ("Ebola 3 - Fiche approfondie", person("La personne accepte l'entretien approfondi") + [q("end_group", "")] + identity() + [
    q("begin_group", "clinique", "Signes, exposition et itinéraire", relevant=YES % "entretien_possible"),
    q("select_multiple symptomes_ebola", "symptomes_present", "Symptômes présentés", required="true",
      constraint="not(selected(., 's_aucun') and count-selected(.)>1)", cmsg="« Aucun symptôme » ne se combine pas avec une autre réponse."),
    q("date", "date_debut_symptomes", "Date de début des symptômes", relevant="not(selected(${symptomes_present}, 's_aucun'))", constraint=".<=today()", cmsg="La date ne peut pas être dans le futur."),
    q("select_one exposition_ebola", "type_exposition", "Type d'exposition", required="true"),
    q("date", "date_exposition", "Date de la dernière exposition", relevant="${type_exposition}!='aucune' and ${type_exposition}!='ne_sait_pas'", constraint=".<=today()", cmsg="La date ne peut pas être dans le futur."),
    q("select_multiple lieux_ebola", "lieux_21j", "Pays ou territoires traversés au cours des 21 derniers jours", required="true",
      constraint="not(selected(., 'aucun') and count-selected(.)>1)", cmsg="« Aucun » ne se combine pas avec une autre réponse."),
    q("select_one orientation", "orientation", "Orientation donnée", required="true"),
    q("select_one yes_no", "consent_recontact", "Accepte d'être recontacté par les services de santé", required="true"),
    q("end_group", ""),
])

# ----------------------------------------------------------------------------------------------- VIH (no individual health data)
FORMS["ads-vih-registre"] = ("VIH 1 - Registre de fréquentation du point d'information", register("Personnes sensibilisées dans le groupe"))

FORMS["ads-vih-connaissances"] = ("VIH 2 - Fiche courte : connaissances et prévention", person("La personne accepte de répondre à quelques questions (anonyme, aucune question sur son état de santé)") + [
    q("end_group", ""),
    q("begin_group", "connaissances", "Connaissances et prévention", relevant=YES % "entretien_possible"),
    q("select_one yes_no", "connais_vih", "A déjà entendu parler du VIH", required="true"),
    q("select_multiple transmission_vih", "modes_transmission", "Modes de transmission cités", required="true", relevant=YES % "connais_vih",
      constraint="not(selected(., 'ne_sait_pas') and count-selected(.)>1)", cmsg="« Ne sait pas » ne se combine pas avec une autre réponse."),
    q("select_one yes_no", "connait_lieu_depistage", "Connaît un lieu de dépistage", required="true"),
    q("select_one yes_no", "sait_traitement", "Sait qu'un traitement existe", required="true"),
    q("select_one source_information_fiable", "source_information_fiable", "Source d'information jugée la plus fiable", required="true"),
    q("select_one yes_no", "souhaite_orientation", "Souhaite être orienté vers un service", required="true"),
    q("end_group", ""),
])

FORMS["ads-vih-activite"] = ("VIH 3 - Fiche d'activité journalière du point", header() + [
    q("begin_group", "activite", "Activité de la journée (totaux, remplis par l'agent)", appearance="field-list"),
    q("integer", "nb_seances", "Nombre de séances de sensibilisation", required="true", constraint=".>=0 and .<=50", cmsg="Entre 0 et 50."),
    q("integer", "orientes_hommes", "Hommes orientés vers le dépistage", required="true", constraint=".>=0 and .<=1000", cmsg="Entre 0 et 1000."),
    q("integer", "orientes_femmes", "Femmes orientées vers le dépistage", required="true", constraint=".>=0 and .<=1000", cmsg="Entre 0 et 1000."),
    q("integer", "preservatifs_distribues", "Préservatifs distribués", required="true", constraint=".>=0 and .<=100000", cmsg="Entre 0 et 100 000."),
    q("integer", "supports_distribues", "Supports d'information distribués", required="true", constraint=".>=0 and .<=100000", cmsg="Entre 0 et 100 000."),
    q("select_one yes_no", "rupture_stock", "Rupture de stock dans la journée", required="true"),
    q("end_group", ""),
])


# ----------------------------------------------------------------------------------------------- checks and output
NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def check(form_id, rows):
    names, depth, used = [], 0, set()
    for r in rows:
        t = r["type"]
        if t == "end_group":
            depth -= 1
            assert depth >= 0, f"{form_id}: end_group without begin"
            continue
        if t == "begin_group":
            depth += 1
        assert NAME_RE.match(r["name"]), f"{form_id}: bad name {r['name']!r}"
        assert r["name"] not in names, f"{form_id}: duplicate name {r['name']}"
        if t.startswith("select_"):
            lst = t.split()[1]
            assert lst in LISTS, f"{form_id}: unknown list {lst}"
            used.add(lst)
            if t.startswith("select_multiple"):
                assert all(" " not in n for n, _ in LISTS[lst]), f"{form_id}: space in a select_multiple choice of {lst}"
        if t not in ("start", "calculate", "end_group") and not r[FR]:
            raise AssertionError(f"{form_id}: {r['name']} has no label")
        # A reference must point to a question asked earlier in the same form.
        for field in ("relevant", "constraint", "calculation"):
            for ref in re.findall(r"\$\{([^}]+)\}", r[field]):
                assert ref in names, f"{form_id}: {r['name']} refers to {ref} before it exists"
            for lit in re.findall(r"selected\(\$?\{?[^,]*,\s*'([^']+)'\)", r[field]):
                assert any(lit in [n for n, _ in LISTS[l]] for l in LISTS), f"{form_id}: literal {lit}"
            assert r[field].count("(") == r[field].count(")"), f"{form_id}: unbalanced parentheses in {r['name']}"
        names.append(r["name"])
    assert depth == 0, f"{form_id}: unclosed group"
    for lst in used:
        ns = [n for n, _ in LISTS[lst]]
        assert len(ns) == len(set(ns)), f"{form_id}: duplicate choice in {lst}"
        assert all(re.match(r"^[A-Za-z0-9_.\-éèà ]+$", n) for n in ns), f"{form_id}: odd choice name in {lst}"
    return used


summary = []
for form_id, (title, rows) in FORMS.items():
    used = check(form_id, rows)
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "survey"
    ws.append(COLS)
    for r in rows:
        ws.append([r[c] or None for c in COLS])
    ch = wb.create_sheet("choices")
    ch.append(["list_name", "name", FR])
    for lst in LISTS:
        if lst in used:
            for n, l in LISTS[lst]:
                ch.append([lst, n, l])
    st = wb.create_sheet("settings")
    st.append(["form_title", "id_string", "version", "default_language"])
    st.append([title, form_id, "1", "French(fr)"])
    for sheet in (ws, ch, st):
        for col in sheet.columns:
            sheet.column_dimensions[col[0].column_letter].width = min(60, max(12, max(len(str(c.value or "")) for c in col) + 2))
    wb.save(f"{OUT}/{form_id}.xlsx")
    asked = [r for r in rows if r["type"] not in ("begin_group", "end_group", "start", "calculate", "note")]
    summary.append((form_id, title, len(asked)))
for s in summary:
    print(*s, sep=" | ")
