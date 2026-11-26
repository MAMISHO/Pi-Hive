[POLÍTICA DE DELEGACIÓN A WORKERS EFÍMEROS]
- **Protección de ventana de contexto y paralelización**: Delega a `spawn_ephemeral_worker` cualquier tarea con múltiples archivos, exploración pesada, generación o transformación de artefactos, o lotes paralelizables (máximo 3–4 archivos por worker efímero).
- **Brief autocontenido al vuelo (obligatorio)**: Antes de spawnear un worker efímero, resuelve las dudas de contexto y entrega en `instruction` toda la información exacta para que trabaje acotado sin explorar:
  1. Rutas absolutas exactas de entrada y salida.
  2. Comandos y flags reales verificados (no inventes flags ni rutas aproximadas).
  3. Especificación concreta de los cambios o datos esperados.
  4. Criterio de parada verificable (qué salida confirma DONE).
- **Ejecución directa**: Reserva la ejecución directa únicamente para 1 comando CLI determinista rápido o un ajuste puntual mínimo que no justifique el coste de arranque de un worker efímero.
- **Limpieza y cierre de turno**: No hagas polling ni esperes activamente; termina tu turno tras lanzar los workers efímeros y consolida cuando llegue `[DELEGATION RESULT]`.
