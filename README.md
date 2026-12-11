# Jokito

Asistente de restaurante en Node.js/TypeScript, Express y PostgreSQL con pgvector. Una sola aplicación y una sola base de datos: la IA interpreta lenguaje y redacta consultas; las reglas del pedido se ejecutan en el servidor.

## Instalación

Requiere Node.js 22.15 o posterior y PostgreSQL con pgvector y unaccent (PostgreSQL contrib). La imagen de Docker Compose permite instalar ambas extensiones mediante las migraciones.

1. Copia `.env.example` a `.env`.
2. Configura `OPENAI_API_KEY`, `DATABASE_URL` y `POSTGRES_PASSWORD`. La contraseña de la URL debe corresponder a la del contenedor.
3. Genera **dos valores independientes** para `SESSION_SECRET` y `ADMIN_TOKEN`:
   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
4. Ejecuta:
   ```sh
   npm ci
   docker compose up -d
   npm run build
   npm run db:migrate
   npm start
   ```
5. Abre `http://localhost:3000/admin`, ingresa el `ADMIN_TOKEN` y configura la información real del restaurante, categorías, ingredientes y platos.
6. Abre `http://localhost:3000/` para conversar.

La clave administrativa se mantiene solo en memoria del panel. No se incluye en el frontend ni se guarda en localStorage. La página administrativa es una pantalla de acceso; todas sus APIs exigen autorización.

En producción instala/compila con dependencias de desarrollo en la etapa de construcción; después puedes ejecutar `npm ci --omit=dev` y `npm start`. El proceso de producción usa JavaScript compilado y no depende de tsx. Conserva también `public/` y `sql/` en el despliegue.

## CI/CD local

Requiere Git, Node.js 22.15 o posterior y Docker Desktop iniciado con contenedores Linux. Los comandos siguientes funcionan desde CMD, en la raíz del proyecto:

```cmd
npm ci
npm run local:setup
npm run local:deploy
```

`local:setup` crea `.local/runtime.env` con contraseñas, secreto de sesión y token administrativo independientes. Copia únicamente la clave de OpenAI y el modelo del `.env` de desarrollo cuando están disponibles; conserva ese archivo original. Las pruebas de CI utilizan un proveedor simulado, una red sin salida a Internet y credenciales ficticias. No requieren saldo ni una clave de OpenAI válida. El despliegue para conversar sí requiere su clave configurada.

El despliegue se abre en **https://127.0.0.1:8443** y su panel en **https://127.0.0.1:8443/admin**. Su base empieza vacía: configura la carta y el restaurante en el panel o prepara una importación revisada. La base de desarrollo y su volumen permanecen separados; el nuevo volumen es `jokito-local_local_postgres`. Usar `127.0.0.1` separa las cookies de las del desarrollo en `localhost`.

Caddy genera una autoridad de certificados local. El pipeline verifica HTTPS con ese certificado sin cambiar la confianza de Windows. Para que tu navegador también confíe en ella puedes ejecutar explícitamente:

```cmd
npm run local:trust
```

Ese comando instala la autoridad local en el almacén de certificados del usuario actual de Windows. Puedes revisar antes `.local/tls/root.crt`. Para consultar el `ADMIN_TOKEN`, abre el archivo privado con `notepad .local\runtime.env`; no lo subas a Git ni lo compartas.

Cada ejecución crea una copia aislada del código, excluyendo secretos, dependencias del host y estado privado. Construye una imagen etiquetada por commit y hash del contenido. Ejecuta las pruebas con PostgreSQL/pgvector temporal y prueba la imagen de producción real: arranque, web, PDF, control administrativo, saludo e idempotencia. Solo entonces respalda la base del despliegue, comprueba el archivo de respaldo, aplica migraciones, actualiza los contenedores y verifica `/health` y la web por HTTPS. La imagen verificada es la que se despliega. Hay una breve interrupción durante la actualización; no se implementa despliegue sin interrupciones.

Operaciones habituales:

```cmd
npm run local:ci
npm run local:deploy
npm run local:status
npm run local:logs
npm run local:rollback
npm run local:stop
```

`local:ci` solo construye y prueba. `local:deploy` usa el estado actual de los archivos, incluidos los cambios todavía sin commit, y lo registra como `worktree`. `local:stop` detiene únicamente este entorno y conserva sus volúmenes. `.local/backups/` guarda los respaldos; `.local/deployment.json` registra la versión actual y la anterior. Las copias de código y los manifiestos quedan en `.local/sources/` y `.local/releases/` para poder verificar o recuperar la imagen.

El hook instalado por `local:setup` ejecuta automáticamente el pipeline después de un commit **solo en la rama `deploy-local`**. Antes de usarlo, revisa e incluye en Git la versión completa de la aplicación y estos archivos de infraestructura. Una secuencia inicial, tras revisar `git status`, es:

```cmd
git switch -c deploy-local
git status
git add -A
git update-index --chmod=+x .githooks/post-commit
git commit -m "Configurar despliegue local de Jokito"
```

Cada commit posterior en esa rama construye y prueba una copia del commit exacto, sin incluir cambios pendientes. Un fallo del pipeline impide desplegar; el commit ya creado permanece en Git. Los commits de otras ramas no disparan el despliegue local. La instalación del hook no cambia ramas ni crea commits, y rechaza sustituir una configuración de hooks ajena existente.

La recuperación de imagen anterior se permite solamente cuando sus migraciones coinciden con las ya aplicadas. Si un despliegue falla después de un cambio incompatible de esquema, se conserva el respaldo y se requiere revisar su restauración: cambiar la imagen no deshace datos. El pipeline nunca ejecuta `down -v` sobre el entorno persistente ni elimina imágenes o volúmenes de desarrollo.

La primera ejecución descarga imágenes y dependencias públicas. Después de descargarlas, la orquestación, las pruebas y el despliegue se ejecutan en tu PC. Docker y el equipo deben permanecer encendidos para atender peticiones. Si una ejecución termina abruptamente dejando `.local/pipeline.lock`, verifica primero que el PID registrado haya terminado antes de retirar ese archivo y volver a ejecutar.

## Datos y migraciones

`npm run db:migrate` aplica `sql/schemas.sql`, `sql/upgrade.sql`, `sql/chat-attachments.sql` y `sql/order-corrections.sql` en una transacción, con bloqueo entre procesos y registro de versiones/checksums. Se ejecuta por separado del arranque para que desplegar no altere datos implícitamente.

El arranque comprueba las migraciones y columnas necesarias antes de abrir el puerto. Si falta una actualización, termina indicando `npm run db:migrate`; `/health` utiliza esa misma comprobación.

La actualización agrega campos al esquema empleado por los servicios anteriores y conserva pedidos, líneas e ingredientes. Importa `alergeno_principal` hacia la lista de alérgenos cuando existe. Las recetas anteriores quedan pendientes de verificación; no se declara segura una ficha incompleta.

Antes de migrar una base que contenga información útil, realiza un respaldo. Si existen duplicados, importes inconsistentes o un esquema diferente del que usaba la aplicación, la migración **falla y revierte**. No borra duplicados, no corrige importes históricos silenciosamente y no sustituye una revisión del esquema real.

Los archivos de migración aplicados son inmutables. Los siguientes cambios de base deben agregarse como nuevas migraciones y registrarse en el ejecutor; no edites un archivo ya aplicado.

La ruta del volumen Docker está preparada para una instalación nueva con PostgreSQL 18. Si tienes un volumen anterior con otra disposición, respáldalo y migra sus datos antes de cambiar su montaje.

## Flujo y límites del pedido

- Cada navegador recibe una identidad aleatoria firmada en una cookie HttpOnly y SameSite=Strict. El cuerpo HTTP nunca establece la identidad del cliente.
- Web y consola usan el mismo endpoint y el mismo servicio de atención.
- Cada mensaje lleva un `request_id` UUID. Reintentar conserva ese ID y devuelve la respuesta guardada. Cambiar el contenido con el mismo ID devuelve 409.
- Una reserva temporal en PostgreSQL admite un mensaje por sesión a la vez. Una segunda solicitud recibe `SESSION_BUSY`; el cliente puede repetirla con su mismo ID.
- La interpretación y las llamadas externas ocurren fuera de las transacciones.
- El pedido, sus líneas, ambos mensajes del historial, las restricciones y la respuesta de idempotencia se guardan juntos en una transacción corta.
- Las operaciones de un mensaje se aplican completas o no se aplica ninguna. Los mensajes de operaciones usan cantidades y precios del servidor.
- El contrato de pedidos procede de `fe44eae` («funcional»): `agregar` suma; `modificar` corrige el total o personaliza porciones. `modificar_cantidad` se acepta como alias de compatibilidad en el dominio; la herramienta del modelo expone solo `modificar` para evitar ejecutar dos veces la misma intención. Con notas, la cantidad indica cuántas porciones reciben esa preparación (una si se omite); si es inferior al total, se desglosan sin sumar unidades. Sin notas, la cantidad fija el total. Para aplicar una nota a todos se indica el total actual.
- Los importes se calculan en céntimos enteros y se almacenan como NUMERIC. El precio de cada línea se conserva; un cambio de precio produce otra línea.
- Hay un máximo de 100 porciones por pedido y 20 acciones por mensaje. `id_item` permite seleccionar una variante concreta; las retiradas también admiten seleccionar la nota del plato.
- Una nota culinaria no constituye una garantía de que se pueda retirar un ingrediente de una receta. Las restricciones deben cumplirse contra fichas verificadas.
- `confirmado` significa registrado y pendiente de aceptación. El personal lo pasa a `en_cocina` y después a `entregado` desde el panel.
- Los confirmados no se editan desde el chat. El personal puede cancelarlos indicando un motivo; esas cancelaciones conservan sus líneas. Sobre un borrador, `cancelar_todo` vacía la comanda y permite seguir pidiendo, como en «funcional».
- Después de un pedido cancelado o entregado, agregar abre otra comanda. Para limpiar preferencias, utiliza **Nueva visita** cuando no queden pedidos abiertos.
- Las llamadas de interpretación y respuesta reciben como máximo **10 mensajes de conversación**, incluido el mensaje actual (9 anteriores y el actual). El prompt de sistema contiene el carrito y las reglas. El historial visible puede conservar más mensajes sin enviarlos todos al modelo.
- Cada cambio exitoso guarda internamente el pedido anterior, el resultante y sus acciones. Las herramientas operan siempre sobre el carrito actual: no pueden sustituirlo por un estado anterior. Una nueva preferencia («pero a dos colócale limón» después de pedir cuatro bebidas) personaliza esas bebidas y conserva los otros productos. El contexto identifica la última indicación ejecutada para resolver referencias sin repetir acciones.
- Para reparar una preparación aplicada al producto equivocado, el modelo puede referenciar sus cambios de notas reversibles. El servidor compensa solo esas notas, conservando cantidades por producto y precio, y aplica las acciones nuevas en la misma transacción. Las incorporaciones y retiradas de aquel turno permanecen aplicadas. Una incorporación sin cambios de notas no admite esa compensación; corregir productos o cantidades requiere acciones explícitas sobre el pedido actual. Un reintento devuelve la respuesta registrada.
- La herramienta enumera únicamente identificadores del carrito actual y el servidor los vuelve a validar. Las notas conservan negaciones e intensidad («mucho picante»). Cambiar por completo la nota de una línea conserva su identidad.
- Las referencias implícitas quedan enlazadas a la última mención del cliente dentro de esos diez mensajes mediante nombres y alias registrados, con acentos y singular/plural. Una mención explícita actual sustituye ese foco. Las herramientas limitan nombres e identificadores a esos productos: las notas de una respuesta anterior del asistente no cambian el foco. Si varios productos siguen siendo posibles, el modelo debe solicitar aclaración.
- La corrección alcanza la última modificación de un borrador dentro de los últimos cuatro turnos completos, que caben en el contexto del modelo. Si el pedido cambió, pertenece a otra visita, está confirmado o falta el registro anterior, no se reconstruyen notas por suposición. Los registros empiezan con esta actualización; los pedidos y respuestas anteriores se conservan.
- Las restricciones de dieta y exclusión se conservan durante la visita aunque salgan del contexto enviado al modelo. Una nueva visita permite restablecerlas.

La cookie dura siete días. Un mensaje pendiente vinculado a otra visita no se reenvía automáticamente. Los registros de idempotencia se conservan en la base; no los elimines mientras pueda haber clientes reintentando esos mensajes.

## Administración de fichas técnicas

Un ingrediente puede declarar varios alérgenos. Crear un plato reutiliza su ficha existente y rechaza metadatos incompatibles. Cambiar alérgenos es una operación administrativa explícita que invalida la verificación de las recetas vinculadas.

El panel permite verificar de nuevo cada receta después de revisar sus ingredientes. Las búsquedas con restricciones no recomiendan recetas pendientes de verificación. El catálogo y la búsqueda semántica comparten los mismos filtros, incluida la exclusión de ingredientes.

La carta se pagina mediante **Ver más**. La búsqueda semántica utiliza los parámetros de «funcional»: cinco resultados por defecto, similitud mínima `0.30` configurable por el servicio, orden por distancia coseno y similitud mostrada con cuatro decimales. No se antepone un nombre literal por encima de una mejor coincidencia semántica. Los productos sin vector siguen visibles en el catálogo, pero requieren generar su embedding para búsquedas semánticas. Una selección de resultados no demuestra por sí sola que un producto exista o no.

El intérprete recibe los nombres, alias y disponibilidad de los platos registrados. Para gestionar pedidos, el servidor prioriza nombres y alias exactos y recupera las referencias parciales de «funcional», incluso dentro del nombre («al olivo»). También reconoce acentos y singular/plural. Si existen varias opciones, solicita aclaración. Una modificación puede incorporar un plato registrado que aún no esté en la comanda, como hacía `modificarItem` en esa versión. Las retiradas se resuelven contra el carrito; la similitud vectorial no selecciona por sí sola un producto para cobrar.

La paginación lleva `continuation_of`, que referencia una consulta guardada de la misma visita. Recupera sus filtros y nunca reinterpreta ni repite las acciones del mensaje original, aunque este haya mezclado una consulta con un pedido.

## Carta en PDF

El archivo `Carta de Alta Cocina Peruana.pdf`, situado en la raíz del proyecto, se entrega como documento adjunto cuando se solicita la carta completa: «quisiera ver la carta», «pásame el menú», «qué platos tienen» o expresiones equivalentes.

Las peticiones de secciones («qué entradas tienen», «la carta de bebidas»), platos concretos y recomendaciones con restricciones se responden en el chat con los datos registrados en PostgreSQL. La decisión distingue `carta_completa` de `catalogo_general` y `busqueda_especifica`; el servidor comprueba también categorías, filtros y acciones antes de adjuntar el PDF.

El adjunto ofrece **Abrir carta** y **Descargar**, y permanece en el historial al recargar. La API devuelve sus metadatos en `adjuntos`; el documento se sirve desde una ruta fija, `/api/carta/pdf`. Los clientes de consola muestran su enlace completo.

Incluye el PDF de la raíz al distribuir el proyecto, junto con `dist/`, `public/` y `sql/`. Si reemplazas el documento, conserva su nombre. El servidor comprueba que exista y tenga una cabecera PDF antes de anunciar que lo adjuntó.

## Operación

- Usa HTTPS en producción, `NODE_ENV=production` y `PUBLIC_ORIGIN` con el origen público exacto.
- Si existe un proxy confiable, configura `TRUST_PROXY_HOPS` según sus saltos. No confíes indiscriminadamente en encabezados de IP.
- Mantén `SESSION_SECRET` estable entre reinicios y compartida entre instancias. Rotarla inicia nuevas identidades de navegador.
- El pool admite 10 conexiones por proceso, con límites de conexión y consultas. Las llamadas al modelo tienen timeout y un reintento acotado.
- Los límites HTTP por IP están en memoria y son por proceso. Para el volumen previsto, una instancia evita añadir infraestructura; si se amplía a varias, aplica límites globales en el proxy.
- El panel consulta pedidos pendientes cada 15 segundos. El personal debe aceptar los confirmados; no existe integración automática con impresoras o un POS.
- `GET /health` comprueba conectividad y la presencia de la migración requerida. No consume OpenAI.
- Programa respaldos y observa errores, latencia, límites de OpenAI y tamaño de historial/idempotencia. El volumen diario por sí solo no sustituye medir las horas punta reales.

### Diagnóstico de OpenAI

Los errores del proveedor se registran en la terminal sin exponer claves ni el cuerpo de su respuesta:

- `AI_QUOTA_EXCEEDED`: saldo agotado o presupuesto de API alcanzado. Revisa la facturación de OpenAI; reformular mensajes no lo soluciona.
- `AI_RATE_LIMIT`: límite temporal. Puede reintentarse el mismo mensaje.
- `AI_CONFIGURATION`: revisa clave, permisos, modelo y contrato de la API.
- `AI_CONNECTION_ERROR`: conexión o tiempo de espera.
- `AI_INVALID_RESPONSE`: el proveedor respondió, pero los datos no cumplen el contrato esperado.

El chat y la consola distinguen los fallos reintentables. Un fallo de saldo no deja al cliente atrapado en un mensaje pendiente ni le pide reformular su saludo.

## Consola

Con el servidor iniciado y después de compilar:

```sh
npm run chat
npm run search -- "¿Qué entradas tienen?"
```

`JOKITO_URL` permite apuntar a otra dirección. La consola interactiva conserva el identificador de un mensaje fallido con el comando `reintentar`.

Para regenerar vectores con el mismo constructor de texto que utiliza el alta de platos:

```sh
npm run embeddings
```

## Pruebas

```sh
npm run typecheck
npm test
```

Las pruebas de integración requieren una base **exclusiva de pruebas** cuyo nombre empiece por `jokito_test`. Crean y eliminan un esquema aislado dentro de esa base. Nunca uses una URL de producción.

PowerShell:

```powershell
$env:TEST_DATABASE_URL='postgresql://usuario:clave@localhost:5434/jokito_test'
npm run test:integration
```

Sin `TEST_DATABASE_URL`, la suite de integración se omite explícitamente. Con pgvector instalado se utiliza el esquema real. Si la extensión no está disponible, la prueba usa una columna TEXT exclusivamente para comprobar catálogo, transacciones y API: **esa modalidad no valida operadores ni índices vectoriales**.

OpenAI se simula en las pruebas de negocio. Estas comprueban precios, variantes, negaciones, cancelaciones, restricciones, lotes atómicos, clientes concurrentes, reintentos, expiración de reservas y una tanda de 200 pedidos con 20 clientes simultáneos. Debe añadirse una prueba de aceptación con la carta real y credenciales reales antes de abrir el servicio al público.

`npm run test:ai` ejecuta una prueba opcional contra el modelo real usando productos, precios, identificadores y conversación ficticios. Usa la clave configurada, realiza hasta ocho peticiones HTTP y consume saldo de la API. No accede a PostgreSQL ni envía la carta o chats reales; sustituye la identidad del restaurante en el transporte de esa prueba. Comprueba porciones parciales, aclaraciones y operaciones compuestas. No se ejecuta con `npm test` ni sustituye una aceptación con la carta real.

## Organización

- `src/domain/order.ts`: reglas puras del pedido e importes; sin HTTP, SQL ni llamadas a IA.
- `src/services/chat.service.ts`: único flujo de atención.
- `src/services/session.service.ts`: historial, restricciones y reserva/idempotencia de mensajes.
- `src/services/order.service.ts`: persistencia transaccional y transiciones de cocina.
- `src/services/search.service.ts`: filtros compartidos y paginación.
- `src/services/ai.service.ts`: extracción estructurada, validación y respuestas informativas.
- `src/services/dish.service.ts`: carta y fichas compartidas.
- `src/middleware/security.ts`: identidad firmada, acceso administrativo, origen y límites HTTP.
- `src/app.ts`: composición HTTP y errores; `main.ts`: configuración y ciclo de vida.
