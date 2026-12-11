import { invariant } from "../lib/errors.js";
import { randomUUID } from "node:crypto";
import type { AccionItemPedido } from "../types/menu.types.js";
import type { Order, OrderItem } from "./order.js";

export interface OrderChange {
    antes: Order | null;
    despues: Order;
    acciones: AccionItemPedido[];
}
export interface RecentOrderChange extends OrderChange {
    request_id: string;
    mensaje: string;
}
export interface OrderCorrectionContext {
    request_id: string;
    mensaje: string;
    acciones: AccionItemPedido[];
    preparaciones_reversibles: PreparationChange[];
}
interface PreparationChange {
    id_plato:string; nombre_oficial:string; precio_centimos:number; cantidad:number;
    nota_anterior:string|null; nota_aplicada:string|null;
}
function orderSignature(order: Order): string {
    return JSON.stringify({id:order.id_pedido,estado:order.estado,
        items:[...order.items].sort((a,b)=>a.id_item.localeCompare(b.id_item)).map(i=>[
            i.id_item,i.id_plato,i.nombre_oficial,i.cantidad,i.precio_centimos,i.notas])});
}
export function correctionContext(change: RecentOrderChange | null): OrderCorrectionContext | null {
    return change ? {request_id:change.request_id,mensaje:change.mensaje,acciones:change.acciones,
        preparaciones_reversibles:preparationChanges(change)} : null;
}
function noteCounts(items:OrderItem[]):Map<string|null,number> {
    const result=new Map<string|null,number>();
    for(const item of items)result.set(item.notas,(result.get(item.notas) ?? 0)+item.cantidad);
    return result;
}
/** Only note transfers with unchanged product/price quantities can be compensated automatically. */
export function preparationChanges(change:OrderChange):PreparationChange[] {
    if(!change.antes || change.antes.id_pedido!==change.despues.id_pedido)return [];
    const changes:PreparationChange[]=[];
    const groups=new Map<string,OrderItem>();
    for(const item of change.despues.items)groups.set(item.id_plato+":"+item.precio_centimos,item);
    for(const item of groups.values()) {
        const matches=(row:OrderItem)=>row.id_plato===item.id_plato&&row.precio_centimos===item.precio_centimos;
        const before=change.antes.items.filter(matches),after=change.despues.items.filter(matches);
        if(before.reduce((n,i)=>n+i.cantidad,0)!==after.reduce((n,i)=>n+i.cantidad,0))continue;
        const old=noteCounts(before),next=noteCounts(after);
        const lost=[...old].map(([note,count])=>({note,count:Math.max(0,count-(next.get(note) ?? 0))})).filter(i=>i.count);
        const gained=[...next].map(([note,count])=>({note,count:Math.max(0,count-(old.get(note) ?? 0))})).filter(i=>i.count);
        for(const from of gained)for(const to of lost) {
            const count=Math.min(from.count,to.count);if(!count)continue;
            changes.push({id_plato:item.id_plato,nombre_oficial:item.nombre_oficial,precio_centimos:item.precio_centimos,
                cantidad:count,nota_anterior:to.note,nota_aplicada:from.note});
            from.count-=count;to.count-=count;
        }
    }
    return changes;
}
/** Compensate notes on the current draft; never replace a cart or undo product additions/removals. */
export function restorePreparation(current: Order | null, change: OrderChange): Order {
    invariant(current && current.estado === "en_proceso" && change.despues.estado === "en_proceso",
        "Solo puedes corregir indicaciones de un pedido que aún no fue confirmado.");
    invariant(orderSignature(current) === orderSignature(change.despues),
        "El pedido cambió desde esa indicación. Aclara qué deseas cambiar sobre el pedido actual.");
    const changes=preparationChanges(change);
    invariant(changes.length,"Esa indicación no contiene una preparación que pueda restaurar. Indica qué producto deseas cambiar.");
    const result=structuredClone(current);
    for(const delta of changes) {
        let remaining=delta.cantidad;
        const sources=result.items.filter(i=>i.id_plato===delta.id_plato&&i.precio_centimos===delta.precio_centimos&&i.notas===delta.nota_aplicada);
        for(const item of sources) {
            const count=Math.min(remaining,item.cantidad);if(!count)break;
            if(count===item.cantidad)item.notas=delta.nota_anterior;
            else {item.cantidad-=count;result.items.push({...item,id_item:randomUUID(),cantidad:count,notas:delta.nota_anterior});}
            remaining-=count;
        }
        invariant(remaining===0,"La preparación cambió. Aclara el cambio sobre tu pedido actual.");
    }
    return result;
}
