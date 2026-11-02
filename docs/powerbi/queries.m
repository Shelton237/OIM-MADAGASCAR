// Requêtes Power Query (M) du flux de données validées MDP (ADR-0029).
// Prérequis : deux paramètres Power BI de type texte, FeedUrl (adresse du flux sans collection,
// par exemple https://<hôte>/api/integrations/feed/FMP-2026) et FeedToken (jeton mdpf_…).
// Coller chaque bloc "// ---- <Nom>" dans une requête vide (Éditeur avancé) nommée <Nom>.

// ---- Feed (fonction partagée : lit une collection avec l'en-tête Authorization)
(collection as text) as table =>
let
    Source = OData.Feed(
        FeedUrl & "/" & collection,
        null,
        [
            Headers = [#"Authorization" = "Bearer " & FeedToken, #"Accept" = "application/json"],
            Implementation = "2.0",
            MoreColumns = false
        ]
    )
in
    Source

// ---- Feed (variante « clé en paramètre » : pour Power BI Service sans en-tête personnalisé ;
//      le jeton doit avoir été créé avec l'option « Accepter le jeton en paramètre d'adresse »)
// (collection as text) as table =>
// let
//     Source = OData.Feed(FeedUrl & "/" & collection & "?key=" & FeedToken, null, [Implementation = "2.0", MoreColumns = false])
// in
//     Source

// ---- Indicators
let
    Source = Feed("Indicators"),
    Typed = Table.TransformColumnTypes(Source, {
        {"Code", type text}, {"LabelFr", type text}, {"LabelEn", type text}, {"UnitFr", type text}, {"UnitEn", type text},
        {"Kind", type text}, {"Levels", type text}, {"Decimals", Int64.Type}
    })
in
    Typed

// ---- Periods
let
    Source = Feed("Periods"),
    Typed = Table.TransformColumnTypes(Source, {
        {"Id", type text}, {"Grain", type text}, {"PeriodStart", type date}, {"PeriodEnd", type date}, {"Label", type text},
        {"Year", Int64.Type}, {"Month", Int64.Type}, {"Week", Int64.Type}
    })
in
    Typed

// ---- Units
let
    Source = Feed("Units"),
    Typed = Table.TransformColumnTypes(Source, {
        {"Code", type text}, {"Name", type text}, {"Level", type text}, {"ParentCode", type text},
        {"NationalCode", type text}, {"IomCode", type text}, {"Dhis2OrgUnitId", type text}
    })
in
    Typed

// ---- Sites
let
    Source = Feed("Sites"),
    Typed = Table.TransformColumnTypes(Source, {
        {"Code", type text}, {"Name", type text}, {"Type", type text}, {"UnitCode", type text},
        {"Latitude", type number}, {"Longitude", type number}, {"Active", type logical}, {"Dhis2OrgUnitId", type text}
    })
in
    Typed

// ---- Aggregates
// Le flux pagine par 5000 lignes (@odata.nextLink) : OData.Feed suit les pages tout seul.
// Pour ne charger qu'un grain, ajouter un filtre dès la source : Feed("Aggregates?$filter=Grain eq 'month'").
let
    Source = Feed("Aggregates"),
    Typed = Table.TransformColumnTypes(Source, {
        {"Id", type text}, {"IndicatorCode", type text}, {"Grain", type text}, {"PeriodId", type text},
        {"PeriodStart", type date}, {"PeriodEnd", type date}, {"Level", type text}, {"UnitCode", type text}, {"SiteCode", type text},
        {"Category", type text}, {"Value", type number}, {"Denominator", type number}, {"Records", Int64.Type},
        {"Suppressed", type logical}, {"State", type text}, {"BatchCodes", type text}, {"BatchDigest", type text}
    })
in
    Typed

// ---- Flows
let
    Source = Feed("Flows"),
    Typed = Table.TransformColumnTypes(Source, {
        {"Id", type text}, {"IndicatorCode", type text}, {"Role", type text}, {"Grain", type text}, {"PeriodId", type text},
        {"PeriodStart", type date}, {"PeriodEnd", type date}, {"Level", type text}, {"UnitCode", type text}, {"SiteCode", type text},
        {"Category", type text}, {"CategoryLabelFr", type text}, {"CategoryLabelEn", type text},
        {"Value", type number}, {"Records", Int64.Type}, {"Suppressed", type logical}, {"State", type text}
    })
in
    Typed

// ---- Batches
let
    Source = Feed("Batches"),
    Typed = Table.TransformColumnTypes(Source, {
        {"Code", type text}, {"Name", type text}, {"State", type text}, {"PeriodStart", type date}, {"PeriodEnd", type date},
        {"FrozenAt", type datetimezone}, {"Sha256", type text}, {"Records", Int64.Type}
    })
in
    Typed

// ---- Aggregates (CSV) : variante sans OData, pour Excel « Données › À partir du web » ou un outil sans connecteur OData.
// let
//     Source = Csv.Document(
//         Web.Contents(FeedUrl & "/Aggregates", [Query = [format = "csv"], Headers = [#"Authorization" = "Bearer " & FeedToken]]),
//         [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]
//     ),
//     Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars = true])
// in
//     Promoted
