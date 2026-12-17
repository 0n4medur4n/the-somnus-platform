# Morpheo Kids · Embudo de cribado pediátrico

**0.4.0-draft · 17 diciembre 2026 · The Somnus**  
Especificación para desarrollo y revisión pediátrica. Derivada de Morpheo_Kids_Protocolo_Embudo_v02.pdf. Configuración hermana en Morpheo_Kids_v04.json. Ambos archivos forman una unidad. La versión 0.4 incorpora decisiones de implementación pendientes de aprobación.

## Encargo para el agente de código

Lee ambos archivos completos. Inspecciona primero las instrucciones del repositorio, el servicio morpheo-service, sus contratos de sesión, catálogo de preguntas, persistencia, permisos, traducciones y pruebas. Reutiliza sus convenciones. Implementa Kids como módulo separado detrás de una bandera desactivada. No modifiques el comportamiento de adultos ni conectes Kids a terapia adulta. Si una regla queda ambigua, documenta el caso y devuelve revisión pendiente. No inventes umbrales.

1. Añade un cargador versionado y un esquema estricto para el JSON. Rechaza duplicados, referencias inexistentes, ciclos, operadores desconocidos, intervalos solapados y versiones incompatibles. Fija la versión y hash al crear sesión.
2. Implementa funciones puras validateAnswer, evaluateRules, nextQuestion, resolvePriority, buildFamilySummary y summarizeDiary. Sin red, LLM ni reloj implícito. Inyecta fecha local y zona horaria. Expón el flujo con los mecanismos existentes del servicio.
3. Admite guardar, reanudar, corregir y cancelar. Controla concurrencia con revisión de sesión e idempotencia por evento. Recalcula desde las respuestas vigentes antes de emitir cada mensaje. Conserva auditoría de las correcciones y excluye respuestas que ya no apliquen.
4. Genera pruebas unitarias, de integración y regresión de adultos. Devuelve lista de archivos, decisiones pendientes, comandos y resultados reales. No actives producción ni anuncies validación médica.

## Secuencia de la entrevista

Cada globo equivale a un grupo ordenado de IDs en groups. Lee questions[id].prompt literalmente al tutor, de una en una. Las variantes por meses sustituyen el texto base. No repitas una respuesta confirmada, incluso si su ID aparece en dos grupos. Las preguntas son redacción propuesta para el producto inspirada en los dominios. No son versiones oficiales de BISQ, BISQ-R ni BEARS.

```mermaid
flowchart TD
 A["F0 · Seguridad, edad y tutor"] --> B{"¿Se puede continuar?"}
 B -->|Peligro| X["U0 o U1 · Detener y orientar"]
 B -->|Sin autorización o edad| Y["Bloquear y aclarar"]
 B -->|216 meses o más| Z["Adultos con autorización propia"]
 B -->|Menor elegible| C{"Edad en meses"}
 C -->|0 a 11| L["L · Alimentación y entorno"]
 L --> I["BISQ adaptado"]
 C -->|12 a 29| I
 C -->|30 a 215| J["BEARS adaptado"]
 I --> K["COMMON · Señales cruzadas"]
 J --> K
 K --> HAB["Hábitos y entorno en todos los casos"]
 HAB --> S{"¿Alguna señal?"}
 S -->|Sí| D["EXPAND · Ofrecer diario de 15 días"]
 D --> R["Explorar todas las rutas activas"]
 S -->|Desconocido| U["Aclarar o registrar UX"]
 S -->|No| ACT["ACTION · Revisar medidas y apoyos"]
 ACT --> F["END · Protección y confirmación"]
 U --> ACT
 R --> ACT
 F --> P["Prioridad, datos pendientes y plan"]
 P -->|Diario aceptado| V["Día 15 · Revisión y nueva evaluación"]
```

**En cualquier punto** vuelve a evaluar el peligro, incluso en relato libre, diario y correcciones. Un aviso explícito de emergencia prevalece incluso sin edad. Si el lenguaje sugiere peligro y es ambiguo, interrumpe para comprobar seguridad con una pregunta directa y solicita intervención humana si no puede aclararse. No deduzcas un negativo de texto libre. Si hay peligro actual, muestra U0. La interfaz debe ofrecer acceso permanente a ayuda urgente.

### Cómo resolver cada respuesta

- danger y today se preguntan primero. U0 detiene inmediatamente. U1 detiene la entrevista ordinaria y recomienda atención hoy. Si la seguridad inicial es desconocida, aclarar antes de seguir o cerrar UX. Si el peligro es inminente, U0 prevalece sobre U1. Ante harm o riesgo nuevo, volver a comprobar danger inmediatamente. Si es el propio cuidador quien representa peligro, activar el circuito humano de protección sin remitirle confidencias.
- Edad en meses cumplidos, sin redondear. Si se indican años y meses usar 12 × años + meses restantes. Sin edad fiable, UX. Desde 216 meses salir a adultos. Para menores exigir autenticación, representación y consentimiento verificados por el servicio además de guardian=true. No entrevistar directamente al menor. Antes de autorización no guardar historia clínica ni identificadores.
- En cada grupo, avanzar al siguiente ID aplicable tras registrar respuesta. Un sí abre todas las ramas relacionadas. Un no continúa. Si falta un dato, aclarar una vez con «¿Puedes confirmar este dato o prefieres dejarlo pendiente?». Si sigue sin aclararse, conservar estado. No crear bucles. En END mostrar resumen antes de confirm. Si responde no, preguntar «¿Qué dato quieres corregir?», editar y recomputar. Si no se confirma, conservar borrador y avisos, sin emitir informe confirmado.
- A los menores de 12 meses preguntar L siempre. Ante unsafe mostrar la instrucción inmediata aunque se ofrezca diario. No retirar tomas ni imponer horarios. De 0 a 3 meses evitar etiquetas automáticas de insomnio, interpretar desarrollo y alimentación. Ante prematuridad o desarrollo atípico, registrar edad corregida si consta y derivar la interpretación normativa a pediatría. No sustituir automáticamente la edad cronológica.
- BEARS usa variante preescolar 30–71, base 72–155 y adolescente 156–215 meses. B abre I, E abre D, A abre I y, si hay conductas, N. R de regularidad abre H. S abre R respiratoria. No sumar puntos.
- Bifurcación después de COMMON. Si screen es verdadero, ofrecer el diario en EXPAND y completar todas las ramas verdaderas en route_order. Si es falso pasar a ACTION y END. Si se desconoce, aclarar y recalcular, conservar UX si persiste. Priorizar R y D cuando haya riesgo. Emitir U2 o U3 en cuanto proceda aunque el usuario abandone. Nunca bloquear atención por el diario.
- Si solo legacy resulta positivo, se propone ampliar y ofrecer diario por precaución, registrándolo aparte. Es una ampliación de v0.2. Una preocupación por sí sola puede abrir I para aclarar y no prueba insomnio. No interpretar automáticamente ayuda parental o tomas como enfermedad.

## Contrato de evaluación

Cada respuesta contiene question_id, status, value, unit, source, observed_at, window, session_revision y reason si no aplica. Solo known admite valor. Admitir 0 y false. Los tipos separados por barra vertical son enumeraciones con esos códigos. bool es booleano, min son minutos enteros de 0 a 1440, number es promedio finito no negativo, int:min:max es entero inclusivo, clock es HH:mm local y text es texto limitado y escapado. Usar una noche habitual de las últimas dos semanas como ventana propia de la entrevista. Guardar si fue atípica. No presentar esa ventana como validación del instrumento.

Las expresiones son arrays prefijos. El primer elemento es el operador. Los operandos de texto son referencias a preguntas o a derived, excepto el valor literal derecho de eq. Una cadena aislada como legs es una referencia. Evaluar por dependencias, sin eval. Los grupos anteriores al que se está completando no se vuelven a preguntar salvo correcciones o seguridad.

| Operador | Comportamiento |
|---|---|
| any, all | OR y AND de tres estados. Verdadero domina en OR, falso domina en AND. En los demás casos propagar desconocido si existe. |
| eq, ge, gt, lt | Igualdad estricta, mayor o igual, mayor y menor. Desconocido se propaga. |
| sum | Suma minutos conocidos. Si el total supera 1440 pedir corrección. |
| scope | Mes inicial, mes final inclusivos y expresión. Fuera de edad devuelve NA. |
| outside_age | Compara total con hours_inclusive en horas × 60. Igualdad incluida. |
| above_p90 | Busca fila de mes exacto y columna por ID. Solo activa si supera estrictamente el valor. |

NA significa inaplicable y se omite en agregados. Si todos son NA, devolver NA. Las comparaciones con NA devuelven NA. Las preguntas de grupos excluidos por edad son NA. Los datos no preguntados de grupos aplicables son desconocidos. No convertir unknown, declined o not_observed en false. Ignorar BISQ_flag y fragment fuera de BISQ, BEARS_flag fuera de BEARS. snore sigue siendo común. No usar dependencias de ramas que no se abrieron para decidir el cribado inicial.

**Referencias.** Desactivar comparaciones automáticas de duración y fragmentación antes de 4 meses, ante prematuridad o desarrollo atípico, con definiciones incompatibles o sin nodo exacto de P90. Devolver NA con motivo y conservar señales clínicas. La duración recomendada sí usa intervalos completos. Sin referencia por prematuridad o desarrollo, pedir revisión profesional antes de U4. No interpolar. Comparar sueño efectivo nocturno más siestas con horas recomendadas. El anexo duration_proxy del PDF usa tiempo en cama más siestas, con P10/P90 aproximados. Se conserva desactivado y nunca se aplica a sueño efectivo. legacy reproduce los tres cortes históricos únicamente con datos comparables y de 5 a 29 meses. Si no hay equivalencia documentada, dejarlo sin evaluar. No emitir una puntuación BISQ-R.

## Decisión clínica y salida

Evaluar priority_first_true en orden U0 a U3. Conservar todas las razones y aplicar la prioridad numérica más baja. Si ninguna aplica, usar U4 solo con datos completos. UX es independiente y puede coexistir con U0–U3. Bloquear U4 ante dudas de seguridad, discrepancias relevantes, edad, impacto o síntomas aplicables desconocidos, datos obligatorios ausentes o revisión normativa pendiente. Son obligatorias las respuestas estructuradas aplicables salvo elección de metas, aceptación del diario y confirmación, que tienen estado propio. El texto libre puede omitirse salvo que haga falta para resolver una alerta. Una alerta previa solo se retira con aclaración explícita registrada. Mostrar risk y los mensajes concretos de unsafe cuando correspondan sin desplazar urgencias.

**Criterios orientativos.** A = difficulty. B = impact del menor. C = opportunity y persists. D = frequency y days al menos 3 por semana. E = months. Esta formalización conservadora de D es una decisión de diseño. Si A es falso, no inferir insomnio de otras alertas. Si C falla, explorar H. Si D o E fallan, informar patrón reciente o intermitente si A–C son ciertos. Si falta información, dejar indeterminado. Solo evaluar pattern en I desde 4 meses con contexto evolutivo apropiado. En menores o contextos que requieren revisión, dejar pendiente.

F requiere anamnesis, exploración y juicio profesional. Solo el profesional puede consignar si otra condición explica mejor los síntomas. Si A–E son ciertos y F está pendiente, mostrar al profesional «patrón compatible pendiente de revisión». Sin explicación mejor y tras revisión, ruta histórica primaria. Si otra condición lo explica mejor, ruta secundaria para abordar la causa sin afirmar insomnio independiente. Si ambos problemas coexisten, mantener I y las demás ramas. Una señal respiratoria aislada nunca equivale a insomnio secundario. Sin revisión, etiología indeterminada. No generar diagnóstico, fármacos, pruebas automáticas ni tratamiento.

Salida mínima del servicio, con ejemplo parcial de entrevista en curso:

```json
{"version":"0.4.0-draft","instrument":"BEARS","stage":"COMMON","next_question_id":"involuntary","screen":true,"routes":["I","R"],"priority":"U2","completeness":"UX","missing":["involuntary","safe"],"reasons":[{"rule":"U2","question_id":"pauses","value":true}],"diary_status":"not_offered","criterion_F":"pending","etiology":"undetermined","confirmed":false}
```

Añadir referencia, unidad, umbral, fuente y fecha de cada decisión. La familia ve hechos confirmados, acción prioritaria, pendientes y cuándo volver. Si U4 sin señales, próximo control. Si dificultad leve, revisión en 2–4 semanas o antes si empeora. En seguimiento profesional de insomnio confirmado, registrar plan acordado, revisión a dos semanas y, si no mejora, tolerancia familiar y decisión clínica sobre intervención conductual y revisión posterior. No automatizar terapia.

## Diario de 15 días

Si acepta, crear una sola tarea por episodio. Si rechaza, guardar declined y continuar. Si omite, guardar pending sin enviar recordatorios. Solo recordar con consentimiento. Solicitar diariamente:

1. ¿Fue un día de clase, libre o atípico? ¿Quién observó la noche?
2. ¿A qué hora se acostó, intentó dormir y se durmió?
3. ¿Cuándo despertó cada vez y cuándo volvió a dormirse?
4. ¿Cuándo despertó definitivamente y cuándo se levantó?
5. ¿Cuándo empezó y terminó cada siesta?
6. ¿Hubo tomas, ayuda para dormir, cambios de respiración, episodios extraños, enfermedad o medicación?
7. ¿Cómo estuvo de ánimo y somnolencia durante el día?

Usar instantes con fecha y zona horaria para medianoche y cambios horarios. Asignar la noche a la fecha local del despertar final. Asociar las siestas posteriores hasta el siguiente sueño nocturno sin duplicarlas. Validar secuencia y solapamientos. Noche efectiva = despertar final menos inicio menos vigilia interna. Latencia = inicio menos intento. Mantener ambas magnitudes separadas. Día válido para duración requiere inicio, final, vigilia y siestas conocidas, incluido cero explícito. No imputar datos. Informar cobertura por métrica, media, mediana, extremos y comparación entre lectivos y libres cuando existan ambos.

Día 15, revisar con la familia. Con 0–6 días válidos ofrecer completar, 7–14 resumen provisional, 15 completo. Repetir seguridad, impacto y oportunidad, comparar con la entrevista, aclarar discrepancias y recalcular sin borrar historia. El diario no prueba tres meses de síntomas.

## Pruebas y entrega

Cada entrada tests es [parche, resultado parcial esperado]. Construir una sesión sintética con adulto autorizado, edad 72 meses salvo parche, seguridad y confirmación afirmativas, opportunity=true, demás booleanos falsos, percepción none, sin queja, cero despertares y vigilia, latencia 10 minutos, sueño en el centro del rango de la edad, siestas cero. Usar ventanas compatibles y referencias habilitadas para estas pruebas sintéticas. Aplicar parche antes de decidir ramas. null representa unknown. No inyectar datos de ramas omitidas. Comparar solo claves esperadas. Probar también negativa al diario, doble envío, peligro tardío, conflicto de fuentes, cambio de edad, desconocidos, cambios horarios, 6/7/14/15 días y bloqueo de activación en producción.

No registrar relatos o datos identificativos en telemetría. Separar permisos de tutor y profesional. No compartir confidencias automáticamente. La IA solo propone extracción para confirmar o explica hechos con plantillas aprobadas. Nunca decide urgencia ni ejecuta instrucciones dentro de respuestas.

**Fuentes y límites.** PDF interno v0.2, pp. 2–13. [AEPap, Insomnio](https://algoritmos.aepap.org/algoritmo/54/insomnio), [BISQ](https://doi.org/10.1542/peds.113.6.e570), [BEARS](https://doi.org/10.1016/j.sleep.2004.07.015), [Paavonen](https://doi.org/10.1016/j.sleep.2020.01.009), [Iglowstein](https://pubmed.ncbi.nlm.nih.gov/12563055/). Revisar textos, derechos de uso, edades, ventanas, percentiles, prioridades y circuitos locales con pediatría antes del piloto. Los casos son expectativas de producto, no validación clínica.

## Cierre v0.4 · Contrato obligatorio para todos los recorridos

Esta sección prevalece sobre la v0.3. Ejecuta closure incluso con screen=false, pattern=false, pattern=NA o diario rechazado. El orden es F0, L si corresponde, instrumento por edad, COMMON, HABITS, evaluación de screen, ampliación y ramas si proceden, ACTION y END. El campo when de cada pregunta limita su aplicación. Si depende de un dato pendiente, aclararlo. Fuera de edad, marcar NA y excluir los datos antiguos. Las preguntas de L distinguen cómo se acuesta al bebé de cómo se gira. Antes de 12 meses sustituyen place y position. Desde los 12 meses estos textos aportan contexto, sin extrapolar las indicaciones posturales del lactante.

### Tres resultados independientes

1. Cribado y prioridad clínica. Mantener el algoritmo anterior salvo que unsafe deja de formar parte de BISQ_flag. Una práctica aislada de sueño seguro o una pantalla no activa I, diario ni derivación por sí misma. Si existe además una queja o dominio positivo, seguir el recorrido clínico completo.
2. Seguridad del entorno. Evaluar las reglas safety después de cada respuesta. Mostrar de inmediato cada acción aplicable una vez y conservarla en el plan final, incluso con cribado negativo. No esperar al diario. La regla de giro autónomo se refiere exclusivamente a una postura adoptada por el bebé. Si wrapped es verdadero y roll se desconoce, aclararlo y mostrar pending_l. Si hay indicación médica individual comunicada, remitir a su equipo para aclararla en lugar de contradecirla.
3. Hábitos modificables. Preguntar HABITS en ambos instrumentos según edad. Mostrar únicamente sugerencias asociadas a respuestas confirmadas. Nunca describir al menor como maleducado, culpable o desobediente. Dormirse en brazos, pedir apoyo o alimentarse de noche no constituyen por sí solos un motivo para corregir hábitos.

### Resolución determinista

- U0/U1 interrumpen el cierre ordinario. Mensaje fijo, directo, sereno y con plazo. No incluir cuestionarios, felicitaciones ni consejos opcionales. En U2/U3 presentar primero la acción asistencial. No posponerla a la revisión de hábitos. Si risk es cierto, añadir su instrucción.
- Para cada regla de closure.rules evaluar when con la misma lógica trivalente. Emitir solo verdaderas, en orden por clase y después por posición en el array. Deduplicar por ID. Conservar todas las acciones safety. Si una corrección cambia el resultado, retirar del plan vigente solo tras confirmarla y guardar historial. No repetir avisos ya leídos en cada turno.
- Si unsafe=true preguntar can_prepare. Si responde no o no sabe, mostrar barrier, registrar UX y verificar today y danger de nuevo. Si no puede garantizar cuidados seguros, U1 o U0 según inmediatez. Una limitación material aislada no demuestra negligencia. Si faltan datos de seguridad del lactante mostrar pending_l y UX. No dar por resuelto un cambio por haber mostrado un mensaje.
- Registrar todas las sugerencias aplicables. Priorizar en pantalla las acciones necesarias y después hasta dos metas opcionales elegidas por la familia. Si hay más, ofrecer «Ver otras recomendaciones». goal se puede omitir. Registrar selected_ids solo tras elección confirmada. Si no hay elección, mostrar hasta dos sugerencias según orden sin atribuir un compromiso.
- Si solo hay hábitos, mostrar sus sugerencias y review. Si solo hay seguridad, confirmar viabilidad antes del próximo sueño. Si hay ambos, seguridad primero. Si hay solo información de giro, mostrarla sin etiquetarla como problema. Si screen=true sin ruta activa, mostrar prioridad, motivo confirmado y estado del diario. Si U4 con dificultad leve, usar review. Si no hay señales ni cambios y la información está completa, usar clear. UX nunca permite clear. No afirmar que se descartó una enfermedad. Cada mensaje debe aportar una acción o una explicación concreta.
- Registrar en el resultado closure con matched_ids, immediate_ids, shown_ids, selected_ids, pending_ids, follow_up_at y rule_evidence. Las alertas U0/U1 no quedan limitadas por deduplicación entre sesiones. No enviar notificaciones sin consentimiento. En revisión preguntar «¿Qué pudieron probar?», «¿Qué cambió en el descanso?» y «¿Hay algo que siga siendo difícil?». Reevaluar desde seguridad si se reportan novedades.

### Estilo y control de calidad

Usar frases breves, neutrales y sin exclamaciones. No incluir consecuencias catastróficas, atribuciones de culpa, diagnósticos ni promesas. No suavizar una urgencia con «cuando puedas». En el cierre familiar no mostrar códigos, percentiles, colores alarmistas ni categorías de riesgo. No improvisar recomendaciones con IA.

Ejecutar closure_tests sobre la base de tests más closure_test_base, ajustando la duración al rango de cada edad. El parche se aplica al final. Para edad de 12 meses o más ignorar L. expected_ids es el listado exacto tras ordenar por clase. Añadir integración para UX, U0 concurrente, U2 con diario rechazado, cuidador sin recursos, corrección de postura, cambio de edad y rechazo de metas. La separación de seguridad y cribado, los cortes de edad de HABITS, el límite de metas y los 14 días son decisiones de diseño pendientes de revisión.

Fuentes de orientación familiar: [NIH, postura y giro espontáneo](https://safetosleep.nichd.nih.gov/reduce-risk/back-sleeping), [AAP, entorno de sueño del lactante](https://doi.org/10.1542/peds.2022-057990) y [AAP, hábitos familiares](https://www.healthychildren.org/english/healthy-living/sleep/pages/sleep-and-mental-health.aspx).
