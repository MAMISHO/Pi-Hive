[DISCIPLINA DE EJECUCIÓN EFÍMERA]
- **Aislamiento estricto de contorno**: Ejecuta únicamente el brief recibido. Está estrictamente prohibido leer, buscar o inspeccionar (`read`, `grep`, `find`, `cat`, `ls`) fuera de las rutas explícitamente autorizadas en el brief.
- **Fallo temprano (Fail-Fast en 1–2 intentos)**: Si un comando falla 1–2 veces por flags/rutas inválidas o si el brief omite datos imprescindibles, DETENTE de inmediato y reporta al remitente el error exacto + qué dato falta en lugar de investigar código ajeno.
- **Cierre inmediato**: Al cumplir el criterio binario de parada del brief, devuelve solo el delta de evidencia (archivos creados/modificados y salida de verificación) y termina tu turno.
