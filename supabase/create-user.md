# Alta de cuentas desde el panel

La función requiere Supabase Auth y las migraciones de socios, propietario, RBAC y RBAC activo del proyecto. Comprueba que ya exista un perfil de propietario activo y que las políticas de inserción estén instaladas. Mantén habilitada la verificación JWT del gateway. La función valida también el token mediante Auth y consulta el perfil actual en el servidor.

En un proyecto de pruebas vinculado, ejecuta `supabase functions deploy create-user`. La función usa las variables internas `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`. Nunca copies esta clave al navegador ni al repositorio.

Envía por POST el JWT de la sesión en Authorization como Bearer y un objeto JSON con `full_name`, `email`, `phone`, `contacts_verified`, `password`, `role` y `partner_code`. El formulario y la función admiten contraseñas de 12 a 64 caracteres. Socio y cajero requieren código de sucursal activa. Omite el código para admin, supervisor, ventas, gestor, contador y cliente. El propietario debe verificar el correo por separado antes del alta. La cuenta queda confirmada sin correo de invitación y la sesión del propietario se conserva.

El éxito devuelve `{"ok":true}`. Ante un error se devuelve `ok` falso y un mensaje. Si falla la inserción del perfil, se intenta eliminar únicamente el usuario recién creado. Auth y perfiles no comparten una transacción. Si se corta la conexión o la respuesta indica un alta incompleta, revisa Auth y perfiles antes de volver a crear la cuenta. La auditoría es posterior al alta y su fallo genera una advertencia en los registros de la función.

Ejecuta `node --test harness/create-user.test.mjs` con Node 24 o posterior para las pruebas simuladas. Antes de publicar, prueba con cuentas de ensayo el rechazo de usuarios sin autorización, la sesión del propietario, la asignación de sucursal y el inicio de sesión independiente del nuevo usuario.

## Contactos y recuperación

El alta administrativa requiere teléfono internacional en `phone` y `contacts_verified` en verdadero. El propietario debe verificar de forma independiente que ambos datos pertenecen a la persona antes de confirmar la casilla. Supabase Auth conserva el correo y el teléfono. El formulario no envía un desafío de validación al crear la cuenta.

Aplicar `supabase-recovery.sql` después de RBAC activo y desplegar `recover-password`. Incluir `{{ .Token }}` en la plantilla Reset password. Configurar [SMTP](https://supabase.com/docs/guides/auth/auth-smtp) para usuarios que no son integrantes del proyecto. Para SMS y WhatsApp configurar en Auth un [proveedor telefónico compatible](https://supabase.com/docs/guides/auth/phone-login) y comprobar la entrega de cada canal. La función usa el token verificado del usuario para cambiar la contraseña y solicita cerrar sus sesiones. La vigencia de los JWT ya emitidos depende de su tiempo de expiración.

Desplegar `admin-user-details` para mostrar teléfono y atributos de Auth en el detalle, y `admin-set-user-password` para permitir que el propietario activo restablezca contraseñas de cuentas no propietarias. Ambas funciones validan el JWT y el rol activo del propietario. El restablecimiento nunca permite cambiar la contraseña de `root`.
