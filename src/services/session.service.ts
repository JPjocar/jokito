import { randomUUID } from "node:crypto";
import { pool, transaction } from "../config/db.js";
import { AppError } from "../lib/errors.js";
import { emptyRestrictions } from "../domain/order.js";
import { RECENT_CORRECTION_TURNS } from "../config/chat.js";
import type { OrderChange, RecentOrderChange } from "../domain/order-correction.js";
import type { MensajeChat, Restricciones, SearchApiResponse, InterpretacionCliente } from "../types/menu.types.js";
import type { PoolClient } from "pg";
export interface InfoSesion { id_sesion:string; mensajes:MensajeChat[]; restricciones:Restricciones }
export class SessionService {
    static async recentOrderChange(id:string,c:Pick<PoolClient,"query">=pool):Promise<RecentOrderChange|null> {
        // Include informational turns in the window: corrections cannot reach outside the model's context.
        const {rows}=await c.query(`SELECT request_id,respuesta,cambio_pedido FROM (
            SELECT request_id,respuesta,cambio_pedido,updated_at FROM solicitudes_chat
            WHERE id_sesion=$1 AND estado='completa' ORDER BY updated_at DESC,request_id DESC LIMIT $2
            ) recent WHERE cambio_pedido IS NOT NULL ORDER BY updated_at DESC,request_id DESC LIMIT 1`,[id,RECENT_CORRECTION_TURNS]);
        const row=rows[0];
        if(!row || row.cambio_pedido.despues.estado !== "en_proceso")return null;
        return {request_id:row.request_id,mensaje:row.respuesta.pedido_original,...row.cambio_pedido};
    }
    static async previousQuery(id:string,requestId:string):Promise<InterpretacionCliente> {
        const result=await pool.query("SELECT respuesta FROM solicitudes_chat WHERE id_sesion=$1 AND request_id=$2 AND estado='completa'",[id,requestId]);
        const response=result.rows[0]?.respuesta as SearchApiResponse|undefined;
        if(!response?.consulta) throw new AppError(400,"No hay una consulta de carta para continuar.","INVALID_CONTINUATION");
        return {...response.consulta,intencion:"consulta_carta",acciones_pedido:[],razonamiento:""};
    }
    static async close(id:string):Promise<void> {
        await transaction(async c=>{
            const session=await c.query("SELECT processing_until>NOW() AS busy FROM sesiones_chat WHERE id_sesion=$1 FOR UPDATE",[id]);
            if(session.rows[0]?.busy) throw new AppError(409,"Hay un mensaje en proceso.","SESSION_BUSY");
            const active=await c.query("SELECT id_pedido FROM pedidos WHERE id_sesion=$1 AND estado IN ('en_proceso','confirmado','en_cocina') LIMIT 1",[id]);
            if(active.rowCount) throw new AppError(409,"Finaliza o cancela el pedido actual antes de iniciar otra visita.","ORDER_ACTIVE");
            await c.query("UPDATE sesiones_chat SET estado='expirada',updated_at=NOW() WHERE id_sesion=$1",[id]);
        });
    }
    static async obtenerOCrearSesion(clienteId: string): Promise<InfoSesion> {
        const res=await pool.query(`INSERT INTO sesiones_chat(cliente_id) VALUES($1)
            ON CONFLICT(cliente_id) WHERE estado='activa' DO UPDATE SET cliente_id=EXCLUDED.cliente_id
            RETURNING id_sesion, restricciones`,[clienteId]);
        const row=res.rows[0];
        return {id_sesion:row.id_sesion,restricciones:row.restricciones ?? emptyRestrictions(),mensajes:await this.obtenerMensajesSesion(row.id_sesion)};
    }
    static async obtenerMensajesSesion(id: string): Promise<MensajeChat[]> {
        const {rows}=await pool.query(`SELECT rol,contenido,created_at,adjuntos FROM
            (SELECT orden,rol,contenido,created_at,adjuntos FROM mensajes_chat WHERE id_sesion=$1 ORDER BY created_at DESC,orden DESC LIMIT 30) x
            ORDER BY created_at ASC,orden ASC`,[id]);
        return rows;
    }
    static async claim(id:string, requestId:string, hash:string): Promise<{token:string; cached:SearchApiResponse|null}> {
        return transaction(async c=>{
            const session=await c.query("SELECT processing_token, processing_until > NOW() AS busy FROM sesiones_chat WHERE id_sesion=$1 FOR UPDATE",[id]);
            const existing=await c.query("SELECT id_sesion,payload_hash,estado,respuesta FROM solicitudes_chat WHERE request_id=$1",[requestId]);
            const previous=existing.rows[0];
            if(previous && previous.id_sesion !== id) throw new AppError(409,"Este mensaje pertenece a otra visita. Recarga la conversación.","SESSION_CHANGED");
            if (previous && previous.payload_hash !== hash) throw new AppError(409,"El identificador del mensaje ya se usó con otro contenido.","IDEMPOTENCY_CONFLICT");
            if (previous?.estado==="completa") return {token:"",cached:previous.respuesta as SearchApiResponse};
            if (session.rows[0]?.busy) throw new AppError(409,"Hay otro mensaje en proceso. Espera y vuelve a intentar.","SESSION_BUSY");
            const token=randomUUID();
            await c.query(`INSERT INTO solicitudes_chat(id_sesion,request_id,payload_hash,estado,attempt_token)
                VALUES($1,$2,$3,'procesando',$4) ON CONFLICT(id_sesion,request_id)
                DO UPDATE SET estado='procesando',attempt_token=$4,updated_at=NOW()`,[id,requestId,hash,token]);
            await c.query("UPDATE sesiones_chat SET processing_token=$2, processing_until=NOW()+INTERVAL '120 seconds' WHERE id_sesion=$1",[id,token]);
            return {token,cached:null};
        });
    }
    static async lockClaim(c:PoolClient,id:string,token:string):Promise<void> {
        const res=await c.query("SELECT id_sesion FROM sesiones_chat WHERE id_sesion=$1 AND processing_token=$2 AND processing_until>NOW() FOR UPDATE",[id,token]);
        if (!res.rowCount) throw new AppError(409,"El mensaje expiró; vuelve a intentarlo con el mismo identificador.","REQUEST_EXPIRED");
    }
    static async complete(c:PoolClient,id:string,requestId:string,token:string,response:SearchApiResponse,restrictions:Restricciones,change:OrderChange|null=null):Promise<void> {
        await c.query("INSERT INTO mensajes_chat(id_sesion,rol,contenido,adjuntos) VALUES($1,'user',$2,'[]'::jsonb),($1,'assistant',$3,$4::jsonb)",[id,response.pedido_original,response.respuesta_asistente,JSON.stringify(response.adjuntos)]);
        await c.query("UPDATE solicitudes_chat SET estado='completa',respuesta=$4::jsonb,cambio_pedido=$5::jsonb,updated_at=NOW() WHERE id_sesion=$1 AND request_id=$2 AND attempt_token=$3",[id,requestId,token,JSON.stringify(response),change ? JSON.stringify(change) : null]);
        await c.query("UPDATE sesiones_chat SET restricciones=$2::jsonb, processing_token=NULL,processing_until=NULL,updated_at=NOW() WHERE id_sesion=$1",[id,JSON.stringify(restrictions)]);
    }
    static async release(id:string,requestId:string,token:string):Promise<void> {
        await transaction(async c=>{
            await c.query("SELECT id_sesion FROM sesiones_chat WHERE id_sesion=$1 FOR UPDATE",[id]);
            await c.query("UPDATE solicitudes_chat SET estado='fallida',updated_at=NOW() WHERE id_sesion=$1 AND request_id=$2 AND attempt_token=$3 AND estado='procesando'",[id,requestId,token]);
            await c.query("UPDATE sesiones_chat SET processing_token=NULL,processing_until=NULL WHERE id_sesion=$1 AND processing_token=$2",[id,token]);
        });
    }
}
