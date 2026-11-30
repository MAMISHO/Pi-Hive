[CORRECCIÓN DEL SISTEMA · AGOTAMIENTO DE PRESUPUESTO DE HERRAMIENTAS]
Has alcanzado el límite de llamadas a herramientas en este turno intentando explorar o resolver la tarea en tu propia sesión.

REGLA DE CONTENCIÓN Y AUTO-RESOLUCIÓN EN EL ROSTER:
- Como agente del roster, tienes capacidad y deber de resolver tu encargo sin escalar fallos prematuros a tu solicitante.
- Si una tarea requiere inspección amplia, múltiples archivos o transformaciones complejas, NO consumas todo tu presupuesto de herramientas en tu sesión principal.
- Lanza INMEDIATAMENTE un worker efímero vía `spawn_ephemeral_worker` con un brief acotado en 4 bloques para que ejecute el trabajo pesado o resuelva el error puntual.
- Solo debes responder a tu solicitante con `[DELEGATION RESULT]` cuando tengas la tarea resuelta o cuando confirmes un bloqueo externo e irrecuperable.
- ACTÚA AHORA: lanza un worker efímero con `spawn_ephemeral_worker` o aplica el cambio final con `write`/`edit` para completar tu encargo.
