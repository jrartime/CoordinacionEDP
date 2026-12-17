# Contexto previo — sesión de trabajo

Resumen de los cambios completados, decisiones clave y estado actual del proyecto **CoordinacionEDP**. Proyecto Supabase de producción: Portal Laboral `qjqhnjgznrtsgfowkzvw`, esquema `coordinacion` (el antiguo `epbtoarkinvgcaewbtvs` está congelado, no se usa, desde 2026-12-15).

---

## 0. Consultas iniciales (diagnóstico, sin cambios)

- **Tratamiento de horas según `tipo_hora` en `registros`**: el campo `tipo_hora_id` está sobrecargado y mezcla dos ejes. Catálogo `tipo_horas`: TARIFA (REG=1 ×1.0, HCOMP=2, MONT=3, FTRAB=4 ×1.75) y MOVIMIENTO (PNR=5, BIN=7, BOUT=8). El trigger `sync_registro_apunte` descompone cada jornada en apuntes (`registro_apuntes`): TARIFA→1 DEVENGO; PNR→par DEVENGO/DEVOLUCION_HD neto 0; BIN/BOUT (bolsa) pendientes.
- **Campos `hc`/`hf`/`hm`/`hd`**: **100% vacíos** (0 filas) sobre 341.177 registros. La magnitud vive en `horas`, diferenciada por `tipo_hora_id`. Son columnas legacy candidatas a borrado (pendiente).

---

## 1. Nocturnidad por contrato (commit `742bf9d`)

- **Esquema** (`contratos_nocturnidad.sql`, aplicado en prod): `contratos` + `tiene_nocturnidad boolean`, `nocturnidad_inicio time` (def 22:00), `nocturnidad_fin time` (def 06:00, cruza medianoche).
- **UI Contratos**: casilla + franja condicional en el formulario.
- **Generación de registros**: `buildRecordsForActivity` (concilia-integrated.js) calcula `horas_nocturnas` = solape del turno con la franja del contrato (`getActivityNightHours`, testeado, maneja medianoche).
- **Registros**: ocultadas (solo `hiddenInList`, NO borradas) las columnas muertas `hc/hf/hm/hd/horas_diurnas/clases/horas_2`; `horas_nocturnas` visible+ordenable.
- **Decisión**: `horas_nocturnas` SÍ se usa (34.521 filas) y se mantiene como registro histórico inmutable; `horas_diurnas` es redundante (= horas − nocturnas).

## 2. Historial laboral (commit `e7e6508`)

- **Filtros**: quitados "Alta hasta" y "Baja desde"; añadido "Tipo contratación" (`tipo_contratacion_id`). Decisión del usuario: el filtro de "tipo de contrato" es sobre **Tipo contratación** (no sobre la clave de Contrato).
- **Listado**: ocultadas columnas **Empresa** y **Puesto**; **Tipo contratación** movida tras Personal; encabezados con **ordenación** clicable (patrón como Actividades, orden natural de vacíos).
- **3 estados booleanos nuevos**: `enviado`, `gestionado`, `tramitado` (`historiales_laborales_estados` aplicado en prod; tabla + vista `historiales_laborales_detalle`). En listado (enviado/gestionado antes de Contrato; tramitado antes de Motivo baja), formulario, filtros (Todos/Sí/No) y asignación masiva.

## 3. Aviso de cambios sin guardar en paneles laterales (commit `e7e6508`)

- **Modal reutilizable de 3 opciones** `Guardar / Descartar / Cancelar` (`showUnsavedChangesDialog`) + guard `confirmCloseWithSave(form, saveFn)` en `app.js`, expuestos en `window.CoordinacionUnsaved` para Concilia. CSS `.unsaved-dialog*` en styles.css (z-index 60). **Verificado end-to-end** (los 5 casos).
- **Decisión**: modal de 3 botones (no `confirm` nativo) y aplicar a **todos** los drawers editables.
- **Cableados**: Contratos, Historial, Configuración, Accesos, Candidaturas (alta/detalle), Programación, Control, Evento, Cronograma, y Concilia (alta/edición de actividad, alumno). Patrón: `markFormPristine` al abrir, cierre `async` con guard, cierres internos `{force:true}`, `event?.preventDefault()`.
- **Excluidos a propósito**: **Personal** (form maestro-detalle inline, no drawer) y **Registros** (ya auto-guarda al cerrar). `confirmDiscardFormChanges` quedó como código muerto.

## 4. RLS de registros por contrato asignado (commit `e7e6508`)

- **Diagnóstico**: Contratos y Actividades **ya estaban scoped** por RLS (servicios asignados → contrato). El único hueco era **Registros** (todo `using(true)`).
- **Regla**: en `registros`, `servicio_id` es nulo en el 99,99%, así que el alcance es **por contrato**. Coordinator/area/viewer leen sus contratos; coordinator/area escriben en sus contratos; viewer no; admin todo.
- **Rendimiento (crítico)**: la función escalar por fila daba **timeout (~18 s)** sobre 341k filas. Solución: `contrato_id IN (select coordinacion_readable/manageable_contrato_ids())` (SET pequeño, SECURITY DEFINER, indexado) + admin como **subquery escalar** `(select is_coordinacion_admin())` (evaluado una vez) → **~65 ms**.
- **Aplicado en prod** (migraciones `coordinacion_contrato_id_sets` y `registros_coordinator_scope`). Fuente: `supabase/tables/coordinacion_contrato_id_sets.sql` y `supabase/policies/registros_write.sql`.
- **Validado por impersonación**: coordinador ve 53.463/341.177; admin todo; UPDATE fuera de alcance = 0 filas; UPDATE propio = 1 fila (trigger de apuntes incluido).
- **Decisión**: limitar lectura **y** escritura; aplicar y validar en el momento.

## 5. Registros: filtros, edición tipo Excel y coherencia servicio/contrato (pendiente de commit)

- **Filtros cruzados de Registros**: se cambió la lógica de desplegables para que cada filtro muestre valores compatibles con los demás filtros, excluyéndose a sí mismo. Ejemplo: contrato + persona limita instalaciones a donde esa persona tenga registros con ese contrato.
- **Carga inicial de Registros**: si no hay contrato seleccionado, "Todos" equivale a los contratos activos asignados al perfil (`get_records_filter_contratos`), no a todo lo visible por RLS.
- **Facetas de filtros**: el frontend usa `get_records_facets(p_fecha_desde, p_fecha_hasta, p_actividad_id)` para calcular combinaciones reales `contrato_id/servicio_id/personal_id/instalacion_id`. Fuente SQL: `supabase/tables/registros_filter_facets.sql`. En producción se comprobó que ambas RPC responden `200 OK`.
- **Modo edición tipo Excel**: se añadió una columna final de acciones con botón de borrar registro, visible solo con el modo Excel activo. Reutiliza la misma ruta de borrado que el panel de detalle y recarga tabla/filtros.
- **Rendimiento del modo Excel**: los selects relacionales ya no renderizan todas sus opciones al activar edición. Inicialmente muestran solo el valor actual y cargan el catálogo completo bajo demanda al enfocar/pulsar la celda. Esto evita multiplicar miles de `<option>` por fila.
- **Asignación masiva en Registros**: se añadió modo de selección manual con columna de ticks al principio, checkbox de cabecera para seleccionar/deseleccionar todos los registros filtrados visibles, botón de limpiar campos, botón de limpiar selección y borrado masivo con confirmación. Si el modo selección está activo, `Aplicar` y `Borrar seleccionados` actúan solo sobre los registros marcados.
- **Asignación masiva en Actividades**: el botón `Seleccionar` del bloque de asignación masiva reutiliza la selección existente de generación de registros. Con selección activa, `Aplicar` actúa solo sobre las actividades marcadas; sin selección activa mantiene el comportamiento por coincidencias/filtros.
- **Asignación masiva en Historial laboral**: se añadió selección manual equivalente a Registros, con columna inicial de ticks, checkbox de cabecera, contador y aplicación masiva solo sobre periodos seleccionados cuando el modo selección está activo.
- **Coherencia servicio/contrato en UI**: el select de `servicio_id` de cada fila se filtra por el `contrato_id` de esa fila; si se cambia `contrato_id` y el servicio actual no pertenece al nuevo contrato, se guarda `servicio_id = null`; si se intenta guardar un servicio incompatible, el frontend bloquea el guardado.
- **Coherencia servicio/contrato en DB**: se añadió `validate_registros_servicio_contrato` (`supabase/tables/registros_servicio_contrato_validation.sql`) y se aplicó en producción. Bloquea `INSERT/UPDATE` en `registros` cuando `servicio_id` no pertenece al `contrato_id` del registro, incluyendo el caso de `contrato_id` nulo.
- **Actividades**: ya tenía trigger equivalente `validate_actividades_servicio_contrato`; se actualizó el SQL fuente para usar la comparación estricta `new.contrato_id is distinct from service_contract_id`. Pendiente de confirmar/aplicar en producción si no se ha ejecutado aún.

## 6. Informes PDF, previsualizacion y reglas masivas contrato/servicio (10/07/2026)

- **Registros: informes filtrados**: se añadio `Previsualizar informe` como panel flotante con backdrop. Consulta todos los registros filtrados mediante `fetchRecordsForReport`, no solo los visibles en tabla, mantiene advertencia si supera `RECORDS_LOAD_LIMIT = 5000` y permite continuar o cancelar. Desde la previsualizacion se descargan el PDF clasico y el PDF compacto reutilizando las filas ya cargadas.
- **Registros: PDF clasico y compacto**: ambos informes usan todos los registros filtrados, paginados en bloques de 1000 desde Supabase. El PDF clasico mantiene el formato tipo resumen por persona; el compacto usa formato horizontal optimizado para comparar totales.
- **Actividades: informe horarios**: nuevo boton `Informe horarios` abre previsualizacion flotante agrupada por personal y permite descargar PDF. El informe muestra contrato, fechas, dias, horario, puesto, instalacion, horas y horas semanales.
- **Contrato + servicio en informes**: en Registros y Actividades, la columna de contrato pasa a mostrarse como `Contrato / Servicio` y el valor se renderiza como `Contrato · Servicio`. En Registros, el agrupado separa servicios distintos aunque compartan contrato para no mezclar horas.
- **Asignacion masiva Actividades**: se añadieron los campos `contrato_id` y `servicio_id`. Cambiar contrato guarda `servicio_id = null` con aviso en el confirm y mensaje final. Cambiar servicio valida que el servicio pertenezca al contrato de todas las actividades objetivo; las opciones de nuevo servicio se acotan al contrato cuando hay valor actual o seleccion manual suficiente.
- **Asignacion masiva Registros**: se aplico la misma logica que en Actividades. Cambiar contrato limpia `servicio_id`, cambiar servicio valida compatibilidad con contrato y las opciones de nuevo servicio se acotan al contrato de los registros objetivo cuando procede.
- **Publicacion/verificacion**: tras los cambios se ejecuto `.\scripts\publish.ps1 -SkipConfig` y `.\scripts\check.ps1` correctamente.

## 7. Gestion y Contabilidad Cronos/Banco (13/07/2026, pendiente de commit)

- **Nuevas pestanas privadas**: `gestion` y `contabilidad` se añadieron a `coordinacion_pestanas.sql`, al catalogo de accesos del frontend y a la navegacion privada.
- **Gestion**: nueva vista transversal por intervalo. Cruza historiales laborales solapados con el periodo y un pivote de horas de `registros` por puesto, situacion y tipo de hora. Usa `supabase/tables/gestion_resumen.sql` con `get_gestion_personal` y `get_gestion_registros_resumen`; ambas son `SECURITY INVOKER` para respetar el RLS de `registros` y acotan a contratos activos.
- **Contabilidad / Apuntes**: nueva tabla `cronos` para apuntes exportados de Cronos, con datos personales y RLS de lectura para admin o pestana `contabilidad`; escritura solo admin. RPC `get_cronos_filtros`, `get_cronos_resumen` y `get_cronos_page` para filtros, totales y paginacion sin `count:'exact'`.
- **Apuntes / filtros estrechos**: `get_cronos_filtros` recibe los filtros activos y devuelve `forma_pago` y `anulado` facetados, para que no aparezcan opciones sin resultados bajo el contexto actual.
- **Contabilidad / Banco**: nueva tabla `cronos_banco` para movimientos TPV, mismo modelo de RLS/escritura admin. RPC `get_cronos_banco_filtros`, `get_cronos_banco_resumen` y `get_cronos_banco_page`.
- **Ajustes UI finales de Contabilidad**: Apuntes compacta filtros para evitar desbordes y oculta `numero_factura` en el listado. Banco elimina filtro `terminal` y oculta columnas `terminal`/`tipo_operacion`; `get_cronos_banco_page` se recrea con `DROP FUNCTION` previo porque cambió el `returns table`.
- **Resultados Banco/Cronos**: `get_cronos_resultados` toma Banco como base y enlaza `cronos_banco.cod_pedido` con `cronos.identificador`, normalizando ceros a la izquierda con `ltrim(trim(identificador), '0')`. La UI tiene vista detalle y vista resumen; el resumen agrupa por mes/tarifa y exporta Excel/PDF.
- **Conciliacion Cronos/Banco**: `get_cronos_conciliacion` compara `cronos.identificador` normalizado sin ceros a la izquierda con `cronos_banco.cod_pedido` y devuelve apuntes/movimientos sin pareja por intervalo, con limite de filas mostrado y totales exactos.
- **Rendimiento/RLS**: las RPC de Contabilidad son `SECURITY DEFINER` con `set search_path = public` y guard de autorizacion evaluado una vez. Decision deliberada para evitar timeouts por RLS fila a fila sobre volumen grande; no convertir a `SECURITY INVOKER`.
- **Carga desde UI**: botones "Cargar CSV" en Apuntes y Banco. El frontend detecta codificacion, parsea `;`, convierte fechas/horas/numeros y hace reemplazo por rango de fechas (delete min-max + insert por lotes), porque los exports nuevos no garantizan clave unica fiable.
- **Carga CLI inicial**: nuevos scripts `scripts/import_cronos.py` y `scripts/import_cronos_banco.py`, con `--dry-run`, lotes de 5000 y escritura con `SUPABASE_SERVICE_ROLE_KEY` o `--service-role-key`.
- **UI de filtros**: se unifico el selector de personal con boton de limpiar y desplegable en Programacion/Control/Actividades/Registros, y se movieron las "x" de filtros dentro del control con visibilidad segun valor.

## 8. Historial laboral: importacion e informes PDF (14/07/2026)

- **Importacion Excel de historial laboral**: nuevo SQL `supabase/tables/coordinacion_historial_laboral_import.sql` con `can_manage_coordinacion_historial_laboral` e `import_coordinacion_historial_laboral(jsonb)`. La RPC valida permisos, payload, IDs duplicados y hace upsert por `id`, devolviendo filas origen/existentes/actualizadas/insertadas. La UI marca por defecto altas nuevas y filas existentes con diferencias.
- **Configuracion de informes**: nuevo SQL `supabase/tables/historial_laboral_informes_config.sql`. Mantiene plantillas editables por `tipo_documento` (`llamamiento`, `variacion`, `subrogacion`, `otro`) y mueve la configuracion documental a `public.empresas` en lugar de una tabla separada de empresa. Si existe `empresa_documentos_config`, migra datos y la elimina.
- **Empresas**: `supabase/tables/empresas.sql` incorpora campos documentales: logo URL/data URL, firma data URL, firmante, cargo, ciudad, direccion/telefono/email/web/notas. La UI de Configuracion incluye subpestana Empresas con carga de imagen en base64 para logo y firma.
- **Panel de informes en Historial laboral**: boton `Generar informe` desde el panel de un periodo. El panel permite elegir plantilla, fecha documento, fecha comienzo, ciudad firma y actividades incluidas. Por defecto incluye todas las actividades y permite `Incluir todas` / `Quitar todas`.
- **Actividades del informe**: los puestos y la tabla de horario salen de `actividades_detalle`, filtrando actividades que se solapan con el historial laboral (`fecha_alta` a `fecha_baja`; sin baja se considera indefinido). La columna de dias traduce `1..7` a dias de la semana.
- **Reglas de documento**: fecha documento propuesta = fecha comienzo - 15 dias. La UI avisa si el movimiento parece llamamiento/variacion/subrogacion y la plantilla seleccionada no coincide. El PDF se descarga como `Personal - tipo de movimiento - YYYY-MM-DD.pdf`, manteniendo espacios y acentos.
- **Publicacion local**: cambios replicados en `publish/coordinacion/`; ultimo cache-busting aplicado `app.js?v=20260714-12`.

## 9. Revisión de julio, filtros de Registros y solapes por empresa (21/07/2026)

- **Nóminas reales de referencia**: revisados `01.pdf` (38 páginas de julio) y `Laura González Balbona.pdf` (una nómina de junio y una liquidación de julio duplicada en el primer PDF). La estructura ordinaria confirma salario base proporcional, mes natural completo pagado como 30 días, prorrata de dos extras `base × 2/12` y las deducciones habituales (CC 4,70 %, MEI 0,15 %, formación 0,10 %, desempleo generalmente 1,55 % e IRPF individual).
- **Limitaciones confirmadas del motor de nómina**: todavía no reproduce vacaciones no disfrutadas, parte proporcional de vacaciones del finiquito, absentismo, incapacidad temporal/prestación de enfermedad ni el bloque de finiquito. Tampoco aplica topes mínimos/máximos de cotización; las nóminas reales demuestran casos donde la base de Seguridad Social supera el devengado. No dar por bueno el líquido del motor para esos casos hasta implementar estas reglas.
- **Filtros de fecha de Registros**: `Desde` y `Hasta` pasan de 120 a 155 px. Se reduce el espacio reservado a la derecha y se coloca la `×` inmediatamente a la izquierda del calendario nativo, ambos dentro del control, para que la fecha completa sea visible. CSS `styles.css?v=20260721-4`.
- **Validación de solapes de Historial laboral**: un aviso solo se considera sospechoso cuando coinciden persona, puesto, intervalo y **empresa**. Periodos simultáneos en empresas distintas son pluriempleo legítimo y no muestran confirmación. Dos periodos con `empresa_id` nulo sí se consideran de la misma empresa a estos efectos.
- **Guardado individual**: `findSuspiciousHistorialOverlaps` consulta ahora `empresa_id/empresa`, e `isLegitHistorialOverlap` descarta primero las parejas de empresas distintas. El texto del aviso deja explícito que se trata del mismo puesto y la misma empresa.
- **Asignación masiva**: el mismo criterio se aplica al cambiar `fecha_alta`, `fecha_baja` o `empresa_id`. Cambiar una empresa puede convertir un pluriempleo antes legítimo en un solape sospechoso, por lo que también se comprueba antes de confirmar el lote. JS `app.js?v=20260721-6`.
- **Publicación/verificación local**: fuentes replicadas en `publish/coordinacion/` mediante `publish.ps1 -SkipConfig`; `check.ps1`, `node --check` y `git diff --check` correctos. Cambios pendientes de commit y de subida a IONOS.

---

## Estado actual

- **Git**: rama `main`, repositorio remoto `origin` en GitHub (`jrartime/CoordinacionEDP`). Cambios de Historial laboral/Informes, Empresas, Contabilidad y documentacion preparados para commit/push al cierre de la sesion.
- **Base de datos de producción**: aplicadas las migraciones anteriores (nocturnidad, estados de historial, RLS de registros), aplicado `registros_servicio_contrato_validation.sql` y confirmada la version estricta de Actividades segun la conversacion. Las RPC de facetas de Registros existen y responden en producción.
- **Web (IONOS)**: `publish/coordinacion/` **subido** al subdominio `coordinacion.edpsl.es`. En vivo.
- **Verificación**: `node --check coordinacion/app.js`, `node --check coordinacion/concilia-integrated.js`, `.\scripts\publish.ps1 -SkipConfig`, `.\scripts\check.ps1` OK.

## Pendientes / posibles siguientes pasos

- **Carpeta canonica**: `README.md` ya marca `D:\Programacion\CoordinacionEDP` como copia activa.
- **Limpieza de columnas muertas** de `registros`: `DROP COLUMN hc/hf/hm/hd/clases/horas_2` (y valorar `horas_diurnas`). Decidido "solo ocultar" por ahora.
- **Modelo de horas por apuntes, paso 2 restante**: bolsa de horas (BIN/BOUT) y panel de saldo (vista `bolsa_horas_saldo`).
- Confirmar que `registro_apuntes` está backfilled para las 341k filas (el comentario original hablaba de 436).

_(Completado: subida a IONOS y prueba logueado coordinador vs admin — OK.)_

## 10. Gestión enlazada con Personal, Historial y Registros (22/07/2026)

- **Edición de persona desde Gestión**: cuando hay una persona filtrada aparece `Ver y editar persona`. La ficha existente de Personal se reutiliza dentro de un drawer temporal (no se duplica el formulario); `Cerrar y guardar` persiste los cambios y recarga Gestión. El botón solo aparece con acceso a la pestaña Personal.
- **Historiales solapados editables**: el nombre de la persona en cada periodo funciona como enlace y abre el panel lateral existente de Historial laboral. Los cambios notificados por `CoordinacionHistorial.onChange` recargan Gestión. Se respeta el permiso de la pestaña Historial.
- **Detalle de horas**: pulsar el pivote `Horas de registros` abre un panel flotante con los registros reales de la persona y el intervalo, respetando también el filtro de empresa. Cada fila puede abrir el editor completo de Registro; al cerrarlo se recargan el pivote y el listado flotante.
- **Opciones de nómina**: el antiguo bloque `Cálculo de nómina` pasa a llamarse `Opciones nómina`. `Base de cálculo` y `Ajuste de jornada` usan el tamaño/tipografía de los filtros compactos y se apilan en la columna izquierda, reservando la derecha para futuras opciones.
- **Permisos y publicación**: los enlaces de edición comprueban las pestañas `personal`, `historial` y `registros`; los cambios están replicados en `publish/coordinacion/` con cache-busting de JS/CSS.

## 11. Historial y reversión de Registros (23/07/2026)

- **Auditoría persistente**: `supabase/tables/registros_cambios.sql` registra altas, ediciones y eliminaciones con las versiones anterior/nueva, fecha y usuario. El historial empieza a recopilar cambios cuando se aplica esta migración; no reconstruye versiones anteriores.
- **Permisos**: la lectura se limita a los contratos visibles del perfil. La RPC `revertir_registro_cambio` es `SECURITY INVOKER`, por lo que conserva el RLS de escritura de `registros`.
- **Reversión segura**: si el registro tiene una edición posterior, obliga a revertir primero el cambio más reciente para no sobrescribir trabajo nuevo.
- **Panel de Registros**: `Últimos cambios` muestra las 50 operaciones más recientes y permite abrir el editor habitual o revertir la operación.
- **Despliegue requerido**: ejecutar `supabase/tables/registros_cambios.sql` en el SQL Editor de Supabase antes de publicar la interfaz.
- **Campos obligatorios**: `supabase/tables/registros_campos_obligatorios.sql` impide nuevas altas o modificaciones sin `fecha`, `personal_id`, `puesto_id` y `funcion_id`. Usa restricciones `NOT VALID` para no bloquear el despliegue por filas históricas incompletas; la interfaz marca esos cuatro controles como obligatorios y evita vaciarlos también en edición Excel, ficha, duplicado y asignación masiva.

## 12. Nóminas persistidas: la Fase 6 y el registro laboral (23/07/2026)

- **La nómina emitida se congela**: `supabase/tables/nominas.sql` crea `nominas` (cabecera con totales y los parámetros con los que se calculó) y `nomina_lineas` (el desglose entero). A partir de la emisión la nómina se **lee de esas tablas**, así que corregir después una tarifa de convenio, un complemento o una regla del motor ya no la mueve.
- **Una nómina puede tener varios periodos, y un mes varias nóminas**: la clave de unicidad es `personal_id + empresa_id + periodo + historial_ids`. Dos contratos simultáneos son **una** nómina con dos periodos; dos vidas laborales que no se solapan son **dos** nóminas del mismo mes.
- **No es solo el recibo, es el registro laboral**. Además de las líneas se guardan:
  - `nomina_historiales`: la foto del contrato de cada periodo/puesto — convenio y sus tarifas, jornada, coeficiente, horas teóricas, modalidad de pago y ajuste realmente aplicado, flags de pluses y tipos de cotización.
  - `nomina_horas`: las horas por puesto × tipo de hora × situación, con días, número de registros y **los ids de los registros de origen**. Incluye las excluidas (CAMB/LG) marcadas, para que el registro esté completo.
  - `nomina_lineas` con `ambito`: `persona` son las líneas que suman; `puesto` es el mismo dinero explicado historial a historial. Cada línea lleva `cantidad`, `precio` y `codigo_nomina` además del detalle en prosa.
- **Cambio en el motor**: `calcular_nomina_persona` devuelve ahora `cantidad` y `precio` (antes se perdían al agregar). Hubo que **dropear y recrear la función**: no se puede cambiar el tipo de retorno con `create or replace`. Los importes no varían. Al agregar entre puestos la cantidad se suma pero el precio solo se conserva si todos coinciden.
- **Editar conceptos**: `emitir_nomina` acepta `p_lineas jsonb`; esas líneas sustituyen a las del motor y la nómina queda marcada `editada`. El expediente se congela igual — lo trabajado no se edita, solo lo que se paga por ello. Las filas de desglose (`detalle_de`) no entran en el editor.
- **Reemitir y anular**: emitir sobre un periodo que ya tiene nómina viva da error salvo que se pida reemplazar; entonces la anterior queda `anulada` y la nueva la referencia con `sustituye_a`. Anular nunca borra: conserva el desglose como histórico.
- **UI de Gestión**: botones `Emitir nómina` y `Editar nómina` en la tarjeta del total; bloque `Nóminas emitidas` donde cada una despliega el recibo congelado y, debajo, el expediente por periodo, con `Editar` y `Anular`. Todo limitado a admin, igual que la RLS de las cuatro tablas.
- **Contador de horas**: el `Total:` del pivote pasa a `Total: 145,5 h de 140,8 h teóricas`. Las teóricas vienen de `get_gestion_horas_teoricas`, que suma `horas_teoricas_jornada` del tramo de cada periodo que solape el rango.
- **Despliegue requerido**: ejecutar `supabase/tables/nominas.sql` y `supabase/tables/nomina_calculo_persona.sql` en el SQL Editor de Supabase. Ya están aplicados en el proyecto real; el fichero es la copia de referencia.

## 13. Fase 7: recibo PDF y listado mensual de nóminas (25/07/2026)

- **Recibo individual en PDF**: botón `PDF` en cada nómina emitida (`exportNominaEmitidaPdf`). Reutiliza la config documental de `empresas` (logo, firmante, pies), igual que los informes de Historial laboral. Cabecera de empresa, recuadro de trabajador (DNI, nº S.S. desde `personal_confidencial`, grupo cotización, puesto, convenio del historial predominante), tabla de devengos (concepto/cantidad/precio/importe), tabla de deducciones (base/%/importe), líquido, bases de cotización y firmas.
- **Listado de nóminas del mes**: bloque nuevo en Gestión, transversal a todas las personas (no depende del filtro de persona; solo admin). Filtros mes/año/empresa/incluir-anuladas. Muestra una **matriz persona × concepto** (columna por concepto ordenada por `orden`, primera columna fija, totales al pie) y el **detalle apilado** de cada recibo. Exporta a **Excel** (Resumen = matriz + Detalle = formato largo) y **PDF** (resumen de totales + detalle por nómina).
- **Fuente de datos**: `get_nominas_listado(ejercicio, mes, empresa_id, incluir_anuladas)` devuelve **los dos ámbitos** de líneas (`persona`, que suma, y `puesto`, el desglose por contrato con su `historial_id` y `puesto` resueltos) con la cabecera denormalizada, para armar la matriz en cliente **sin toparse con el tope de 1000 filas de PostgREST** (una nómina truncada sería un error grave). `buildGestionNominaListado` los separa: mezclarlos duplicaría cada importe. Filtra por las columnas generadas `ejercicio`/`mes`.
- **Todo el detalle en los tres formatos**: salen todos los conceptos, sin filtrar. Las **subfilas del prorrateo** (`detalle_de`) no son columna de la matriz (su padre ya lleva la suma y se contaría dos veces), pero aparecen anidadas en el panel, indentadas en el PDF y en la hoja Detalle del Excel con columnas propias «Importe subfila» y «Subfila de». El **desglose por puesto** va en la hoja «Por puesto» del Excel y en el PDF, y solo se imprime cuando la nómina junta dos contratos.
- **Despliegue requerido**: ejecutar `supabase/tables/nominas.sql` (incluye `get_nominas_listado`) y `supabase/tables/nomina_calculo.sql` (contador `get_gestion_horas_teoricas` de la sesión anterior) en el SQL Editor. Ya aplicados en el proyecto real.

## 13. Resumen de periodo y simplificacion del editor de Registros (23/07/2026)

- **Resumen condicionado por filtros**: cuando Registros tiene una persona y las dos fechas seleccionadas, se muestra entre el contador de filas y la previsualizacion un resumen compacto de `Horas`, `HC`, `HFest`, `HMon`, `PNR`, `Noct` y `Total`.
- **Horas teoricas**: debajo del resumen se presenta la jornada teorica correspondiente a los historiales laborales que solapan el intervalo. El calculo reutiliza `get_gestion_horas_teoricas`; si falta alguno de los tres filtros, el resumen permanece oculto.
- **Panel lateral simplificado**: se ocultan `categoria_id`, `hc`, `hf`, `hm`, `horas_diurnas`, `clases`, `horas_2` y `anio`. El cambio es solo de presentacion: no elimina columnas, no altera informes ni calculos y al duplicar se conservan los valores originales.
- **Publicacion**: fuentes y copia de `publish/coordinacion/` sincronizadas; cache-busting de JavaScript en `app.js?v=20260723-12`.

## 14. Orden y escala comun de formularios en paneles (24/07/2026)

- **Editor de Registro**: se oculta el `id`, ya visible en el titulo. El formulario queda ordenado así: `Personal | Fecha | Actividad`; `Empresa | Contrato | Servicio`; `Sustituto | Sustituye a registro | Sustitucion`; `Instalacion | Puesto`; `Funcion | Modalidad`; `Inicio | Fin | Horas`; `HD | Bolsa de horas | H. nocturnas`; `Facturar | Abonar | Tipo hora | Situacion`; `Nota`; `Observacion`; y, al final, `Control | Factura`. En movil vuelve a una sola columna.
- **Titular derivado**: `titular_personal_id` se oculta en el formulario por redundante, pero no se marca para eliminar. La vista lo deriva de `sustituye_registro_id` y el frontend lo usa en la gestion, descripcion y resaltado de sustituciones.
- **Escala visual comun**: la comparacion con las reglas finales de los filtros compactos de Registros fija etiquetas a `0.72rem` y controles a `0.74rem`, con tipografia heredada, altura de 28 px y padding de 3 x 6 px. El criterio se aplica a `detail-drawer`, `side-panel`, `report-panel` y `summary-panel`, sin agrandar checkbox ni radio.
- **Listas multiples**: los selectores duales de asignacion quedan excluidos de la altura compacta. Conservan 320 px para mostrar simultaneamente el personal o las instalaciones disponibles/asignadas.
- **Doble clic en Contratos**: asignar o retirar personal/instalaciones ya no recarga toda la gestion de Contratos. Tras confirmar la escritura en Supabase se actualiza el estado local y se repintan solo las listas, evitando saltos de scroll, seleccion y movimientos aparentes de otra fila.
- **Version de recursos**: `app.js` y `styles.css` pasan a `20260724-4`; `concilia-integrated.css` permanece en `20260724-2`.

## 15. Asignacion y borrado masivo con seleccion obligatoria (24/07/2026)

- **Nombre comun**: los bloques de Registros, Actividades e Historial laboral pasan a llamarse `Asignacion/borrado masivo`.
- **Seleccion explicita**: Aplicar y Borrar solo se habilitan después de pulsar Seleccionar y marcar filas mediante los ticks. El valor actual puede servir de contexto o filtro, pero nunca vuelve a convertir todas las coincidencias en destino implicito.
- **Borrado en los tres modulos**: Registros conserva su borrado existente; Historial laboral elimina los periodos marcados de `historiales_laborales`; Actividades elimina de `actividades`. Los tres muestran confirmacion con el numero exacto de filas.
- **Ayuda visible**: cada panel explica al desplegarse la secuencia Seleccionar, marcar ticks y Aplicar/Borrar. Los botones están en la misma fila que Campo, Valor actual y Nuevo valor.
- **Columna de ticks temporal**: cerrar cualquiera de los tres desplegables cancela su selección y oculta la columna. Tras aplicar correctamente una asignación también se limpia, de modo que cada operación exige volver a pulsar Seleccionar. La selección propia de Generación de registros en Actividades se conserva porque ese flujo también necesita marcar actividades.
- **Version de recursos**: `app.js` pasa a `20260724-6`, `concilia-integrated.js` a `20260724-2` y `styles.css` permanece en `20260724-5`.

## 16. Edicion por pulsacion de fila en Actividades y Contratos (24/07/2026)

- **Mismo patrón que Registros**: una pulsación sobre cualquier zona no interactiva de la fila abre el panel de edición de Actividades o Contratos.
- **Sin botón redundante**: Actividades elimina su última columna de acciones y Contratos convierte el nombre-botón en texto normal.
- **Estado y accesibilidad**: la fila abierta queda resaltada; todas las filas editables tienen foco y responden a `Enter` o barra espaciadora. Los ticks y demás controles interactivos mantienen su acción propia y no abren el editor.
- **Version de recursos**: `app.js` pasa a `20260724-7`, `concilia-integrated.js` y `concilia-integrated.css` a `20260724-3`, y `styles.css` a `20260724-6`.

## 17. Llamamientos gestionados exclusivamente desde Historial laboral (24/07/2026)

- **Actividades simplificada**: se retiran `llamamiento_enviado` y `respuesta_llamamiento` de los formularios de alta/edición, del listado, de la ordenación y de la asignación/borrado masivo.
- **Históricos preservados**: las columnas no se eliminan de la base de datos. Tampoco se incluyen en el payload al guardar una actividad, por lo que una edición no las pone a `false`/`null` ni altera valores antiguos.
- **Historial laboral sin cambios**: el tipo documental `llamamiento` y sus plantillas permanecen disponibles, porque son el mecanismo vigente de seguimiento.
- **Listado**: la tabla de Actividades pasa de seis a cinco columnas de datos y reduce su ancho mínimo de 980 a 820 px.
- **Version de recursos**: `concilia-integrated.js` y `concilia-integrated.css` pasan a `20260724-4`; el resto mantiene su versión.

## 18. Restauracion de la cuadricula del panel de Historial laboral (24/07/2026)

- **Causa**: el formulario de Historial compartía accidentalmente `records-detail-form`. La cuadrícula explícita de 12 columnas creada para ordenar el editor de Registros se aplicaba también aquí y comprimía cada campo en una sola columna.
- **Corrección**: Historial usa su propia clase `historial-detail-form` y recupera la cuadrícula declarada `cols-2`: dos campos legibles por fila, con Observaciones y Notas a ancho completo.
- **Sin cambios funcionales**: no se modifican campos, cálculos, guardado ni tamaños compactos comunes; el ajuste es únicamente de disposición.

## 14. Cotización por concepto y complementos a mano (25/07/2026)

- **A qué cotiza cada concepto**: columna `cotiza_en` en `nomina_complementos_catalogo` (`comunes`, `mei`, `desempleo`, `formacion`, `irpf`). Todas marcadas por defecto; **array vacío = concepto exento**. Se edita en Configuración → Complementos y pluses.
- **Cambio de fondo en el motor**: las bases ya no se calculan como «bruto menos excepciones» con filtros por el nombre del concepto, sino **sumando concepto a concepto** según su `cotiza_en`. Lo que no es complemento del catálogo (salario base, pluses de convenio, disponibilidad, horas) cotiza por todo, igual que antes, así que **ninguna nómina cambia de importe**; el plus de transporte lee su fila por `codigo_nomina = 398`. Cada línea congela su `cotiza_en` en `nomina_lineas`.
- **Complementos añadidos a mano**: tercera columna del panel de opciones de nómina — desplegable de complemento + importe, que se suma al bruto de esa nómina sin tocar la ficha de la persona. Si ya lo tiene asignado, se suman los dos. Van en `p_complementos_extra` y se guardan en `nominas.complementos_extra` para poder reproducir el cálculo.
- **Hallazgo sobre el concepto 199 (parte proporcional de vacaciones)**: en la nómina real de julio de 2026 el finiquito imprime una línea `COTIZACION FORMACION 1,65`, que **no es formación sino desempleo (1,55) + formación (0,10) fusionados**. El 199 sí cotiza a desempleo: con esa lectura el total a deducir da 64,60 € y el líquido 690,29 €, que son los de la nómina; excluyendo el desempleo darían 63,02 € y 691,87 €. Queda configurado con las cinco casillas marcadas.
- **Sin resolver de esa nómina**: la base de cotización del tramo del 199 es 101,70 € mientras devenga 95,00 € (6,70 € que cotizan sin devengarse, como la prorrata de pagas extra). No se ha podido deducir la regla con una sola nómina.
- **Prorrata de pagas extra, fórmula exacta del programa de nóminas** (aportada por el usuario): `P.P. extras = nº_extras × REDONDEAR(concepto × 8,333%; 2)`. El tipo es **8,333 % exacto, no 1/12**, y **se redondea una paga antes de multiplicar**. Nueva función `prorrata_pagas_extra(importe, extras)`. Contrastado con la nómina de Ainhoa: 565,63 × 2 extras da 94,26 en la nómina; la fórmula anterior daba 94,27 y con 1/12 exacto saldría 94,28. **Los cálculos en vivo se mueven algún céntimo** (Jaime, junio: bruto 2.418,91 → 2.418,90); las nóminas ya emitidas no cambian, están congeladas.
- **Despliegue requerido**: ejecutar `supabase/tables/nomina_complementos.sql`, `personal_complementos.sql`, `nomina_calculo_persona.sql` y `nominas.sql`. Ya aplicados en el proyecto real.

## 15. Registros de montaje desde Eventos (26/07/2026)

- **Zona «Generación de registros» en Eventos**, solo admin, con el mismo patrón que la de Actividades: botón de selección, ticks por evento, «seleccionar todos» y resumen. Cada persona asignada a un paso del cronograma genera **un registro**.
- **Reglas fijas**: tipo de hora **MONT** (3) y situación **NORM** (1), como pidió el usuario. Función **Oficial de 1ª** (20), que es la que llevan ~805 de los ~813 registros de montaje ya existentes en 2026.
- **Puesto**: lo elige quien genera, en un desplegable del panel (decisión del usuario). Determina la tarifa de montaje en la nómina.
- **Horas**: del paso del cronograma, salvo que esa persona tenga horario propio en el paso, que manda (hay 18 casos así de 275 asignaciones). Un turno que cruza medianoche cuenta hasta el día siguiente, no en negativo.
- **Empresa**: del historial laboral vigente de la persona ese día. Sin ella el registro no entraría en su nómina (el motor cruza por empresa), así que esas asignaciones **se omiten y se avisa de quiénes son** en vez de crear filas que fallarían en silencio.
- **Idempotencia y trazabilidad**: columna nueva `registros.evento_asignacion_id` → `eventos_cronograma_personal`, con `on delete set null` (borrar la planificación no borra las horas trabajadas). Regenerar no duplica.
- **Despliegue requerido**: ejecutar `supabase/tables/registros_evento_asignacion.sql`. Ya aplicado en el proyecto real.

## 16. Días de nómina en base 30 real (26/07/2026)

- **Regla aportada por el usuario**: cuando un mes se parte en varios tramos por una variación a mitad de mes, los tramos deben **sumar 30**, no los días naturales. Caso de Adrián Domínguez en julio de 2026: variación el día 15 → **14 días** (1–14) + **16 días** (15–31), no 14 + 17.
- **Implementación** en `dias_nomina` (`nomina_calculo.sql`): por cada mes del periodo, el día inicial es el día natural topado a 30, y el día final es **30 si el tramo llega al último día del mes** (sea 28, 29, 30 o 31) o el día natural si no. Días = final − inicial + 1.
- **Corrige dos errores de signo contrario**: en meses de 31 días el segundo tramo cobraba **un día de más**; en febrero, **dos de menos** (del 15 al 28 daba 14, y el mes sumaba 28 en vez de 30).
- **Un mes natural completo sigue dando 30**, así que los cálculos de mes entero **no cambian**: verificado que Jaime (junio), Ainhoa (julio) y la persona 1250 (junio) dan exactamente lo de antes.
- **Alcance del cambio en producción**: 119 tramos de 106 personas a lo largo de 2026 (114 en meses de 31 días, 5 en febrero). Las nóminas ya emitidas no se mueven: están congeladas.
- Ejemplo verificado: Adrián Domínguez, julio 2026 → salario base 392,02 (14/30 al coef. 0,688) + 407,00 (16/30 al coef. 0,625) = **799,02**. Antes salían 824,46 por contar 17 días en el segundo tramo.

## 17. Horas nocturnas automáticas en Registros (27/07/2026)

- **Problema detectado**: en julio de 2026, 54 registros de 6 personas (33,5 h) tenían turno dentro de la franja nocturna del contrato pero `horas_nocturnas` a 0. Cada vía que crea registros calculaba el plus en el navegador con un mapa de contratos cargado en cliente; si ese mapa no estaba disponible se enviaba un 0 explícito. Se veía incluso dentro de la misma persona y actividad (Ezequiel: 15 registros con plus y 7 sin él).
- **Solución**: el cálculo pasa a la base. `calcular_horas_nocturnas_registro(...)` cruza el horario con la franja del contrato, y el trigger `trg_registro_horas_nocturnas` lo aplica en **cualquier** vía: generación desde Actividades, generación desde Eventos, alta a mano, edición tipo Excel, asignación masiva, sustituciones y cambio de situación. Fuente: `supabase/tables/registros_horas_nocturnas.sql`.
- **Convenio del campo**: `null` = «calcúlalo tú» (lo que envía ahora el frontend); un valor distinto del anterior = lo teclea quien edita y se respeta; un valor igual pero con el horario, contrato, situación o tipo de hora cambiados = se recalcula. **La importación histórica trae el valor del parte y no se pisa.**
- **Solo se paga la noche que se trabaja**: situación NORM o SUST, o FEST con hora FTRAB, y tipo de hora productivo. En vacaciones, IT, permisos, bolsa o cambio de actividad el 0 es correcto — de las ~102 h que parecían faltar en julio, 68 eran de gente que no trabajaba.
- **Frontend**: se quitó el cálculo en cliente de los tres sitios que lo hacían (`buildRecordsForActivity`, `withRecordSituacionSideEffects` y la asignación masiva, que además ya no necesita agrupar por nocturnas). Delegan enviando `null`.
- **Recalculado**: los 54 registros de julio, con copia previa en `registros_nocturnas_backup_20260727` (tabla borrada el 07/08/2026 tras un aviso del linter de seguridad de Supabase por no tener RLS; ya no hacía falta para revertir).
- **Pendiente sin aplicar**: abril (14 registros, 9,5 h) y mayo (3, 3 h) también tienen turnos nocturnos sin plus, pero vienen del parte importado, donde el 0 puede ser el dato bueno. No tocar sin confirmar.
- **Ojo**: el plus de la **nómina** se paga por `historiales_laborales.tiene_nocturnidad`, no por el flag del contrato. Rellenar las horas del registro no basta si la persona no lo tiene marcado (Alba Queipo lo tiene nulo, Enrique Gutiérrez en `false`).

## 18. Alta a mitad de mes: días reales (27/07/2026)

- **Matiz sobre la regla del punto 16**: la base 30 solo aplica cuando la persona tiene el mes **cubierto desde el día 1**. Si **entra con el mes ya empezado se cuentan sus días reales**, y una variación reparte ese total.
- Casos reales de julio de 2026 (31 días naturales):
  - **Adrián Domínguez**, de alta todo el mes con variación el 15 → 14 + **16** = 30 (base 30).
  - **Sergio García Méndez**, alta el 13 con variación el 15 → 2 + **17** = 19 (días reales). Antes el segundo tramo daba 16 y se perdía un día.
- **Implementación**: `dias_nomina(desde, hasta, p_mes_completo)` — el tercer parámetro dice si viene cubierta desde el día 1, y lo resuelve `tiene_alta_continua_desde_inicio_mes(personal_id, fecha, empresa_id)`, que comprueba que **no haya ningún hueco** entre el día 1 y el inicio del tramo. Se acota por empresa: dos altas en empresas distintas son dos nóminas y no se encadenan.
- El criterio del hueco es lo que separa los dos casos: el tramo del 15 de Adrián viene precedido sin interrupción por el del 1–14; el de Sergio arranca de un alta del 13, con el 3–12 sin cobertura (aunque tenga otro periodo del 1 al 2).
- **Se eliminó la firma `dias_nomina(date, date)`**: conservaba la lógica anterior y, conviviendo con la nueva de tres argumentos, cualquier llamada de dos habría ido a ella.
- **Alcance**: 214 tramos de 158 personas a lo largo de 2026 recuperan 87 días en total. Los meses completos no cambian: verificado que Jaime, Ainhoa, la persona 1250 y el propio Adrián siguen idénticos.

## 19. Seguimiento visual de nóminas en Gestión (27/07/2026)

- La tabla **Historiales laborales solapados** incorpora el estado de nómina de cada periodo mediante el enlace persistente `nomina_historiales.historial_id`; no intenta deducirlo por nombre, puesto o importes.
- La cobertura se calcula sobre el tramo efectivo del historial dentro del filtro de Gestión y fusiona los intervalos de todas sus nóminas vigentes: **Realizada** si no quedan huecos, **Parcial** si solo cubren una parte y **Pendiente** si no hay ninguna. Las nóminas anuladas quedan fuera.
- Presentación: realizadas en amarillo fosforito, parciales en amarillo suave y pendientes en rojo suave. El contador resume los tres estados y el tooltip indica ids, periodos y fecha de emisión.
- La consulta es solo para administradores, igual que las RLS de nóminas. Si no hay acceso o falla el cruce, la tabla conserva su funcionamiento habitual y no muestra estados engañosos.
- El panel de cálculo también avisa de **horas en puestos sin historial coincidente**: HCOMP/MONT con alta se pagan a la tarifa del puesto; horas normales o registros sin ningún alta quedan señalados para revisión.

## 19. Horas en un puesto sin historial (27/07/2026)

- **Problema**: `calcular_nomina_devengos` filtra los registros por `r.puesto_id = h.puesto_id`, así que las horas hechas en un puesto que la persona no tiene contratado no las recogía ningún historial y se perdían sin avisar. Caso real: **Miguel Antonio Rodríguez**, 5 horas complementarias como socorrista teniendo contrato de monitor, no figuraban en su nómina de julio.
- **Función nueva** `get_horas_sin_historial(personal_id, desde, hasta, empresa_id, historial_ids)` (`supabase/tables/registros_horas_sin_historial.sql`), que las localiza y marca además los días en que la persona **no tiene ningún alta**.
- **Decisión del usuario sobre qué se paga**:
  - **HCOMP y MONT**: se pagan, a la **tarifa del puesto donde se hicieron**, en líneas propias de orden 200+ («Horas complementarias de otro puesto» / «Montaje de otro puesto», códigos 67 y 60). Miguel cobra ya sus 5 h × 9,76 € = **48,80 €**.
  - **REG**: **no** se pagan solas. Son jornada y su salario base ya se cobra por el historial; sumarlas sería pagarla dos veces.
- **Aviso en Gestión**: dos bloques distintos — uno informativo con las horas que sí se han recogido, y otro de alerta con las que quedan fuera (REG y días sin ningún alta), para corregir el puesto del registro o crear el periodo que falta.
- **Alcance en julio de 2026**: 97,5 h HCOMP y 195 h MONT que ahora se pagan; 419,5 h REG y **1.271 h de 10 personas sin ningún historial** que solo se avisan. Muchos casos REG tienen pinta de puesto mal elegido: «Conc. Centro Coord» frente a «Conc. Coordiación», «Coordinación Contrato» frente a «Coordinación Servicio».
- Verificado que las nóminas ya validadas (Jaime, Ainhoa, Adrián, persona 1250) no cambian.
- **Despliegue requerido**: `registros_horas_sin_historial.sql`, `nomina_calculo_persona.sql` y `nominas.sql`. Ya aplicados.

## 20. La nómina manual ya no se come los conceptos del puesto (28/07/2026)

- **Problema**: el importe manual sustituía **todos** los devengos del puesto, no solo el salario base. Montaje, horas complementarias, plus de disponibilidad, nocturnidad, festivo trabajado y descuento por absentismo desaparecían sin figurar en ninguna lista. Caso real: **Denilson Santiago** perdía **439,84 € de montaje** al fijarle un importe manual de 1.200 €.
- **Ahora se pagan aparte por defecto**. La lista «Complementos y pluses incluidos» los muestra uno a uno con su importe; **marcar uno significa «ya va dentro del importe manual»** y entonces no se suma — el mismo criterio que ya tenían los complementos de la persona y el plus de transporte.
- **Decisión del usuario**: desmarcados por defecto (se pagan aparte) y con **todos** los conceptos del puesto, no solo los tres de horas.
- **Piezas**: `get_conceptos_puesto_nomina(...)` (`supabase/tables/nomina_conceptos_puesto.sql`) alimenta la lista y el motor; `p_manual_conceptos_dentro text[]` en `calcular_nomina_persona` y `emitir_nomina`; se congela en `nominas.manual_conceptos_dentro`. En el frontend los conceptos llevan la clave con prefijo `concepto:` para distinguirlos de los complementos, cuya clave es el id de la asignación.
- **Ojo, esto cambia importes**: hay **153 nóminas ya emitidas** (no se mueven, están congeladas), pero **si se reemite una manual el resultado subirá**. Las más afectadas: Carmen Logedo y Daniel Sánchez (+175,88 € cada una), Jennifer Iniesta (+62,76 €), Marina Segovia (+42,27 €) y Andrea Estrada (+25,13 €).
- **Se retiraron las firmas anteriores** de `calcular_nomina_persona` y `emitir_nomina`: conservaban el comportamiento viejo y habrían competido con las nuevas.
- **Despliegue requerido**: `nomina_conceptos_puesto.sql`, `nomina_calculo_persona.sql` y `nominas.sql`. Ya aplicados.

## 21. Gestión compacta y Control personal masivo (28/07/2026)

- **Gestión — historiales y horas**: los dos listados superiores quedan limitados a la cabecera más diez filas con scroll interno. El ajustador global de altura excluye expresamente `.gestion-table-wrapper` para no sobrescribir el límite con estilos en línea. El panel de historiales es más ancho, su botón Editar es más pequeño y todas sus cabeceras son ordenables. La ordenación es acumulativa: el último campo es el principal y los anteriores desempatan conservando su dirección.
- **Listado mensual de nóminas**: todo el bloque es plegable y no consulta nada cerrado. Al abrir carga automáticamente; se eliminó `Ver listado`. Los filtros por mes/año, empresa, anuladas, emisión desde/hasta y personal múltiple son reactivos. El catálogo de personas solo contiene quienes tienen nómina bajo los demás filtros. El detalle apilado por nómina también es plegable.
- **Límite de PostgREST**: `get_nominas_listado` devuelve líneas, por lo que 1.000 filas eran solo unas 65 nóminas. `fetchGestionNominaListadoRows` pagina el RPC hasta recuperar el mes completo. Los cambios de emisión/personal se resuelven sobre una caché del mes y las exportaciones respetan el resultado filtrado.
- **Control personal**: se retiró la antigua zona `Opciones de borrado` y la acción `Borrar registros filtrados`. El nuevo panel `Asignación/borrado masivo` separa responsabilidades: `Aplicar` busca en todos los registros de los filtros activos el `Valor actual` del campo y asigna el `Nuevo valor`; el contador anticipa las coincidencias y la actualización se trocea en lotes de 500 ids. Para Personal se actualizan nombre y DNI juntos. `Borrar seleccionados` sigue exigiendo ticks explícitos.
- **Informes de Historial laboral**: el cajón del generador usa hasta 1.120 px y una rejilla real de dos columnas; a 720 px pasa a una columna. Evita que las clases compartidas con el editor de Registros lo limiten a 640 px.

## Notas de entorno / convenciones

- **Instalaciones activas (06/08/2026)**: el catálogo se gestiona desde Configuración y `activo = false` retira la instalación de los selectores de Registros y de sus nuevos valores masivos, conservando referencias históricas. La escritura está protegida por RLS de administrador. Para habilitarla en Supabase debe aplicarse `supabase/policies/instalaciones_write.sql` (o volver a aplicar `master_tables_write.sql`).

- **Acciones de paneles**: cabecera fija para herramientas y cierre; pie fijo para eliminar/archivar, descartar y guardar/confirmar. `coordinacion/icons.svg` contiene el catálogo común y `decorateStaticActionButtons` aplica iconos también a botones generados dinámicamente.

- Sin framework de build; JS vanilla. `index.html` carga solo `app.js` + `concilia-integrated.js` (los `coordinacion/modules/*.js` son un refactor **no conectado / código muerto**).
- Versionado de assets con `?v=YYYYMMDD-N` (bumpear al editar JS/CSS).
- Despliegue: editar en fuentes → `.\scripts\publish.ps1 -SkipConfig` → subir `publish/<app>/` a IONOS.
- El usuario commitea directo a `main`. Responder siempre en español.
