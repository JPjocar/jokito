import { pool,transaction } from "../config/db.js";
import * as v from "../lib/validation.js";
import type { InfoRestaurante } from "../types/menu.types.js";
export class RestaurantService {
    static async obtenerInfo():Promise<InfoRestaurante> {
        const {rows}=await pool.query("SELECT * FROM info_restaurante ORDER BY id_restaurante LIMIT 1");
        return rows[0] ?? {id_restaurante:0,nombre:"Restaurante",descripcion:"Información pendiente de configurar",
            ciudad:"No configurada",direccion:"No configurada",referencia:null,telefono_contacto:null,
            horario_atencion:"No configurado",metodos_pago:[],politica_delivery:null,politica_reservas:null};
    }
    static formatearParaPrompt(info:InfoRestaurante):string {
        return JSON.stringify(info);
    }
    static async guardar(input:unknown):Promise<void> {
        const a=v.object(input);
        const required=["nombre","descripcion","ciudad","direccion","horario_atencion"] as const;
        const optional=["referencia","telefono_contacto","politica_delivery","politica_reservas"] as const;
        v.keys(a,[...required,...optional,"metodos_pago"]);
        const values:unknown[]=required.map(k=>v.text(a[k],k,1000));
        values.push(...optional.map(k=>a[k]==null?null:v.text(a[k],k,1000,true)),v.strings(a.metodos_pago,"metodos_pago",undefined,20));
        await transaction(async c=>{
            await c.query("SELECT pg_advisory_xact_lock(7412502)");
            const current=await c.query("SELECT id_restaurante FROM info_restaurante ORDER BY id_restaurante LIMIT 1 FOR UPDATE");
            const columns=[...required,...optional,"metodos_pago"];
            if(current.rows.length) await c.query("UPDATE info_restaurante SET "+columns.map((col,i)=>col+"=$"+(i+1)).join(",")+" WHERE id_restaurante=$11",[...values,current.rows[0].id_restaurante]);
            else await c.query("INSERT INTO info_restaurante("+columns.join(",")+") VALUES("+values.map((_,i)=>"$"+(i+1)).join(",")+")",values);
        });
    }
}
