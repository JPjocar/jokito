import { SessionService } from "./src/services/session.service.js";
import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { pool } from "./src/config/db.js";

async function simulateTurn(clienteId: string, mensaje: string) {
    console.log(`\n=============================================================`);
    console.log(`👤 CLIENTE: "${mensaje}"`);
    console.log(`=============================================================`);

    // 1. Obtener sesión activa
    const sesion = await SessionService.obtenerOCrearSesion(clienteId);
    console.log(`📋 Sesión: ${sesion.id_sesion.slice(0, 8)} | Es nueva: ${sesion.es_nueva} | Mensajes previos: ${sesion.mensajes.length}`);

    // 2. Guardar mensaje de usuario
    await SessionService.guardarMensaje(sesion.id_sesion, "user", mensaje);

    // 3. Interpretar con LLM pasando el historial previo
    const interpretacion = await AiService.interpretarPedido(mensaje, sesion.mensajes);
    console.log(`🧠 Query semántico adaptado: "${interpretacion.query_semantico}"`);
    console.log(`💡 Razón: ${interpretacion.razonamiento}`);

    // 4. Buscar platos
    const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
    const platos = await SearchService.buscarPlatos(interpretacion, embedding, 3);

    // 5. Generar respuesta conversacional
    const respuesta = await AiService.generarRespuestaConversacional(mensaje, platos, sesion.mensajes);
    await SessionService.guardarMensaje(sesion.id_sesion, "assistant", respuesta);

    console.log(`\n🤖 ASISTENTE:\n${respuesta}`);
    return sesion.id_sesion;
}

async function main() {
    const clienteTest = "whatsapp:+51987654321";

    try {
        console.log("Iniciando prueba de conversación multi-turno con memoria de sesión...");

        // Turno 1: Pregunta amplia
        const sesionId = await simulateTurn(clienteTest, "Hola! qué opciones vegetarianas tienen?");

        // Turno 2: Pregunta elíptica (correferencia: "¿cuánto cuesta ese plato?")
        await simulateTurn(clienteTest, "¿Y cuánto cuesta ese plato?");

        // Turno 3: Otra pregunta de seguimiento ("¿y cuánto demora en prepararse?")
        await simulateTurn(clienteTest, "¿Y cuánto demora en estar listo?");

        // Turno 4: Simulación de Timeout (cambiamos updated_at a 45 minutos atrás)
        console.log("\n⏳ Simulando inactividad de 45 minutos (expiración de sesión)...");
        await pool.query(`
            UPDATE sesiones_chat 
            SET updated_at = NOW() - INTERVAL '45 minutes'
            WHERE id_sesion = $1;
        `, [sesionId]);

        // Turno 5: Nuevo mensaje después de 45 min -> Debe abrir nueva sesión limpia
        await simulateTurn(clienteTest, "Hola buenas tardes, qué me recomiendas para cenar?");

    } finally {
        await pool.end();
    }
}

main().catch(console.error);

