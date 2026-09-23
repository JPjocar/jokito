import { AiService } from "./src/services/ai.service.js";
import { SearchService } from "./src/services/search.service.js";
import { pool } from "./src/config/db.js";

async function runScenario(scenarioName: string, query: string) {
    console.log(`\n======================================================`);
    console.log(`🧪 ESCENARIO: ${scenarioName}`);
    console.log(`💬 Pedido: "${query}"`);
    console.log(`======================================================`);

    const interpretacion = await AiService.interpretarPedido(query);
    console.log("Filtros extraídos por IA:");
    console.log({
        query_semantico: interpretacion.query_semantico,
        alergenos_excluidos: interpretacion.alergenos_excluidos,
        max_nivel_picante: interpretacion.max_nivel_picante,
        min_nivel_picante: interpretacion.min_nivel_picante,
        solo_vegetariano: interpretacion.solo_vegetariano,
        precio_minimo: interpretacion.precio_minimo,
        precio_maximo: interpretacion.precio_maximo,
        tiempo_maximo_minutos: interpretacion.tiempo_maximo_minutos,
        ocasion: interpretacion.ocasion,
        categoria_canonica: interpretacion.categoria_canonica,
        seccion_menu: interpretacion.seccion_menu
    });

    const embedding = await AiService.generarEmbedding(interpretacion.query_semantico);
    const platos = await SearchService.buscarPlatos(interpretacion, embedding, 5);

    console.log("\nPlatos devueltos por la base de datos:");
    console.table(platos.map(p => ({
        nombre: p.nombre_oficial,
        precio: p.precio,
        picante: p.nivel_picante,
        vegetariano: p.es_vegetariano,
        tiempo_min: p.tiempo_preparacion_minutos,
        ingredientes: p.ingredientes_principales?.join(", ")
    })));

    const respuesta = await AiService.generarRespuestaConversacional(query, platos);
    console.log("\n🤖 Respuesta del Asistente:\n" + respuesta);
}

async function main() {
    try {
        // 1. Alérgenos: Soy alérgico a los mariscos
        await runScenario("1. Alergia a mariscos", "quiero algo rico pero soy alérgico a los mariscos");

        // 2. Picante: Cero picante
        await runScenario("2. Cero picante", "quiero algo que no pique absolutamente nada");

        // 3. Presupuesto: Menos de 16 soles
        await runScenario("3. Presupuesto max S/ 16", "tengo solo 16 soles, qué me alcanza?");

        // 4. Vegetariano
        await runScenario("4. Vegetariano", "tienen alguna opción vegetariana?");

        // 5. Tiempo: Rápido (máx 10 min)
        await runScenario("5. Rapidez max 10 min", "estoy con prisa, algo rápido de máximo 10 minutos");

    } finally {
        await pool.end();
    }
}

main().catch(console.error);

