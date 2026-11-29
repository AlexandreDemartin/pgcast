---
english: 63a12dafcf5b
---

# Le catalogue

Chaque type que pgcast vous donne est lu dans votre base ; aucun n’est écrit à la main. Cette page explique comment : ce que le générateur demande à Postgres, pourquoi chaque table donne cinq types plutôt qu’un, et comment le type du résultat d’une requête suit les options que vous lui donnez.
{.lede}

<AtAGlance>

- Le générateur lit le catalogue de votre base et écrit `zapatos/schema.d.ts` ; votre code n’est vérifié que par rapport à ce fichier.
- Chaque table apparaît cinq fois, une par contexte où passe une valeur : `Selectable`, `JSONSelectable`, `Whereable`, `Insertable`, `Updatable`.
- Le résultat d’un raccourci est du JSON que Postgres construit, et son type est déduit de l’appel, jamais déclaré.

</AtAGlance>

## Postgres se décrit lui-même {#postgres-describes-itself}

Une base Postgres connaît sa propre forme, et la garde dans son catalogue : les tables système de `pg_catalog`, et les vues standard d’`information_schema` construites dessus.

Quand vous lancez `npx pgcast`, le générateur pose à ces tables quelques questions pour chaque schéma, et écrit les réponses en TypeScript dans `zapatos/schema.d.ts`. Il ne se reconnecte plus ensuite : à partir de là, votre code n’est vérifié que par rapport à ce fichier.

<CatalogFlow />

| Il lit | Dans | Cela devient |
|---|---|---|
| chaque relation, sa nature, et si elle accepte un `INSERT` | `information_schema.tables`, `pg_matviews` | un espace de noms par table, vue, table distante ou vue matérialisée |
| le type de chaque colonne, ou son domaine et le type de base du domaine | `information_schema.columns` ; `pg_attribute` et `pg_type` pour une vue matérialisée | le type TypeScript de la colonne, une fois par contexte ([plus bas](#one-column-five-types)) |
| si la colonne est nullable | `is_nullable` ; `attnotnull` pour une vue matérialisée | `\| null`, et facultative dans `Insertable` |
| sa valeur par défaut, d’identité ou générée | `column_default`, `identity_generation`, `is_generated` | facultative dans `Insertable` ; une colonne `GENERATED ALWAYS` est omise d’`Insertable` et d’`Updatable` |
| son `COMMENT ON COLUMN` | `pg_description` | la JSDoc que votre éditeur affiche pour la colonne, avec son type Postgres et sa valeur par défaut |
| chaque enum et ses labels | `pg_enum` | une union de chaînes, et le tuple `every.<name>` |
| chaque index unique, et la contrainte à laquelle il appartient | `pg_indexes`, `pg_namespace`, `pg_class`, `pg_index`, `pg_constraint` | `UniqueIndex`, les noms qu’accepte [`constraint()`](/fr/insert#constraint) |
| avec [`constraintNames`](/fr/generator#generate.constraintNames), pour chaque relation, les noms des clés primaires, des contraintes uniques, des clés étrangères, des contraintes `CHECK` et d’exclusion, ainsi que des index uniques | `pg_constraint` et les index uniques ci-dessus | le type `Constraint` de la relation |
| chaque domaine sur `text`, son `CHECK` et son `COMMENT ON DOMAIN`, à partir de la 8.0.0, et jusqu’à la 7.x avec [`domainsTypedAsUnions`](/fr/generator#generate.domainsTypedAsUnions) | `pg_type`, `pg_constraint`, `pg_description` | l’union des valeurs que liste le `CHECK`, et le tuple `every.<name>` |

Le générateur lit chaque enum dans son propre schéma, et le premier label de `every.crew_job` est `director`, comme dans la déclaration `CREATE TYPE crew_job` : ce sont les réglages par défaut de la 7.0, et le seul comportement à partir de la 8.0. Voir [`typeEnumsAcrossSchemas`](/fr/generator#generate.typeEnumsAcrossSchemas) et [`enumOrder`](/fr/generator#generate.enumOrder).

Pour voir les requêtes elles-mêmes, réglez [`debugListener`](/fr/generator#generate.debugListener). Un domaine, comme `seat_label`, et un type que le générateur ne sait pas traduire, comme `point`, reçoivent chacun un placeholder dans `zapatos/custom/`, à vous de le remplir ([Types personnalisés](/fr/custom-types)).

Et ce que le catalogue ne voit pas, comme une colonne qu’un trigger remplit, vous le dites dans la configuration : [`columnOptions`](/fr/generator#generate.columnOptions) l’omet d’`Insertable` ou d’`Updatable`, ou la rend facultative dans `Insertable`.

### Ce que le générateur ne lit pas {#what-the-generator-doesn-t-read}

Le générateur lit les noms, les types, la nullabilité et les valeurs par défaut. Postgres garde aussi chaque clé étrangère et chaque contrainte `CHECK`, dans `pg_constraint`, mais Zapatos 6.6.1 n’a jamais lu cette table, ni le SQL à l’intérieur des vues et des fonctions. pgcast la lit pour distinguer un index unique qu’accepte `ON CONFLICT ON CONSTRAINT` d’un index que cette clause refuse ([`uniqueIndexConstraintsOnly`](/fr/generator#generate.uniqueIndexConstraintsOnly)) ; les valeurs que liste le `CHECK` d’un domaine ([domaines de valeurs](/fr/generator#generate.domainsTypedAsUnions)) ; et, avec [`constraintNames`](/fr/generator#generate.constraintNames), les noms que liste le tableau ci-dessus.

Ainsi `ratings.stars`, `CHECK (stars BETWEEN 1 AND 5)`, est un `number` ; un `seat_label` qui respecte `'^[A-Z][0-9]{1,2}$'` est une `string` ; et rien ne dit à TypeScript que `films.studio_id` pointe vers un studio.

Une vue est typée comme Postgres la décrit, et Postgres décrit chaque colonne d’une vue comme nullable, quoi qu’en disent les tables sous-jacentes, sauf si son type est un domaine `NOT NULL`.

Une vue de l’`id` et du `title` de `films` les type tous deux en `| null`, et reçoit un `Insertable` où chaque colonne est facultative, puisque Postgres peut écrire à travers elle. Une vue sur une jointure, à travers laquelle il ne peut pas écrire, reçoit un `Insertable` et un `Updatable` qui n’acceptent rien (`[key: string]: never`).

```sql
CREATE VIEW film_titles AS SELECT id, title FROM films;
```

```ts
// zapatos/schema.d.ts, its JSDoc left out
export namespace film_titles {
  export type Table = 'film_titles';
  export interface Selectable {
    id: number | null;
    title: string | null;
  }
  …
}
```

Une vue matérialisée ne garde aucun `NOT NULL`, pas même celui d’un domaine, donc ses colonnes sont nullables aussi.

Pour les vues, pgcast s’en tient à ce que Postgres déclare, comme Zapatos : une nullabilité que la base ne déclare pas serait une supposition, et une supposition est la seule chose qu’un type généré ne doit pas être. Certaines lacunes de ce que lit le générateur sont connues, et décrites ici telles qu’elles sont aujourd’hui :

- `UniqueIndex` liste les contraintes utilisables avec `ON CONFLICT ON CONSTRAINT … DO UPDATE`. En 7.x, [`uniqueIndexConstraintsOnly: false`](/fr/generator#generate.uniqueIndexConstraintsOnly) rétablissait la liste de tous les index uniques de la relation ; la 8.0 retire cette option, et [`constraintNames`](/fr/generator#generate.constraintNames) les liste dans `Constraint`.
- Un domaine sur `int8`, `numeric`, `bytea`, `money` ou une date, ou sur un tableau de l’un d’eux, suit son type de base dans chaque contexte tant que son placeholder contient le type généré.
- Un domaine imbriqué ou un tableau de domaines suit le type de base du domaine au dernier niveau d’imbrication si le générateur reconnaît ce type. En 7.x, [`domainsTypedByContext: false`](/fr/generator#generate.domainsTypedByContext) rétablissait le type du placeholder dans les cinq interfaces ; la 8.0 retire cette option.
- La contrainte `NOT NULL` de la colonne s’applique au tableau lui-même. Même si les éléments ont pour type un domaine `NOT NULL`, une affectation au-delà de la fin, comme `a[3] = 3` sur `{1}`, enregistre `{1,NULL,3}`. Comme Zapatos 6.6.1, pgcast type `int4[] NOT NULL` en `number[]`, mais `pg` lit `{1,NULL}` comme `[1, null]`.
- Un tableau d’enums est représenté par du texte dans `Selectable` et par un tableau de labels dans le JSON des raccourcis. [`enumArraysTypedAsText: false`](/fr/generator#generate.enumArraysTypedAsText) convient à un parser qui renvoie un tableau.
- Un domaine sur `text` dont le `CHECK` liste les valeurs, `CHECK (VALUE IN ('U', 'PG', '12'))`, est leur union à partir de la 8.0.0, sauf si un enum ou un autre domaine de ce genre de son schéma prend son nom TypeScript ; il reste une `string`, le type de son placeholder tel que généré, quand le `CHECK` prend une autre forme, `VALUE ~ '^[A-Z]'` ([ce qu’il lit](/fr/generator#generate.domainsTypedAsUnions)). Jusqu’à la 7.x, c’était une `string`, sauf si [`domainsTypedAsUnions`](/fr/generator#generate.domainsTypedAsUnions) était activé.
- Un `interval` est représenté par un [`PostgresInterval`](/fr/value-types#PostgresInterval) dans une ligne renvoyée par `pg` et par du texte en JSON. [`intervalsTypedAsObjects: false`](/fr/generator#generate.intervalsTypedAsObjects) convient à un parser qui renvoie du texte.

::: info À venir
Lire davantage du catalogue, comme outil à part : les types de résultat du SQL écrit à la main ([#62](https://github.com/AlexandreDemartin/pgcast/issues/62)).
:::

## Une colonne, cinq types {#one-column-five-types}

Une valeur n’est pas la même chose partout où elle passe. Un `timestamptz` lu par un simple `SELECT` vous arrive comme `Date`, parce que `pg` le parse ; lu à travers du JSON, c’est une chaîne ; dans un filtre, ce peut être l’un ou l’autre, ou du SQL ; dans une nouvelle ligne, il peut être obligatoire, ou laissé à sa valeur par défaut.

Le générateur écrit donc chaque table cinq fois, une par contexte, chaque colonne typée pour ce contexte. Voici deux colonnes de `screenings`, tirées du schéma généré :

| Type | Ce qu’il décrit | `starts_at`, `timestamptz NOT NULL` | `subtitled`, un `boolean` nullable |
|---|---|---|---|
| `Selectable` | une ligne telle que `pg` la renvoie, depuis votre propre requête `sql` | `Date` | `boolean \| null` |
| `JSONSelectable` | une ligne telle que les raccourcis la renvoient | `TimestampTzString` | `boolean \| null` |
| `Whereable` | un filtre : chaque clé facultative | `TimestampTzString \| Date` | `boolean`, jamais `null` |
| `Insertable` | une nouvelle ligne | obligatoire : `TimestampTzString \| Date` | facultatif : `boolean`, `null` ou `DEFAULT` |
| `Updatable` | les changements d’une ligne : chaque clé facultative | `TimestampTzString \| Date` | `boolean`, `null` ou `DEFAULT` |

Partout où une valeur entre, elle peut aussi être un [`param()`](/fr/sql-template#param) ou un fragment [`sql`](/fr/sql-template#sql), et dans un filtre une colonne [`parent()`](/fr/sql-template#parent).

Un `Whereable` refuse `null` parce que `"subtitled" = NULL` n’est jamais vrai en SQL. Si on lui en donne un quand même (le type le laisse passer quand `strictNullChecks` est désactivé), le filtre compile en `"subtitled" = $1`<!-- probe: db.sql`${{ subtitled: null }}` -->, avec `null` comme `$1`, et ne trouve rien. [`conditions.isNull`](/fr/conditions#conditions.isNull) écrit le `IS NULL`<!-- probe: db.sql`${{ subtitled: db.conditions.isNull }}` --> que vous vouliez.

Le premier ne compile pas (TS2322, avec `strict` activé) ; le second est le filtre que vous vouliez :

```ts twoslash
// @errors: 2322
import * as db from 'zapatos/db';
// ---cut---
db.select('screenings', { subtitled: null });
db.select('screenings', { subtitled: db.conditions.isNull });
```

Le domaine `seat_label` est une chaîne dans les cinq interfaces. Pour un domaine sur `bigint`, le générateur [type selon le contexte](/fr/generator#generate.domainsTypedByContext) : il conserve la chaîne de `pg` dans `Selectable` et donne un nombre dans `JSONSelectable` avec le parser JSON par défaut. Avec `customJSONParsingForLargeNumbers: true` et le parser correspondant, affinez d’abord le type `number | db.Int8String`. Si vous modifiez le type du placeholder, la colonne prend ce type dans les cinq interfaces.

La même ligne, demandée deux fois, montre les deux premiers côte à côte :

<<< ../examples/plain/catalog_types_contexts.ts{ts twoslash}

Dans une session dont le `TimeZone` est `UTC`, le premier est le `Date` `2030-03-01T19:30:00.000Z`, le second la chaîne `'2030-03-01T19:30:00+00:00'`. Dans la requête `sql`, `s.screenings.Selectable[]` est votre façon de dire ce que renvoie `SELECT *` ; le raccourci déduit le sien tout seul.

## Pourquoi les raccourcis renvoient du JSON {#why-the-shortcuts-return-json}

Chaque raccourci est une seule requête, et Postgres construit lui-même son résultat : chaque ligne comme une valeur JSON, avec `to_json()` ou `json_build_object()`, chaque `lateral` imbriqué dedans, et pour `select()` imbriqué, les lignes réunies en un tableau avec `json_agg()` ; seul, `select()` envoie une ligne par résultat, que `.run()` réunit.

C’est ainsi que `select()` ramène des films avec leur distribution déjà en place, en un aller-retour, sans rien à assembler en JavaScript ensuite.

Le prix, c’est que chaque valeur voyage en JSON, et que JSON n’a ni dates, ni octets, et qu’une seule sorte de nombre. `JSONSelectable` dit ce qui arrive à la place :

- une date ou une heure, comme la chaîne ISO 8601 qu’écrit `to_json()` ; un `timestamptz` avec le décalage de la session, `+00:00` en `UTC` et `+05:30` en `Asia/Kolkata` ;
- un `bytea`, comme sa chaîne hexadécimale (avec le `bytea_output` par défaut), `'\xdeadbeef'`, là où `pg` donne un `Buffer` ;
- un `int8` ou un `numeric`, comme nombre JSON, là où `pg` donne une chaîne. Un grand nombre perd en précision quand `JSON.parse()` le lit : l’`int8` `9007199254740993` arrive comme `9007199254740992`. Le générateur avertit quand un schéma a de telles colonnes, et [`customJSONParsingForLargeNumbers`](/fr/generator#generate.customJSONParsingForLargeNumbers) les type pour un parseur qui les garde entiers.

Zapatos renvoyait du JSON depuis chaque raccourci qui renvoie des lignes, même ceux qui auraient pu s’en passer, « <span lang="en">in the interests of consistency</span> », comme le dit sa doc : la ligne d’un raccourci est du même type que celle d’un autre.

Et il typait les chaînes plutôt que de les convertir dans votre dos : [`TimestampTzString`](/fr/value-types#TimestampTzString) et ses semblables vérifient la forme d’une chaîne, et [`toDate()`](/fr/value-types#toDate) en fait un `Date` quand vous le décidez, en précisant dans quel fuseau horaire lire une chaîne qui n’en porte pas ([Dates et heures](/fr/value-types#dates-and-times)).

## Comment le type du résultat suit la requête {#how-a-result-type-follows-the-query}

Le type du résultat d’un raccourci n’est jamais déclaré : TypeScript le déduit de l’appel.

- La table donne son `JSONSelectable`.
- `columns` ne garde que ces clés, comme le fait `returning` pour [`insert()` et les autres écritures](/fr/insert#insert-options).
- Chaque clé d’`extras` ajoute le type de sa colonne, ou de son fragment `sql`.
- Chaque clé de `lateral` ajoute le type du résultat de sa sous-requête, déduit de la même façon, un niveau plus bas. Un `lateral` donné comme [une seule sous-requête](/fr/lateral#keep-only-the-far-side) remplace plutôt la ligne par son résultat.

Le raccourci fixe ensuite la forme : un tableau pour `select()`, la ligne ou `undefined` pour `selectOne()`, la ligne pour `selectExactlyOne()`, un nombre pour `count()`. Survolez `films` pour voir ce qu’a donné cette requête :

<CastPanel example="catalog_types_result">

<<< ../examples/catalog_types_result.ts{ts twoslash}

</CastPanel>

Trois choses dans ce type méritent qu’on s’y arrête :

- **`studio` peut être `null`, pas `undefined`.** `selectOne()` peut ne rien trouver, et dans une requête imbriquée, rien, c’est le `null` de JSON : le type change donc l’`undefined` en `null`.
- **`hours` est un `number` parce que vous l’avez dit.** Le type d’un fragment `sql` est son second argument de type, ici `number`, et pgcast ne parse pas votre SQL pour le vérifier ([Arguments de type](/fr/sql-template#type-arguments)). `year`, une colonne, prend son type du schéma.
- **`roles` est un `number`**, le type de `count()`, bien que Postgres compte en `int8` : comme Zapatos, pgcast suppose qu’aucun compte n’approche `Number.MAX_SAFE_INTEGER`.

Ici `studio` ne manque jamais, puisque `films.studio_id` est `NOT NULL REFERENCES studios` ; mais le générateur ne déduit d’une clé étrangère ni jointure ni nullabilité, alors dites-le vous-même avec `selectExactlyOne()`, et `studio` perd son `| null`. La doc de Zapatos range ce point parmi ses limites ; [Ajouter la ligne vers laquelle elle pointe](/fr/lateral#add-the-row-it-points-to) dit quand une clé exclut la ligne manquante.

Tout cela demande `strictNullChecks`, ou `strict`. Sans cette option, `columns`, `extras`, `lateral` et `returning` laissent le type au `JSONSelectable` complet de la table, et `films[0].studio` ne compile pas ([Options de `select()`](/fr/select#options)).

## Ce que pgcast a gardé, et ce qu’il change {#what-pgcast-kept-and-what-it-changes}

Le générateur est celui de Zapatos 6.6.1, son canary de version toujours à 104 ([`SchemaVersionCanary`](/fr/generated-files#SchemaVersionCanary)). Ses corrections changent `schema.d.ts` là où celui de 6.6.1 se trompait : l’`UniqueIndex` d’une table ne liste que ses propres index uniques, chaque ligne d’un commentaire de colonne sur plusieurs lignes reçoit son `*`, et chaque colonne d’un `Insertable` prend `db.SQLFragment<any>`, un fragment `sql` dont le résultat est typé, là où la 6.6.1 écrivait `db.SQLFragment` ([changelog](/fr/changelog)).

Les changements qu’apporte pgcast sont dans le runtime, pas dans les types générés. [`raw()`](/fr/sql-template#raw), [`cols()`](/fr/sql-template#cols) et [`vals()`](/fr/sql-template#vals) ne passent plus la vérification de types comme valeur d’un `Whereable`, d’un `Insertable` ou d’un `Updatable`, là où 6.6.1 les prenait pour un `Parameter`, un objet de même forme (`{ value }`).

À partir de la 7.0, les écritures traitent une valeur `undefined` comme une clé absente, et, à partir de la 8.0, sans exception. Voir [`undefinedMeansMissing`](/fr/runtime-config#Config.undefinedMeansMissing) ([Une valeur `undefined`](/fr/insert#undefined-values)). En 7.x, `typeEnumsAcrossSchemas: false` et `enumOrder: 'alphabetical'` faisaient chercher les enums dans le schéma de la relation et trier leurs labels par ordre alphabétique, comme dans pgcast 6.x ; la 8.0 retire les deux ([Versions](/fr/versions)).

Ce que pgcast refuse, c’est une seconde source de vérité : une classe modèle, un schéma écrit en TypeScript, un type déclaré à côté de la table qu’il décrit. La base a le dernier mot, et le prix est une habitude : relancez le générateur après chaque migration, et laissez TypeScript vous signaler les requêtes qui ne collent plus ([Première requête](/fr/first-query#when-the-schema-changes)).

## Pour aller plus loin {#further-reading}

- Les entrées dont parle cette page : [options de `select()`](/fr/select#options), [`JSONOnlyColsForTable`](/fr/select#JSONOnlyColsForTable), [`ExtrasResult`](/fr/select#ExtrasResult), [`LateralResult`](/fr/select#LateralResult), [`RunResultForSQLFragment`](/fr/sql-template#RunResultForSQLFragment), les [types de valeurs](/fr/value-types).
- Le générateur, ses options et les fichiers qu’il écrit : [Générateur](/fr/generator).
- Remplir un placeholder : [Types personnalisés](/fr/custom-types).
