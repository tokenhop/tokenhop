# Equipos

Un equipo comparte un servidor tokenhop mediante un **espacio de trabajo compartido**: conexiones de proveedores compartidas, roles para cada persona, presupuestos por miembro y un registro de auditoría. Esta página cubre la configuración del día a día y qué ocurre cuando alguien se va.

Primero activa users & teams y haz una copia de seguridad de tu master key: consulta [Activar users & teams](/es/users/concepts#activar-users--teams) y [Seguridad, claves y copias de seguridad](/es/users/security). Para el vocabulario, consulta [Conceptos](/es/users/concepts). Para familias pequeñas, consulta [Hogares](/es/users/households).

---

## El espacio de trabajo compartido

Cuando se activa users & teams por primera vez, tokenhop crea un espacio de trabajo compartido llamado **Default**, cuyo owner es el owner de la instancia. Tus conexiones, combos y alias existentes ya están en él, y tus API keys antiguas son service keys allí. La mayoría de los equipos simplemente usan Default.

En el día a día, un owner o admin de la instancia gestiona a las personas en **Admin → Workspaces**. Selecciona un espacio de trabajo para ver sus **Members** e **Invitations**.

- **Añadir un usuario existente:** en **Members**, elige el usuario y un rol y selecciona **Add member**.
- **Invitar a alguien nuevo:** en **Invitations**, elige un **Role** (`Manager`, `Member` o `Viewer`), opcionalmente introduce un **Email**, selecciona **Create invitation** y **Copy link**. El enlace se muestra una vez, caduca a los siete días y funciona una sola vez. tokenhop no envía correos electrónicos, así que entrégalo tú. Si defines un correo, la persona debe usar esa dirección.
- **Cambiar un rol o quitar a alguien:** usa el selector de rol y el botón de quitar en la fila del miembro. Un espacio de trabajo siempre conserva al menos un manager activo.
- **Mapear grupos de tu proveedor de identidad:** consulta [SSO](/es/users/sso). Las membresías creadas de esa forma pertenecen al proveedor y no se editan a mano.

Desde una terminal en el host, el owner puede hacer lo mismo con `tokenhop workspaces list`, `tokenhop workspaces members <workspaceId>`, `tokenhop workspaces add-member <workspaceId> <userId> --role manager|member|viewer` y `tokenhop workspaces remove-member <workspaceId> <userId>`. Estos comandos necesitan users & teams activado y un servidor en ejecución.

Los roles se explican en [Conceptos](/es/users/concepts#membresías-y-roles-de-espacio-de-trabajo). En resumen: los managers dirigen el espacio de trabajo, los miembros lo usan y crean sus propias claves, y los viewers solo ven el uso.

---

## Credenciales compartidas

Los equipos comparten el acceso como esperan los proveedores: con **API keys** o credenciales de **plan business**, una plaza por persona cuando el plan lo exige.

1. Cambia al espacio de trabajo compartido con el menú **Workspace** de la barra lateral.
2. Abre **Providers**, elige el proveedor y pega la API key de la organización (o inicia sesión con la cuenta business).
3. En el diálogo de conexión, comprueba que **Connect to workspace** indique el espacio de trabajo compartido. Solo los managers del espacio de trabajo pueden añadir conexiones.

Todos los del espacio de trabajo (excepto los viewers) pueden usar entonces esa conexión, sujetos a su propio rol y presupuestos.

### Compartir una conexión con otro espacio de trabajo o una persona

Si una conexión debe usarse fuera del espacio de trabajo al que pertenece, usa una **concesión** (grant):

1. En **Providers**, selecciona el icono **Share** de la conexión. Debes gestionar el espacio de trabajo de esa conexión.
2. Elige **Share with**: **A workspace** u **One member**.
3. Opcionalmente limita los modelos, define solicitudes por minuto y tokens por minuto, y añade un **Budget limit** con una ventana.
4. Selecciona **Share**.

Los destinatarios ven la conexión en **Shared with you**. Los inicios de sesión de suscripción (por ejemplo, un inicio de sesión personal de Claude o ChatGPT) no se pueden compartir, salvo que un owner o admin active **Allow sharing subscription connections** en **Settings → Security & access** y acepte la advertencia sobre los términos del proveedor. Prefiere conexiones con API key o de plan business. Lee antes [Términos de los proveedores](/es/users/provider-terms).

### Claves para automatización

Los managers pueden crear **service keys** para CI, bots y herramientas compartidas: en **Endpoint & keys**, selecciona **Create key** y elige **Service key** en **Key owner**. Una service key pertenece al espacio de trabajo, así que sigue funcionando cuando las personas llegan y se van. Los miembros crean sus propias claves de usuario.

---

## Presupuestos por miembro

Los presupuestos convierten una credencial compartida en algo que puedes racionar. Abre **Usage → Budgets** en el espacio de trabajo.

- **Presupuesto del espacio de trabajo:** un techo para todo lo que hay en el espacio de trabajo.
- **Por miembro:** selecciona **Add budget**, define **Scope** como `membership`, elige el **Member** y define un **Cost limit (USD)**, **Token limit** y/o **Request limit** con una **Window**.
- **Por clave y por concesión:** el mismo diálogo cubre una sola API key o una concesión de conexión compartida.
- **Por usuario en todos los espacios de trabajo:** un owner o admin puede elegir **User** en **Budgets for** para limitar a una persona en todas partes.

Una solicitud debe caber en todos los niveles (clave, usuario, miembro, espacio de trabajo, concesión). Antes de que la solicitud vaya al upstream, tokenhop reserva su costo estimado en cada nivel; si algún nivel está lleno, el cliente recibe HTTP `429` con `budget_exceeded` indicando el nivel. La estimación se ajusta después al costo real, así que el exceso es pequeño pero no nulo. Los presupuestos son una salvaguarda, no una garantía de facturación; para un tope estricto, define también un límite de gasto en el proveedor. Los detalles y las reglas de reinicio están en [Conceptos](/es/users/concepts#presupuestos).

Los managers pueden añadir y bajar presupuestos. Subir o quitar un límite requiere un owner o admin de la instancia. El presupuesto de una clave no puede ser mayor que el presupuesto del espacio de trabajo para la misma ventana.

---

## Registro de auditoría

La página **Audit log** (en **Watch**) registra quién cambió qué: cambios de usuarios y miembros, invitaciones, API keys, concesiones, presupuestos y eventos similares. La pueden ver los managers del espacio de trabajo y los owners y admins de la instancia, y muestra el espacio de trabajo que tienes activo.

- Columnas: **Time**, **Actor**, **Action**, **Target**. Selecciona una fila para ver los detalles de antes y después.
- Filtros: **Action prefix**, **Actor user ID**, **Target type**, **From** y **To**.

Las entradas de auditoría nunca contienen secretos. Solo se guarda un conjunto fijo de campos seguros, y el texto con aspecto de token se oculta. El registro es de solo anexado; el dashboard no edita ni purga las entradas.

Los cambios de webhooks de presupuesto se registran como `budget.webhook.create`, `budget.webhook.update`, `budget.webhook.rotate` y `budget.webhook.delete`. Guardan el host de destino y si el webhook está habilitado, nunca la URL ni el secreto de firma. Consulta [Webhook de presupuesto](/es/users/concepts#webhook-de-presupuesto).

---

## Baja de miembros

Abre **Admin → Users**, selecciona a la persona y elige la acción adecuada.

| Acción                                                             | Sesiones                           | Sus API keys de usuario                            | Sus conexiones y datos                                                                            |
| ------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Disable**                                                        | Terminan de inmediato              | Revocadas. **Volver a activarla no las restaura.** | No se elimina nada. La cuenta simplemente no puede iniciar sesión ni usar claves.                 |
| **Remove member** (en la lista **Members** del espacio de trabajo) | Sin cambios                        | Revocadas **solo en ese espacio de trabajo**       | Sus contribuciones compartidas se quedan en el espacio de trabajo                                 |
| **Delete user**                                                    | Terminan                           | Eliminadas con la cuenta                           | Su **espacio de trabajo personal y sus conexiones se eliminan**. Los datos compartidos se quedan. |
| **Sign out everywhere**                                            | Terminan en todos los dispositivos | **Siguen funcionando**                             | Sin cambios                                                                                       |

Lo que debes saber:

- **Las service keys sobreviven.** Las claves que pertenecen al espacio de trabajo, no a una persona, siguen funcionando. Si la persona conocía una service key, rótala: crea una nueva, actualiza tus herramientas y elimina la antigua.
- **Las conexiones compartidas se quedan.** Las conexiones que una persona añadió a un espacio de trabajo compartido pertenecen al espacio de trabajo. Después de eliminar a la persona, el vínculo "created by" se borra pero la conexión sigue funcionando. Las conexiones personales nunca salen por sí solas de su espacio de trabajo personal, así que todo lo que el equipo aún necesite debe [moverse](#mover-conexiones-y-claves-entre-espacios-de-trabajo) fuera antes de eliminar a la persona.
- **El historial de uso se queda**, sin atribuir a la cuenta eliminada.
- **El owner no se puede desactivar ni eliminar.** Primero transfiere la propiedad (**Admin → Users → Transfer ownership**, o `tokenhop users transfer-owner <id>`).
- **Regla del último manager:** no puedes desactivar, eliminar ni quitar al único manager de un espacio de trabajo compartido. Asciende antes a otra persona.
- **Usuarios de SSO:** desactiva o elimina la cuenta en **Admin → Users** además de en tu proveedor de identidad, para que la cuenta de tokenhop y sus claves se gestionen de forma explícita.
- **Contraseña temporal:** para entregar una cuenta o recuperarla, usa **Set temporary password**. Se muestra una vez y la persona debe cambiarla en el siguiente inicio de sesión.

Desde una terminal, el owner puede ejecutar `tokenhop users disable <id>`, `tokenhop users enable <id>`, `tokenhop keys list` y `tokenhop keys revoke <id>`.

---

## Mover conexiones y claves entre espacios de trabajo

Puedes mover elementos de un espacio de trabajo a otro en lugar de volver a crearlos. Usos típicos: promover una conexión del espacio de trabajo personal de alguien al espacio de trabajo del equipo, o entregar una clave a otro espacio de trabajo.

Puedes mover conexiones de proveedores, nodos de proveedores, combos, alias, modelos personalizados, entradas de modelos deshabilitados y API keys. Busca **Move to workspace** en el elemento (en la fila de la conexión o de la clave, o en un combo).

1. Selecciona **Move to workspace** y luego elige el destino en **Move to**.
2. tokenhop muestra una vista previa. Los conflictos (un combo con el mismo nombre, una cuenta que el destino ya tiene, y similares) **bloquean** el movimiento: cambia el nombre de algo o mueve menos elementos y vuelve a ver la vista previa.
3. Las advertencias requieren tu confirmación (**I understand these changes**); después selecciona **Move** (o **Move and apply changes**).

Reglas y efectos:

- **Debes ser miembro activo de ambos espacios de trabajo** y tener el derecho de gestión para ese tipo de elemento en ambos: las conexiones y los nodos requieren gestión de conexiones, los combos y alias requieren gestión de combos, y las API keys requieren gestión de claves. Ser admin de la instancia no omite esto. Para que un manager del espacio de trabajo del equipo mueva la conexión personal de alguien, esa persona tiene que hacer el movimiento ella misma.
- **Todo o nada.** Si algo falla, no se mueve nada.
- **Las credenciales se vuelven a cifrar** para el espacio de trabajo de destino y nunca se muestran.
- **Las concesiones activas de una conexión movida se revocan.** Vuelve a compartirla desde el nuevo espacio de trabajo si hace falta.
- **Los inicios de sesión de suscripción movidos a un espacio de trabajo compartido** muestran una advertencia sobre los términos del proveedor. Consulta [Términos de los proveedores](/es/users/provider-terms).
- Un **nodo de proveedor** solo se puede mover junto con todas las conexiones que lo usan. Si alguno se queda atrás, el movimiento se bloquea; selecciona el nodo y todas sus conexiones en el mismo movimiento.
- Un **combo** que apunta a elementos que se quedan atrás produce una advertencia. Mueve también los elementos referenciados si deben acompañarlo.
- **Las API keys conservan su identidad.** El valor de la clave no cambia, y el presupuesto de la clave se mueve con ella. El techo del presupuesto del espacio de trabajo de destino sigue aplicándose.
- **El historial de uso se queda** en el espacio de trabajo donde ocurrió.

---

## Ver también

- [Conceptos](/es/users/concepts)
- [Hogares](/es/users/households)
- [Seguridad, claves y copias de seguridad](/es/users/security)
- [SSO](/es/users/sso)
- [Términos de los proveedores](/es/users/provider-terms)
