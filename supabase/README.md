# Lavado de un solo uso

Esta integración requiere WhatsApp Business Platform, una fuente que confirme la liquidación total y otra que confirme la conclusión del trámite. El chat no acredita el pago. El gestor sigue atendiendo en el teléfono si el proveedor permite coexistencia con la app. Los sistemas externos deben conservar el prefolio de la operación.

## Preparación en un entorno de pruebas

1. Partir de la instalación inicial GESTOERY-QR o de supabase-partners-setup.sql seguido de supabase-qr-prospectos.sql. Si ya existe la instalación inicial, no repetirla. Respaldar la base e identificar los pases históricos pendientes antes de migrar. Los pases anteriores sin las tres evidencias dejan de funcionar. Los antiguos folios AL1 no se vinculan automáticamente al nuevo webhook.
2. En una instalación inicial sin RBAC, aplicar una vez y en orden supabase-owner.sql, supabase-rbac-setup.sql, supabase-rbac-active.sql, supabase-prefolios.sql y supabase-automation.sql. No reinstalar owner sobre RBAC. Comprobar qué migraciones ya existen antes de aplicar otras. Las series PRO de 8 dígitos y CL de 4 no se reciclan. Ampliar CL antes del número 9999.
3. Crear cuentas individuales en Auth y asignar perfiles desde una sesión administrativa de confianza. Cada cajero requiere role cajero, status active y partner_id de su sucursal. No entregar permisos administrativos al cajero. La pantalla de escaneo es canje.html. La cuenta de propietario se configura mediante private.bootstrap_owner con el UUID comprobado de Auth.
4. Configurar los secretos en Edge Functions. No ponerlos en el sitio estático. Usar WA_APP_SECRET, WA_VERIFY_TOKEN, WA_PHONE_ID, WA_TOKEN, WA_GRAPH_VERSION (versión vigente con prefijo v), WA_TEMPLATE y WA_LANGUAGE. WA_PHONE_ID corresponde al número que recibe el enlace de qr-prospecto.js. SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY son variables del servidor. Crear claves aleatorias e independientes de al menos 32 bytes para BILLING_SECRET, FULFILLMENT_SECRET y DISPATCH_SECRET.
5. Desplegar la función gestoery con supabase/config.toml. La validación se realiza en handler.mjs por ruta. Registrar en Meta el callback https://PROYECTO.supabase.co/functions/v1/gestoery/meta con WA_VERIFY_TOKEN y suscribirse a messages. Verificar la cuenta de WhatsApp y la recepción de eventos antes de publicar el formulario. La firma X-Hub-Signature-256 se valida sobre el cuerpo original. Solo se vincula un mensaje de texto con un único PRO y el teléfono mexicano que se registró. El cliente debe pulsar Enviar y conservar el código. El nombre sale del formulario.
6. Aprobar una plantilla con dos variables de cuerpo (nombre, CL) y un botón URL con sufijo dinámico. Ejemplo de cuerpo «Hola {{1}}, tu trámite quedó concluido y liquidado. Tu folio es *{{2}}*. Abre tu pase al llegar a caja. Es personal y de un solo uso». Configurar el botón «Abrir pase» con https://gestordeautos.com.mx/ticket.html#t={{1}} y comprobar que el proveedor conserva el fragmento en el dispositivo. El cajero debe utilizar el mismo origen. Si la plantilla no admite el fragmento, validar otra plantilla antes de activar envíos. El enlace permite la primera activación, por lo que no se debe compartir.
7. Conectar las dos fuentes de evidencia descritas abajo. Activar pg_cron y pg_net y guardar en Vault gestoery_project_url (URL HTTPS sin diagonal final) y gestoery_dispatch_secret (mismo valor que DISPATCH_SECRET). Aplicar schedule-wash.sql. Cada minuto procesa hasta cinco envíos pendientes. Si hay un fallo de transporte se vuelve a intentar con el mismo pase, hasta cinco intentos. Una respuesta ambigua puede repetir el mensaje, nunca crea otro beneficio. Revisar en el panel fallos de entrega de Meta o reintentos agotados. Un acuse de recepción de Meta no equivale a entrega al cliente.
8. Probar teléfono, plantilla, sello de entrega, cámara física y dos cajas en paralelo antes de cambiar el sitio público. Coordinar migraciones y páginas de canje en una misma ventana. Vigilar el historial de pases pendientes. Para detener envíos se puede desprogramar el trabajo gestoery-wash-outbox en Cron.

## Canje de un solo uso con dos lecturas

Desplegar juntos el SQL de automatización, ticket.html, ticket.js, canje.html y canje.js. Las firmas anteriores de las funciones de consulta y canje se eliminan. Invalidar cachés y comprobar los pases pendientes antes del cambio.

- El cliente activa el enlace en su navegador habitual. La primera activación fija una huella SHA-256 del secreto aleatorio del navegador. Un enlace reenviado antes de ese momento puede ser activado por otra persona. Evitar modo privado. Borrar el almacenamiento o cambiar de navegador impide abrir el pase. No hay recuperación automática.
- Cada cajero necesita credenciales individuales y una sucursal activa. Mantener la cámara enfocada. La primera lectura abre una ventana de 25 segundos. La segunda requiere el QR actualizado, el mismo cajero y el reto de esa operación. Si se interrumpe, esperar a que se renueve el primer QR. El beneficio sigue siendo el mismo.
- Autorizar solo al ver «Lavado autorizado» en la propia caja tras el escaneo actual. Nunca aceptar una captura, un folio, un mensaje o la pantalla de otra persona como autorización. Ante un resultado sin confirmar, consultar el registro antes de dar el servicio. El servidor conserva la fecha y el identificador del cajero.
- Estas comprobaciones no acreditan proximidad física ni impiden la retransmisión en directo. Proteger el origen web y las cuentas de cajero. El enlace se conserva en la cola hasta que se registra la aceptación del envío. Después solo queda su huella en esa tabla.

## Contrato de los adaptadores externos

Cada fuente debe validar el evento con su proveedor, asociar la referencia al PRO correcto y verificar el estado definitivo. Estos endpoints internos no reciben directamente formatos de bancos. No enviar datos bancarios ni credenciales por WhatsApp. Los JSON siguientes usan identificadores de ejemplo.

- POST /functions/v1/gestoery/billing con {"id":"pago-123","kind":"paid","prefolio":"PRO00000001"} solo tras conciliación completa. Un anticipo no cuenta.
- POST /functions/v1/gestoery/fulfillment con {"id":"entrega-123","kind":"completed","prefolio":"PRO00000001"} al finalizar el trámite.

Enviar Content-Type application/json, X-Event-Time con segundos Unix y X-Signature con sha256= seguido del HMAC-SHA256 hexadecimal de la cadena tiempo + punto + cuerpo UTF-8 exacto. Firmar en servidor con la clave de esa fuente. En cada reintento conservar el id estable y renovar tiempo y firma. La ventana es de cinco minutos. Un 409 indica una referencia o estado no conciliado. No registrar tokens, mensajes completos ni URL de pases en logs. No hay inferencia de ventas a partir de texto libre.

## Validación local

Ejecutar node harness/check.js y node --test harness/whatsapp.test.mjs. Para PostgreSQL local seguir las instrucciones de harness/automation.cjs. Las pruebas no envían mensajes ni emiten cupones de producción.
