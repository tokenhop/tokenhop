# Users & Teams: conceptos

tokenhop puede funcionar como un gateway de un solo usuario, que es como arranca, o como un gateway multiusuario para un hogar o un equipo pequeño. Esta página explica el vocabulario: usuarios, roles, espacios de trabajo, membresías, API keys, concesiones (grants) y presupuestos.

Siguientes pasos: [Hogares](/es/users/households), [Equipos](/es/users/teams), [Seguridad, claves y copias de seguridad](/es/users/security), [SSO](/es/users/sso), [Términos de los proveedores](/es/users/provider-terms).

---

## Activar users & teams

El interruptor **users & teams** está disponible desde v1.1.0 y está **desactivado por defecto**. Mientras está desactivado, tokenhop se comporta como una instalación de un solo usuario y ninguna de las páginas o APIs descritas en esta sección existe (responden 404). Excepción: **Usage → Budgets** funciona sin él, para presupuestos de espacio de trabajo y de API key (consulta [Presupuestos](#presupuestos)).

Para activarlo:

1. **Primero haz una copia de seguridad de tu master key.** Activar el interruptor activa el cifrado de credenciales y el almacenamiento de API keys con hash. Lee [Seguridad, claves y copias de seguridad](/es/users/security).
2. Actívalo de una de estas dos formas:
   - **Dashboard:** como owner o admin de la instancia, abre **Settings → Instance** y activa **Users & teams**. tokenhop te pide confirmación y enumera lo que cambia.
   - **Variable de entorno:** define `TOKENHOP_MULTI_USER=on`. La variable tiene prioridad sobre el dashboard. Mientras está definida, el interruptor del dashboard queda bloqueado y muestra "Set by TOKENHOP_MULTI_USER".
3. **Reinicia tokenhop la primera vez.** La primera activación hace una copia de seguridad de tus datos, aplica hash a las API keys y cifra las credenciales, y eso solo ocurre al arrancar. Hasta que reinicies, el interruptor indica que hay un reinicio pendiente y tokenhop sigue siendo de un solo usuario.

Los valores válidos para la variable son `on` y `off`. Cualquier otro valor detiene tokenhop al arrancar.

Después de la primera activación, el interruptor del dashboard tiene efecto inmediato, sin reiniciar. Desactivar users & teams **nunca** borra nada. Los usuarios, espacios de trabajo y membresías se conservan, y vuelven cuando lo activas de nuevo. Mientras está desactivado, solo el owner y los admins de la instancia pueden usar el dashboard. Las sesiones de los demás usuarios dejan de funcionar, por eso el dashboard te avisa cuando existe más de un usuario o un espacio de trabajo compartido. Las API keys siguen con hash y las credenciales siguen cifradas.

La exportación/importación de configuración y la restauración de copias de seguridad nunca cambian el interruptor. Solo cambia mediante el interruptor del dashboard o la variable de entorno.

En la primera activación tokenhop crea:

- una cuenta **owner** a partir de tu contraseña de administrador existente (nombre de usuario `owner`),
- un espacio de trabajo personal para el owner, y
- un espacio de trabajo compartido llamado **Default**, cuyo owner es el owner. Las conexiones de proveedores, combos y alias existentes se mueven a él. Las API keys existentes pasan a ser **service keys** en Default, así que tus clientes siguen funcionando sin cambios.

A partir de ahí, la página de inicio de sesión pide **Email or username** más la contraseña. Para las notas completas de actualización, consulta [Actualización](/es/upgrading).

---

## El modelo de un vistazo

```text
instance (one tokenhop server)
 ├─ users ............ owner | admin | user | pending
 │   └─ personal workspace (one per user, only that user is a member)
 └─ shared workspaces  (for example "Default")
     ├─ memberships ... owner | manager | member | viewer
     ├─ connections ... provider accounts and API keys
     ├─ combos, aliases, custom models
     ├─ API keys ...... user keys and service keys
     └─ budgets ....... workspace, member, key, grant (and user)

request:  API key ─► workspace ─► that workspace's connections (+ grants)
                       │
                       └─ budget check at key → user → member → workspace → grant
```

Cada conexión de proveedor, combo y API key pertenece exactamente a un espacio de trabajo. Una clave solo puede usar las conexiones de su propio espacio de trabajo, más las conexiones que se compartieron explícitamente con él mediante una concesión.

---

## Usuarios y roles de instancia

Un **usuario** es una persona con una cuenta. Un usuario puede iniciar sesión con contraseña, con SSO o con ambos. El rol de instancia controla lo que el usuario puede hacer en toda la instancia.

| Rol                  | Qué puede hacer                                                                                                                                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Owner**            | Todo lo que puede hacer un admin, además de transferir la propiedad y rotar la master key. Hay exactamente un owner.                                                                                                                                     |
| **Admin**            | Gestiona usuarios, espacios de trabajo compartidos, SSO y la configuración de la instancia, ejecuta operaciones en el host, sube presupuestos y lee el registro de auditoría. Los admins gestionan; no usan las conexiones personales de otras personas. |
| **User**             | Trabaja en sus propios espacios de trabajo. Es el rol normal.                                                                                                                                                                                            |
| **Pending approval** | Ha iniciado sesión pero no puede hacer nada hasta que un owner o admin apruebe la cuenta. Los nuevos inicios de sesión con SSO llegan aquí por defecto.                                                                                                  |

Solo el owner puede ascender a alguien a admin o quitarle el rol de admin. La cuenta owner no se puede desactivar ni eliminar; primero transfiere la propiedad. Los usuarios se gestionan en **Admin → Users**.

Los roles de instancia y los roles de espacio de trabajo son independientes. Ser admin no te convierte en miembro del espacio de trabajo de nadie.

---

## Espacios de trabajo

Un espacio de trabajo es un contenedor de conexiones, combos, claves y presupuestos.

| Tipo         | Quién está dentro                  | Uso típico                                             |
| ------------ | ---------------------------------- | ------------------------------------------------------ |
| **Personal** | Solo su owner. Uno por usuario.    | Tus propias suscripciones y tus propias claves.        |
| **Shared**   | Las personas que añades o invitas. | Un hogar o un equipo. El primero se llama **Default**. |

Los espacios de trabajo personales se crean automáticamente para cada usuario y llevan el nombre de la persona. Cambias de espacio de trabajo con el menú **Workspace** de la barra lateral. Las entradas personales muestran `(personal)` después del nombre.

Los admins no pueden usar las conexiones del espacio de trabajo personal de otra persona ni leer sus secretos. Los inicios de sesión de suscripción conectados allí siguen siendo privados para su owner, salvo que el owner o un admin comparta uno deliberadamente (consulta [Términos de los proveedores](/es/users/provider-terms)).

---

## Membresías y roles de espacio de trabajo

Una **membresía** incluye a un usuario en un espacio de trabajo compartido con un rol.

| Rol         | Qué puede hacer en ese espacio de trabajo                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Owner**   | Los mismos derechos que un manager. Los managers no pueden cambiar ni quitar al owner.                                                                                                |
| **Manager** | Gestionar miembros, conexiones, concesiones, API keys, combos y preferencias. Leer el registro de auditoría. Añadir o bajar presupuestos. Usar las conexiones del espacio de trabajo. |
| **Member**  | Usar las conexiones del espacio de trabajo, crear sus propias API keys, ver el uso y los presupuestos.                                                                                |
| **Viewer**  | Solo ver el uso y los presupuestos. No puede usar conexiones ni crear claves.                                                                                                         |

Las invitaciones pueden otorgar `manager`, `member` o `viewer`. Otorgar `manager` requiere un owner del espacio de trabajo o un admin de la instancia. Un espacio de trabajo compartido siempre conserva al menos un manager activo: se rechazan los cambios que quitarían al último.

Si el mapeo de grupos de SSO creó una membresía, esta pertenece al proveedor de identidad y el dashboard no la edita a mano. Consulta [SSO](/es/users/sso).

---

## API keys

Las API keys del gateway son lo que tus herramientas envían como token bearer. Gestiónalas en **Endpoint & keys**.

- **Formato:** las claves nuevas tienen el aspecto de `th_` seguido de 32 caracteres aleatorios.
- **Se muestran una vez:** cuando creas una clave, tokenhop la muestra una sola vez en un banner ("Copy it now, it won't be shown again") con un botón **Copy key**. Después solo se guarda y se muestra un **prefijo**, como `th_AbCdEfG…WxYz`. tokenhop no puede volver a mostrar la clave completa, así que crea una nueva si la pierdes.
- **Almacenamiento con hash:** el servidor guarda un hash con clave, no la clave. Perder la master key hace imposible validar las claves, por eso debes hacer una copia de seguridad de ella. Consulta [Seguridad](/es/users/security).
- **Claves heredadas:** las claves de antes de users & teams siguen funcionando. Llevan una etiqueta **Legacy** y un recordatorio para rotarlas: crea una clave nueva y elimina la antigua.

### Claves de usuario y claves de servicio

| Tipo        | Propietario                        | Cuando se quita a la persona                                                |
| ----------- | ---------------------------------- | --------------------------------------------------------------------------- |
| **User**    | Una persona                        | **Desaparece con ella** (ver abajo)                                         |
| **Service** | El espacio de trabajo, sin usuario | **Sobrevive** a los cambios de miembros. Solo los managers pueden crearlas. |

En el diálogo **Create API key**, la opción **Key owner** (`Me (user key)` o `Service key`) solo aparece si eres manager. Los miembros siempre crean una clave de usuario.

Una clave de usuario deja de funcionar cuando su propietario es desactivado, quitado del espacio de trabajo o eliminado. La revocación es permanente: volver a activar a la persona no recupera sus claves antiguas. Las claves de servicio no están ligadas a nadie. Úsalas para trabajos de CI, bots compartidos y cualquier cosa que deba sobrevivir a un miembro del equipo.

Las claves también se pueden limitar a ciertos modelos o combos, recibir una caducidad (7, 30 o 90 días, o una fecha personalizada) y un límite de gasto. La lista agrupa las claves como **My keys**, **Workspace service keys** y **Other users' keys**. Los managers ven el último grupo.

---

## Concesiones (grants)

Una **concesión** (grant) permite usar una conexión fuera de su propio espacio de trabajo. Úsala para compartir una conexión con otro espacio de trabajo, o con un miembro, sin moverla.

- Créala desde la acción **Share** de una conexión (**Providers**). Elige **A workspace** o **One member**.
- Opcionalmente restringe modelos, define solicitudes por minuto y tokens por minuto, y asocia un presupuesto con una ventana.
- Las conexiones con API key a proveedores marcados como compartibles, como las API keys de Anthropic y OpenAI, las puede compartir un manager del espacio de trabajo.
- **Los inicios de sesión de suscripción no se pueden compartir por defecto.** Los inicios de sesión OAuth siempre cuentan como ligados a una suscripción. Un owner o admin debe activar **Allow sharing subscription connections** en **Settings → Security & access** y después aceptar una advertencia sobre los términos del proveedor en cada compartición. Lee [Términos de los proveedores](/es/users/provider-terms) antes de hacerlo.
- Los destinatarios ven las conexiones compartidas en **Shared with you** en la página Providers.
- Mover una conexión a otro espacio de trabajo revoca sus concesiones activas. Consulta [Equipos](/es/users/teams).

---

## Presupuestos

Un **presupuesto** limita el costo, los tokens o las solicitudes durante una ventana de tiempo. Los gestionas en **Usage → Budgets**.

| Nivel         | Se aplica a                                             |
| ------------- | ------------------------------------------------------- |
| **API key**   | Una clave                                               |
| **User**      | Una persona, en todas sus claves (solo admins)          |
| **Member**    | Una persona dentro de un espacio de trabajo             |
| **Workspace** | Todo lo que hay en el espacio de trabajo                |
| **Grant**     | El tráfico enrutado a través de una conexión compartida |

- **Ventanas:** diaria, semanal o mensual según los límites del calendario UTC, o total (nunca se reinicia).
- **Límites:** costo en USD, tokens, solicitudes. Un presupuesto necesita al menos uno. Un porcentaje de **límite suave** opcional solo avisa.
- **Avisos:** tokenhop envía un aviso por presupuesto y ventana cuando el gasto supera el límite suave, y otro cuando el presupuesto rechaza una solicitud por primera vez. Un rechazo puede ocurrir antes de que el límite se haya gastado por completo, porque la comprobación cuenta la estimación de la solicitud y las solicitudes aún en curso, así que solicitudes más pequeñas pueden seguir pasando hasta que la ventana se reinicie. Las personas que pueden ver el presupuesto reciben una notificación emergente mientras la página Usage está abierta, y **Usage → Budgets** marca el presupuesto como **Soft limit reached** o **Limit hit** hasta que la ventana se reinicia. Cada aviso también queda registrado en el registro de auditoría. Un reinicio o una restauración de copia de seguridad no repite un aviso en la misma ventana, salvo que la restauración cambie los límites del presupuesto: como cualquier cambio de límite, eso vuelve a armar sus avisos. Cambiar los límites del presupuesto o el porcentaje del límite suave durante una ventana vuelve a armar sus avisos, de modo que pueden dispararse de nuevo para los nuevos límites.
- **Webhook:** cada espacio de trabajo también puede enviar sus avisos a una URL propia. Consulta [Webhook de presupuesto](#webhook-de-presupuesto) más abajo.
- **Cuentan todos los niveles.** Una solicitud debe pasar los presupuestos de clave, usuario, miembro y espacio de trabajo, más el presupuesto de la concesión cuando se enruta a través de una. Si algún nivel está excedido, la solicitud se rechaza.
- **Reserva antes de la llamada.** Antes de enviar nada al upstream, tokenhop estima el costo de la solicitud y lo reserva en cada nivel. Si la reserva no cabe, el cliente recibe un HTTP `429` con un error al estilo de OpenAI: `code: "budget_exceeded"`, más el `level` y la `window` que se excedieron. Después de la respuesta, la reserva se sustituye por el uso registrado; si la solicitud termina sin uso registrado, la reserva se libera. La estimación usa la entrada más `max_tokens`, o una cantidad fija pequeña para modelos sin precios y solicitudes que no son de tokens, así que el gasto real puede superar un límite. Los presupuestos son la contabilidad propia de tokenhop, una salvaguarda, no una garantía de facturación: para un tope estricto, define también un límite de gasto en el proveedor.
- **Quién puede cambiar qué:** los managers pueden añadir presupuestos y bajarlos. **Subir o quitar** un límite requiere un owner o admin de la instancia. Un presupuesto de clave no puede superar el presupuesto del espacio de trabajo para la misma ventana.
- **Sin Users & teams:** el administrador del dashboard puede definir presupuestos **Workspace** y **API key** en el espacio de trabajo Default. La aplicación y el 429 son los mismos. Los presupuestos de usuario, miembro y concesión necesitan Users & teams. Activarlo después conserva estos presupuestos. Una vez que existen cuentas, un owner o admin necesita una membresía en Default para gestionarlos. Esto incluye el inicio de sesión desactivado: el selector de API keys también lista ahí las claves del espacio de trabajo Default.
- **Mover presupuestos:** la exportación de configuración (**Settings → Data & backup**) incluye los presupuestos del espacio de trabajo Default: presupuestos de espacio de trabajo, API key, miembro y concesión, o solo los de espacio de trabajo y API key mientras Users & teams está desactivado. Una exportación de espacio de trabajo incluye solo el presupuesto propio de ese espacio de trabajo. Ambas incluyen solo los límites, nunca el gasto ni los avisos. Al importar, un presupuesto cuya clave, miembro o concesión no existe en esta instancia se omite y aparece en la vista previa de la importación; nunca se asocia a otra cosa. En una importación de configuración, un presupuesto que coincide con uno existente (mismo nivel, destino y ventana) se actualiza en su lugar, y un presupuesto de API key superior al presupuesto del espacio de trabajo para su ventana se omite, salvo que suba un presupuesto de clave existente (la misma regla que **Usage → Budgets**). Una importación de espacio de trabajo nunca fusiona: si el destino ya tiene un presupuesto de espacio de trabajo para esa ventana, se rechaza toda la importación (`TRANSFER_CONFLICT`). Los límites no válidos hacen fallar toda la importación; los campos desconocidos de una entrada de presupuesto se ignoran con una advertencia. Los archivos de versiones anteriores, que no tienen presupuestos, se importan como antes. Una copia de seguridad completa de la instancia incluye todos los presupuestos mientras Users & teams está activado, y los presupuestos de espacio de trabajo y API key del espacio de trabajo Default mientras está desactivado (solo límites, nunca gasto ni avisos). Restaurar una copia de seguridad antigua sin presupuestos conserva los presupuestos actuales mientras Users & teams está activado, o con almacenamiento de claves simple (heredado); con Users & teams desactivado y claves con hash, los elimina. Los webhooks de presupuesto nunca se incluyen en una exportación de configuración, de espacio de trabajo ni de instancia.
- **Eliminar una clave:** eliminar una API key sin Users & teams (almacenamiento de claves heredado) también elimina sus presupuestos, y cada eliminación queda registrada en el registro de auditoría. Una vez que las claves usan almacenamiento con hash (Users & teams), eliminar una clave la revoca y conserva sus presupuestos.
- **Eliminar un usuario:** eliminar un usuario también elimina los presupuestos de lo que va con él: su presupuesto de usuario, sus presupuestos de miembro, los presupuestos de sus API keys (almacenamiento de claves con hash; las claves heredadas no tienen propietario y conservan sus presupuestos) y de las concesiones que se le otorgaron, y todos los presupuestos de su espacio de trabajo personal (incluidos los presupuestos de concesiones de sus conexiones a otras personas). Cada eliminación queda registrada en el registro de auditoría.
- **Restauraciones:** restaurar una copia de seguridad elimina los presupuestos cuyo destino reemplazó la restauración: presupuestos de API key, concesión, miembro y usuario cuya clave, concesión, membresía o usuario ya no existe. Cada una de estas eliminaciones queda registrada en el registro de auditoría. Una copia de seguridad hecha mientras Users & teams estaba desactivado también reemplaza los presupuestos de espacio de trabajo y API key del espacio de trabajo Default: los que no contiene se eliminan, y cada eliminación queda registrada en el registro de auditoría. Restaurar una copia de seguridad antigua sin presupuestos con Users & teams desactivado y claves con hash los elimina mediante el reemplazo del espacio de trabajo, sin una entrada de auditoría por presupuesto (ver arriba). Restaurar una instantánea de la instancia que incluye datos de users & teams (formato v2 o v3) elimina todos los webhooks de presupuesto; vuelve a añadirlos después. Una restauración de instantánea heredada (v1) los deja como están.
- El tráfico de suscripción no tiene una factura por token. Su gasto se muestra como una estimación ("Notional spend … estimate, not billing").

### Webhook de presupuesto

Un espacio de trabajo puede tener un webhook opcional, definido en **Usage → Budgets** debajo de la lista de presupuestos. tokenhop le envía un `POST` firmado para los mismos dos eventos que los avisos anteriores: el cruce del límite suave y el primer rechazo, una vez por presupuesto y ventana. Un reinicio no los reenvía. Cambiar un límite o el % del límite suave dentro de la ventana vuelve a armar el aviso, y el siguiente cruce se envía con un `id` nuevo.

- **Quién lo gestiona:** con Users & teams activado, los owners y managers del espacio de trabajo (un owner o admin de la instancia necesita una membresía en el espacio de trabajo). Con Users & teams desactivado, el administrador del dashboard, para el espacio de trabajo Default. Cada cambio queda registrado en el registro de auditoría.
- **Secreto de firma:** tokenhop crea un secreto (`whsec_…`) cuando añades el webhook y lo muestra **una vez**. Cópialo en ese momento. **Rotate secret** lo reemplaza al instante; el secreto antiguo deja de funcionar. Una vez activo el cifrado de credenciales (se activa con Users & teams; consulta [Seguridad](/es/users/security)), el secreto se cifra en reposo; hasta entonces se almacena como las demás credenciales de proveedores. Nunca aparece en respuestas de la API, logs, entradas de auditoría ni exportaciones.
- **Enabled:** desactiva el webhook para pausar los envíos sin perder la URL ni el secreto.

El cuerpo de la solicitud es JSON:

```json
{
  "type": "budget.soft_limit",
  "id": "<budgetId>:soft:<windowStart>:<12 hex>",
  "budgetId": "…",
  "workspaceId": "…",
  "scope": { "type": "workspace", "id": "…" },
  "window": "day",
  "windowStart": "2026-11-05T00:00:00.000Z",
  "resetAt": "2026-11-06T00:00:00.000Z",
  "limits": { "usd": 10, "tokens": null, "requests": null },
  "spent": { "usd": 8.1, "tokens": 0, "requests": 12 },
  "threshold": { "percent": 80 },
  "timestamp": "2026-11-05T14:02:11.000Z"
}
```

`type` es `budget.soft_limit` o `budget.hard_limit` (el primer rechazo). `threshold.percent` es el porcentaje del límite suave del presupuesto para un aviso suave y `100` para uno estricto. `resetAt` es `null` para un presupuesto total.

Encabezados:

- `x-tokenhop-signature: t=<unix seconds>,v1=<hex>`, donde `v1` es el HMAC-SHA256 de `<t>.<raw body>` con el secreto de firma como clave.
- `x-tokenhop-webhook-id`: el mismo valor que el `id` del cuerpo. Se mantiene igual en los reintentos de un mismo aviso, así que úsalo para descartar duplicados. Un aviso que se vuelve a armar por un cambio de límite o del % suave recibe un `id` nuevo.

Para verificar una solicitud en Node, usa el cuerpo sin procesar exactamente como se recibió:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(rawBody, signatureHeader, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(signatureHeader.split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const given = Buffer.from(parts.v1 ?? "", "hex");
  const want = Buffer.from(expected, "hex");
  return given.length === want.length && timingSafeEqual(given, want);
}
```

Entrega:

- El envío nunca ralentiza ni bloquea las solicitudes del gateway: se ejecuta en segundo plano después de registrar el aviso.
- Hasta 3 intentos: el primero de inmediato, el segundo 2 segundos después de que falle el primero, el tercero 10 segundos después. Cada intento (búsqueda DNS, conexión y respuesta) tiene un plazo de 5 segundos. Cualquier `2xx` es un éxito. Los fallos de DNS, errores de red, tiempos de espera agotados, `5xx`, `408` y `429` se reintentan; los `3xx` y los demás `4xx`, no. Las redirecciones nunca se siguen.
- Una entrega aún pendiente cuando tokenhop se detiene se descarta.
- Los fallos se registran solo con el host de destino, nunca con la URL completa ni el secreto.

Destinos permitidos:

- Por defecto, solo URLs `https` en internet pública. Se rechazan las URLs con nombre de usuario, contraseña o `#fragment`. Al guardar se comprueba la propia URL: esquema, una IP literal o un nombre de host bloqueado, e información de usuario. Antes de cada intento, tokenhop resuelve el nombre de host y comprueba cada dirección que devuelve; una sola dirección bloqueada rechaza el intento.
- Un owner o admin de la instancia puede activar **Settings → Security & access → Budget webhooks: allow private networks** para permitir también direcciones privadas (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`), loopback y `localhost`, direcciones IPv6 locales únicas y `http` simple. Con esta opción activada, tokenhop también consulta al resolvedor del sistema (el archivo hosts y los dominios de búsqueda DNS) cuando el DNS público no conoce un nombre, por ejemplo `host.docker.internal`; cada dirección que devuelve se comprueba de la misma forma. Sin la opción, solo se usan respuestas de DNS público.
- Las direcciones link-local (`169.254.0.0/16`, `fe80::/10`) y los endpoints de metadatos de la nube (`169.254.169.254`, `100.100.100.200`, `168.63.129.16` (Azure WireServer), `fd00:ec2::254`, `fd20:ce::254`, `fd00:c1::a9fe:a9fe`, `metadata.google.internal`, `metadata.goog`, `metadata`, `instance-data`) siempre están bloqueados, incluso con esa opción activada.

Los webhooks no forman parte de ninguna exportación. Restaurar una instantánea de la instancia que incluye datos de users & teams (formato v2 o v3) los elimina; una restauración heredada (v1) los deja como están.

---

## Inicio de sesión y sesiones

- **Sign out** (menú de la cuenta) cierra solo la sesión actual del navegador. Tus otros dispositivos siguen con la sesión iniciada.
- **Sign out everywhere** cierra todas las sesiones en todos los navegadores y dispositivos. También está en **Settings → My account**, que lista tus dispositivos con sesión iniciada.
- Un admin puede usar **Sign out everywhere** en la página de un usuario en **Admin → Users**. Eso cierra solo sus sesiones de navegador; sus API keys siguen funcionando.
- Desactivar un usuario, cambiar su rol o cambiar su contraseña también cierra sus sesiones.

---

## A dónde ir después

- Configuración familiar: [Hogares](/es/users/households)
- Configuración de un equipo compartido, registro de auditoría y bajas: [Equipos](/es/users/teams)
- Cifrado, copia de seguridad de la master key, exportación e importación: [Seguridad, claves y copias de seguridad](/es/users/security)
- Inicio de sesión con un proveedor de identidad: [SSO](/es/users/sso)
- Qué inicios de sesión puedes compartir: [Términos de los proveedores](/es/users/provider-terms)
