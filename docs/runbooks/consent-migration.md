# Migrar consent 0005 y 0006

Este comando solo abre `somnus_consent`. No migra `somnus_identity`. La comprobación es de lectura. Escribe solo con `--apply`, y solo lo que el journal aún no tiene aplicado.

No uses `scripts/migrate-dev.ts`: migra las dos bases. No ejecutes el bajador completo de consent: recorre todos los `.down.sql` y borra la tabla de seguimiento.

Hazlo en una ventana de PowerShell 5.1, desde `services/somnus-identity-service`, con las dependencias ya instaladas (`pnpm install --frozen-lockfile` en la raíz del repo). La dirección se escribe solo en esa ventana. No la pongas en un archivo y no la muestres.

```powershell
Set-Location -LiteralPath '<repo>\services\somnus-identity-service'
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
$env:CONSENT_DATABASE_URL = '<dirección mysql de somnus_consent>'
$env:CONSENT_DB_SSL = 'true'
```

Si `DATABASE_URL` sigue presente, el comando se niega y no abre nada.

## Comprobar

```powershell
node --import @swc-node/register/esm-register scripts/migrate-consent.ts
```

Con 0000–0004 ya aplicadas, la salida es esta. El host, el puerto y `ssl` serán los de tu ventana; el resto, igual. Si aparece `0000` o cualquier migración anterior a `0005`, para. No apliques.

```text
target host=<tu host> port=<tu puerto> database=somnus_consent ssl=true
mode check
pending 0005_legal_v4_case_records
pending 0006_legal_v5_emergency_place
version terms_acceptance es 2
version terms_acceptance en 2
version terms_acceptance ca 2
version terms_acceptance fr 2
version privacy_policy_acknowledgement es 3
version privacy_policy_acknowledgement en 3
version privacy_policy_acknowledgement ca 3
version privacy_policy_acknowledgement fr 3
version health_data_processing es 2
version health_data_processing en 2
version health_data_processing ca 2
version health_data_processing fr 2
version professional_sharing es 1
version marketing es 3
version marketing en 3
version marketing ca 3
version marketing fr 3
version research_participation es 1
```

## Aplicar

```powershell
node --import @swc-node/register/esm-register scripts/migrate-consent.ts --apply
```

```text
target host=<tu host> port=<tu puerto> database=somnus_consent ssl=true
mode apply
applied 0005_legal_v4_case_records
applied 0006_legal_v5_emergency_place
new_rows 16
version terms_acceptance es 2
version terms_acceptance en 2
version terms_acceptance ca 2
version terms_acceptance fr 2
version privacy_policy_acknowledgement es 5
version privacy_policy_acknowledgement en 5
version privacy_policy_acknowledgement ca 5
version privacy_policy_acknowledgement fr 5
version health_data_processing es 4
version health_data_processing en 4
version health_data_processing ca 4
version health_data_processing fr 4
version professional_sharing es 1
version marketing es 3
version marketing en 3
version marketing ca 3
version marketing fr 3
version research_participation es 1
```

`new_rows` cuenta filas nuevas en `legal_document_versions`. 0005 y 0006 solo insertan ahí: 8 y 8.

## Comprobar después

El mismo comando de lectura. No debe quedar nada pendiente, y privacidad queda en 5 y salud en 4.

```powershell
node --import @swc-node/register/esm-register scripts/migrate-consent.ts
```

```text
target host=<tu host> port=<tu puerto> database=somnus_consent ssl=true
mode check
pending none
version terms_acceptance es 2
version terms_acceptance en 2
version terms_acceptance ca 2
version terms_acceptance fr 2
version privacy_policy_acknowledgement es 5
version privacy_policy_acknowledgement en 5
version privacy_policy_acknowledgement ca 5
version privacy_policy_acknowledgement fr 5
version health_data_processing es 4
version health_data_processing en 4
version health_data_processing ca 4
version health_data_processing fr 4
version professional_sharing es 1
version marketing es 3
version marketing en 3
version marketing ca 3
version marketing fr 3
version research_participation es 1
```

Una segunda aplicación, si la lanzas, imprime `applied none` y `new_rows 0` con las mismas versiones. Los recibos que ya existían no se modifican.

Al terminar, borra las variables de esta ventana:

```powershell
Remove-Item Env:CONSENT_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:CONSENT_DB_SSL -ErrorAction SilentlyContinue
```

## Volver atrás

Los `.down.sql` de 0006 y 0005 borran las 16 filas de versión. No hay clave ajena desde `consent_receipts`, así que el borrado no falla si alguien firmó esas versiones: el recibo se queda y el texto desaparece. Si la cuenta de abajo no es 0, no sigas.

Drizzle guarda el sha256 de cada archivo en `__drizzle_migrations.hash`, pero no lo consulta para saber qué falta. Compara `created_at` con el `when` del journal. 0005 es `1793707200000` y 0006 es `1796558400000`. Borrar solo las versiones devuelve privacidad a v3 y salud a v2, y la comprobación dice `pending none`: el siguiente `--apply` no hace nada. Hay que borrar también esas dos filas de seguimiento para que 0005 y 0006 vuelvan a salir como pendientes.

Desde el mismo directorio, con las dos variables todavía puestas, este comando solo cuenta. No escribe.

```powershell
@'
import mysql from "mysql2/promise";
const ids = [
  "019fe7a0-0015-7000-8000-000000000015","019fe7a0-0016-7000-8000-000000000016",
  "019fe7a0-0017-7000-8000-000000000017","019fe7a0-0018-7000-8000-000000000018",
  "019fe7a0-0019-7000-8000-000000000019","019fe7a0-001a-7000-8000-00000000001a",
  "019fe7a0-001b-7000-8000-00000000001b","019fe7a0-001c-7000-8000-00000000001c",
  "019fe7a0-001d-7000-8000-00000000001d","019fe7a0-001e-7000-8000-00000000001e",
  "019fe7a0-001f-7000-8000-00000000001f","019fe7a0-0020-7000-8000-000000000020",
  "019fe7a0-0021-7000-8000-000000000021","019fe7a0-0022-7000-8000-000000000022",
  "019fe7a0-0023-7000-8000-000000000023","019fe7a0-0024-7000-8000-000000000024"
];
const pool = await mysql.createPool({
  uri: process.env.CONSENT_DATABASE_URL,
  connectionLimit: 1,
  ssl: process.env.CONSENT_DB_SSL === "true" ? { minVersion: "TLSv1.2" } : undefined,
});
const [rows] = await pool.query(
  "SELECT COUNT(*) AS n FROM consent_receipts WHERE legal_document_version_id IN (?)",
  [ids],
);
process.stdout.write("receipts_on_new_versions " + rows[0].n + "\n");
await pool.end();
'@ | node --input-type=module
```

La salida esperada, si nadie firmó los textos nuevos, es `receipts_on_new_versions 0`. Solo entonces, y en este orden (primero 0006, luego 0005):

```powershell
@'
import { readFile } from "node:fs/promises";
import mysql from "mysql2/promise";
const ids = [
  "019fe7a0-0015-7000-8000-000000000015","019fe7a0-0016-7000-8000-000000000016",
  "019fe7a0-0017-7000-8000-000000000017","019fe7a0-0018-7000-8000-000000000018",
  "019fe7a0-0019-7000-8000-000000000019","019fe7a0-001a-7000-8000-00000000001a",
  "019fe7a0-001b-7000-8000-00000000001b","019fe7a0-001c-7000-8000-00000000001c",
  "019fe7a0-001d-7000-8000-00000000001d","019fe7a0-001e-7000-8000-00000000001e",
  "019fe7a0-001f-7000-8000-00000000001f","019fe7a0-0020-7000-8000-000000000020",
  "019fe7a0-0021-7000-8000-000000000021","019fe7a0-0022-7000-8000-000000000022",
  "019fe7a0-0023-7000-8000-000000000023","019fe7a0-0024-7000-8000-000000000024"
];
const pool = await mysql.createPool({
  uri: process.env.CONSENT_DATABASE_URL,
  connectionLimit: 1,
  ssl: process.env.CONSENT_DB_SSL === "true" ? { minVersion: "TLSv1.2" } : undefined,
});
const [rows] = await pool.query(
  "SELECT COUNT(*) AS n FROM consent_receipts WHERE legal_document_version_id IN (?)",
  [ids],
);
if (Number(rows[0].n) !== 0) throw new Error("receipts point at the new versions; not rolling back");
for (const file of [
  "src/modules/consent/migrations/0006_legal_v5_emergency_place.down.sql",
  "src/modules/consent/migrations/0005_legal_v4_case_records.down.sql",
]) {
  const sql = (await readFile(file, "utf8"))
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const statement of sql) await pool.query(statement);
}
const [deleted] = await pool.query(
  "DELETE FROM `__drizzle_migrations` WHERE created_at IN (1793707200000, 1796558400000)",
);
process.stdout.write("journal_rows_removed " + deleted.affectedRows + "\n");
await pool.end();
'@ | node --input-type=module
```

`journal_rows_removed 2`. Después, la comprobación debe listar otra vez `pending 0005_legal_v4_case_records` y `pending 0006_legal_v5_emergency_place`, con privacidad en 3 y salud en 2.
