# Techne · Plan de evolución de la API nativa

**Estado de la primera entrega.** Se implementó y verificó el recorrido de `users`: generar, montar, probar, inspeccionar y compilar. Las secciones de diagnóstico y diseño conservan la situación inicial. La [guía actualizada](./apps/docs/native-tools.mdx) documenta la API entregada.

| Alcance | Verificación y siguientes pasos |
| --- | --- |
| P0 · API y CLI | Contratos por estado, `validateResponse`, `strictRoutes`, cierre, recurso, `doctor`, grafo versionado, impacto, diferencias y OpenAPI. Ver `tests/native-contracts.test.ts`, `tests/native-graph.test.ts` y `tests/cli-generator.test.ts`. |
| P1 · producción | `/ops`, `/jobs`, usuarios sobre SQLite, permisos, logs y pedidos idempotentes. Se mantiene `/http`. No se ha certificado el adaptador Redis contra un servidor real. |
| P2 · referencias | `apps/native/src/orders.ts` y `worker.ts` comparten casos de uso y outbox SQLite. `web.ts` demuestra sesión, TTL, CSRF, límites y streaming. Son ejemplos; la caché y los límites son locales. |
| Rendimiento | Medianas de cinco corridas completas en Bun 1.4.4, macOS ARM64, contra `7221e86`: req/s entre −4,8 % y −0,7 %; p95 entre −0,9 % y +4,6 %. Comparación informativa en CI. |
| Pendiente de medición | Tiempo de tipos en un monolito grande, comparación AOT de validadores y perfiles específicos de coerción e invalidación entre aplicaciones. |

De Laravel tomaría las convenciones, los generadores y las herramientas para inspeccionar y probar la aplicación. De ElysiaJS, la cercanía entre ruta, esquema y handler, y la inferencia de tipos. Techne ya tiene la base de lo segundo. La mayor oportunidad está en reducir el trabajo entre escribir una regla de negocio y ponerla en producción.

## 1. Experiencia objetivo

Una ruta sencilla debe seguir cabiendo en una línea. Una funcionalidad que crece debe poder extraerse sin cambiar la API ni introducir una clase base.

```ts
createApp().get('/healthz', () => ({ healthy: true })).listen(3000);
```

Ejemplo objetivo sobre [la aplicación nativa](./apps/native/src/app.ts). `id` es una **propuesta** de metadato opcional. La composición, los esquemas y `status` ya existen.

```ts
// features/users/users.routes.ts
export function usersRoutes(users: UsersService) {
  return createApp({ prefix: '/users' }).post('/', {
    id: 'users.create',
    body: t.Object({ name: t.String({ minLength: 1, pattern: '\\S' }) }),
    response: { 201: UserSchema },
  }, ({ body }) => status(201, users.create(body.name)));
}

// app.ts
export function buildApp(deps: AppDependencies) {
  const users = createUsersService(deps.users, deps.nextId);
  return createApp().use(usersRoutes(users));
}
export type App = ReturnType<typeof buildApp>;
```

La ruta traduce HTTP. El servicio decide si puede crear el usuario y recibe solo las capacidades que usa. Un worker puede invocar el mismo servicio. Si mañana el repositorio es asíncrono, se espera el resultado antes de pasarlo a `status`; el generador debe incluir un ejemplo con persistencia real.

**Criterios de simplicidad:**

- Una ruta sin opciones conserva `(path, handler)`. Con opciones, una sola firma pública de referencia: `(path, options, handler)`.
- Un recurso generado funciona con un único cambio explícito en `app.ts` (importar y montar). Añadir una regla de negocio no exige editar el arranque, registrar tokens ni actualizar un manifiesto.
- Una prueba de negocio se ejecuta con funciones y datos. Una prueba HTTP usa la misma app, sin puerto, red ni contenedor de pruebas.
- El esquema de entrada se escribe una vez. HTTP, documentación y herramientas consumen esa definición. El dominio sigue protegiendo sus invariantes cuando lo invoca otro transporte.

## 2. Diagnóstico del repositorio

| Hallazgo | Consecuencia para quien usa la API | Prioridad |
| --- | --- | --- |
| [El núcleo](./src/index.ts) ya expone composición explícita, `t`, recursos y errores RFC 9457. [Los tests](./tests/native-app.test.ts) vigilan su aislamiento. | Conservar la raíz pequeña y evaluar las nuevas utilidades como importaciones opcionales. | Mantener |
| [RouteInfo](./src/server/types.ts) infiere la salida del retorno del handler. [compileRoute](./src/server/app.ts) compila las entradas, pero no `response`. | Un esquema declarado puede contradecir al tipo y al JSON enviado. En una prueba local, `id: 23` salió con 200 pese a declarar `id` como cadena. | P0 |
| [El router](./src/server/router.ts) conserva la primera ruta duplicada. `parseQuery` usa un objeto con propiedades heredadas. | Un endpoint puede quedar oculto sin aviso. Reproduje un 500 al leer `?constructor=a` en un handler que devuelve `query`. | P0 |
| [App.stop()](./src/server/app.ts) y [createResources](./src/runtime/create-resources.ts) tienen garantías distintas. | Sin listener, dos llamadas a `stop()` repitieron la tarea que fallaba y omitieron la siguiente. La guía de arquitectura y el código también difieren sobre el cierre sin listener. | P0 |
| [El generador](./src/cli/generators.ts) crea `feature`, `routes` y `service` para un listado vacío. [El ejemplo](./apps/native/src/features/users/users.routes.ts) ya resuelve un caso más útil. | Hay que aprender dos estructuras antes de crear, validar y probar un recurso. El inicio rápido también recomienda `check`, que depende del lint de canary. | P0 |
| `~routes` existe solo en TypeScript y [precompile](./src/cli/precompile.ts) usa el scanner legacy. | Un agente no tiene una representación nativa pública de rutas montadas, políticas y dependencias. | P0 |
| [El paquete](./package.json) no declara `dependencies`, pero tiene un peer obligatorio de TypeScript y peers opcionales de Prisma y OpenTelemetry. | Instalar el paquete y ejecutar el núcleo son contratos distintos. Hay que comprobar ambos en un proyecto limpio. | P0 |
| [El cliente HTTP](./src/http/index.ts) es independiente. [MQ](./src/mq/index.ts) mezcla drivers, decoradores y registro; [queue](./src/queue/index.ts) reexporta parte de MQ. | Reutilizar las piezas independientes y ofrecer una sola forma nativa de trabajar con jobs. | P1 |
| [CI](./.github/workflows/ci.yml) ejecuta el benchmark nativo como prueba rápida. La comparación histórica usa otra batería y omite el control si falta la referencia. | Una regresión del camino nativo puede pasar inadvertida. | P0 |

## 3. Primera entrega: `users` de principio a fin

Orden propuesto. Cada bloque puede revisarse y entregarse por separado.

### P0.1 · Contratos predecibles

- [x] **Entrada y errores.** Manejar claves heredadas y repetidas en query y formularios. Probar JSON inválido (400), entrada inválida (422) y error interno (500 sin detalles privados en producción). Una entrada inválida nunca llega al servicio.
- [x] **Salida.** Comprobar en TypeScript el cuerpo por estado, incluido `status(201, ...)`, también con handlers async. Ver [tests/types/native.ts](./tests/types/native.ts).
- [x] **Validación de salida en ejecución.** `validateResponse: true` comprueba el resultado antes de serializarlo. Una discrepancia es un 500 del servidor. Ver la guía para respuestas opacas y errores.
- [x] **Rutas.** Avisar de registros duplicados en `doctor` y rechazarlos con `strictRoutes`.
- [x] **Cierre.** Una ejecución por ciclo, llamadas concurrentes seguras, orden inverso y errores agregados. Ver [ARCHITECTURE.md](./ARCHITECTURE.md).

**Salida:** los casos reproducidos tienen pruebas de regresión; una respuesta errónea falla en tipos o en la prueba HTTP correspondiente. Las rutas sin esquema de salida conservan el camino síncrono.

### P0.2 · CLI orientada a tareas

```sh
techne new shop
cd shop
bun install
bunx techne g resource users
# Aplicar el import y el .use(...) que imprime el generador.
bun test
bunx techne routes
bunx techne graph --json
```

`new` y `g resource` ya existen. `routes`, `graph` y las mejoras siguientes son propuestas.

- [x] Generar rutas, servicio y pruebas 201/404/422, con instrucciones de montaje.
- [x] Previsualizar recursos con `--dry-run` y detectar colisiones antes de escribir.
- [x] Ampliar `doctor` con diagnósticos de inspección y modo estricto.
- [x] Actualizar README, plantilla, `apps/native` y sitio de documentación.

**Salida:** [la prueba del generador](./tests/cli-generator.test.ts) crea un proyecto temporal, monta el recurso, comprueba tipos y HTTP, ejecuta `doctor` y compila el binario. Repetir el generador conserva el trabajo del usuario.

### P0.3 · Un grafo para personas, agentes y OpenAPI

**Primero, describir lo que la app realmente monta.** Extraer de `compileApp` un recorrido compartido que resuelva prefijos, deduplicación y hooks efectivos. `techne routes`, `techne graph --json` y después OpenAPI deben consumir esa misma vista. Evitar otro router o analizar texto con expresiones regulares.

1. **Composición aislada.** El CLI carga una entrada explícita de inspección generada, por ejemplo `src/inspect.ts`, que llama a `buildApp` con dobles. No importa `main.ts`, abre puertos ni requiere credenciales. Es código del proyecto: para repositorios no confiables, leer el JSON ya generado. Registrar el perfil inspeccionado si cambia el montaje.
2. **Identidad.** Usar `id` de operación si existe; en su defecto, método y ruta normalizados. Rechazar IDs duplicados. `AppOptions.name` ya afecta a la deduplicación: no reutilizarlo como etiqueta inocua. Mantener los IDs independientes de los números de línea.
3. **Procedencia.** Rutas, hooks y esquemas provienen de la composición. Para archivos e imports, usar el `metafile` de `Bun.build` y rutas relativas. Un import no prueba una llamada. Los vínculos semánticos con servicios, puertos, jobs y pruebas pueden declararse en la entrada de inspección; generarlos por convención en el starter y marcar lo desconocido.
4. **Formato.** JSON versionado, orden estable, referencias por ID y diagnósticos de enlaces rotos. Serializar esquemas a través de [SchemaNode](./src/schema/core/schema-node.ts). Excluir funciones, `seed`, configuración, secretos, valores de ejemplo privados y rutas absolutas.

Ejemplo reducido de salida propuesta para `techne graph --focus users.create --json`:

```json
{
  "version": 1,
  "nodes": [
    { "id": "users.create", "kind": "route", "method": "POST", "path": "/users" },
    { "id": "users.service", "kind": "service", "file": "src/features/users/users.service.ts" },
    { "id": "users.repo", "kind": "port" },
    { "id": "users.test", "kind": "test", "file": "tests/users.test.ts" }
  ],
  "edges": [
    { "from": "users.create", "to": "users.service", "kind": "calls", "source": "declared" },
    { "from": "users.service", "to": "users.repo", "kind": "uses", "source": "declared" },
    { "from": "users.test", "to": "users.create", "kind": "tests", "source": "declared" }
  ]
}
```

- [x] **V1:** rutas, esquemas, estados, hooks, enlaces, diagnósticos, JSON Schema y `AGENTS.md` en la plantilla.
- [x] **Consultas:** `--focus`, `--impact`, `--diff` y OpenAPI sobre el formato v1.

**Salida:** desde `POST /users`, un agente localiza el contrato, el servicio y la prueba sin leer el repositorio completo. Dos exportaciones del mismo perfil producen bytes idénticos. Probar contra las rutas reales de `app.handle`, incluyendo plugins anidados. Exportar el grafo no añade trabajo por petición.

## 4. Capacidades para producción

Cada capacidad debe poder adoptarse por separado. Primero probarla en una aplicación de referencia; si basta con una receta o un generador, mantenerla ahí. Las utilidades reutilizables se publican en subrutas nativas explícitas, con tipos y pruebas de aislamiento.

| Orden | Tarea del desarrollador | Propuesta y criterio de aceptación |
| --- | --- | --- |
| P1 · ambos | Arrancar y desplegar | Validar `Bun.env` con `t` una vez, gestionar recursos y señales en `main.ts`. Separar `/healthz` de `/readyz`: una dependencia caída devuelve 503 de readiness sin romper liveness. |
| P1 · ambos | Proteger rutas | Recetas `derive` + `beforeHandle` para identidad tipada, sesiones o bearer y políticas por recurso. CORS, límites de cuerpo, cabeceras y rate limit opcionales. Probar 401/403 y dos solicitudes concurrentes sin compartir identidad. |
| P1 · ambos | Diagnosticar errores | Mapear errores de dominio con `.error()`. Logs JSON con ID de petición, `traceparent`, duración, plantilla de ruta y estado. Métricas sin etiquetas por usuario. Probar redacción de credenciales y rutas de error. |
| P1 · ambos | Probar y publicar un contrato | Reutilizar [helpers HTTP](./tests/_helpers/http.ts), `app.handle` y fakes por instancia. Generar OpenAPI y detectar cambios incompatibles por estado. Probar que añadir un campo requerido rompe el contrato anterior. |
| P1 · monolito | Persistir datos y evolucionar el esquema | `Bun.SQL` y `bun:sqlite`, migraciones SQL ordenadas, transacciones explícitas, paginación y datos de prueba. Cambiar memoria por SQL sin editar rutas. Probar rollback y migración desde cero. |
| P1 · microservicio | Llamar a otro servicio | Reutilizar `/http`: cancelación, plazo total, propagación de trazas, reintentos acotados para operaciones seguras e idempotencia para escrituras. Probar timeout y que un reintento no duplique una orden. |
| P1 · ambos | Procesar trabajo asíncrono | Separar el motor reutilizable de MQ del registro legacy. Un worker Bun sin HTTP, driver en memoria para tests y persistencia con SQL o Redis para producción. Probar reentrega, deduplicación, backoff, cola de fallos y cierre ordenado. |
| P2 · ambos | Coordinar procesos | Eventos tipados, outbox transaccional, scheduler y caché con TTL. Distinguir memoria local de estado compartido. Probar reinicio entre commit y publicación y dos workers compitiendo por un job. |
| P2 · monolito | Servir una aplicación web | Sesiones, CSRF, archivos con `Bun.file`/S3, formularios y streaming; añadir SSE o WebSocket cuando un ejemplo lo requiera. Probar límites y cancelación del cliente. |

**Prueba de arquitectura:** implementar `orders` como módulo del monolito y después ejecutar su consumidor en un proceso separado. Deben reutilizarse los casos de uso y sus pruebas; cambian la composición, el transporte y los adaptadores. El grafo debe mostrar esa diferencia.

## 5. Bun y rendimiento: criterios desde P0

### Cero dependencias

- [ ] Bun estable fijado en `.bun-version` como entorno de desarrollo, pruebas, servidor y binario. Priorizar APIs de Bun y estándares web. Inventariar imports `node:*` y equivalentes sin prefijo, incluidos CLI y adaptadores. Sustituirlos donde exista una API nativa equivalente y documentar los casos pendientes.
- [ ] Exigir cero dependencias externas de ejecución en raíz, CLI nativa y nuevas subrutas. Revisar el peer obligatorio de TypeScript para limitarlo a herramientas de desarrollo. Aislar integraciones que requieren SDK externos en la distribución de compatibilidad antes de retirarlas del paquete nativo.
- [ ] Extender la verificación con `Bun.build({ metafile: true })` a cada entrada nativa. Probar instalación limpia del paquete publicado, CLI y binario con instalación automática desactivada, sin Node, sin SDK opcionales y sin acceso a la red durante la ejecución.
- [ ] Conservar `bun build --compile` como entrega estable. Evaluar AOT por separado: los validadores generados con `new Function` se interpretan en ese modo. Comparar generación estática antes de asumir una mejora.

### Qué medir antes de optimizar

En Bun 1.4.4, una ejecución local de `bun run bench:native --quick` pasó los cuatro escenarios de [benchmarks/native.ts](./benchmarks/native.ts). El POST validado registró p95 de **151 µs** frente a **118 µs** del handler manual. Es una pista para perfilar el procesamiento de JSON, no una referencia estable ni una medición de red.

- [ ] Medir por separado `app.fetch` síncrono, `app.handle` y tráfico real contra `Bun.serve`. Comprobar primero paridad de estado, cuerpo y cabeceras relevantes. Incluir errores, guard denegado, async, validación de salida activada/desactivada y 10/100/1.000 rutas.
- [ ] Registrar req/s, p50/p95/p99, memoria RSS, arranque en frío, tiempo de composición y tamaño del binario. Medir también el tiempo de comprobación de tipos en un monolito grande.
- [ ] Perfilar antes de cambiar código: lectura y parseo de JSON, coerción con `structuredClone`, y recompilaciones entre apps independientes por el contador global `generation`. Comparar cada optimización con el mismo escenario y carga.
- [ ] Crear una referencia nativa propia en CI con Bun, máquina y modo registrados. Comparar medianas de cinco corridas tras calentamiento. Investigar pérdidas repetidas de más del 10 % en rendimiento o p95; calibrar según ruido antes de bloquear cambios. Una referencia ausente debe figurar como «sin comparar».
- [ ] Verificar que las capacidades desactivadas no agregan hooks, promesas a rutas síncronas, serialización de metadatos ni exploración de archivos por petición.

## 6. Decisiones para la siguiente iteración

| Decisión | Recomendación inicial | Coste que aceptamos |
| --- | --- | --- |
| ¿Cuánto debe automatizar el CLI? | Generar código editable y mostrar el montaje exacto. | Un cambio manual a cambio de que `app.ts` siga explicando la composición. |
| ¿Qué garantiza `response`? | Tipos por estado cuando se declara; validación en ejecución activada en pruebas y configurable en producción. | Sin validación en producción, un dato externo mal tipado puede escapar. |
| ¿Cuánto debe inferir el grafo? | Extraer lo verificable y permitir relaciones semánticas explícitas fuera del servicio. | Un grafo parcial cuando falta información; nunca presentar una conjetura como llamada comprobada. |
| ¿Qué significa cero dependencias? | Ningún paquete externo necesario para ejecutar o distribuir Techne nativo. TypeScript y tipos de Bun solo para desarrollo. | Separar los SDK históricos y revisar los peers del paquete actual. |

**Primer hito de revisión:** ejecutar el recorrido de `users` en Bun estable y evaluar el código que tendría que escribir el desarrollador, la prueba que obtiene y la salida del grafo. Usar ese ejemplo para decidir la API antes de ampliar el catálogo de módulos.
