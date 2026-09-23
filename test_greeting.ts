import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { RestaurantService } from "./src/services/restaurant.service.js";
import { pool } from "./src/config/db.js";

async function testQuery(mensaje: string) {
    console.log(`\n========================================================`);
    console.log(`👤 CLIENTE: "${mensaje}"`);
    console.log(`========================================================`);

    const infoRestaurante = await RestaurantService.obtenerInfo();
    const infoPrompt = RestaurantService.formatearParaPrompt(infoRestaurante);

    const interpretacion = await AiService.interpretarPedido(mensaje, []);
    console.log(`🎯 Intención detectada: ${interpretacion.intencion}`);
    console.log(`🧠 Query semántico: "${interpretacion.query_semantico}"`);

    let platos: any[] = [];
    if (interpretacion.intencion === "consulta_carta" || interpretacion.intencion === "mixta") {
        console.log(`⚡ Ejecutando búsqueda vectorial de carta...`);
        const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
        platos = await SearchService.buscarPlatos(interpretacion, embedding, 3);
        console.log(`🔍 Platos encontrados: ${platos.length}`);
    } else {
        console.log(`⏭️ Fast-Path: Omitiendo búsqueda vectorial de platos (no requerida)`);
    }

    const respuesta = await AiService.generarRespuestaConversacional(
        mensaje,
        platos,
        [],
        infoPrompt,
        interpretacion.intencion
    );

    console.log(`\n🤖 RESPUESTA ASISTENTE:\n${respuesta}\n`);
}

async function run() {
    try {
        await testQuery("hola buenos dias");
        await testQuery("¿A qué hora abren y dónde quedan?");
        await testQuery("¿Tienen bebidas disponibles?");
        await testQuery("Muchas gracias, chau!");
    } catch (e) {
        console.error(e);
    } finally {
        await pool.end();
    }
}

run();

