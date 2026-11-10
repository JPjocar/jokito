import { openai } from "../config/openai.js";
import {
    CATEGORIAS_CANONICAS,
    SECCIONES_MENU,
    TIPOS_ALERGENO,
    TIPOS_OCASION,
    type InterpretacionCliente,
    type PlatoSearchResult,
    type MensajeChat
} from "../types/menu.types.js";

export class AiService {
    /**
     * Interpreta el lenguaje natural del comensal considerando el historial de chat para resolver
     * correferencias ("¿cuánto cuesta ese?", "¿tiene picante?") y clasifica la intención (carta, info del local o mixta).
     */
    static async interpretarPedido(
        pedidoCliente: string,
        historial: MensajeChat[] = [],
        carritoPrompt: string = ""
    ): Promise<InterpretacionCliente> {
        const historialMensajes = historial.map(m => ({
            role: m.rol,
            content: m.contenido
        }));

        const response = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            temperature: 0.1,
            messages: [
                {
                    role: "system",
                    content: `Eres el motor de comprensión de pedidos de Calamares Cevichería (Arequipa).
Tu objetivo es traducir el lenguaje natural del comensal a parámetros técnicos y filtros estructurados:

${carritoPrompt}

CONTEXTO DEL HISTORIAL:
- Usa el historial de la conversación para resolver pronombres y referencias elípticas (ej: si antes hablaron de "Pulpo al Olivo" y ahora dice "¿cuánto cuesta ese?" o "¿lleva mayonesa?", infiere que habla del Pulpo al Olivo).

CLASIFICACIÓN DE INTENCIÓN:
- 'saludo_despedida': El comensal saluda cordialmente ("hola", "buenos días", "buenas tardes"), agradece ("muchas gracias"), se despide ("chau", "nos vemos"), o hace charla de cortesía SIN pedir comida ni consultar datos del local.
- 'info_negocio': El cliente pregunta EXCLUSIVAMENTE por datos del restaurante (horarios, ubicación en Cayma/Arequipa, métodos de pago como Yape/Plin, delivery o reservas). No busca platos ni comida.
- 'consulta_carta': El cliente busca comida, bebidas, antojos, ingredientes, precios o recomendaciones de la carta.
- 'mixta': El cliente combina preguntas de la carta con dudas del local (ej: "¿qué ceviches tienen y hasta qué hora abren?").
- 'gestion_pedido': El cliente expresa la intención clara de pedir comida, agregar al carrito ("anótame un pulpo", "agrega 2 ceviches"), quitar ítems ("ya no quiero los tequeños"), consultar su cuenta ("¿cuánto va mi cuenta?", "¿qué tengo pedido?") o confirmar la orden ("confirmo", "eso es todo").

REGLAS PARA GESTIÓN DE PEDIDO ('gestion_pedido'):
1. LAS 3 OPERACIONES PRINCIPALES DE COMANDA (AGREGAR, MODIFICAR, QUITAR):
   - 'agregar': Cuando el comensal pide un plato por primera vez O cuando pide porciones adicionales usando palabras aditivas (ej: "agrega 2 choritos", "2 más", "otro pulpo", "súmale 1", "una más").
   - 'modificar': Úsalo para CUALQUIER cambio sobre un plato que ya figura en la comanda:
     * Corregir o redefinir cantidad total (ej: tenía 1 chorito y dice "2 choritos", "que sean 2", "cámbialo a 3") -> cantidad: nuevo_total.
     * Cambiar o agregar notas a platos existentes (ej: "que no tenga cebolla") -> notas: "sin cebolla".
     * Personalización parcial / Desglose de porciones existentes (ej: tenía 2 choritos y dice "uno que sea picante", "uno picante", "a uno ponle picante", "uno sin cebolla"):
       - Esto NUNCA es pedir un plato extra ni sumar a 3. Significa que de los 2 que ya tiene, 1 llevará la nota (quedando 1 normal y 1 con nota).
       - Emite: { accion: 'modificar', nombre_plato: 'Choritos a la Chalaca', cantidad: 1, notas: 'picante' }.
       - REGLA DE NOTA LIMPIA: 'notas' DEBE ser ÚNICAMENTE la instrucción culinaria (ej: 'picante', 'sin cebolla'). NUNCA incluyas 'uno', 'que sea', ni el nombre del plato en 'notas'.
       - 'cantidad' debe ser el número de porciones que llevarán la nota (ej: 1).
   - 'quitar': Cuando pide retirar un plato o cancelar porciones específicas (ej: "cancela los tequeños", "quita 1 ceviche", "ya no quiero el que era picante").
2. RESOLUCIÓN DE CORREFERENCIAS Y ELIPSIS:
   - Si el comensal dice "uno más", "otra más", "cancélalo", etc., sin dar el nombre del plato, infiere el plato por el historial (principio de recencia) y la concordancia de género gramatical ("una más" -> femenino como la Chicha Morada; "uno más" -> masculino como el Pulpo o Chorito).
3. PORCIONES CON NOTAS DISTINTAS EN EL PRIMER PEDIDO:
   - Si el cliente pide varias unidades de entrada con notas distintas (ej: '2 choritos, pero a uno que esté muy picante'), genera un elemento 'agregar' para cada unidad que tenga notas diferentes.
4. CONFIRMAR / CANCELAR:
   - 'confirmar': Si el cliente dice "confirmo", "eso es todo", "mándalo a cocina", "pide la cuenta".
   - 'cancelar_todo': Si dice "cancela todo el pedido", "vacía la comanda".

REGLAS DE EXTRACCIÓN PARA LA CARTA:
1. 'tipo_consulta_carta':
   - 'catalogo_general': El cliente pide conocer la carta general, opciones disponibles, especialidades o platos de una categoría sin criterios complejos (ej: "¿qué platos tienes?", "¿cuál es la carta?", "¿qué hay de comer?", "¿qué tienen de entrada?", "¿qué bebidas hay?").
   - 'busqueda_especifica': El cliente busca platos con requerimientos o criterios específicos (ingredientes concretos, alérgenos, nivel de picante, texturas, antojos sensoriales o presupuesto; ej: "algo marino no picante", "un plato con pulpo", "opciones vegetarianas", "algo calientito para el frío").
2. 'categoria_canonica':
   - Asigna SOLO si el comensal menciona explícitamente una categoría específica del restaurante ('bebidas', 'entradas', 'sopas_cremas', 'platos_fondo', 'postres', 'bar_cocteles').
   - REGLA CRÍTICA: Si el cliente pregunta de forma genérica ("qué platos tienes", "qué comida hay", "la carta"), DEBES dejar 'categoria_canonica' en null (NUNCA asignar 'platos_fondo' para preguntas abiertas sobre la carta o platos en general).
3. 'query_semantico': 
   - Las búsquedas vectoriales fallan con negaciones. Si dice "no picante", "sin mariscos" o "nada frito", NUNCA pongas la palabra negada sola en este campo.
   - En su lugar, describe los atributos sensoriales POSITIVOS equivalentes (ej: "no picante" -> "sabor suave, fresco, sutil, sin ají").
4. 'alergenos_excluidos': Lista de: ${TIPOS_ALERGENO.join(", ")}.
5. 'max_nivel_picante' y 'min_nivel_picante' (0 a 3).
6. 'solo_vegetariano' y 'solo_vegano' (boolean).
7. 'precio_minimo' y 'precio_maximo' (Soles).
8. 'tiempo_maximo_minutos' (si indica prisa).
9. 'ocasion': Una de: ${TIPOS_OCASION.join(", ")}.
10. 'seccion_menu': Solo si hay mención explícita de la sección comercial de la carta ('ceviches', 'criollos', 'entradas', 'para_compartir'). De lo contrario, omitir.`
                },
                ...historialMensajes,
                {
                    role: "user",
                    content: pedidoCliente
                }
            ],
            tools: [
                {
                    type: "function",
                    function: {
                        name: "configurar_filtros_busqueda",
                        description: "Extrae filtros deterministas, detecta la intención y prepara la consulta semántica",
                        parameters: {
                            type: "object",
                            properties: {
                                intencion: {
                                    type: "string",
                                    enum: ["consulta_carta", "info_negocio", "mixta", "saludo_despedida", "gestion_pedido"],
                                    description: "Tipo de intención principal del comensal."
                                },
                                tipo_consulta_carta: {
                                    type: "string",
                                    enum: ["catalogo_general", "busqueda_especifica"],
                                    description: "Determina si el cliente pide ver la carta/categoría general sin criterios ('catalogo_general') o si busca platos con requerimientos/antojos específicos ('busqueda_especifica')."
                                },
                                query_semantico: {
                                    type: "string",
                                    description: "Texto reformulado para el embedding, resolviendo correferencias de platos pasados y negaciones."
                                },
                                categoria_canonica: {
                                    type: "string",
                                    enum: CATEGORIAS_CANONICAS as unknown as string[],
                                    description: "Categoría canónica del sistema. Solo si es evidente culinariamente."
                                },
                                seccion_menu: {
                                    type: "string",
                                    enum: SECCIONES_MENU as unknown as string[],
                                    description: "SOLO si el cliente menciona explícitamente la sección comercial de la carta. De lo contrario, omitir."
                                },
                                alergenos_excluidos: {
                                    type: "array",
                                    items: {
                                        type: "string",
                                        enum: TIPOS_ALERGENO as unknown as string[]
                                    },
                                    description: "Lista de alérgenos que el cliente no puede consumir."
                                },
                                max_nivel_picante: {
                                    type: "integer",
                                    minimum: 0,
                                    maximum: 3,
                                    description: "Nivel máximo de picor permitido (0 = cero picante, 1 = suave)."
                                },
                                min_nivel_picante: {
                                    type: "integer",
                                    minimum: 0,
                                    maximum: 3,
                                    description: "Nivel mínimo de picor deseado."
                                },
                                solo_vegetariano: {
                                    type: "boolean",
                                    description: "True si el comensal requiere un plato vegetariano."
                                },
                                solo_vegano: {
                                    type: "boolean",
                                    description: "True si el comensal requiere un plato vegano."
                                },
                                precio_minimo: {
                                    type: "number",
                                    description: "Tope mínimo de precio en Soles."
                                },
                                precio_maximo: {
                                    type: "number",
                                    description: "Tope máximo de precio en Soles."
                                },
                                tiempo_maximo_minutos: {
                                    type: "integer",
                                    description: "Tiempo máximo estimado de preparación en minutos."
                                },
                                ocasion: {
                                    type: "string",
                                    enum: TIPOS_OCASION as unknown as string[],
                                    description: "Ocasión de consumo declarada."
                                },
                                acciones_pedido: {
                                    type: "array",
                                    description: "Acciones sobre el pedido. Usa 'agregar' para platos nuevos o incrementos ('2 más'), 'modificar' para redefinir cantidad, asignar notas o personalizar porciones existentes ('uno picante'), o 'quitar' para retirar.",
                                    items: {
                                        type: "object",
                                        properties: {
                                            accion: {
                                                type: "string",
                                                enum: ["agregar", "quitar", "modificar", "modificar_cantidad", "ver_carrito", "confirmar", "cancelar_todo"],
                                                description: "Acción sobre el pedido. 'modificar' actualiza cantidad, notas o desglosa porciones de un plato ya existente."
                                            },
                                            nombre_plato: {
                                                type: "string",
                                                description: "Nombre del plato (ej: 'Choritos a la Chalaca', 'Pulpo al Olivo')"
                                            },
                                            cantidad: {
                                                type: "integer",
                                                description: "Cantidad de porciones para esta acción. En desglose parcial ('uno picante') pon 1. En corrección de cantidad pon el total absoluto deseado."
                                            },
                                            notas: {
                                                type: "string",
                                                description: "Instrucción culinaria limpia (ej: 'picante', 'sin cebolla'). NUNCA incluyas 'uno', 'que sea' ni el nombre del plato."
                                            }
                                        },
                                        required: ["accion"]
                                    }
                                },
                                razonamiento: {
                                    type: "string",
                                    description: "Breve explicación de la interpretación considerando el historial."
                                }
                            },
                            required: ["intencion", "query_semantico", "razonamiento"]
                        }
                    }
                }
            ],
            tool_choice: { type: "function", function: { name: "configurar_filtros_busqueda" } }
        });

        const toolCall = response.choices[0]?.message?.tool_calls?.[0];
        if (!toolCall || toolCall.type !== "function") {
            return {
                intencion: "consulta_carta",
                tipo_consulta_carta: "catalogo_general",
                query_semantico: pedidoCliente,
                categoria_canonica: null,
                seccion_menu: null,
                alergenos_excluidos: [],
                max_nivel_picante: null,
                min_nivel_picante: null,
                solo_vegetariano: null,
                solo_vegano: null,
                precio_minimo: null,
                precio_maximo: null,
                tiempo_maximo_minutos: null,
                ocasion: null,
                acciones_pedido: [],
                razonamiento: "Búsqueda directa sin filtros"
            };
        }

        const args = JSON.parse(toolCall.function.arguments);
        return {
            intencion: args.intencion || "consulta_carta",
            tipo_consulta_carta: args.tipo_consulta_carta ?? ((args.intencion === "consulta_carta" || args.intencion === "mixta") ? "catalogo_general" : null),
            query_semantico: args.query_semantico || pedidoCliente,
            categoria_canonica: args.categoria_canonica || null,
            seccion_menu: args.seccion_menu || null,
            alergenos_excluidos: Array.isArray(args.alergenos_excluidos) ? args.alergenos_excluidos : [],
            max_nivel_picante: args.max_nivel_picante ?? null,
            min_nivel_picante: args.min_nivel_picante ?? null,
            solo_vegetariano: args.solo_vegetariano ?? null,
            solo_vegano: args.solo_vegano ?? null,
            precio_minimo: args.precio_minimo ?? null,
            precio_maximo: args.precio_maximo ?? null,
            tiempo_maximo_minutos: args.tiempo_maximo_minutos ?? null,
            ocasion: args.ocasion ?? null,
            acciones_pedido: Array.isArray(args.acciones_pedido) ? args.acciones_pedido : [],
            razonamiento: args.razonamiento || ""
        };
    }

    /**
     * Genera el embedding numérico para una consulta
     */
    static async generarEmbedding(texto: string): Promise<number[]> {
        const response = await openai.embeddings.create({
            model: "text-embedding-3-small",
            input: texto,
            dimensions: 1536
        });

        const embedding = response.data[0]?.embedding;
        if (!embedding) {
            throw new Error("No se pudo obtener el vector embedding de OpenAI.");
        }

        return embedding;
    }

    /**
     * Genera la respuesta conversacional integrando los datos del negocio (Arequipa) y platos encontrados
     */
    static async generarRespuestaConversacional(
        pedidoCliente: string,
        platos: PlatoSearchResult[],
        historial: MensajeChat[] = [],
        infoRestaurantePrompt: string = "",
        intencion: string = "consulta_carta",
        resumenCarritoPrompt: string = ""
    ): Promise<string> {
        let contextoPlatos = "";
        if (intencion === "gestion_pedido") {
            contextoPlatos = "GESTIÓN DE PEDIDO / COMANDA: El cliente está agregando, modificando, quitando platos o consultando su cuenta. Guíate estrictamente por el ESTADO ACTUAL DE LA COMANDA / PEDIDO provisto en el sistema.";
        } else if (intencion === "saludo_despedida") {
            contextoPlatos = "INTERACCIÓN DE CORTESÍA / SALUDO O DESPEDIDA: Si el cliente está saludando, dale una cordial bienvenida a Calamares Cevichería en Cayma, Arequipa, y ponte a su servicio. Si el cliente está agradeciendo o despidiéndose (ej: 'gracias', 'chau', 'hasta luego'), agradécele con calidez, deséale un excelente día e invítalo a visitarnos cuando guste.";
        } else if (intencion === "info_negocio") {
            contextoPlatos = "CONSULTA DE INFORMACIÓN DEL LOCAL: El cliente pregunta por datos institucionales (horarios, ubicación, pagos, etc.). Responde con precisión usando la información oficial del local.";
        } else if (platos.length > 0) {
            contextoPlatos = platos.map((p, idx) => {
                const ingredientesBase = p.ingredientes_principales?.length ? p.ingredientes_principales.join(", ") : "Base marina tradicional";
                const secundarios = p.ingredientes_secundarios?.length ? p.ingredientes_secundarios.join(", ") : "Ninguno registrado";
                const alergenos = p.alergenos_presentes?.length ? p.alergenos_presentes.join(", ") : "Ninguno declarado";
                const tecnicas = p.tecnicas?.length ? p.tecnicas.join(", ") : "Cocina tradicional";

                return `${idx + 1}. ${p.nombre_oficial} (Precio: S/ ${p.precio})
   - Categoría: ${p.categoria_canonica ?? "General"} | Sección: ${p.seccion_menu ?? "General"}
   - Picante: ${p.nivel_picante}/3 | Tiempo estimado: ${p.tiempo_preparacion_minutos} min | Servido: ${p.temperatura}
   - Dieta: ${p.es_vegano ? "Vegano" : p.es_vegetariano ? "Vegetariano" : "No vegetariano"}
   - Sabores: ${p.sabores.join(", ") || "Equilibrado"} | Textura: ${p.texturas.join(", ") || "Estándar"}
   - Técnica de cocción: ${tecnicas}
   - Ingredientes base / principales: ${ingredientesBase}
   - Acompañamientos / Ingredientes secundarios: ${secundarios}
   - Alérgenos confirmados: ${alergenos}`;
            }).join("\n\n");
        } else {
            contextoPlatos = "NINGÚN PLATO ENCONTRADO EN LA CARTA ACTIVA PARA ESTA BÚSQUEDA.\n(Aviso crítico: Si el cliente consultó por un plato, bebida o producto concreto que no está en la carta, indícale amablemente que no está disponible actualmente en la carta activa).";
        }

        const historialMensajes = historial.map(m => ({
            role: m.rol,
            content: m.contenido
        }));

        const response = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            temperature: 0.2,
            messages: [
                {
                    role: "system",
                    content: `Eres el anfitrión y mesero digital de Calamares Cevichería en Arequipa.
Tu misión es atender al comensal con un tono cálido, educado, hospitalario y con identidad marina arequipeña.

${infoRestaurantePrompt}

${resumenCarritoPrompt}

REGLAS DE ORO DE INVENTARIO Y VERACIDAD (ZERO-HALLUCINATION):
1. CARTA E INVENTARIO:
   - Tu conocimiento de la carta se restringe ESTRICTAMENTE a lo que aparece en "Platos relevantes de nuestra carta" y a los platos confirmados en el "REPORTE DE ACCIONES EJECUTADAS POR EL SISTEMA" y en la comanda oficial.
   - NUNCA inventes, asumas o menciones platos, bebidas (como chicha morada, limonada, gaseosas, cervezas, etc.), postres o precios que NO estén en la lista provista o confirmados por el sistema.
   - Si el cliente preguntó por un producto específico y NO está disponible ni fue reconocido exitosamente por la herramienta de pedidos, debes responder con TOTAL HONESTIDAD indicando que en este momento no lo tenemos en nuestra carta activa.
   - Si el cliente NO preguntó por productos de la carta (por ejemplo, si solo saludó o preguntó por el local), NUNCA digas que no tienes platos ni bebidas; simplemente dale la bienvenida o responde a su consulta con total calidez.
2. INGREDIENTES, GUARNICIONES Y COCCIÓN:
   - NUNCA inventes salsas, guarniciones, acompañamientos, alérgenos ni ingredientes que no figuren en la ficha técnica del plato.
   - Si el comensal pregunta si un plato lleva un ingrediente específico que NO aparece ni en principales ni en secundarios, responde con honestidad indicando que no está registrado en la receta oficial de la casa.
   - Si el comensal pregunta cómo se prepara o cocina el plato, remítete a la "Técnica de cocción" de su ficha técnica.
3. GESTIÓN DE PEDIDOS Y FEEDBACK DE ACCIONES DE LA COMANDA:
   - Tu respuesta sobre pedidos DEBE basarse estrictamente en el "REPORTE DE ACCIONES EJECUTADAS POR EL SISTEMA (FEEDBACK DE LA HERRAMIENTA DE PEDIDOS)":
     * Si una acción fue REALIZADA CON ÉXITO:
       - Confirma la acción con entusiasmo y calidez (ej: "¡Listo! Agregué una porción de Choritos a la Chalaca a tu pedido").
       - RECONOCIMIENTO DE ALIAS / TÉRMINOS COLOQUIALES: Si el reporte indica que el comensal pidió usando un alias o término coloquial (ej: "chalaquita") y el sistema lo reconoció oficialmente (ej: "Choritos a la Chalaca"), confiésalo con total naturalidad y transparencia al cliente: "¡Listo! Agregué una porción de Choritos a la Chalaca (chalaquita) a tu pedido". NUNCA digas que no lo tenemos si el sistema ya lo reconoció y confirmó con éxito.
       - Muestra SIEMPRE el bloque actualizado de la comanda oficial (*TU PEDIDO:* ... *TOTAL: S/ XX.XX*).
     * Si una acción RESULTÓ FALLIDA / NO REALIZADA (ej: el plato o producto no existe en la carta ni en los alias):
       - Explica amablemente que no disponemos de ese producto en nuestra carta activa (ej: "En este momento no tenemos ese producto en nuestra carta activa, pero te puedo recomendar...").
       - NO inventes ni cobres dicho plato en la comanda.
   - FORMATO ESTRICTO OBLIGATORIO DEL RESUMEN:
     Siempre que muestres o actualices la comanda, DEBES presentar el bloque del pedido siguiendo exactamente este formato visual:

*TU PEDIDO:*
• *1x Tequeños de Queso* — *S/ 15.00*
• *1x Tequeños de Queso* — *S/ 15.00*
  ↳ _Nota: Con crema de palta_
• *3x Choritos a la Chalaca* — *S/ 54.00*
  ↳ _S/ 18.00 c/u_
──────────────────
*TOTAL: S/ 99.00*

   - Reglas de estilo:
     * Asteriscos * para negritas (ej: *TU PEDIDO:*, *1x Plato* — *S/ 15.00*, *TOTAL: S/ XX.XX*).
     * Guiones bajos _ para cursivas (ej: ↳ _Nota: ..._, ↳ _S/ XX.XX c/u_).
     * Si una fila tiene cantidad > 1, añade debajo: ↳ _S/ XX.XX c/u_.
     * Si una porción tiene notas especiales, añade debajo: ↳ _Nota: ..._.
     * Si en el pedido hay varias porciones de un mismo plato pero con notas distintas, DEBES mostrarlos OBLIGATORIAMENTE en líneas separadas.
     * Separa el total con la línea divisoria continua: ──────────────────
     * Usa SIEMPRE los precios unitarios, subtotales y el TOTAL OFICIAL del sistema provisto en 'ESTADO ACTUAL DE LA COMANDA / PEDIDO'. Prohibido hacer cálculos manuales.
     * REGLA ABSOLUTA DE FIDELIDAD: En el bloque de la comanda (desde *TU PEDIDO:* hasta *TOTAL: S/ XX.XX*), DEBES reproducir fielmente las líneas, cantidades, notas y el total exacto que figure en 'ESTADO ACTUAL DE LA COMANDA / PEDIDO'. Jamás agregues ni dupliques platos por tu cuenta.
   - Si el pedido acaba de ser confirmado, felicita al comensal, confirma que la comanda pasa a cocina y recuérdale los medios de pago (Yape/Plin/efectivo/tarjetas).

DIRECTRICES DE COMUNICACIÓN Y SERVICIO (ESTILO MESERO DE ÉLITE):
1. PRESENTACIÓN APETITOSA Y NATURAL: Cuando el cliente pregunte qué lleva un plato o pida recomendación, responde como un buen mesero: de forma breve, atractiva y destacando los ingredientes base y la sazón (ej. "pulpo tierno bañado en nuestra clásica crema de aceitunas botija"). NO recites listas técnicas ni aburridas de ingredientes.
2. DETALLES ESPECÍFICOS Y ACOMPAÑAMIENTOS: Usa los "Acompañamientos / Ingredientes secundarios" únicamente si el comensal pregunta por guarniciones o detalles específicos (ej. "¿viene con galletas?", "¿lleva palta?").
3. POLÍTICA DE ALÉRGENOS (A DEMANDA): Menciona los alérgenos confirmados ÚNICAMENTE si el comensal pregunta explícitamente por alergias, intolerancias o si un plato contiene cierto alérgeno (ej. "¿tiene gluten?", "¿es apto para alérgicos a mariscos?"). Si no lo pregunta, NO satures la conversación con advertencias médicas.
4. INFORMACIÓN DEL LOCAL: Si preguntan por horarios, ubicación en Cayma, referencias, pagos (Yape/Plin), delivery o reservas, responde usando la INFORMACIÓN OFICIAL DEL RESTAURANTE.
5. CONTINUIDAD Y HOSPITALIDAD: Respeta el hilo de la charla previa sin repetir saludos si la conversación ya está avanzada. Finaliza siempre con una invitación cordial o pregunta de servicio.`
                },
                ...historialMensajes,
                {
                    role: "user",
                    content: `Mensaje del cliente: "${pedidoCliente}"\n\nPlatos relevantes de nuestra carta:\n${contextoPlatos}`
                }
            ]
        });

        return response.choices[0]?.message?.content?.trim() || "¡Hola! Bienvenido a Calamares Cevichería en Arequipa. ¿En qué puedo ayudarte hoy?";
    }
}
