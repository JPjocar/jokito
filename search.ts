import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { SessionService } from "./src/services/session.service.js";
import { RestaurantService } from "./src/services/restaurant.service.js";
import { pool } from "./src/config/db.js";
import type { PlatoSearchResult } from "./src/types/menu.types.js";

async function main() {
    const pedido = process.argv.slice(2).join(" ") || "dónde quedan ubicados y aceptan yape?";
    const clienteId = "cliente_consola_test";
    console.log(`\n💬 Pedido del cliente: "${pedido}"\n`);

    try {
        const infoRestaurante = await RestaurantService.obtenerInfo();
        const infoPrompt = RestaurantService.formatearParaPrompt(infoRestaurante);

        const sesion = await SessionService.obtenerOCrearSesion(clienteId);
        await SessionService.guardarMensaje(sesion.id_sesion, "user", pedido);

        const interpretacion = await AiService.interpretarPedido(pedido, sesion.mensajes);
        console.log("🧠 Interpretación del LLM:");
        console.log(`   - Intención:         ${interpretacion.intencion}`);
        console.log(`   - Sesión ID:         ${sesion.id_sesion.slice(0, 8)} (${sesion.es_nueva ? "Nueva" : "Continuación"})`);
        console.log(`   - Query adaptado:    "${interpretacion.query_semantico}"`);
        console.log(`   - Categoría Canónica: ${interpretacion.categoria_canonica ?? "NULL (Todas)"}`);
        console.log(`   - Sección Carta:     ${interpretacion.seccion_menu ?? "NULL (Todas)"}`);
        console.log(`   - Alérgenos fuera:   ${interpretacion.alergenos_excluidos.join(", ") || "Ninguno"}`);
        console.log(`   - Razón:             ${interpretacion.razonamiento}\n`);

        let platos: PlatoSearchResult[] = [];
        if (interpretacion.intencion !== "info_negocio") {
            const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
            platos = await SearchService.buscarPlatos(interpretacion, embedding, 5);

            console.table(platos.map(p => ({
                id: p.id_plato.slice(0, 8),
                nombre: p.nombre_oficial,
                categoria: p.categoria_canonica,
                seccion: p.seccion_menu,
                precio: p.precio,
                picante: p.nivel_picante,
                similitud: p.similarity
            })));
        } else {
            console.log("⚡ [Fast Path]: Pregunta sobre el negocio detectada. Se omite búsqueda vectorial para máxima velocidad.\n");
        }

        const respuesta = await AiService.generarRespuestaConversacional(pedido, platos, sesion.mensajes, infoPrompt);
        await SessionService.guardarMensaje(sesion.id_sesion, "assistant", respuesta);

        console.log("🤖 Respuesta del Asistente:\n" + respuesta + "\n");
    } finally {
        await pool.end();
    }
}

main().catch(console.error);
