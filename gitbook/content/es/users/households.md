# Hogares

Una configuración de hogar permite que toda la familia use un mismo servidor tokenhop mientras cada persona conserva sus propios inicios de sesión de proveedores, su propia API key y sus propios límites.

Primero necesitas activar users & teams. Consulta [Activar users & teams](/es/users/concepts#activar-users--teams) y haz una copia de seguridad de tu master key como se describe en [Seguridad, claves y copias de seguridad](/es/users/security). Los términos usados abajo se explican en [Conceptos](/es/users/concepts).

---

## Cómo encaja todo

```text
Parent (owner)                Kid (user)
 ├─ personal workspace         ├─ personal workspace
 │   └─ own subscription       │   └─ own subscription
 └─ Default (shared)  ◄────────┘  member of Default
```

- **Cada persona trae sus propias suscripciones.** Una suscripción con inicio de sesión (Claude, ChatGPT/Codex, Copilot, etc.) se conecta dentro del **espacio de trabajo personal** de esa persona y sigue siendo privada para ella.
- **Cada persona recibe su propia API key**, así que el uso y los límites se registran por persona.
- **Una persona administra.** El owner (o un admin) aprueba cuentas, invita a personas y define límites.

No pegues el inicio de sesión de la suscripción de una persona en la cuenta de otra, y no compartas una suscripción a través de tokenhop para evitar comprar una segunda plaza. La mayoría de los proveedores lo prohíben. Consulta [Términos de los proveedores](/es/users/provider-terms).

---

## 1. Invita a cada persona

El owner invita a las personas al espacio de trabajo compartido **Default**.

1. Abre **Admin → Workspaces** y selecciona **Default**.
2. En **Invitations**, elige un **Role** (`Member` es lo adecuado para la mayoría) y, opcionalmente, introduce el **Email** de la persona.
3. Selecciona **Create invitation** y luego **Copy link**. El enlace se muestra una vez y no se puede recuperar, así que envíalo enseguida. tokenhop no envía correos electrónicos.
4. La persona abre el enlace, elige **Create your account** (o inicia sesión con SSO si lo configuraste, consulta [SSO](/es/users/sso)) y después inicia sesión normalmente.

Los enlaces de invitación son de un solo uso y caducan a los siete días. Si una invitación se vinculó a una dirección de correo, la persona debe usar esa dirección. Revoca un enlace no usado desde el mismo panel.

Cada cuenta nueva recibe automáticamente su propio espacio de trabajo personal.

Si alguien inicia sesión con SSO sin una invitación, la cuenta empieza como **Pending approval**. Apruébala en **Admin → Users** (**Approve as user**).

---

## 2. Conecta tus propias suscripciones

Cada persona hace esto por sí misma, con la sesión iniciada en su propia cuenta.

1. Usa el menú **Workspace** de la barra lateral y elige tu espacio de trabajo personal (muestra `(personal)`).
2. Abre **Providers**, elige un proveedor e inicia sesión, o pega una API key.
3. Si puedes gestionar más de un espacio de trabajo, el diálogo de conexión muestra **Connect to workspace**. Comprueba que indique tu espacio de trabajo personal.

Por defecto, los inicios de sesión de suscripción (OAuth) se conectan al espacio de trabajo personal y las conexiones con API key a **Default**. El diálogo siempre indica el destino, así que compruébalo antes de guardar.

Nadie más, incluidos el owner y los admins, puede usar una conexión de tu espacio de trabajo personal.

---

## 3. Obtén tu propia API key

Cada persona crea su propia clave.

1. Abre **Endpoint & keys** y selecciona **Create key**.
2. Dale un nombre. Opcionalmente limita qué modelos o combos puede usar, define un **Spend limit (USD, optional)** con una **Spend window** y elige una caducidad.
3. Selecciona **Create** y copia la clave del banner. Se muestra una sola vez.

Los miembros crean **claves de usuario**. Dejan de funcionar cuando la cuenta de la persona se desactiva o se elimina, y **Remove member** revoca sus claves solo en ese espacio de trabajo (consulta [Baja de miembros](/es/users/teams#baja-de-miembros)). Consulta [API keys](/es/users/concepts#api-keys).

---

## 4. Configura tus herramientas con "Copy Config"

Herramientas como Claude Code, Codex o Cline se ejecutan en tu propio equipo, no en el servidor tokenhop. **CLI tools** te da la configuración que debes pegar allí.

1. Abre **CLI tools** y elige tu herramienta.
2. Elige o escribe un modelo.
3. Proporciona una clave: pega una que ya tengas, o selecciona **Create my key** para crear una clave personal en tu espacio de trabajo.
4. Selecciona **Copy config** y pega el resultado en la configuración de la herramienta en tu equipo.

Una clave creada con **Create my key** solo se muestra en esa página y no se guarda. Copia la configuración antes de salir o recargar. La configuración contiene tu clave, así que trátala como una contraseña.

Si usas la propia máquina host de tokenhop como owner o admin, verás **Apply on this machine** en su lugar. Los miembros sin acceso al host solo ven **Copy config**. Los pasos específicos de cada herramienta están en las páginas de Integración, por ejemplo [Claude Code](/es/integration/claude-code).

---

## 5. Define límites para las claves de los niños

Los límites se llaman presupuestos. Subir o quitar un límite requiere un owner o admin de la instancia, así que un niño no puede levantar un tope que definió un padre.

**Limita todo lo que usa una persona.** Un límite por persona es la forma más sencilla de mantener a un niño dentro de una asignación, porque sigue aplicándose si crea una clave nueva:

1. Abre **Usage → Budgets**. Solo un owner o admin ve el destino **User** que aparece abajo.
2. En **Budgets for**, elige **User** y luego selecciona al niño.
3. Selecciona **Add budget**, define un **Cost limit (USD)**, **Token limit** o **Request limit**, elige una **Window** (diaria, semanal, mensual o total) y guarda. El campo **Soft limit (%)** es opcional y solo avisa.

El límite cubre todas las claves de esa persona. Los medidores muestran cuánto queda de la ventana actual.

**Limita una sola clave.** Cuando creas una clave puedes introducir un **Spend limit** y una ventana directamente en el diálogo **Create API key**. Úsalo para una clave que entregas a una app o a un dispositivo.

**Lo que ve el niño.** Cuando se alcanza un límite, las solicitudes fallan con HTTP `429` y un mensaje como `Budget exceeded at user level: …`. Las ventanas diarias, semanales y mensuales se reinician según los límites UTC, así que la hora de reinicio puede no coincidir con la medianoche local.

Los presupuestos se comprueban antes de que cada solicitud vaya al upstream, usando un costo estimado (entrada más `max_tokens`) que después se ajusta al costo real. El exceso es pequeño pero no nulo, así que los presupuestos son una salvaguarda, no una garantía de facturación. Para un tope estricto, define también un límite de gasto en el proveedor. Consulta [Presupuestos](/es/users/concepts#presupuestos).

Consejo: da a los niños el rol **Member** en Default, no **Manager**. Los managers pueden cambiar miembros, claves y conexiones en ese espacio de trabajo.

---

## Cuando alguien deja el hogar

Abre **Admin → Users**, selecciona a la persona y elige **Disable**. Sus sesiones terminan y sus API keys se revocan al instante. Volver a activar la cuenta más tarde **no** restaura las claves antiguas, así que deberá crear otras nuevas. **Delete user** elimina la cuenta y su espacio de trabajo personal. Los detalles están en [Equipos: baja de miembros](/es/users/teams#baja-de-miembros).

---

## Ver también

- [Conceptos](/es/users/concepts)
- [Equipos](/es/users/teams)
- [Seguridad, claves y copias de seguridad](/es/users/security)
- [SSO](/es/users/sso)
- [Términos de los proveedores](/es/users/provider-terms)
