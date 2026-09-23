import readline from "readline";
import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { SessionService } from "./src/services/session.service.js";
import { RestaurantService } from "./src/services/restaurant.service.js";
import { pool } from "./src/config/db.js";
import type { PlatoSearchResult } from "./src/types/menu.types.js";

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

            // 4. Interpretar con LLM pasando el historial previo
            const interpretacion = await AiService.interpretarPedido(mensaje, sesion.mensajes);

            // 5. Búsqueda de platos (solo si corresponde a la carta)
            let platos: PlatoSearchResult[] = [];
            if (interpretacion.intencion === "consulta_carta" || interpretacion.intencion === "mixta") {
                const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
                platos = await SearchService.buscarPlatos(interpretacion, embedding, 3);
            }

            // 6. Generar respuesta conversacional
            const respuesta = await AiService.generarRespuestaConversacional(
                mensaje,
                platos,
                sesion.mensajes,
                infoPrompt,
                interpretacion.intencion
            );

            // 7. Guardar respuesta del asistente
            await SessionService.guardarMensaje(sesion.id_sesion, "assistant", respuesta);

            console.log(`\n🤖 Calamares: ${respuesta}\n`);
        } catch (err: any) {
            console.error("\n❌ Error:", err.message, "\n");
        }

        promptUser();
    });
}

promptUser();

