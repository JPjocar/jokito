import pgvector from "pgvector/pg";
import { pool } from "./src/config/db.js";
import { AiService } from "./src/services/ai.service.js";
import { dishText, type DishInput } from "./src/services/dish.service.js";
try {
    const {rows}=await pool.query(`SELECT p.*,p.updated_at::text AS embedding_version,c.nombre AS categoria,s.nombre AS seccion,
        COALESCE((SELECT json_agg(json_build_object('nombre',i.nombre)) FROM plato_ingrediente pi
        JOIN ingredientes i USING(id_ingrediente) WHERE pi.id_plato=p.id_plato),'[]') AS ingredientes
        FROM platos p JOIN categorias_canonicas c USING(id_categoria) LEFT JOIN secciones_menu s USING(id_seccion)
        ORDER BY p.id_plato`);
    for(const row of rows) {
        const vector=await AiService.generarEmbedding(dishText(row as DishInput,row.categoria,row.seccion));
        // Do not overwrite an embedding if someone changed the recipe during the external call.
        const updated=await pool.query("UPDATE platos SET embedding=$2 WHERE id_plato=$1 AND updated_at=$3",
            [row.id_plato,pgvector.toSql(vector),row.embedding_version]);
        console.log(updated.rowCount?"Vector actualizado:":"Receta cambió, omitida:",row.nombre_oficial);
    }
} catch(error) {console.error(error instanceof Error?error.message:error);process.exitCode=1;}
finally {await pool.end();}
