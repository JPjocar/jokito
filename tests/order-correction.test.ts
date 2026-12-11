import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyActions,emptyRestrictions,summary,type Dish } from "../src/domain/order.js";
import { restorePreparation,preparationChanges,type OrderChange } from "../src/domain/order-correction.js";

const choritos: Dish={id_plato:randomUUID(),nombre_oficial:"Choritos a la Chalaca",alias_busqueda:["choritos"],precio_centimos:1800,
    disponible_venta:true,es_vegetariano:false,es_vegano:false,ingredientes:[],alergenos:[],receta_verificada:true};
const chicha: Dish={...choritos,id_plato:randomUUID(),nombre_oficial:"Chicha Morada Artesanal",alias_busqueda:["chicha"],precio_centimos:850};
const dishes=[choritos,chicha];
function scenario() {
    const before=applyActions(null,[
        {accion:"agregar",nombre_plato:"choritos",cantidad:2},
        {accion:"agregar",nombre_plato:"choritos",cantidad:1,notas:"picante"},
        {accion:"agregar",nombre_plato:"chicha",cantidad:3},
    ],dishes,emptyRestrictions()).order!;
    const spicy=before.items.find(i=>i.notas==="picante")!;
    const actions=[{accion:"modificar" as const,nombre_plato:"choritos",id_item:spicy.id_item,cantidad:1,notas:"mucho limón"}];
    const after=applyActions(before,actions,dishes,emptyRestrictions()).order!;
    return {before,after,change:{antes:before,despues:after,acciones:actions} satisfies OrderChange};
}
test("la aclaración devuelve al chorito su picante y pone limón en una chicha",()=>{
    const {before,after,change}=scenario();
    const corrected=applyActions(restorePreparation(after,change),[
        {accion:"modificar",nombre_plato:"chicha",cantidad:1,notas:"mucho limón"},
    ],dishes,emptyRestrictions()).order!;
    const cart=summary(corrected)!;
    assert.equal(cart.total,79.5);assert.equal(cart.cantidad_items,6);
    assert.deepEqual(cart.items.map(i=>[i.nombre_oficial,i.cantidad,i.notas]),[
        [choritos.nombre_oficial,2,null],[choritos.nombre_oficial,1,"picante"],
        [chicha.nombre_oficial,2,null],[chicha.nombre_oficial,1,"mucho limón"],
    ]);
    assert.deepEqual(corrected.items.filter(i=>i.id_plato===choritos.id_plato),before.items.filter(i=>i.id_plato===choritos.id_plato));
    assert.ok(after.items.some(i=>i.id_plato===choritos.id_plato&&i.notas==="mucho limón"),"La corrección no muta su entrada.");
});
test("deshacer una indicación sin reemplazo restaura exactamente las notas anteriores",()=>{
    const {before,after,change}=scenario();
    assert.deepEqual(applyActions(restorePreparation(after,change),[],dishes,emptyRestrictions()).order,before);
});
test("el orden de claves JSONB y de filas no invalida el mismo estado persistido",()=>{
    const {before,after,change}=scenario();
    const reorder=(value:unknown):unknown=>Array.isArray(value)?value.map(reorder):value&&typeof value==="object"
        ? Object.fromEntries(Object.entries(value).reverse().map(([key,item])=>[key,reorder(item)])):value;
    const stored=reorder(change) as OrderChange;
    const loaded=structuredClone(after);loaded.items.reverse();
    assert.deepEqual(summary(restorePreparation(loaded,stored))!.items.sort((a,b)=>a.id_item.localeCompare(b.id_item)),summary(before)!.items.sort((a,b)=>a.id_item.localeCompare(b.id_item)));
});
test("una corrección no pisa cambios posteriores ni pedidos confirmados",()=>{
    const {after,change}=scenario();
    const changed=structuredClone(after);changed.items[0]!.cantidad++;
    assert.throws(()=>restorePreparation(changed,change),/pedido cambió/);
    for(const estado of ["confirmado","en_cocina","entregado","cancelado"] as const) {
        assert.throws(()=>restorePreparation({...after,estado},change),/no fue confirmado/);
    }
    assert.throws(()=>restorePreparation(null,change));
});
test("una incorporación nunca habilita una reversión implícita de productos",()=>{
    const after=applyActions(null,[{accion:"agregar",nombre_plato:"choritos"}],dishes,emptyRestrictions()).order!;
    const change={antes:null,despues:after,acciones:[]} satisfies OrderChange;
    assert.deepEqual(preparationChanges(change),[]);
    assert.throws(()=>restorePreparation(after,change),/no contiene una preparación/);
    assert.equal(summary(after)!.cantidad_items,1);
});
test("restaurar una nota dentro de un turno compuesto conserva todas sus incorporaciones",()=>{
    const {before,change}=scenario();
    const actions=[...change.acciones,{accion:"agregar" as const,nombre_plato:"chicha",cantidad:2}];
    const after=applyActions(before,actions,dishes,emptyRestrictions()).order!;
    const restored=restorePreparation(after,{antes:before,despues:after,acciones:actions});
    assert.equal(summary(restored)!.cantidad_items,8);assert.equal(summary(restored)!.total,96.5);
    assert.equal(restored.items.filter(i=>i.id_plato===chicha.id_plato).reduce((n,i)=>n+i.cantidad,0),5);
    assert.ok(restored.items.some(i=>i.notas==="picante"));
});
test("reparar notas que habían fusionado variantes recupera su distribución sin cambiar unidades ni precios",()=>{
    const {before}=scenario();
    const actions=[{accion:"modificar" as const,nombre_plato:"choritos",cantidad:3,notas:"mucho limón"}];
    const after=applyActions(before,actions,dishes,emptyRestrictions()).order!;
    assert.equal(after.items.filter(i=>i.id_plato===choritos.id_plato).length,1);
    const restored=restorePreparation(after,{antes:before,despues:after,acciones:actions});
    const distribution=(order:typeof before)=>order.items.map(i=>[i.id_plato,i.precio_centimos,i.notas,i.cantidad]).sort();
    assert.deepEqual(distribution(restored),distribution(before));
    assert.equal(summary(restored)!.total,summary(before)!.total);
});
