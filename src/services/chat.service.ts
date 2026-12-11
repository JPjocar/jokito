import { createHash } from "node:crypto";
import { transaction } from "../config/db.js";
import { AppError } from "../lib/errors.js";
import * as v from "../lib/validation.js";
import { mergeRestrictions, formatCart, formatOrderResponse } from "../domain/order.js";
import { correctionContext } from "../domain/order-correction.js";
import { AiService } from "./ai.service.js";
import { SessionService } from "./session.service.js";
import { RestaurantService } from "./restaurant.service.js";
import { OrderService } from "./order.service.js";
import { SearchService } from "./search.service.js";
import { DishService } from "./dish.service.js";
import { MenuDocumentService, shouldSendMenuDocument } from "./menu-document.service.js";
import type { SearchApiResponse, SearchRequestBody } from "../types/menu.types.js";
export function parseChatRequest(input:unknown):SearchRequestBody {
    const a=v.object(input);v.keys(a,["request_id","mensaje","limit","offset","session_id","continuation_of"]);
    if(a.offset !== undefined && v.number(a.offset,"offset",0,10000,true)>0 && !a.continuation_of) throw new AppError(400,"La paginación requiere continuation_of.");
    return {request_id:v.uuid(a.request_id,"request_id"),mensaje:v.text(a.mensaje,"mensaje",2000),
        limit:a.limit===undefined?5:v.number(a.limit,"limit",1,20,true),offset:a.offset===undefined?0:v.number(a.offset,"offset",0,10000,true),
        ...(a.session_id === undefined ? {} : {session_id:v.uuid(a.session_id,"session_id")}),
        ...(a.continuation_of === undefined ? {} : {continuation_of:v.uuid(a.continuation_of,"continuation_of")})};
}
export class ChatService {
    static async handle(clienteId:string,request:SearchRequestBody):Promise<SearchApiResponse> {
        const session=await SessionService.obtenerOCrearSesion(clienteId);
        if(request.session_id && request.session_id !== session.id_sesion) throw new AppError(409,"La visita cambió. Recarga la conversación antes de enviar otro mensaje.","SESSION_CHANGED");
        const hash=createHash("sha256").update(JSON.stringify([request.mensaje,request.limit,request.offset,request.continuation_of??null])).digest("hex");
        const claim=await SessionService.claim(session.id_sesion,request.request_id,hash);
        if(claim.cached) return claim.cached;
        try {
            // Reload after claiming: another completed turn may have changed history or restrictions.
            const fresh=await SessionService.obtenerOCrearSesion(clienteId);
            const [cart,metadata,recentChange]=await Promise.all([OrderService.obtenerResumenCarrito(session.id_sesion),DishService.obtenerContextoCarta(),SessionService.recentOrderChange(session.id_sesion)]);
            const interpretation=request.continuation_of
                ? await SessionService.previousQuery(session.id_sesion,request.continuation_of)
                : await AiService.interpretarPedido(request.mensaje,fresh.mensajes,cart,metadata,fresh.restricciones,correctionContext(recentChange));
            const restrictions=mergeRestrictions(fresh.restricciones,interpretation);
            Object.assign(interpretation,restrictions);
            const hasActions=interpretation.acciones_pedido.length>0 || !!interpretation.correccion_de;
            const sendDocument=!request.continuation_of && shouldSendMenuDocument(interpretation);
            const adjuntos=sendDocument ? [await MenuDocumentService.obtenerAdjunto()] : [];
            let page={platos:[] as SearchApiResponse["platos"],hay_mas:false};
            let answer="";
            if(!hasActions || interpretation.intencion === "mixta") {
                if(interpretation.intencion==="gestion_pedido") {
                    answer="Necesito que aclares el plato, la cantidad o la variante antes de cambiar el pedido. "+formatCart(cart);
                } else if(sendDocument && interpretation.intencion === "consulta_carta") {
                    answer="Aquí tienes nuestra carta completa en PDF. Puedes abrirla o descargarla desde el documento adjunto.";
                } else {
                    const info=await RestaurantService.obtenerInfo();
                    if(!sendDocument && ["consulta_carta","mixta"].includes(interpretation.intencion)) {
                        const embedding=interpretation.tipo_consulta_carta==="busqueda_especifica"?await AiService.generarEmbedding(interpretation.query_semantico):null;
                        page=await SearchService.buscar(interpretation,embedding,request.limit,request.offset);
                    }
                    // A mixed classification must not generate a second order confirmation from history.
                    if(!hasActions) answer=await AiService.generarRespuestaConversacional(request.mensaje,page.platos,fresh.mensajes,RestaurantService.formatearParaPrompt(info),page.hay_mas,adjuntos,interpretation.intencion);
                }
            }
            return await transaction(async c=>{
                await SessionService.lockClaim(c,session.id_sesion,claim.token);
                const result=hasActions?await OrderService.execute(c,session.id_sesion,clienteId,interpretation.acciones_pedido,restrictions,interpretation.correccion_de ?? null)
                    :{carrito:cart,operaciones:[],cambio:null};
                // Order replies are deterministic; a language-model failure cannot duplicate a committed order.
                if(hasActions) answer=formatOrderResponse(result);
                const response:SearchApiResponse={success:true,request_id:request.request_id,session_id:session.id_sesion,
                    pedido_original:request.continuation_of ? "Ver más opciones de la carta" : request.mensaje,respuesta_asistente:answer,platos:page.platos,total_encontrados:page.platos.length,
                    hay_mas:page.hay_mas,siguiente_offset:page.hay_mas?request.offset+request.limit:null,
                    carrito:result.carrito,operaciones_pedido:result.operaciones,
                    consulta:!sendDocument && ["consulta_carta","mixta"].includes(interpretation.intencion)?{...interpretation,intencion:"consulta_carta",acciones_pedido:[],razonamiento:""}:null,
                    adjuntos};
                await SessionService.complete(c,session.id_sesion,request.request_id,claim.token,response,restrictions,result.cambio);
                return response;
            });
        } catch(error) {
            await SessionService.release(session.id_sesion,request.request_id,claim.token).catch(e=>console.error("No se pudo liberar el mensaje:",e.message));
            if(error instanceof AppError) throw error;
            console.error("Fallo del flujo de chat:",error instanceof Error?error.message:error);
            throw new AppError(503,"No pude completar la operación. Reintenta el mismo mensaje.","TEMPORARY_FAILURE");
        }
    }
}
