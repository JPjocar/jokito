import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { RestaurantService } from "./src/services/restaurant.service.js";
import { pool } from "./src/config/db.js";

async function testScenario(pregunta: string) {
    console.log(`\n======================================================`);
    console.log(`👤 PREGUNTA: "${pregunta}"`);
    console.log(`======================================================`);

    const infoRestaurante = await RestaurantService.obtenerInfo();
    const infoPrompt = RestaurantService.formatearParaPrompt(infoRestaurante);

    const interpretacion = await AiService.interpretarPedido(pregunta, []);
    console.log(`🧠 Query semántico: "${interpretacion.query_semantico}"`);

    let platos: any[] = [];
    if (interpretacion.intencion !== "info_negocio") {
        const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
        platos = await SearchService.buscarPlatos(interpretacion, embedding, 3);
    }

    console.log(`🔍 Platos encontrados: ${platos.length}`);
    if (platos.length > 0) {
        console.log(`   Plato: ${platos[0].nombre_oficial}`);
        console.log(`   Técnicas: ${platos[0].tecnicas}`);
        console.log(`   Principales: ${platos[0].ingredientes_principales}`);
        console.log(`   Secundarios: ${platos[0].ingredientes_secundarios}`);
        console.log(`   Alérgenos: ${platos[0].alergenos_presentes}`);
    }

    const respuesta = await AiService.generarRespuestaConversacional(pregunta, platos, [], infoPrompt);
    console.log(`\n🤖 RESPUESTA:\n${respuesta}\n`);
}

async function run() {
    try {
        await testScenario("¿Qué lleva el Pulpo al Olivo?");
        await testScenario("¿El Pulpo al Olivo viene con galletas?");
        await testScenario("¿Tiene gluten el Pulpo al Olivo?");
        await testScenario("¿Cómo se cocina el pulpo en el Pulpo al Olivo?");
        await testScenario("¿Tienen bebidas disponibles?");
    } catch (e) {
        console.error(e);
    } finally {
        await pool.end();
    }
}

run();

