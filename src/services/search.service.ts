import pgvector from "pgvector/pg";
import { pool } from "../config/db.js";
import { normalize } from "../domain/order.js";
import type { InterpretacionCliente, PlatoSearchResult } from "../types/menu.types.js";
export interface SearchPage { platos:PlatoSearchResult[]; hay_mas:boolean }
export class SearchService {
    // One filter path for both the catalogue and semantic search.
    static async buscar(f:InterpretacionCliente,embedding:number[]|null,limit:number=5,offset:number=0,minimumSimilarity:number=0.30):Promise<SearchPage> {
        const values:unknown[]=[f.categoria_canonica,f.seccion_menu,f.max_nivel_picante,f.min_nivel_picante,
            f.solo_vegetariano,f.solo_vegano,f.precio_minimo,f.precio_maximo,f.tiempo_maximo_minutos,f.ocasion,
            f.alergenos_excluidos,f.ingredientes_excluidos.map(normalize)];
        const restricted=f.alergenos_excluidos.length>0||f.ingredientes_excluidos.length>0||f.solo_vegetariano||f.solo_vegano;
        values.push(restricted,limit+1,offset);
        let similarity="NULL::float", ordering="p.id_plato";
        if(embedding) {
            values.push(pgvector.toSql(embedding),minimumSimilarity);
            similarity="ROUND((1-(p.embedding <=> $16::vector))::numeric,4)::float";
            ordering="p.embedding <=> $16::vector ASC,p.id_plato";
        }
        const {rows}=await pool.query(`SELECT p.id_plato,p.nombre_oficial,c.nombre AS categoria_canonica,s.nombre AS seccion_menu,p.precio,
            p.nivel_picante,p.es_vegetariano,p.es_vegano,p.tiempo_preparacion_minutos,p.temperatura::text,
            COALESCE(p.sabores::text[],'{}') AS sabores,COALESCE(p.texturas::text[],'{}') AS texturas,
            COALESCE(p.tecnicas::text[],'{}') AS tecnicas,COALESCE(p.ocasiones::text[],'{}') AS ocasiones,p.receta_verificada,
            COALESCE((SELECT array_agg(i.nombre ORDER BY i.nombre) FROM plato_ingrediente pi JOIN ingredientes i USING(id_ingrediente) WHERE pi.id_plato=p.id_plato AND pi.es_ingrediente_principal),'{}') AS ingredientes_principales,
            COALESCE((SELECT array_agg(i.nombre ORDER BY i.nombre) FROM plato_ingrediente pi JOIN ingredientes i USING(id_ingrediente) WHERE pi.id_plato=p.id_plato AND NOT pi.es_ingrediente_principal),'{}') AS ingredientes_secundarios,
            COALESCE((SELECT array_agg(DISTINCT a) FROM plato_ingrediente pi JOIN ingredientes i USING(id_ingrediente) CROSS JOIN LATERAL unnest(i.alergenos) a WHERE pi.id_plato=p.id_plato),'{}') AS alergenos_presentes,
            ${similarity} AS similarity
            FROM platos p JOIN categorias_canonicas c USING(id_categoria) LEFT JOIN secciones_menu s USING(id_seccion)
            WHERE p.disponible_venta
            ${embedding ? "AND p.embedding IS NOT NULL AND (1-(p.embedding <=> $16::vector)) >= $17" : ""}
            AND ($1::text IS NULL OR c.nombre=$1) AND ($2::text IS NULL OR s.nombre=$2)
            AND ($3::smallint IS NULL OR p.nivel_picante<=$3) AND ($4::smallint IS NULL OR p.nivel_picante>=$4)
            AND ($5::boolean IS NOT TRUE OR p.es_vegetariano) AND ($6::boolean IS NOT TRUE OR p.es_vegano)
            AND ($7::numeric IS NULL OR p.precio>=$7) AND ($8::numeric IS NULL OR p.precio<=$8)
            AND ($9::smallint IS NULL OR p.tiempo_preparacion_minutos<=$9)
            AND ($10::text IS NULL OR $10=ANY(p.ocasiones::text[]))
            AND (NOT $13::boolean OR p.receta_verificada)
            AND NOT EXISTS(SELECT 1 FROM plato_ingrediente pi JOIN ingredientes i USING(id_ingrediente)
                WHERE pi.id_plato=p.id_plato AND (i.alergenos && $11::text[] OR EXISTS(
                    SELECT 1 FROM unnest($12::text[]) excluded WHERE POSITION(excluded IN unaccent(LOWER(i.nombre)))>0)))
            ORDER BY ${ordering} LIMIT $14 OFFSET $15`,values);
        return {platos:rows.slice(0,limit) as PlatoSearchResult[],hay_mas:rows.length>limit};
    }
}
