import type { PoolClient } from "pg";
import { pool } from "../config/db.js";
import { AppError, invariant } from "../lib/errors.js";
import { applyActions, cents, summary, type Dish, type Order } from "../domain/order.js";
import { restorePreparation, type OrderChange } from "../domain/order-correction.js";
import { SessionService } from "./session.service.js";
import type { AccionItemPedido, Restricciones, ResultadoGestionPedido, ResumenCarrito } from "../types/menu.types.js";

export class OrderService {
    static async load(idSesion:string, c: Pick<PoolClient,"query"> = pool):Promise<Order|null> {
        const {rows}=await c.query("SELECT id_pedido,estado FROM pedidos WHERE id_sesion=$1 ORDER BY created_at DESC,id_pedido DESC LIMIT 1",[idSesion]);
        if (!rows.length) return null;
        const order=rows[0];
        const items=await c.query("SELECT id_item,id_plato,nombre_oficial,cantidad,precio_unitario,notas FROM items_pedido WHERE id_pedido=$1 ORDER BY created_at,id_item",[order.id_pedido]);
        return {...order,items:items.rows.map(i=>({id_item:i.id_item,id_plato:i.id_plato,nombre_oficial:i.nombre_oficial,cantidad:Number(i.cantidad),precio_centimos:cents(i.precio_unitario),notas:i.notas}))};
    }
    static async obtenerResumenCarrito(id:string):Promise<ResumenCarrito|null> { return summary(await this.load(id)); }
    static async catalog(c:PoolClient):Promise<Dish[]> {
        await c.query("SELECT id_ingrediente FROM ingredientes ORDER BY id_ingrediente FOR SHARE");
        await c.query("SELECT id_plato FROM platos ORDER BY id_plato FOR SHARE");
        const {rows}=await c.query(`SELECT p.id_plato,p.nombre_oficial,p.alias_busqueda,p.precio,p.disponible_venta,p.es_vegetariano,p.es_vegano,p.receta_verificada,
            COALESCE(array_agg(DISTINCT i.nombre) FILTER(WHERE i.id_ingrediente IS NOT NULL),'{}') AS ingredientes,
            COALESCE(array_agg(DISTINCT a.alergeno) FILTER(WHERE a.alergeno IS NOT NULL),'{}') AS alergenos
            FROM platos p LEFT JOIN plato_ingrediente pi ON pi.id_plato=p.id_plato
            LEFT JOIN ingredientes i ON i.id_ingrediente=pi.id_ingrediente
            LEFT JOIN LATERAL unnest(i.alergenos) a(alergeno) ON TRUE GROUP BY p.id_plato`);
        return rows.map(r=>({...r,alias_busqueda:r.alias_busqueda||[],precio_centimos:cents(r.precio)}));
    }
    // Caller holds the session row lock. Every mutation in a message commits together.
    static async execute(c:PoolClient,idSesion:string,clienteId:string,actions:AccionItemPedido[],restrictions:Restricciones,correctionRequestId:string|null=null):Promise<ResultadoGestionPedido & {cambio:OrderChange|null}> {
        const previous=await this.load(idSesion,c);
        if(!correctionRequestId && actions.every(a=>a.accion === "ver_carrito")) return {carrito:summary(previous),operaciones:actions.map(a=>({accion:a.accion,exito:true,mensaje:"Este es el estado actual de tu pedido."})),cambio:null};
        const dishes=await this.catalog(c);
        let base=previous;
        let result;
        try {
            if(correctionRequestId) {
                const recent=await SessionService.recentOrderChange(idSesion,c);
                invariant(recent?.request_id === correctionRequestId,"No hay una indicación reciente que pueda corregir con seguridad. Aclara el cambio sobre tu pedido actual.");
                base=restorePreparation(previous,recent);
            }
            result=applyActions(base,actions,dishes,restrictions);
            if(correctionRequestId)result.operaciones.unshift({accion:"modificar",exito:true,mensaje:"Restauré la preparación aplicada por error."});
        }
        catch(error) {
            if (!(error instanceof AppError)) throw error;
            const failed=actions.length ? actions : [{accion:"modificar" as const}];
            return {carrito:summary(previous),operaciones:failed.map(a=>({accion:a.accion,exito:false,mensaje:"No se aplicó ningún cambio. "+error.message})),cambio:null};
        }
        const order=result.order;
        const changed=!!correctionRequestId || actions.some(a=>a.accion!=="ver_carrito");
        if (order && changed) {
            await c.query(`INSERT INTO pedidos(id_pedido,id_sesion,cliente_id,estado,total) VALUES($1,$2,$3,$4,$5)
                ON CONFLICT(id_pedido) DO UPDATE SET estado=EXCLUDED.estado,total=EXCLUDED.total,updated_at=NOW()`,
                [order.id_pedido,idSesion,clienteId,order.estado,summary(order)!.total]);
            // Upsert stable line IDs, then remove only lines absent from the resulting draft.
            for (const item of order.items) {
                await c.query(`INSERT INTO items_pedido(id_item,id_pedido,id_plato,nombre_oficial,cantidad,precio_unitario,notas,subtotal)
                    VALUES($1,$2,$3,$4,$5,$6,$7,$5::integer*$6::numeric) ON CONFLICT(id_item) DO UPDATE SET cantidad=EXCLUDED.cantidad,subtotal=EXCLUDED.subtotal,notas=EXCLUDED.notas,updated_at=NOW()`,
                    [item.id_item,order.id_pedido,item.id_plato,item.nombre_oficial,item.cantidad,item.precio_centimos/100,item.notas]);
            }
            await c.query("DELETE FROM items_pedido WHERE id_pedido=$1 AND NOT(id_item=ANY($2::uuid[]))",[order.id_pedido,order.items.map(i=>i.id_item)]);
        }
        return {carrito:summary(order),operaciones:result.operaciones,cambio:order && changed ? {antes:base,despues:order,acciones:actions} : null};
    }
    static async listKitchen():Promise<unknown[]> {
        const {rows}=await pool.query(`SELECT p.id_pedido,p.estado,p.total,p.created_at,
            COALESCE(jsonb_agg(jsonb_build_object('nombre',i.nombre_oficial,'cantidad',i.cantidad,'notas',i.notas)) FILTER(WHERE i.id_item IS NOT NULL),'[]') AS items
            FROM pedidos p LEFT JOIN items_pedido i ON i.id_pedido=p.id_pedido
            WHERE p.estado IN ('confirmado','en_cocina') GROUP BY p.id_pedido ORDER BY p.created_at LIMIT 200`);
        return rows;
    }
    static async advanceKitchen(c:PoolClient,id:string,target:"en_cocina"|"entregado"|"cancelado",reason:string|null=null):Promise<void> {
        const order=await c.query("SELECT id_sesion FROM pedidos WHERE id_pedido=$1",[id]);
        invariant(order.rows.length,"Pedido inexistente.");
        const session=await c.query("SELECT processing_until>NOW() AS busy FROM sesiones_chat WHERE id_sesion=$1 FOR UPDATE",[order.rows[0].id_sesion]);
        if(session.rows[0]?.busy) throw new AppError(409,"Hay un mensaje en proceso. Reintenta en unos segundos.","SESSION_BUSY");
        invariant(target !== "cancelado" || reason?.trim(),"La cancelación requiere un motivo.");
        const allowed=target === "cancelado" ? ["confirmado","en_cocina"] : [target === "en_cocina" ? "confirmado" : "en_cocina"];
        const res=await c.query("UPDATE pedidos SET estado=$2,notas=COALESCE($4,notas),updated_at=NOW() WHERE id_pedido=$1 AND estado=ANY($3::text[]) RETURNING id_pedido",[id,target,allowed,reason]);
        invariant(res.rowCount,"El pedido no está en el estado esperado.");
    }
}
