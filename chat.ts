import readline from "readline";
import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { SessionService } from "./src/services/session.service.js";
import { RestaurantService } from "./src/services/restaurant.service.js";
import { OrderService } from "./src/services/order.service.js";
import { pool } from "./src/config/db.js";
import type { PlatoSearchResult, ResultadoGestionPedido } from "./src/types/menu.types.js";

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

const clienteId = "cliente_terminal_" + Math.floor(Math.random() * 10000);
let sessionId: string | undefined = undefined;

console.clear();
console.log("==================================================================");
console.log("🐟 CALAMARES CEVICHERÍA (Arequipa) - Chatbot Interactivo");
console.log("Escribe como un cliente real en WhatsApp. (Escribe 'salir' para terminar)");
console.log("==================================================================\n");

function promptUser() {
    rl.question("👤 Tú: ", async (input) => {
        const mensaje = input.trim();
        if (!mensaje) {
            promptUser();
            return;
        }

        if (mensaje.toLowerCase() === "salir") {
            console.log("\n👋 ¡Gracias por tu visita a Calamares Cevichería!\n");
            rl.close();
            await pool.end();
            process.exit(0);
        }

        try {
            // 1. Cargar datos del restaurante (con caché)
            const infoRestaurante = await RestaurantService.obtenerInfo();
            const infoPrompt = RestaurantService.formatearParaPrompt(infoRestaurante);

            // 2. Obtener o continuar la sesión activa
            const sesion = await SessionService.obtenerOCrearSesion(clienteId, sessionId);
            sessionId = sesion.id_sesion;

            // 3. Guardar mensaje del usuario
            await SessionService.guardarMensaje(sesion.id_sesion, "user", mensaje);

            // 4. Obtener estado previo del carrito para contexto de la IA
            let carrito = await OrderService.obtenerResumenCarrito(sesion.id_sesion);
            const carritoPromptPrevio = OrderService.formatearParaPrompt(carrito);

            // 5. Interpretar con LLM pasando el historial previo y el carrito
            const interpretacion = await AiService.interpretarPedido(mensaje, sesion.mensajes, carritoPromptPrevio);

            // 6. Si es gestión de pedido, ejecutar las acciones sobre la base de datos con reporte detallado
            let resultadoPedido: ResultadoGestionPedido | null = null;
            if (interpretacion.intencion === "gestion_pedido" && interpretacion.acciones_pedido?.length) {
                resultadoPedido = await OrderService.procesarAccionesConFeedback(sesion.id_sesion, clienteId, interpretacion.acciones_pedido);
                carrito = resultadoPedido.carrito;
            }

            // 7. Búsqueda de platos (solo si corresponde a la carta)
            let platos: PlatoSearchResult[] = [];
            if (interpretacion.intencion === "consulta_carta" || interpretacion.intencion === "mixta") {
                const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
                platos = await SearchService.buscarPlatos(interpretacion, embedding, 3);
            }

            // 8. Generar respuesta conversacional
            const carritoPromptActual = OrderService.formatearParaPrompt(carrito, resultadoPedido?.operaciones);
            const respuesta = await AiService.generarRespuestaConversacional(
                mensaje,
                platos,
                sesion.mensajes,
                infoPrompt,
                interpretacion.intencion,
                carritoPromptActual
            );

            // 9. Guardar respuesta del asistente
            await SessionService.guardarMensaje(sesion.id_sesion, "assistant", respuesta);

            console.log(`\n🤖 Calamares: ${respuesta}\n`);
        } catch (err: any) {
            console.error("\n❌ Error:", err.message, "\n");
        }

        promptUser();
    });
}

promptUser();

