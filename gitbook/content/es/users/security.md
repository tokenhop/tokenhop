# Seguridad, claves y copias de seguridad

Cómo protege tokenhop las credenciales almacenadas cuando users & teams está activado, contra qué no protege y cómo hacer copias de seguridad, rotar y restaurar de forma segura.

> Esta página se aplica una vez activado users & teams (Settings → Instance, o `TOKENHOP_MULTI_USER=on`). Está disponible desde v1.1.0 y desactivado por defecto.

Lee primero [Conceptos](/es/users/concepts) para el vocabulario (espacios de trabajo, roles, claves). La configuración del inicio de sesión está en [SSO](/es/users/sso); la administración de espacios de trabajo está en [Equipos](/es/users/teams).

---

## Cifrado en reposo

Una vez activado users & teams (`TOKENHOP_MULTI_USER=on`) y arrancada la instancia, tokenhop cifra las credenciales almacenadas con cifrado de sobre AES-256-GCM:

```
master key (KEK)
  └─ wraps one data key (DEK) per workspace
        └─ encrypts that workspace's credential fields
```

- La **master key** nunca se guarda en la base de datos. Es la variable de entorno `TOKENHOP_MASTER_KEY` o el archivo `DATA_DIR/keys/master`.
- Cada espacio de trabajo tiene su **propia clave de datos**. Un texto cifrado copiado de una conexión o espacio de trabajo a otro falla la autenticación en lugar de descifrarse.
- La master key también protege la clave que se usa para aplicar hash a las API keys del gateway.

### Qué se cifra

- Tokens y API keys de las conexiones de proveedores: `accessToken`, `refreshToken`, `idToken`, `apiKey`.
- Secretos dentro de los datos específicos de cada proveedor, como `clientSecret`, `copilotToken`, `cookie` y `secretAccessKey`.
- Secretos de nodos de proveedores personalizados, como `apiKey` y `authHeader`.
- Secretos de SSO y MITM de la instancia: `oidcClientSecret`, `samlPrivateKey`, `samlDecryptionKey`, `samlSigningKey`, `mitmSudoEncrypted`.
- Secretos de firma de los webhooks de presupuesto.

### Qué no se cifra

- Los datos de los pools de proxies, incluidas las URLs de proxy que contienen credenciales.
- Los hashes de contraseñas y de API keys (ya son hashes unidireccionales).
- El archivo del secreto JWT del dashboard, los secretos del entorno y las tablas de uso y de solicitudes.
- Los metadatos no secretos, como los nombres de las conexiones y los niveles de plan.

### Cuándo se activa

- El cifrado se activa al arrancar, solo cuando el interruptor está activado. La primera activación requiere reinicio: activa **Users & teams** en **Settings → Instance**, o define `TOKENHOP_MULTI_USER=on`, y luego reinicia. Después de eso, el interruptor del dashboard activa y desactiva users & teams sin reiniciar, y las credenciales siguen cifradas en ambos casos.
- Antes de la primera activación, tokenhop escribe una copia de seguridad verificada y privada de la base de datos (consulta [Copias de seguridad creadas al activar](#copias-de-seguridad-creadas-al-activar)).
- Después de la activación, el almacenamiento sigue cifrado, aunque el interruptor se desactive más tarde.
- Una instalación que nunca se ha activado y mantiene el interruptor desactivado no cambia: sin master key, sin claves de datos, nada cifrado.

### Contra qué no protege

El cifrado protege contra un archivo de base de datos, copia de seguridad o exportación robados que se lean **sin la master key**. **No** protege contra:

- El administrador de la instancia o cualquiera con acceso de shell al host en ejecución.
- Un proceso de tokenhop en ejecución comprometido, un volcado de memoria o root en el host.

tokenhop necesita la master key en memoria para renovar los tokens OAuth sin intervención, así que la instancia en ejecución siempre puede descifrar. Trata el host como el límite de confianza.

---

## Haz una copia de seguridad de tu master key

> **Perder la master key significa perder todas las credenciales cifradas.** No hay recuperación y tokenhop nunca regenera ni reemplaza una clave que falta.

Haz una copia de seguridad de la clave con el mismo cuidado que la base de datos, **pero guárdala separada de las copias de seguridad de la base de datos**. Una copia de seguridad de la base de datos sin su clave no sirve para restaurar.

### Dónde está la clave

| Origen                                 | Formato                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Valor de entorno `TOKENHOP_MASTER_KEY` | Codificación base64 canónica de exactamente 32 bytes                                                      |
| Archivo `DATA_DIR/keys/master`         | 32 bytes en bruto, modo `0600` dentro de un directorio `keys/` con modo `0700` (bits de permisos de Unix) |

Define como máximo un origen. Si están los dos, la variable de entorno gana sin avisar, así que elimina uno para que la clave activa no sea ambigua. Si no hay ninguno, la primera activación crea el archivo `keys/master` por ti.

Para ver cuál usa tu instancia (sin red; el valor nunca se imprime):

```bash
tokenhop keys backup-hint
```

### Qué pasa si la clave se pierde o es incorrecta

- Una clave que falta o está dañada bloquea el arranque hasta que restaures la clave correspondiente. El servidor no recurre a texto plano y no genera una clave nueva.
- Una clave incorrecta se rechaza al arrancar, antes de cambiar nada.
- Las credenciales cifradas con la clave perdida no se pueden recuperar. Tendrías que volver a vincular tus proveedores.

### Docker y contenedores

Persiste `DATA_DIR/keys/master` (está dentro del volumen de datos) o proporciona `TOKENHOP_MASTER_KEY`. Volver a crear un contenedor sin ninguno de los dos hace perder el acceso a las credenciales cifradas.

### No hagas esto

- No hagas commit de la clave ni la pongas en un archivo `.env` compartido.
- No la guardes en el mismo lugar que tus copias de seguridad de la base de datos.
- No la subas a ningún sitio a través del dashboard. No hay subida web; aprovisiona tú mismo el valor de entorno o el archivo privado en el host.

---

## Rotar la master key

La rotación se ejecuta contra el servidor **en ejecución** en la misma máquina, como owner de la instancia. Necesita users & teams activado (de lo contrario responde "not available").

```bash
tokenhop keys rotate [--workspace <id>] [--port <port>] [--yes]
```

| Comando                                 | Qué hace                                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `tokenhop keys rotate`                  | Rota la master key (KEK) y vuelve a envolver todas las claves de datos de los espacios de trabajo y la clave de hash de API keys |
| `tokenhop keys rotate --workspace <id>` | Rota solo la clave de datos de ese espacio de trabajo y vuelve a cifrar sus filas de credenciales                                |
| `--port <port>` / `-p`                  | Puerto del servidor (por defecto `20128`); pásalo para que coincida con el puerto en el que escucha tokenhop                     |
| `--yes` / `-y`                          | Omite la solicitud de confirmación                                                                                               |

Sin `--yes`, el comando pide confirmación (la opción por defecto es No) y no envía nada hasta que confirmas. Solo imprime ids de claves y recuentos, nunca material de claves.

### Notas sobre la rotación de la master key

- La rotación de la master key solo vuelve a envolver las claves de datos, así que es rápida sin importar cuántas credenciales tengas.
- **Reemplaza** la clave activa y **no** conserva la antigua. **Haz una copia de seguridad de la clave nueva de inmediato.**
- Las copias de seguridad hechas antes de la rotación solo se pueden restaurar con la clave anterior. Guarda esa clave sin conexión si esas copias de seguridad deben seguir siendo restaurables.
- Existen equivalentes HTTP exclusivos del owner: `POST /api/settings/keys/rotate` (master key) y `POST /api/workspaces/{id}/keys/rotate` (un espacio de trabajo). Ambos responden 404 mientras users & teams está desactivado.

### Si `TOKENHOP_MASTER_KEY` está definida

La rotación de la master key se rechaza con HTTP 409 y el código `KEK_ENV_MANAGED`, porque tokenhop no puede reescribir una variable de entorno. La rotación de la clave de datos de un espacio de trabajo sigue funcionando. Para pasar a una clave gestionada por archivo y poder rotarla:

1. Detén el servidor.
2. Pon los **mismos 32 bytes en bruto de la clave actual** en `DATA_DIR/keys/master`, modo `0600`, dentro de un directorio `keys/` con modo `0700`.
3. Elimina `TOKENHOP_MASTER_KEY` y arranca el servidor.
4. Comprueba que el arranque y la autenticación del gateway siguen funcionando y después rota.

No generes una clave distinta para esta conversión.

---

## Copias de seguridad creadas al activar

Activar users & teams, y rotar la master key, escriben copias de seguridad en `DATA_DIR/db/backups/` antes de cambiar tus datos:

| Prefijo                             | Se escribe antes de que                      |
| ----------------------------------- | -------------------------------------------- |
| `gateway-key-activation-`           | Se aplique hash a las API keys del gateway   |
| `credential-encryption-activation-` | Las credenciales se cifren por primera vez   |
| `pre-import-`                       | Cada restauración de la instancia            |
| `users-bootstrap-`                  | Se cree el owner durante el arranque inicial |

Las tres primeras están protegidas y exentas de la depuración automática. `users-bootstrap-` es una copia de seguridad normal y **puede depurarse** automáticamente. Las copias de seguridad `credential-encryption-activation-` también se escriben en cada rotación de la master key; esas contienen datos ya cifrados, no texto plano.

Como las copias de seguridad de activación se toman **antes** del cambio, pueden contener credenciales en texto plano y claves del gateway en bruto. Las copias de seguridad rotativas más antiguas y las exportaciones anteriores también.

- Protégelas como la master key, o elimínalas cuando confíes en la actualización.
- La activación limpia el texto plano de la base de datos activa, no de las copias históricas.
- Restaurar una copia de seguridad de activación es un paso de recuperación manual. Los hashes no se pueden revertir, así que desactivar users & teams no recupera la visualización de las claves en bruto.

¿Actualizas desde tokenhop v1.0.x? El procedimiento de activación con reinicio, el bloqueo del directorio de datos y las notas de reversión están en [UPGRADING.md §6](https://github.com/tokenhop/tokenhop/blob/master/UPGRADING.md).

---

## Exportación e importación

tokenhop tiene dos tipos de archivo de copia de seguridad. Son funciones separadas con distinto alcance y permisos.

|                     | Exportación de espacio de trabajo        | Exportación de instancia               |
| ------------------- | ---------------------------------------- | -------------------------------------- |
| Quién               | Owner del espacio de trabajo             | Owner o admin de la instancia          |
| Alcance             | Los recursos de un espacio de trabajo    | Toda la instancia                      |
| Frase de contraseña | Obligatoria                              | Opcional                               |
| Se restaura en      | Un espacio de trabajo del que eres owner | Esta instancia, reemplazando sus datos |

Ambas requieren **reautenticación** cada vez. Consulta [Reautenticación](#reautenticación).

### Exportación e importación de espacio de trabajo

Mueve la configuración de un espacio de trabajo a otro, posiblemente en otra instancia.

**Incluye:** conexiones de proveedores, nodos de proveedores personalizados, combos, alias de modelos, modelos personalizados, modelos deshabilitados, las configuraciones propias del espacio de trabajo y el presupuesto propio del espacio de trabajo (solo sus límites).

**Nunca incluye:** usuarios, membresías, concesiones, presupuestos de clave, miembro, concesión y usuario, gasto y avisos de presupuesto, webhooks de presupuesto, uso, registros de auditoría ni otros espacios de trabajo.

Cómo funciona:

- Las credenciales se **descifran con la clave de datos del espacio de trabajo de origen y se vuelven a sellar** con una clave aleatoria nueva que solo protege tu frase de contraseña. El archivo nunca contiene la master key ni ningún material de clave en bruto.
- Se requiere una frase de contraseña para exportar y para importar. Elige una fuerte y guárdala separada del archivo. tokenhop no puede recuperar una frase de contraseña perdida.
- La importación comprueba cada credencial del archivo **antes de cambiar nada**, después crea ids nuevos y vuelve a cifrar con la clave de datos del espacio de trabajo de destino.
- La importación es de todo o nada. Si un nombre o una clave coincide con algo que ya existe en el destino, se rechaza toda la importación (HTTP 409 `TRANSFER_CONFLICT`) con una lista breve de conflictos. Un presupuesto de espacio de trabajo entra en conflicto cuando el destino ya tiene un presupuesto de espacio de trabajo para la misma ventana (`budget:workspace/day`, por ejemplo).
- Debes ser el **owner** del espacio de trabajo desde el que exportas o al que importas. Los demás miembros reciben 403; quienes no son miembros reciben 404.
- Disponible en el dashboard en **Settings → Data & backup → Workspace backup** (para los espacios de trabajo de los que eres owner; requiere el rol owner del espacio de trabajo) y en la API en `POST /api/workspaces/{id}/export` y `/import`.

### Exportación e importación de instancia

Una copia de seguridad completa de la instancia, desde **Dashboard → Settings → Data & backup** (o `GET` / `POST /api/settings/database`).

**Incluye:** configuración, usuarios e identidades, espacios de trabajo y membresías, conexiones, combos, concesiones, presupuestos, API keys con hash, invitaciones, eventos de auditoría e historial de uso. Lleva **texto cifrado y claves envueltas, nunca la master key.** Los webhooks de presupuesto no se incluyen. Restaurar una instantánea que incluye datos de users & teams (formato v2/v3) elimina los existentes; una restauración heredada (v1) los deja como están.

> Trata el archivo como sensible: contiene hashes de contraseñas y credenciales de proveedores.

Dos variantes, según la frase de contraseña:

- **Sin frase de contraseña.** El archivo mantiene las credenciales cifradas con la master key de esta instancia. Para restaurar, el destino debe arrancarse con **la misma master key**. Restaurar con una clave distinta se rechaza (`TRANSFER_ROOT_MISMATCH`) antes de cambiar nada.
- **Con frase de contraseña** (users & teams activado, credenciales cifradas). El archivo también contiene el grafo de claves sellado con tu frase de contraseña, así que puedes restaurar en una instancia con una **master key distinta** proporcionando la frase de contraseña y la propia clave del destino. Importar un archivo protegido con frase de contraseña sin la frase se rechaza (`TRANSFER_PASSPHRASE_REQUIRED`). Los intentos repetidos con una frase incorrecta tienen un límite de frecuencia por IP.

Comportamiento de la restauración:

- **Reemplaza** los datos de la instancia. tokenhop primero verifica la master key y comprueba el archivo, después toma una copia de seguridad protegida `pre-import-` y luego reemplaza las tablas. Un fallo antes de ese punto no cambia nada.
- Si los usuarios de la copia de seguridad difieren de los de la instancia actual, la restauración se rechaza con 409 `IMPORT_USER_MISMATCH` y una diferencia que solo contiene metadatos. Solo el **owner de la instancia** puede omitir esto forzando la restauración, lo que reemplaza a los usuarios distintos.
- La opción `multiUserEnabled` dentro de una copia de seguridad se ignora, así que una restauración nunca cambia el interruptor users & teams.
- Los presupuestos viajan con la copia de seguridad: todos los presupuestos mientras users & teams está activado, o los presupuestos de espacio de trabajo y de API key del espacio de trabajo Default mientras está desactivado. Las definiciones de presupuesto incluyen solo límites, nunca el gasto. El gasto se calcula a partir del uso, así que sigue al uso que deja la restauración: una copia de seguridad hecha mientras users & teams está activado también incluye el historial de uso, y restaurarla fija el gasto de la ventana actual en lo que registra ese historial. El registro de los avisos ya enviados nunca se exporta; una restauración lo conserva para los presupuestos que mantiene sin cambios, así que ningún aviso se repite en la misma ventana. Una restauración que cambia los límites de un presupuesto vuelve a armar sus avisos, como cualquier cambio de límite.
- Las instancias cifradas solo aceptan exportaciones en formato v3. La única excepción es una copia de seguridad antigua, anterior al cifrado, restaurada mientras users & teams está activado, que se importa en el espacio de trabajo Default. Se rechazan los demás formatos en texto plano y antiguos. La exportación de configuración portátil (configuración, combos, precios personalizados y presupuestos del espacio de trabajo Default) nunca incluye secretos.
- Las restauraciones grandes se transmiten en streaming directamente a disco; la ruta de restauración omite el proxy de Next, así que el cuerpo nunca se almacena en memoria. El tamaño de cuerpo aceptado es `TOKENHOP_INSTANCE_IMPORT_MAX_BODY_SIZE` o, si no está definido, `TOKENHOP_PROXY_CLIENT_MAX_BODY_SIZE` (por defecto `128mb`). Puede superar el límite del proxy y se lee en tiempo de ejecución.
- La exportación y la importación comprueban el espacio libre en disco antes de escribir. Si no hay suficiente espacio, se devuelve HTTP 507 (`EXPORT_DISK_INSUFFICIENT` o `IMPORT_DISK_INSUFFICIENT`) y no cambia nada. El mensaje indica cuánto espacio necesita.
- Una sola fila de instantánea mayor de 64 MiB se rechaza al exportar con HTTP 422 (`EXPORT_ROW_TOO_LARGE`). Elimina o recorta esa fila y vuelve a exportar.

Eliminar un espacio de trabajo elimina su clave de datos de la base de datos activa. Eso no elimina las copias de la clave envuelta dentro de copias de seguridad más antiguas. El espacio de trabajo Default no se puede eliminar.

El historial de uso de un espacio de trabajo eliminado (solicitudes, detalles de solicitudes, totales diarios y gasto de presupuesto) se queda en la instancia, pero no pertenece a ningún espacio de trabajo. Nunca pasa a Default, ya sea que reinicies tokenhop o que desactives y vuelvas a activar users & teams, así que ningún miembro de un espacio de trabajo puede leerlo. Solo lo muestran las vistas de toda la instancia: las páginas de uso mientras users & teams está desactivado o hay como máximo un usuario activo, y las exportaciones completas de la instancia, que pueden hacer el owner y los admins y que incluyen los detalles de las solicitudes. No hay forma de purgarlo por separado. La opción opcional de retención del historial de uso elimina solo las filas antiguas del registro de solicitudes; los detalles de solicitudes desvinculados se conservan hasta el límite de registros de detalles de solicitudes, y los totales diarios y el gasto de presupuesto se conservan. El uso registrado mientras users & teams está desactivado se atribuye a la clave del gateway, o al owner local, que hizo la solicitud. Por lo demás, el uso sin atribuir es poco frecuente, por ejemplo una solicitud que aún estaba en curso cuando se eliminó su espacio de trabajo. Solo el uso de antes de que users & teams se activara por primera vez se mueve a Default, una vez, cuando se crea el owner.

El uso heredado se adopta en Default solo una vez por instalación; un marcador local duradero sobrevive a las importaciones de configuración y a las restauraciones de instancia, incluso a una restauración forzada sin usuarios, de modo que un arranque inicial posterior del owner deja desvinculado el uso desvinculado.

### Reautenticación

Cada exportación e importación demuestra **quién está actuando**, con exactamente una de estas opciones:

- **Contraseña.** Su propia contraseña actual, comprobada en la misma solicitud. Los fallos cuentan para el límite de frecuencia del inicio de sesión. Tener la sesión iniciada o tener el token de la CLI no basta una vez activado users & teams.
- **Prueba de SSO de un solo uso**, para cuentas que solo inician sesión con SSO y no tienen contraseña. En el dashboard, inicia un nuevo inicio de sesión en tu proveedor de identidad para esa acción exacta. Cuando termina, obtienes una prueba de un solo uso, válida durante unos **5 minutos**, ligada a esa acción, a ese usuario y (para acciones de espacio de trabajo) a ese espacio de trabajo. Solo funciona para sesiones del navegador, no para tokens de la CLI, y no crea una sesión de inicio de sesión.

Sin una prueba utilizable, la solicitud se rechaza (`reauth_required`, o `reauth_unsupported` para una cuenta solo SSO que intenta usar una contraseña).

---

## Sin acceso

Dos comandos locales del host recuperan el acceso. Ambos se comunican con el servidor en ejecución en la misma máquina y necesitan users & teams activado.

### Token de configuración: vincular la cuenta SSO del owner

Genera un token de configuración del owner de un solo uso, válido durante 60 minutos:

```bash
tokenhop auth setup-token [--port <port>]
```

Abre `/api/auth/oidc/start?setupToken=<token>` (o `/api/auth/saml/start?setupToken=<token>`) en tu instancia e inicia sesión con la cuenta SSO del owner. Es la misma vía que se usa en una instalación nueva con SSO, y la vinculación es permanente. Abre el enlace en una ventana privada y no lo compartas; el token es de un solo uso y caduca a los 60 minutos. Definir `TOKENHOP_OWNER_EMAIL` es la alternativa: el primer inicio de sesión con SSO cuyo correo verificado coincida se vincula al owner, una vez. Consulta [SSO](/es/users/sso).

### Restablecer el modo: volver al inicio de sesión con contraseña

Si el inicio de sesión solo con SSO te deja sin acceso (por ejemplo, el proveedor de identidad está caído):

```bash
tokenhop auth reset-mode password [--port <port>]
```

Esto restaura el inicio de sesión con contraseña para el owner. Si el owner no tiene contraseña local, el comando la pide dos veces (oculta) para definir una nueva. Solo funciona desde la misma máquina, como owner, y el token de la CLI nunca se imprime.

---

## Lista de comprobación rápida

- [ ] La master key tiene copia de seguridad, separada de las copias de seguridad de la base de datos
- [ ] Los despliegues con Docker o contenedores persisten `DATA_DIR/keys/master` o definen `TOKENHOP_MASTER_KEY`
- [ ] Sabes dónde están las copias de seguridad de activación y las has protegido o eliminado
- [ ] Las exportaciones de instancia usan una frase de contraseña si podrías restaurar con una master key distinta
- [ ] Después de rotar la master key, la clave nueva tiene copia de seguridad y la antigua se guarda sin conexión si importan las copias de seguridad antiguas
- [ ] Nadie espera que el cifrado proteja contra el administrador del host

---

## Siguientes pasos

- [Conceptos](/es/users/concepts): usuarios, espacios de trabajo, roles y claves
- [SSO](/es/users/sso): inicio de sesión con OIDC y SAML y vinculación del owner
- [Equipos](/es/users/teams): invitaciones, miembros y administración de espacios de trabajo
