import pgvector from "pgvector/pg";
import { pool, transaction } from "../config/db.js";
import { AppError, invariant } from "../lib/errors.js";
import * as v from "../lib/validation.js";
import { normalize } from "../domain/order.js";
import { AiService } from "./ai.service.js";
import { TEMPERATURAS,SABORES,TEXTURAS,TECNICAS,TIPOS_OCASION,TIPOS_ALERGENO } from "../types/menu.types.js";
export interface IngredientInput {nombre:string;es_principal:boolean;alergenos:string[];alergenos_verificados:boolean}
export interface DishInput {
    nombre_oficial:string;id_categoria:number;id_seccion:number|null;precio:number;disponible_venta:boolean;
    nivel_picante:number;tiempo_preparacion_minutos:number;temperatura:string;es_vegetariano:boolean;es_vegano:boolean;
    sabores:string[];texturas:string[];tecnicas:string[];ocasiones:string[];alias_busqueda:string[];
    ingredientes:IngredientInput[];receta_verificada:boolean;
}
export function parseDish(input:unknown):DishInput {
    const a=v.object(input);
    v.keys(a,["nombre_oficial","id_categoria","id_seccion","precio","disponible_venta","nivel_picante","tiempo_preparacion_minutos",
        "temperatura","es_vegetariano","es_vegano","sabores","texturas","tecnicas","ocasiones","alias_busqueda","ingredientes","receta_verificada"]);
    if(!Array.isArray(a.ingredientes)||a.ingredientes.length>60) throw new AppError(400,"Ingredientes: lista de hasta 60 elementos.");
    const data:DishInput={
        nombre_oficial:v.text(a.nombre_oficial,"nombre_oficial"),id_categoria:v.number(a.id_categoria,"id_categoria",1,2147483647,true),
        id_seccion:a.id_seccion==null?null:v.number(a.id_seccion,"id_seccion",1,2147483647,true),
        precio:v.number(a.precio,"precio",0,999999.99),disponible_venta:v.boolean(a.disponible_venta??true,"disponible_venta"),
        nivel_picante:v.number(a.nivel_picante??0,"nivel_picante",0,3,true),
        tiempo_preparacion_minutos:v.number(a.tiempo_preparacion_minutos??15,"tiempo_preparacion_minutos",1,180,true),
        temperatura:v.choice(a.temperatura??"frío",TEMPERATURAS,"temperatura"),
        es_vegetariano:v.boolean(a.es_vegetariano??false,"es_vegetariano"),es_vegano:v.boolean(a.es_vegano??false,"es_vegano"),
        sabores:v.strings(a.sabores??[],"sabores",SABORES),texturas:v.strings(a.texturas??[],"texturas",TEXTURAS),
        tecnicas:v.strings(a.tecnicas??[],"tecnicas",TECNICAS),ocasiones:v.strings(a.ocasiones??[],"ocasiones",TIPOS_OCASION),
        alias_busqueda:v.strings(a.alias_busqueda??[],"alias_busqueda",undefined,20),
        ingredientes:a.ingredientes.map(raw=>{const i=v.object(raw);v.keys(i,["nombre","es_principal","alergenos","alergenos_verificados"]);return {
            nombre:v.text(i.nombre,"ingrediente.nombre"),es_principal:v.boolean(i.es_principal??true,"es_principal"),
            alergenos:v.strings(i.alergenos??[],"alergenos",TIPOS_ALERGENO),
            alergenos_verificados:v.boolean(i.alergenos_verificados??false,"alergenos_verificados"),
        }}),
        receta_verificada:v.boolean(a.receta_verificada??false,"receta_verificada"),
    };
    if(Math.abs(data.precio*100-Math.round(data.precio*100))>1e-6) throw new AppError(400,"El precio debe tener como máximo dos decimales.");
    if(data.es_vegano)data.es_vegetariano=true;
    if(new Set(data.ingredientes.map(i=>normalize(i.nombre))).size!==data.ingredientes.length) throw new AppError(400,"Hay ingredientes duplicados.");
    if(data.receta_verificada && (!data.ingredientes.length||data.ingredientes.some(i=>!i.alergenos_verificados))) throw new AppError(400,"Verifica los ingredientes antes de confirmar la ficha técnica.");
    return data;
}
export function dishText(d:Pick<DishInput,"nombre_oficial"|"ingredientes"|"sabores"|"texturas"|"tecnicas"|"ocasiones"|"alias_busqueda"|"temperatura"|"nivel_picante"|"es_vegetariano"|"es_vegano">,category:string,section:string|null):string {
    return JSON.stringify({nombre:d.nombre_oficial,categoria:category,seccion:section,alias:d.alias_busqueda,
        ingredientes:d.ingredientes.map(i=>i.nombre),sabores:d.sabores,texturas:d.texturas,tecnicas:d.tecnicas,
        ocasiones:d.ocasiones,temperatura:d.temperatura,picante:d.nivel_picante,vegetariano:d.es_vegetariano,vegano:d.es_vegano});
}
export class DishService {
    static async obtenerContextoCarta() {
        const [cats,secs,platos]=await Promise.all([
            pool.query("SELECT nombre FROM categorias_canonicas ORDER BY nombre"),
            pool.query("SELECT nombre FROM secciones_menu ORDER BY nombre"),
            pool.query("SELECT nombre_oficial,COALESCE(alias_busqueda,'{}') AS alias_busqueda,disponible_venta FROM platos ORDER BY nombre_oficial"),
        ]);
        return {categorias:cats.rows.map(r=>r.nombre as string),secciones:secs.rows.map(r=>r.nombre as string),
            platos:platos.rows as {nombre_oficial:string;alias_busqueda:string[];disponible_venta:boolean}[]};
    }
    static async obtenerMetadatos() {
        const [cats,secs,ings]=await Promise.all([
            pool.query("SELECT * FROM categorias_canonicas ORDER BY nombre"),
            pool.query("SELECT * FROM secciones_menu ORDER BY nombre"),
            pool.query("SELECT id_ingrediente,nombre,alergenos,alergenos_verificados FROM ingredientes ORDER BY nombre")]);
        return {categorias:cats.rows,secciones:secs.rows,ingredientes_existentes:ings.rows,temperaturas:TEMPERATURAS,
            sabores:SABORES,texturas:TEXTURAS,tecnicas:TECNICAS,ocasiones:TIPOS_OCASION,alergenos:TIPOS_ALERGENO};
    }
    static async listarPlatos() {
        const {rows}=await pool.query(`SELECT p.id_plato,p.nombre_oficial,p.precio,p.disponible_venta,p.receta_verificada,
            p.es_vegetariano,p.es_vegano,p.nivel_picante,p.temperatura,p.tiempo_preparacion_minutos,
            c.nombre AS categoria,s.nombre AS seccion,p.alias_busqueda,(p.embedding IS NOT NULL) AS tiene_embedding
            FROM platos p JOIN categorias_canonicas c USING(id_categoria) LEFT JOIN secciones_menu s USING(id_seccion)
            ORDER BY c.nombre,p.nombre_oficial`);
        return rows;
    }
    static async crearPlato(input:unknown) {
        const d=parseDish(input);
        const [cat,sec]=await Promise.all([pool.query("SELECT nombre FROM categorias_canonicas WHERE id_categoria=$1",[d.id_categoria]),
            d.id_seccion?pool.query("SELECT nombre FROM secciones_menu WHERE id_seccion=$1",[d.id_seccion]):Promise.resolve({rows:[]})]);
        if(!cat.rows.length || d.id_seccion&&!sec.rows.length) throw new AppError(400,"Categoría o sección inexistente.");
        // Network work happens before BEGIN; no database connection waits on OpenAI.
        const embedding=await AiService.generarEmbedding(dishText(d,cat.rows[0].nombre,sec.rows[0]?.nombre??null));
        return transaction(async c=>{
            const plato=await c.query(`INSERT INTO platos(nombre_oficial,id_categoria,id_seccion,precio,disponible_venta,
                nivel_picante,tiempo_preparacion_minutos,temperatura,es_vegetariano,es_vegano,sabores,texturas,tecnicas,ocasiones,alias_busqueda,receta_verificada,embedding)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id_plato,nombre_oficial,precio`,
                [d.nombre_oficial,d.id_categoria,d.id_seccion,d.precio,d.disponible_venta,d.nivel_picante,d.tiempo_preparacion_minutos,
                    d.temperatura,d.es_vegetariano,d.es_vegano,d.sabores,d.texturas,d.tecnicas,d.ocasiones,d.alias_busqueda,d.receta_verificada,pgvector.toSql(embedding)]);
            // Consistent ordering avoids deadlocks between two creations sharing ingredients.
            for(const ing of [...d.ingredientes].sort((a,b)=>normalize(a.nombre).localeCompare(normalize(b.nombre)))) {
                await c.query("INSERT INTO ingredientes(nombre,alergenos,alergenos_verificados) VALUES($1,$2,$3) ON CONFLICT(LOWER(nombre)) DO NOTHING",[ing.nombre,ing.alergenos,ing.alergenos_verificados]);
                const existing=await c.query("SELECT id_ingrediente,alergenos,alergenos_verificados FROM ingredientes WHERE LOWER(nombre)=LOWER($1) FOR SHARE",[ing.nombre]);
                const row=existing.rows[0];
                invariant(row,"No se pudo recuperar el ingrediente.");
                if(JSON.stringify([...row.alergenos].sort())!==JSON.stringify([...ing.alergenos].sort()) || row.alergenos_verificados!==ing.alergenos_verificados) {
                    throw new AppError(409,"Los datos de "+ing.nombre+" difieren de su ficha compartida. Actualiza primero el ingrediente.","INGREDIENT_CONFLICT");
                }
                await c.query("INSERT INTO plato_ingrediente(id_plato,id_ingrediente,es_ingrediente_principal) VALUES($1,$2,$3)",[plato.rows[0].id_plato,row.id_ingrediente,ing.es_principal]);
            }
            return {...plato.rows[0],vectorizado:true};
        });
    }
    static async crearTaxonomia(kind:"categoria"|"seccion",input:unknown) {
        const a=v.object(input);v.keys(a,["nombre","descripcion"]);
        const nombre=v.text(a.nombre,"nombre",100),descripcion=a.descripcion==null?null:v.text(a.descripcion,"descripcion",1000,true);
        const table=kind==="categoria"?"categorias_canonicas":"secciones_menu",id=kind==="categoria"?"id_categoria":"id_seccion";
        const {rows}=await pool.query(`INSERT INTO ${table}(nombre,descripcion) VALUES($1,$2)
            ON CONFLICT(LOWER(nombre)) DO UPDATE SET nombre=${table}.nombre RETURNING ${id},nombre,descripcion`,[nombre,descripcion]);
        return rows[0];
    }
    static async actualizarIngrediente(id:number,input:unknown):Promise<void> {
        const a=v.object(input);v.keys(a,["alergenos","alergenos_verificados"]);
        const allergens=v.strings(a.alergenos,"alergenos",TIPOS_ALERGENO),verified=v.boolean(a.alergenos_verificados,"alergenos_verificados");
        await transaction(async c=>{
            const updated=await c.query("UPDATE ingredientes SET alergenos=$2,alergenos_verificados=$3 WHERE id_ingrediente=$1 RETURNING id_ingrediente",[id,allergens,verified]);
            invariant(updated.rowCount,"Ingrediente inexistente.");
            await c.query("UPDATE platos SET receta_verificada=FALSE,updated_at=NOW() WHERE id_plato IN(SELECT id_plato FROM plato_ingrediente WHERE id_ingrediente=$1)",[id]);
        });
    }
    static async actualizarPlato(id:string,input:unknown):Promise<void> {
        const a=v.object(input);v.keys(a,["disponible_venta","receta_verificada"]);
        if(!Object.keys(a).length) throw new AppError(400,"No hay cambios.");
        const available=a.disponible_venta===undefined?null:v.boolean(a.disponible_venta,"disponible_venta");
        const verified=a.receta_verificada===undefined?null:v.boolean(a.receta_verificada,"receta_verificada");
        await transaction(async c=>{
            const ingredients=await c.query(`SELECT i.id_ingrediente,i.alergenos_verificados FROM ingredientes i
                JOIN plato_ingrediente pi USING(id_ingrediente) WHERE pi.id_plato=$1 ORDER BY i.id_ingrediente FOR SHARE OF i`,[id]);
            if(verified && (!ingredients.rows.length || ingredients.rows.some(i=>!i.alergenos_verificados))) throw new AppError(400,"Verifica los ingredientes de la receta primero.");
            const result=await c.query("UPDATE platos SET disponible_venta=COALESCE($2,disponible_venta),receta_verificada=COALESCE($3,receta_verificada),updated_at=NOW() WHERE id_plato=$1 RETURNING id_plato",[id,available,verified]);
            invariant(result.rowCount,"Plato inexistente.");
        });
    }
}
