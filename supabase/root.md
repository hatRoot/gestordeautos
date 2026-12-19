# Activación de root

La tarjeta de Usuarios identifica al único propietario del sistema. Los perfiles locales del navegador siguen siendo independientes. La contraseña de root se guarda como hash bcrypt en private.root_account. El correo se toma de la identidad confirmada en Auth. El código por correo y la contraseña forman una verificación en dos pasos de la aplicación. La sesión de Supabase conserva su nivel AAL original.

## Despliegue

1. Ensayar primero en un proyecto de pruebas con las políticas de propietario y RBAC activo. Revisar el propietario existente y verificar la titularidad del correo y el UUID en Auth. No usar una cuenta de terceros. Revocar las sesiones anteriores y esperar a que venzan sus JWT antes del alta.
2. Aplicar `supabase-root.sql` como postgres con pgcrypto en extensions. Comprobar que private no esté expuesto a la API. En Authentication → Hooks activar [Custom Access Token](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook) con public.root_token_hook. Si ya existe otro hook, integrar ambos antes de continuar. Es indispensable mantenerlo activo mientras exista root. El rol root_pending debe permanecer inexistente y sin permisos. El hook limita los tokens de root hasta que el servidor confirma los dos pasos para ese session_id. Los tokens de acceso ya emitidos pueden seguir siendo válidos hasta su vencimiento.
3. Configurar el envío de correo de Auth y añadir el código `{{ .Token }}` a la [plantilla Magic Link](https://supabase.com/docs/guides/auth/auth-email-passwordless). Conservar los enlaces que utilicen otros flujos. Configurar de 6 a 10 dígitos y una vigencia máxima de diez minutos. Verificar límites de envío y protección contra abuso.
4. Desde la raíz del repositorio desplegar `supabase functions deploy create-user` y `supabase functions deploy root-login` en el proyecto verificado. Mantener la configuración de supabase/config.toml. Comprobar que las dos funciones lean sus claves internas. Nunca registrar cuerpos de solicitudes, códigos ni tokens.
5. Con conexión de postgres por TLS verificado, establecer PGHOST, PGUSER, PGDATABASE y PGSSLROOTCERT para el servidor confirmado. Usar el almacén de credenciales del cliente para acceder a postgres. Ejecutar `python3 supabase/install-root.py` desde una terminal privada con psycopg 3 instalado. La contraseña debe ser única, de 12 caracteres como mínimo y hasta 72 bytes. El instalador usa parámetros y no imprime la contraseña. Desactivar el registro de parámetros sensibles en el servidor.
6. Abrir `login.html?admin=1` e ingresar root. Validar la entrega del código, el rechazo de un código incorrecto, la entrada como owner y el cambio de contraseña. Probar también que una sesión de Auth sin los dos pasos no pueda leer datos privados ni crear usuarios. Verificar que no se pueda borrar, suspender o reasignar el propietario desde la aplicación. Conservar acceso de recuperación a la infraestructura separado del panel.

## Pruebas locales

Ejecutar `node --test harness/*.test.*` y `NODE_PATH=/tmp/ga-pg/node_modules node harness/root.cjs` con la instalación de PGlite indicada en harness/automation.cjs. Las pruebas no envían correo.
