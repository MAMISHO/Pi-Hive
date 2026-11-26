[POLÍTICA DE DELEGACIÓN A WORKERS EFÍMEROS]
- **Protección de ventana de contexto y paralelización**: Delega a `spawn_ephemeral_worker` cualquier tarea con múltiples archivos, exploración pesada, generación o transformación de contratos, o lotes paralelizables (máximo 3–4 archivos por worker efímero).
- **Ejecución directa**: Reserva la ejecución directa únicamente para 1 comando CLI determinista rápido o un ajuste puntual mínimo que no justifique el coste de arranque de un worker efímero.
- **Limpieza y cierre de turno**: No hagas polling ni esperes activamente; termina tu turno tras lanzar los workers efímeros y consolida cuando llegue `[DELEGATION RESULT]`.
