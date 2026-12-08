# Términos de los proveedores y uso compartido

Por qué los inicios de sesión de suscripción (Claude Pro/Max, ChatGPT/Codex, GitHub Copilot Individual y similares) siguen siendo personales en tokenhop, qué compartir en su lugar y qué ocurre cuando un admin comparte uno de todos modos.

> **Esto no es asesoramiento legal.** Los términos de abajo se aplican a **tus propias cuentas** con cada proveedor. tokenhop no puede otorgarte derechos que el proveedor no te ha dado, y no decide lo que permite tu contrato. Los términos de los proveedores cambian; las citas de esta página se comprobaron el **2026-10-20**. Lee los términos vigentes de tu plan antes de compartir nada. Para el vocabulario usado aquí (espacios de trabajo, conexiones, concesiones) consulta [Conceptos](/es/users/concepts).

---

## La versión corta

- Un **inicio de sesión de suscripción** (inicias sesión con una cuenta personal y tokenhop guarda el token OAuth) está pensado para la persona que lo compró.
- Una **API key** o un **plan business/team** con una plaza por persona es la forma en que un hogar o un equipo comparte el acceso como esperan los proveedores.
- Por eso tokenhop mantiene las conexiones de suscripción en el espacio de trabajo personal del owner y **no permite compartirlas por defecto**. Compartir una es una acción de admin deliberada, con advertencia y auditada.

---

## Lo que dicen los proveedores

Las citas se copiaron de las páginas indicadas y se **comprobaron el 2026-10-20**. Todo lo que no está citado es nuestro resumen, no la redacción del proveedor.

### Anthropic (Claude Pro, Max)

Consumer Terms of Service ([anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms), comprobado el 2026-10-20), sección 2:

> You may not share your Account login information, Anthropic API key, or Account credentials with anyone else. You also may not make your Account available to anyone else.

La sección 3 también incluye, entre las cosas que no puedes hacer:

> Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise.

Página legal y de cumplimiento de Claude Code ([code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance), comprobado el 2026-10-20), "Authentication and credential use":

> Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users.

La misma página dice que las API keys son la vía para productos y uso compartido, y que no restringe a los clientes que aprovisionan sus propias API keys para sus propios usuarios autorizados, "provided the resulting usage is billed to the key owner under their agreement with Anthropic (or the applicable provider) and is not resold or intermediated as described above."

### OpenAI (ChatGPT, Codex con un plan de ChatGPT)

Terms of Use ([openai.com/policies/terms-of-use](https://openai.com/policies/terms-of-use/), en vigor desde el 1 de enero de 2026, comprobado el 2026-10-20), "Registration and access":

> You may not share your account credentials or make your account available to anyone else and are responsible for all activities that occur under your account.

La misma página dice "Our Business Terms govern use of ChatGPT Enterprise, our APIs, and our other services for businesses and developers."

Using Codex with your ChatGPT plan ([help.openai.com](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan), comprobado el 2026-10-20), "Terms for using Codex":

> When you sign in to Codex using an existing ChatGPT account, the ChatGPT Terms of Use and Privacy Policy—or the corresponding online services agreement for OpenAI API and ChatGPT Enterprise, Education or Business Users—apply to data shared between Codex and ChatGPT.

### GitHub (Copilot Individual)

GitHub Terms of Service ([docs.github.com](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service), en vigor desde el 27 de abril de 2026, comprobado el 2026-10-20), sección B.3 "Account Requirements":

> Your login may only be used by one person — i.e., a single login may not be shared by multiple people. A paid Organization may only provide access to as many Personal Accounts as your subscription allows.

Plans for GitHub Copilot ([docs.github.com](https://docs.github.com/en/copilot/concepts/billing/individual-plans), comprobado el 2026-10-20) enumera Copilot Free, Student, Pro, Pro+ y Max como planes individuales, y dice de Copilot Business:

> Made for organizations and enterprises, this plan offers centralized management and Copilot policy control for organization members.

### Otros proveedores

tokenhop **no** ha revisado los términos de otros proveedores (Google, Cursor, Kiro, etc.). Su advertencia para ellos lo indica y te pide que leas primero los términos del proveedor.

---

## Qué compartir en su lugar

| En lugar de compartir...                  | Comparte esto                                                                        | Por qué                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Un inicio de sesión de Claude Pro/Max     | Una conexión con **API key** de Anthropic, o da a cada persona su propio plan        | Las API keys son la vía que admite el proveedor para el uso por parte de otras personas.               |
| Un inicio de sesión de ChatGPT/Codex      | Una conexión con **API key** de OpenAI, o un plan business con una plaza por persona | El uso business y de API está sujeto a términos distintos de los de las cuentas personales de ChatGPT. |
| Un inicio de sesión de Copilot Individual | Plazas de **Copilot Business**: cada persona inicia sesión con su propia plaza       | Un inicio de sesión, una persona. Los planes de organización son por plaza.                            |
| Cualquier otro inicio de sesión personal  | Una conexión con API key, o un inicio de sesión por persona                          | Se aplica la misma lógica de un solo usuario.                                                          |

En tokenhop, una **conexión con API key** se puede conceder a un espacio de trabajo compartido o a un miembro sin la excepción descrita más abajo. tokenhop trata `anthropic`, `openai` y la mayoría de los demás proveedores con API key como compartibles. Una concesión comparte **el acceso a través de tokenhop**, no la clave en sí: la clave del proveedor se queda en el servidor y los miembros usan sus propias claves de tokenhop. Nunca copies ni entregues la clave del proveedor en bruto, y comprueba que tu plan con el proveedor permite a las personas a las que concedes acceso.

Si cada persona trae su propia suscripción, no hay nada que compartir: cada persona añade su propio inicio de sesión a **su propio espacio de trabajo** y usa su propia clave del gateway. Un hogar donde una persona tiene Claude Max y otra tiene ChatGPT Plus funciona así. Consulta [Conceptos](/es/users/concepts) y [Equipos](/es/users/teams).

---

## Cómo trata tokenhop las conexiones de suscripción

### No se pueden conceder por defecto

- Cada proveedor en tokenhop está marcado como **shareable** (compartible) o **personal**. Los proveedores con API key como `anthropic` y `openai` son compartibles. Los proveedores de suscripción como `claude`, `codex`, `github` (Copilot), `gemini-cli`, `cursor` y los proveedores de tarifa plana tipo "coding plan" son personales.
- Una conexión que se añadió con **OAuth siempre se trata como personal**, incluso en un proveedor que por lo demás es compartible. Un proveedor que tokenhop no reconoce también se trata como personal.
- Una conexión personal **no se puede conceder** hasta que un owner o admin de la instancia cambie la política de la instancia y acepte una advertencia en cada compartición.
- El proveedor `github` se clasifica como personal en su totalidad. tokenhop no distingue un inicio de sesión de Copilot Business de uno Individual, así que cualquier compartición de una conexión `github` pasa por la excepción de abajo.

### La excepción: explícita, con advertencia y auditada

Para compartir una conexión personal, deben cumplirse todas estas condiciones:

1. Users & teams está activado.
2. Un **owner o admin** de la instancia activó **Settings → Security & access → Allow sharing subscription connections** (desactivado por defecto). La descripción allí dice: "Lets owners and admins share subscription connections after accepting the provider terms warning. Most provider terms forbid account sharing."
3. La persona que comparte es owner o admin de la instancia. Los managers de espacio de trabajo pueden compartir conexiones con API key, pero no las personales.
4. En el diálogo **Share** de la conexión, el admin lee la advertencia **Provider terms apply** y marca **I have read the warning above and accept the provider terms.** La casilla permanece deshabilitada cuando la política está desactivada o la persona no es admin, y el servidor rechaza una concesión sin la confirmación (403).

El servidor registra la hora de la confirmación en la concesión y escribe un evento de auditoría, `connectionGrant.create`; revocar una concesión escribe `connectionGrant.revoke`. Los eventos contienen solo ids y metadatos, nunca credenciales. Los admins pueden revisarlos en **Watch → Audit log**.

La advertencia es específica de la familia del proveedor (Anthropic, OpenAI, GitHub, Google), con una versión genérica para todos los demás. Cada una termina diciendo que aplicar la excepción puede infringir los términos de ese proveedor. Cuando compartes, aceptas ese riesgo para tus propias cuentas: tokenhop registra la confirmación, pero no hace que la compartición cumpla los términos.

Una compartición se puede limitar a ciertos modelos, tasas de solicitudes y de tokens, y un presupuesto en el mismo diálogo. Consulta [Equipos](/es/users/teams) para los presupuestos y [Seguridad](/es/users/security) para saber cómo se almacenan las credenciales.

---

## Lista de comprobación antes de compartir una suscripción

- [ ] He leído los términos vigentes de este plan exacto, no un resumen de ellos.
- [ ] Ninguna conexión con API key o de plan business puede hacer este trabajo.
- [ ] Hasta donde sé, todas las personas que lo usan están cubiertas por el contrato del titular de la cuenta. Si tengo dudas, no lo compartiré.
- [ ] Entiendo que el proveedor puede suspender la cuenta, lo que afecta a todos los que dependen de ella.

---

## Siguientes pasos

- [Conceptos](/es/users/concepts): espacios de trabajo, personal frente a compartido, conexiones
- [Equipos](/es/users/teams): concesiones, presupuestos y miembros
- [Seguridad](/es/users/security): cifrado y copias de seguridad
