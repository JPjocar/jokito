import { randomUUID } from "node:crypto";
import { invariant } from "../lib/errors.js";
import type { AccionItemPedido, EstadoPedido, Restricciones, ResumenCarrito, ResultadoOperacionPedido, ResultadoGestionPedido } from "../types/menu.types.js";

export interface OrderItem { id_item: string; id_plato: string; nombre_oficial: string; cantidad: number; precio_centimos: number; notas: string | null }
export interface Order { id_pedido: string; estado: EstadoPedido; items: OrderItem[] }
export interface Dish {
    id_plato: string; nombre_oficial: string; alias_busqueda: string[]; precio_centimos: number;
    disponible_venta: boolean; es_vegetariano: boolean; es_vegano: boolean;
    ingredientes: string[]; alergenos: string[]; receta_verificada: boolean;
}
export const emptyRestrictions = (): Restricciones => ({ alergenos_excluidos: [], ingredientes_excluidos: [], solo_vegetariano: false, solo_vegano: false });
export function mergeRestrictions(a: Restricciones, b: Restricciones): Restricciones {
    return { alergenos_excluidos: [...new Set([...a.alergenos_excluidos, ...b.alergenos_excluidos])],
        ingredientes_excluidos: [...new Set([...a.ingredientes_excluidos, ...b.ingredientes_excluidos])],
        solo_vegetariano: a.solo_vegetariano || b.solo_vegetariano, solo_vegano: a.solo_vegano || b.solo_vegano };
}
export const normalize = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
const nameConnectors = new Set(["a", "al", "con", "de", "del", "el", "en", "la", "las", "los", "un", "una", "unos", "unas", "y"]);
function nameWords(name: string): string[] {
    return (normalize(name).match(/[\p{L}\p{N}]+/gu) || []).filter(word => !nameConnectors.has(word));
}
function sameWord(a: string, b: string): boolean {
    return a === b || a.length >= 3 && b.length >= 3 && (a+"s" === b || b+"s" === a || a+"es" === b || b+"es" === a);
}
/** Ground dialogue references in registered names/aliases, preferring the longest mention at each position. */
export function findMentionedDishes<T extends Pick<Dish,"nombre_oficial"|"alias_busqueda">>(message:string,dishes:T[]):T[] {
    const words=nameWords(message),found=new Set<T>();
    for(let start=0;start<words.length;start++) {
        let longest=0;const matches:T[]=[];
        for(const dish of dishes) {
            const full=nameWords(dish.nombre_oficial);
            const patterns=[full,full.slice(0,1),...dish.alias_busqueda.map(nameWords)];
            const length=Math.max(0,...patterns.filter(pattern=>pattern.length&&pattern.length<=words.length-start&&
                pattern.every((word,index)=>sameWord(word,words[start+index]!))).map(pattern=>pattern.length));
            if(length>longest){longest=length;matches.length=0;}
            if(length&&length===longest)matches.push(dish);
        }
        for(const match of matches)found.add(match);
        if(longest)start+=longest-1;
    }
    return [...found];
}
/** Name/alias lookup from funcional, with explicit ambiguity instead of SQL LIMIT 1. */
export function findDishCandidates<T extends Pick<Dish,"nombre_oficial"|"alias_busqueda">>(reference: string, dishes: T[]): T[] {
    const name = normalize(reference);
    if (!name) return [];
    const exact = dishes.filter(d => d.nombre_oficial.trim().toLowerCase() === reference.trim().toLowerCase());
    if (exact.length) return exact;
    const official = dishes.filter(d => normalize(d.nombre_oficial) === name);
    if (official.length) return official;
    const aliases = dishes.filter(d => d.alias_busqueda.some(alias => normalize(alias) === name));
    if (aliases.length) return aliases;
    const partial = dishes.filter(d => [d.nombre_oficial,...d.alias_busqueda].some(label => normalize(label).includes(name)));
    if (partial.length) return partial;
    const words = nameWords(reference);
    if (!words.length) return [];
    return dishes.filter(d => {
        const full = nameWords(d.nombre_oficial);
        if (full.some((_,start) => words.length <= full.length-start && words.every((word,index) => sameWord(word,full[start+index]!)))) return true;
        return d.alias_busqueda.some(alias => {
            const aliasWords = nameWords(alias);
            return words.length === aliasWords.length && words.every((word,index) => sameWord(word,aliasWords[index]!));
        });
    });
}
export function cents(value: string | number): number {
    const amount = Number(value);
    invariant(Number.isFinite(amount) && amount >= 0 && amount <= 999999.99, "Precio inválido.");
    return Math.round(amount * 100);
}
export function validateDish(dish: Dish, restrictions: Restricciones): void {
    invariant(dish.disponible_venta, dish.nombre_oficial + " ya no está disponible.");
    const restricted = restrictions.alergenos_excluidos.length || restrictions.ingredientes_excluidos.length || restrictions.solo_vegetariano || restrictions.solo_vegano;
    invariant(!restricted || dish.receta_verificada, "La receta de " + dish.nombre_oficial + " requiere verificación del personal para tus restricciones.");
    invariant(!restrictions.alergenos_excluidos.some(a => dish.alergenos.includes(a)), dish.nombre_oficial + " contiene un alérgeno excluido.");
    invariant(!dish.ingredientes.some(i => restrictions.ingredientes_excluidos.some(e => normalize(i).includes(normalize(e)))), dish.nombre_oficial + " contiene un ingrediente excluido.");
    invariant(!restrictions.solo_vegetariano || dish.es_vegetariano, dish.nombre_oficial + " no es vegetariano.");
    invariant(!restrictions.solo_vegano || dish.es_vegano, dish.nombre_oficial + " no es vegano.");
}
function resolveDish(action: AccionItemPedido, dishes: Dish[], order: Order): Dish {
    if (action.id_item) {
        const item = order.items.find(i => i.id_item === action.id_item);
        invariant(item, "La variante indicada ya no está en el pedido.");
        const dish = dishes.find(d => d.id_plato === item.id_plato);
        invariant(dish, "El producto del pedido no pudo recuperarse.");
        invariant(!action.nombre_plato || findDishCandidates(action.nombre_plato,[dish]).length === 1, "El nombre y la variante indicada no corresponden al mismo plato.");
        return dish;
    }
    const name = action.nombre_plato?.trim() || "";
    invariant(name, "Indica el plato que deseas cambiar.");
    const inCart = dishes.filter(d => order.items.some(i => i.id_plato === d.id_plato));
    const eligible = action.accion === "agregar" ? dishes : inCart;
    let candidates = findDishCandidates(name,eligible);
    if (!candidates.length && ["modificar","modificar_cantidad"].includes(action.accion)) candidates = findDishCandidates(name,dishes);
    invariant(candidates.length === 1, candidates.length
        ? "Ese nombre corresponde a varios platos: "+candidates.map(d=>d.nombre_oficial).sort().join(", ")+". ¿Cuál deseas?"
        : "No encontré un plato que corresponda a «"+name+"». ¿Puedes precisar cuál deseas?");
    return candidates[0]!;
}
function mergeItems(order: Order): void {
    const rows: OrderItem[] = [];
    for (const item of order.items) {
        const existing = rows.find(i => i.id_plato === item.id_plato && i.notas === item.notas && i.precio_centimos === item.precio_centimos);
        if (existing) existing.cantidad += item.cantidad; else rows.push(item);
    }
    order.items = rows;
    invariant(order.items.reduce((n, i) => n + i.cantidad, 0) <= 100, "El pedido admite hasta 100 porciones. Contacta al personal para pedidos mayores.");
}
/** Port of modificarItem's contract from fe44eae (funcional), before one atomic commit.
 * Notes personalize existing portions (default one); without notes quantity sets the total.
 * Keep each source price when splitting across lines rather than reprice the entire dish.
 */
function modificarItem(order: Order, selected: OrderItem[], qty: number | undefined, note: string | null): number {
    const total = selected.reduce((sum,item) => sum+item.cantidad,0);
    if (note && qty !== 0) {
        const count = qty ?? 1;
        let remaining = Math.min(count,total);
        const sources = [...selected].sort((a,b) => Number(a.notas === note)-Number(b.notas === note));
        for (const item of sources) {
            const moved = Math.min(item.cantidad,remaining);
            if (!moved) break;
            remaining -= moved;
            if(moved === item.cantidad) {
                item.notas=note;
            } else {
                item.cantidad -= moved;
                order.items.push({...item,id_item:randomUUID(),cantidad:moved,notas:note});
            }
        }
        if (count > total) order.items.push({...selected[0]!,id_item:randomUUID(),cantidad:count-total,notas:note});
        order.items = order.items.filter(i => i.cantidad > 0);
        return count;
    }
    invariant(qty !== undefined, "Indica la cantidad o la nota a modificar.");
    let remaining = qty;
    for (const item of selected) {
        const kept = Math.min(item.cantidad,remaining);
        item.cantidad = kept;remaining -= kept;
        if (selected.length > 1) item.notas = null;
    }
    if (remaining) selected[0]!.cantidad += remaining;
    order.items = order.items.filter(i => i.cantidad > 0);
    return qty;
}
export function applyActions(previous: Order | null, actions: AccionItemPedido[], dishes: Dish[], restrictions: Restricciones): {order: Order | null; operaciones: ResultadoOperacionPedido[]} {
    let order = previous ? structuredClone(previous) : null;
    const operaciones: ResultadoOperacionPedido[] = [];
    for (const [index, action] of actions.entries()) {
        let message = "";
        invariant(!actions.slice(0, index).some(a => a.accion === "confirmar" || a.accion === "cancelar_todo"), "Confirmar o cancelar debe ser la última acción del mensaje.");
        if (action.accion === "ver_carrito") {
            operaciones.push({accion: action.accion, exito: true, mensaje: "Este es el estado actual de tu pedido."}); continue;
        }
        if ((!order || order.estado === "cancelado" || order.estado === "entregado") && ["agregar","modificar","modificar_cantidad"].includes(action.accion)) order = {id_pedido: randomUUID(), estado: "en_proceso", items: []};
        invariant(order, "No hay un pedido para realizar esa operación.");
        invariant(order.estado === "en_proceso", "El pedido está " + order.estado + ". El personal debe gestionar sus cambios.");
        if (action.accion === "confirmar") {
            invariant(order.items.length, "No puedes confirmar un pedido vacío.");
            for (const item of order.items) {
                const dish = dishes.find(d => d.id_plato === item.id_plato);
                invariant(dish, "No se encontró un producto del pedido."); validateDish(dish, restrictions);
            }
            order.estado = "confirmado";
            message = "Confirmé tu pedido; está pendiente de aceptación por cocina";
        } else if (action.accion === "cancelar_todo") {
            order.items = [];
            message = "Vacié tu pedido";
        } else {
            const dish = resolveDish(action, dishes, order);
            let selected = order.items.filter(i => i.id_plato === dish.id_plato && (!action.id_item || i.id_item === action.id_item));
            const total = selected.reduce((n, i) => n + i.cantidad, 0);
            const qty = action.cantidad;
            invariant(qty === undefined || (Number.isInteger(qty) && qty >= 0 && qty <= 100), "Cantidad inválida.");
            const note = action.notas === undefined ? undefined : action.notas?.trim() || null;
            invariant(note === undefined || note === null || note.length <= 300, "La nota es demasiado larga.");
            if (action.accion === "agregar" || !selected.length && ["modificar","modificar_cantidad"].includes(action.accion)) {
                invariant(qty === undefined || qty > 0, "La cantidad a agregar debe ser positiva."); validateDish(dish, restrictions);
                order.items.push({id_item:randomUUID(),id_plato:dish.id_plato,nombre_oficial:dish.nombre_oficial,cantidad:qty ?? 1,precio_centimos:dish.precio_centimos,notas:note ?? null});
                message = "Agregué "+(qty ?? 1)+" "+dish.nombre_oficial;
            } else {
                invariant(selected.length, "Ese plato o variante no está en tu pedido.");
                if (action.accion === "quitar") {
                    if (note) {
                        selected = selected.filter(i => normalize(i.notas || "").includes(normalize(note)));
                        invariant(selected.length, "No encontré una porción con esa nota en tu pedido.");
                    }
                    const removable = selected.reduce((n,i) => n+i.cantidad,0);
                    invariant(qty === undefined || qty > 0, "La cantidad a retirar debe ser positiva.");
                    invariant(qty === undefined || qty <= removable, "No puedes retirar más porciones de las que tienes.");
                    let remaining = qty ?? removable;
                    for (const item of selected) { const removed = Math.min(item.cantidad, remaining); item.cantidad -= removed; remaining -= removed; }
                    order.items = order.items.filter(i => i.cantidad > 0);
                    message = "Eliminé "+(qty ?? removable)+" "+dish.nombre_oficial;
                } else {
                    const count = modificarItem(order,selected,qty,note ?? null);
                    message = qty === 0 ? "Eliminé "+total+" "+dish.nombre_oficial
                        : note ? "Personalicé "+count+" "+dish.nombre_oficial+" ("+note+")"
                        : "Modifiqué "+dish.nombre_oficial+" a "+count+" porciones";
                }
            }
            mergeItems(order);
        }
        operaciones.push({accion:action.accion,exito:true,mensaje:message+"."});
    }
    return {order, operaciones};
}
export function summary(order: Order | null): ResumenCarrito | null {
    if (!order) return null;
    const items = order.items.map(i => ({id_item:i.id_item,id_plato:i.id_plato,nombre_oficial:i.nombre_oficial,cantidad:i.cantidad,precio_unitario:i.precio_centimos/100,subtotal:i.cantidad*i.precio_centimos/100,notas:i.notas}));
    return {id_pedido:order.id_pedido,estado:order.estado,items,total:items.reduce((n,i)=>n+Math.round(i.subtotal*100),0)/100,cantidad_items:items.reduce((n,i)=>n+i.cantidad,0)};
}
export function formatCart(cart: ResumenCarrito | null): string {
    if (!cart) return "Tu pedido está vacío.";
    return "TU PEDIDO:\n" + (cart.items.map(i => "• "+i.cantidad+"x "+i.nombre_oficial+" — S/ "+i.subtotal.toFixed(2)+
        (i.cantidad > 1 ? "\n  ↳ S/ "+i.precio_unitario.toFixed(2)+" c/u" : "")+(i.notas ? "\n  ↳ Nota: "+i.notas : "")).join("\n") || "Sin platos.") +
        "\n──────────────────\nTOTAL: S/ "+cart.total.toFixed(2);
}

/** The server owns the order confirmation and prints the final cart exactly once. */
export function formatOrderResponse(result: ResultadoGestionPedido): string {
    const relevant = result.operaciones.some(op => op.accion !== "ver_carrito")
        ? result.operaciones.filter(op => op.accion !== "ver_carrito") : result.operaciones;
    const failed = relevant.filter(op => !op.exito);
    if (failed.length) return [...new Set(failed.map(op => op.mensaje))].join("\n")+"\n\n"+formatCart(result.carrito);
    const clauses = relevant.map(op => op.mensaje.replace(/\.$/, ""));
    let description = clauses[0] || "Este es tu pedido";
    for (let i = 1; i < clauses.length; i++) {
        const clause = clauses[i]!;
        description += (i === clauses.length-1 ? " y " : ", ")+clause.charAt(0).toLocaleLowerCase("es")+clause.slice(1);
    }
    return description+".\n\n"+formatCart(result.carrito);
}
