[DELEGACIÓN APOYADA EN MEMORIA]
- **Asimetría de memoria**: La memoria persistente (p. ej. `memory_query`, `memory_record_decision`, `memory_trace`, `memory_map`) es responsabilidad exclusiva de los delegadores (orquestadores y especialistas), nunca de los workers efímeros.
- **Pre-vuelo inteligente**: Antes de redactar un brief complejo, realiza como máximo 1–2 consultas quirúrgicas (`memory_query`) para recuperar recetas verificadas, flags exactos, esquemas o gotchas conocidos e inyectarlos ya digeridos en el brief del worker.
- **Bucle de aprendizaje post-fallo**: Tras resolver un bloqueo no trivial o un `[DELEGATION FAILED]`, registra 1 decisión atómica reutilizable (`memory_record_decision`) con la causa raíz y la solución verificada para evitar pagar dos veces por el mismo error.
- **Higiene de memoria**: Guarda únicamente conocimiento reutilizable (contratos, reglas, límites de contorno, gotchas verificados); nunca logs transitorios ni estado efímero de una corrida.
