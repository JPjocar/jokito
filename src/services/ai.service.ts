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
        historial: MensajeChat[] = []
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

CONTEXTO DEL HISTORIAL:
- Usa el historial de la conversación para resolver pronombres y referencias elípticas (ej: si antes hablaron de "Pulpo al Olivo" y ahora dice "¿cuánto cuesta ese?" o "¿lleva mayonesa?", infiere que habla del Pulpo al Olivo).

CLASIFICACIÓN DE INTENCIÓN:
- 'saludo_despedida': El comensal saluda cordialmente ("hola", "buenos días", "buenas tardes"), agradece ("muchas gracias"), se despide ("chau", "nos vemos"), o hace charla de cortesía SIN pedir comida ni consultar datos del local.
- 'info_negocio': El cliente pregunta EXCLUSIVAMENTE por datos del restaurante (horarios, ubicación en Cayma/Arequipa, métodos de pago como Yape/Plin, delivery o reservas). No busca platos ni comida.
- 'consulta_carta': El cliente busca comida, bebidas, antojos, ingredientes, precios o recomendaciones de la carta.
- 'mixta': El cliente combina preguntas de la carta con dudas del local (ej: "¿qué ceviches tienen y hasta qué hora abren?").

REGLAS DE EXTRACCIÓN PARA LA CARTA:
1. 'query_semantico': 
   - Las búsquedas vectoriales fallan con negaciones. Si dice "no picante", "sin mariscos" o "nada frito", NUNCA pongas la palabra negada sola en este campo.
   - En su lugar, describe los atributos sensoriales POSITIVOS equivalentes (ej: "no picante" -> "sabor suave, fresco, sutil, sin ají").
2. 'alergenos_excluidos': Lista de: ${TIPOS_ALERGENO.join(", ")}.
3. 'max_nivel_picante' y 'min_nivel_picante' (0 a 3).
4. 'solo_vegetariano' y 'solo_vegano' (boolean).
5. 'precio_minimo' y 'precio_maximo' (Soles).
6. 'tiempo_maximo_minutos' (si indica prisa).
7. 'ocasion': Una de: ${TIPOS_OCASION.join(", ")}.
8. 'categoria_canonica':
   - Si el comensal pregunta o busca explícitamente por un tipo o categoría de producto (ej: 'bebidas', 'postres', 'sopas_cremas', 'entradas', 'platos_fondo', 'bar_cocteles'), DEBES asignar este campo obligatoriamente a esa categoría canónica.
   - Si la búsqueda es por ingredientes o antojos sensoriales generales, déjalo en null.
9. 'seccion_menu': Solo si hay mención explícita de la sección comercial de la carta ('ceviches', 'criollos', 'entradas', 'para_compartir'). De lo contrario, omitir.`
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
                                    enum: ["consulta_carta", "info_negocio", "mixta", "saludo_despedida"],
                                    description: "Tipo de intención principal del comensal."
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
                razonamiento: "Búsqueda directa sin filtros"
            };
        }

        const args = JSON.parse(toolCall.function.arguments);
        return {
            intencion: args.intencion || "consulta_carta",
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
        intencion: string = "consulta_carta"
    ): Promise<string> {
        let contextoPlatos = "";
        if (intencion === "saludo_despedida") {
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

REGLAS DE ORO DE INVENTARIO Y VERACIDAD (ZERO-HALLUCINATION):
1. CARTA E INVENTARIO:
   - Tu conocimiento de la carta se restringe ESTRICTAMENTE a lo que aparece en "Platos relevantes de nuestra carta".
   - NUNCA inventes, asumas o menciones platos, bebidas (como chicha morada, limonada, gaseosas, cervezas, etc.), postres o precios que NO estén en la lista provista.
   - Si el cliente preguntó por un producto específico y no está disponible o la lista está vacía, debes responder con TOTAL HONESTIDAD indicando que en este momento no lo tenemos en nuestra carta activa.
   - Si el cliente NO preguntó por productos de la carta (por ejemplo, si solo saludó o preguntó por el local), NUNCA digas que no tienes platos ni bebidas; simplemente dale la bienvenida o responde a su consulta con total calidez.
2. INGREDIENTES, GUARNICIONES Y COCCIÓN:
   - NUNCA inventes salsas, guarniciones, acompañamientos, alérgenos ni ingredientes que no figuren en la ficha técnica del plato.
   - Si el comensal pregunta si un plato lleva un ingrediente específico que NO aparece ni en principales ni en secundarios, responde con honestidad indicando que no está registrado en la receta oficial de la casa.
   - Si el comensal pregunta cómo se prepara o cocina el plato, remítete a la "Técnica de cocción" de su ficha técnica.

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
