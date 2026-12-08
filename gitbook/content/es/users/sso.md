# Inicio de sesión único (OIDC y SAML)

Permite que las personas inicien sesión en tokenhop con tu proveedor de identidad (IdP) y mapea los grupos del IdP a roles de instancia y espacios de trabajo. Esta página recorre authentik como ejemplo práctico y después enumera la configuración exacta para OIDC y SAML genéricos.

> **El mapeo de grupos y espacios de trabajo necesita users & teams activado.** El mapeo descrito aquí (grupos permitidos, grupos de administradores, grupo → espacio de trabajo, aprobación pendiente) solo se ejecuta cuando el interruptor users & teams está activado: Settings → Instance → Users & teams, o `TOKENHOP_MULTI_USER=on` (disponible desde v1.1.0 y desactivado por defecto). Con el interruptor desactivado, SSO es un simple inicio de sesión para el único administrador. Consulta [Conceptos](/es/users/concepts) para el vocabulario (roles de instancia, espacios de trabajo, membresías).

---

## Cómo funciona el inicio de sesión con SSO

1. Una persona hace clic en el botón de SSO de la página de inicio de sesión. tokenhop la envía a tu IdP.
2. El IdP devuelve una identidad verificada: emisor más sujeto (el `sub` de OIDC, o el NameID de SAML) y, normalmente, un correo electrónico y una lista de grupos.
3. tokenhop busca la cuenta vinculada a ese par `(issuer, subject)`. **Nunca vincula cuentas solo por el correo electrónico.**
4. Una identidad que aparece por primera vez se convierte en una cuenta nueva. Empieza como **Pending approval**, salvo que el rol por defecto sea **User**, y un admin la aprueba (consulta [Aprobación pendiente](#aprobación-pendiente)).
5. En cada inicio de sesión se vuelven a leer los grupos y se resincronizan el rol y las membresías de espacios de trabajo.

---

## Ejemplo práctico: authentik (OIDC)

### 1. Crea el proveedor

En authentik, crea un proveedor OAuth2/OpenID (y una aplicación que lo use):

- **Client type:** confidential. Anota el **Client ID** y el **Client Secret**.
- **Redirect URI:** una coincidencia estricta para `https://tokenhop.example.com/api/auth/oidc/callback`. Usa tu URL pública real.
- **Signing Key: selecciona un certificado.** Elige cualquier par de certificado y clave disponible (authentik incluye uno autofirmado). Las compilaciones anteriores a v0.5.2 no pueden iniciar sesión sin él, y las compilaciones actuales lo recomiendan encarecidamente (ver abajo).

### Por qué importa la clave de firma

Cuando no se selecciona una clave de firma, authentik firma los id_tokens con `HS256` y el client secret del proveedor. No publica ninguna clave pública (JWKS) para ellos. El comportamiento en tokenhop depende de la compilación:

- **Las compilaciones actuales** verifican los id_tokens `HS256`, `HS384` y `HS512` contra el client secret, pero solo si el documento de descubrimiento del IdP incluye ese algoritmo en `id_token_signing_alg_values_supported` (cuando el descubrimiento no incluye nada utilizable, solo se aceptan algoritmos asimétricos). Los tokens sin firmar (`alg: none`) siempre se rechazan, y el nonce del inicio de sesión siempre se comprueba. El inicio de sesión funciona.
- **Las compilaciones antiguas** (anteriores a v0.5.2) solo aceptaban firmas asimétricas y no podían iniciar sesión con los tokens `HS256` por defecto de authentik.

Incluso en una compilación actual, selecciona una clave de firma. Settings → Single sign-on → **Test sign-in** avisa cuando el proveedor solo ofrece `HS*` y recomienda una clave `RS256`. Una clave asimétrica además sigue funcionando si se rota el client secret.

### 2. Añade un scope mapping de grupos

authentik no envía ningún claim de grupos por defecto. Crea un **scope mapping** con el nombre de scope `groups` y esta expresión:

```python
return {"groups": [group.name for group in request.user.all_groups()]}
```

`all_groups()` incluye los grupos padre. Usa `user.groups.all()` en su lugar para enviar solo las membresías directas. Después:

- Añade el mapping a los **Scopes** del proveedor.
- Añade `groups` al campo **Scopes** de tokenhop (paso siguiente), porque el cliente debe solicitar el scope o authentik no devolverá el claim.

tokenhop lee primero el claim del id_token. Si el claim no está, llama al endpoint UserInfo con el access token y lo lee allí. Dos formas de hacer que esto funcione con authentik:

- Activa **Include claims in id_token** en el proveedor, para que los grupos lleguen en el id_token. De lo contrario, authentik devuelve los claims de los scope mappings solo desde UserInfo.
- O déjalo desactivado y mantén accesible el endpoint UserInfo. La respuesta de UserInfo debe llevar el mismo `sub` (y `iss`, si está presente) que el id_token, con un tiempo de espera de 5 segundos.

**Envía siempre el claim, incluso para usuarios sin grupos.** Si el claim falta o está mal formado en ambos sitios, el inicio de sesión se rechaza con "Your sign-in provider did not send group information", incluso cuando no hay restricciones de grupo configuradas. Una lista vacía está bien.

### 3. Configura tokenhop

Abre **Settings → Single sign-on**:

| Campo                     | Valor                                                                           |
| ------------------------- | ------------------------------------------------------------------------------- |
| Protocol                  | OIDC                                                                            |
| Issuer URL                | `https://auth.example.com/application/o/<slug>/`                                |
| Client ID / Client secret | Del proveedor de authentik. El secreto es de solo escritura después de guardar. |
| Scopes                    | `openid profile email groups`                                                   |

Haz clic en **Save OIDC settings** y luego en **Test sign-in** (guarda, carga el documento de descubrimiento y comprueba el client secret).

Define **Sign-in method** como **Both** mientras haces pruebas, para que el inicio de sesión con contraseña siga disponible. Cambia a **SSO only** cuando SSO funcione. Si te quedas sin acceso, consulta [Seguridad](/es/users/security) para `tokenhop auth reset-mode password`.

### 4. Define la política de grupos

Abre **Admin → SSO provisioning** (necesita users & teams activado y la capacidad de configuración: owner o admin):

- **OIDC groups claim:** la ruta del claim, por defecto `groups`. Los claims anidados usan puntos, hasta 5 niveles.
- **Default role:** **Pending approval** (por defecto) o **User**.
- **Allowed groups:** un nombre de grupo por línea. **Vacío significa que cualquier identidad autenticada puede iniciar sesión.** Si se define, un usuario debe estar en al menos uno de ellos.
- **Admin groups:** sus miembros se convierten en admins de la instancia.
- **Workspace mapping:** grupo → espacio de trabajo compartido + rol (Manager, Member o Viewer).

**Preview draft** prueba el borrador sin guardar contra tu propia identidad. Muestra los grupos que envió el IdP, la decisión de inicio de sesión, la coincidencia de admin, el rol de la cuenta nueva y las membresías de espacios de trabajo resultantes. No se guarda nada y tu cuenta no cambia.

Los nombres de grupo se comparan de forma exacta (distinguen mayúsculas y minúsculas). Se leen como máximo 100 grupos por inicio de sesión, cada uno de hasta 256 caracteres. Una cadena escalar cuenta como un grupo; tokenhop no divide cadenas separadas por comas.

---

## Cómo se convierten los grupos en roles y membresías

- **Allowed groups** controla el inicio de sesión. Un usuario fuera de todos los grupos permitidos ve "Your account is not in a group that may sign in here."
- **Admin groups:** un usuario de uno de ellos que sea `user` o `pending` pasa a ser `admin`, marcado como otorgado por el IdP. Si después sale del grupo, ese rol de admin otorgado por el IdP vuelve a `user`. Los admins ascendidos a mano no son degradados por SSO, y el **owner** nunca es modificado por SSO.
- **Workspace mapping:** cada grupo que coincide añade al usuario al espacio de trabajo de destino. Si varios grupos apuntan a un mismo espacio de trabajo, gana el rol **más alto** (Manager > Member > Viewer). Solo los espacios de trabajo **compartidos** pueden ser destinos; un mapeo a un espacio de trabajo eliminado o personal hace que el inicio de sesión falle con "Could not finish setting up your account" hasta que corrijas el mapa.
- **Solo se sincronizan las membresías que provienen del IdP.** Las membresías añadidas a mano o por invitación nunca se tocan. Quitar a un usuario de un grupo elimina solo la membresía que creó el IdP.
- Un cambio de rol o de membresías revoca las sesiones del usuario (se incrementa la versión de sesión), así que vuelve a iniciar sesión con el nuevo acceso.

### Aprobación pendiente

Con **Default role = Pending approval**, las cuentas nuevas de SSO llegan a **Waiting for approval** y no pueden iniciar sesión ni unirse a nada. Un admin abre **Admin → Users → el usuario** y hace clic en **Approve as user**. Después, el usuario vuelve a iniciar sesión. Una [invitación](/es/users/teams) válida aprueba la cuenta directamente como `user`.

---

## Vincular la cuenta SSO del owner

El owner existe antes de configurar SSO (proviene del inicio de sesión con contraseña). Las identidades SSO solo se vinculan al owner mediante una de dos pruebas explícitas, de modo que un desconocido que inicie sesión primero no pueda quedarse con la cuenta owner. Hasta que el owner se vincule, su inicio de sesión con SSO crea una cuenta separada y pendiente.

### Opción 1: `TOKENHOP_OWNER_EMAIL`

Define el correo del owner en el entorno:

```bash
TOKENHOP_OWNER_EMAIL=owner@example.com
```

El primer inicio de sesión con SSO cuyo correo **verificado** coincida (sin distinguir mayúsculas y minúsculas) se vincula al owner. Esto funciona **una vez**. El IdP debe enviar `email` **y** `email_verified: true` en el id_token. De lo contrario, el inicio de sesión se aprovisiona como un usuario pendiente separado. Para SAML, cuenta como verificado un valor con forma de correo del atributo de correo configurado (o `email`, `mail` y similares) o un NameID con formato `emailAddress`.

### Opción 2: token de configuración

Cuando SSO está configurado y no existe ni `TOKENHOP_OWNER_EMAIL` ni un vínculo SSO, tokenhop imprime un token de configuración del owner de un solo uso en la salida del servidor al arrancar. Genera uno nuevo cuando quieras, desde el host:

```bash
tokenhop auth setup-token [--port <port>]
```

El token es válido durante 60 minutos y funciona una vez. Abre una de estas URLs en tu instancia e inicia sesión con la cuenta SSO del owner. Abre el enlace en una ventana privada y no lo compartas; el token es de un solo uso y caduca a los 60 minutos.

```text
/api/auth/oidc/start?setupToken=<token>
/api/auth/saml/start?setupToken=<token>
```

La vinculación es permanente. El comando es local del host y necesita users & teams activado.

---

## Reautenticación con SSO para copias de seguridad

Las exportaciones e importaciones de instancia y de espacio de trabajo te piden que demuestres de nuevo quién eres. Además de tu contraseña, puedes usar **Verify with single sign-on** en los diálogos de copia de seguridad (**Settings → Data & backup**). El botón aparece cuando tu cuenta tiene una identidad OIDC o SAML vinculada (si tienes ambas vinculadas, elige el proveedor).

- Te envía a tu IdP para un inicio de sesión **nuevo**. A OIDC se le pide reautenticar (`prompt=login`, `max_age=0`) y el id_token debe llevar `auth_time`; SAML solicita `ForceAuthn`. Un proveedor que omite `auth_time` no se puede usar para esto.
- Vuelves al mismo diálogo con **Verified with single sign-on**. La prueba es **de un solo uso** y dura **5 minutos**: sirve para una importación o una descarga.
- Está ligada a esa acción exacta, a tu usuario y (para acciones de espacio de trabajo) al espacio de trabajo. Un intento fallido o reutilizado la consume, y a partir de entonces solo se acepta una nueva comprobación de SSO, no una contraseña.
- **Importación:** la página se recarga en el IdP, así que el diálogo te pide **elegir de nuevo el archivo de copia de seguridad** cuando vuelves.
- **Quién:** una copia de seguridad de espacio de trabajo necesita al **owner** del espacio de trabajo. Una copia de seguridad de instancia necesita un **owner o admin** de la instancia. Forzar una restauración de instancia que reemplaza usuarios distintos es exclusivo del owner.
- **La CLI no puede usar pruebas de SSO.** Pertenecen a las sesiones del navegador; el token de la CLI y los principales locales se rechazan. Consulta [Seguridad](/es/users/security) para la vía con contraseña.

---

## Referencia de OIDC genérico

tokenhop usa el flujo de código de autorización con PKCE (`S256`) y un nonce, y envía el client secret al endpoint de token.

| Opción (Settings → Single sign-on)               | Clave              | Valor por defecto      |
| ------------------------------------------------ | ------------------ | ---------------------- |
| Sign-in method (Password only / SSO only / Both) | `authMode`         | `password`             |
| Protocol (OIDC / SAML 2.0)                       | `ssoType`          | `oidc`                 |
| Issuer URL                                       | `oidcIssuerUrl`    | vacío                  |
| Client ID                                        | `oidcClientId`     | vacío                  |
| Client secret (de solo escritura)                | `oidcClientSecret` | vacío                  |
| Scopes                                           | `oidcScopes`       | `openid profile email` |
| Button label                                     | `oidcLoginLabel`   | `Sign in with OIDC`    |
| OIDC groups claim (Admin → SSO provisioning)     | `ssoGroupsClaim`   | `groups`               |

- **Redirect URI que debes registrar en el IdP:** `<public origin>/api/auth/oidc/callback`. El inicio de sesión empieza en `/api/auth/oidc/start`.
- **Origen público:** define `BASE_URL` con el esquema, host y puerto públicos exactos cuando tokenhop está detrás de un proxy. De lo contrario, tokenhop lo deduce de los encabezados de la solicitud.
- **Descubrimiento:** `<issuer>/.well-known/openid-configuration` debe cargarse. Debe incluir los endpoints de autorización, token y JWKS, además de UserInfo si dependes del respaldo de grupos.
- **Comprobaciones del token:** el emisor, la audiencia (el client ID) y el nonce del id_token deben coincidir. `RS*`, `PS*`, `ES*` y `EdDSA` se verifican contra el JWKS; `HS*`, contra el client secret (ver arriba).
- **Claims usados:** `sub` (obligatorio, con `iss`), `email` y `email_verified` (vinculación del owner e invitaciones), y `preferred_username`, `email` o `name` para el nombre visible.
- **Los errores de callback** aparecen en la página de inicio de sesión como mensajes cortos, por ejemplo `oidc_invalid_state` (el inicio de sesión caducó o empezó en otra pestaña) y `sso_groups_unavailable`.

---

## Referencia de SAML

| Opción                                           | Clave                 | Valor por defecto       |
| ------------------------------------------------ | --------------------- | ----------------------- |
| Single sign-on service URL                       | `samlEntryPoint`      | vacío                   |
| SP entity ID / audience                          | `samlIssuer`          | `urn:tokenhop:sp`       |
| IdP X.509 certificate                            | `samlCert`            | vacío                   |
| Login button label                               | `samlLoginLabel`      | `Sign in with SAML SSO` |
| Email claim attribute                            | `samlAttributeEmail`  | `email`                 |
| Display name claim                               | `samlAttributeName`   | `name`                  |
| SAML groups attribute (Admin → SSO provisioning) | `samlAttributeGroups` | `groups`                |

- **URL de ACS (callback):** `<public origin>/api/auth/saml/acs`. El inicio de sesión empieza en `/api/auth/saml/start`.
- **XML de metadatos del SP:** `<public origin>/api/auth/saml/metadata` (cópialo o usa **Download XML** en la página de configuración). Los metadatos se construyen a partir del origen desde el que los solicitas, así que ábrelos mediante la URL pública cuando tokenhop está detrás de un proxy.
- **Importación:** **Upload metadata XML** rellena la URL de SSO y el certificado a partir de los metadatos de tu IdP. **Test sign-in** comprueba la configuración.
- **Firmas:** tanto la respuesta **como** la aserción deben estar firmadas con el certificado que pegaste. Las respuestas sin firmar o firmadas parcialmente se rechazan. Desfase de reloj permitido: 60 segundos.
- **NameID:** el NameID es el sujeto estable de la cuenta. Usa `EmailAddress` o `Unspecified`, y un valor que no cambie.
- **Grupos:** envía un atributo multivalor con el nombre indicado en **SAML groups attribute** (clave exacta; los nombres con estilo URI se conservan literalmente). Igual que con OIDC, el atributo debe estar presente; una lista vacía está bien.
- **Cambiar el entity ID** en una instalación existente requiere el mismo cambio en el IdP en un solo paso (consulta [Actualización](/es/upgrading)).

---

## Solución de problemas de inicio de sesión

| Mensaje en la página de inicio de sesión                 | Significado                                                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Your account is not in a group that may sign in here.    | **Allowed groups** está definido y el usuario no coincide con ninguno.                                   |
| Your sign-in provider did not send group information.    | Falta el claim o atributo de grupos. Revisa el scope mapping, el campo **Scopes** y el nombre del claim. |
| This single sign-on account isn't linked to a user here. | No se pudo aprovisionar una identidad no vinculada. Vincula primero al owner, o pide ayuda a un admin.   |
| This account is waiting for an admin to approve it.      | Aprobación pendiente.                                                                                    |
| Could not finish setting up your account.                | Un mapeo de espacio de trabajo apunta a un espacio de trabajo inexistente o personal.                    |

---

## Siguientes pasos

- [Conceptos](/es/users/concepts): roles de instancia, espacios de trabajo y membresías
- [Equipos](/es/users/teams): invitaciones, miembros y administración de espacios de trabajo
- [Seguridad](/es/users/security): cifrado, copias de seguridad y recuperación cuando te quedas sin acceso
