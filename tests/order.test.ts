import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { applyActions,cents,emptyRestrictions,mergeRestrictions,summary,formatOrderResponse,findMentionedDishes,type Dish,type Order } from "../src/domain/order.js";
import { parseActions,parseInterpretation } from "../src/services/ai.service.js";
import { parseChatRequest } from "../src/services/chat.service.js";
import { parseDish } from "../src/services/dish.service.js";
const dishId=randomUUID();
const dish=(overrides:Partial<Dish>={}):Dish=>({id_plato:dishId,nombre_oficial:"Ceviche",alias_busqueda:["cevichito"],precio_centimos:1000,
    disponible_venta:true,es_vegetariano:false,es_vegano:false,ingredientes:["pescado","cebolla roja"],alergenos:["pescado"],receta_verificada:true,...overrides});
const order=(variants:Array<[number,string|null,number?]>=[[1,null]]):Order=>({id_pedido:randomUUID(),estado:"en_proceso",
    items:variants.map(([cantidad,notas,price])=>({id_item:randomUUID(),id_plato:dishId,nombre_oficial:"Ceviche",cantidad,notas,precio_centimos:price??1000}))});
const run=(o:Order|null,actions:Parameters<typeof applyActions>[1],dishes=[dish()],r=emptyRestrictions())=>applyActions(o,actions,dishes,r);
test("las menciones del cliente usan nombres, alias, plurales y el nombre más específico",()=>{
    const products=[dish({nombre_oficial:"Choritos a la Chalaca"}),dish({nombre_oficial:"Chicha Morada Artesanal",alias_busqueda:["chicha"]}),
        dish({nombre_oficial:"Tequeños de Queso",alias_busqueda:["dedos de queso"]}),dish({nombre_oficial:"Ceviche Clásico"}),dish({nombre_oficial:"Ceviche Mixto"})];
    assert.deepEqual(findMentionedDishes("quisiera tambien 4 chichas",products).map(p=>p.nombre_oficial),["Chicha Morada Artesanal"]);
    assert.deepEqual(findMentionedDishes("pero a 2 colocale mucho limon",products),[]);
    assert.deepEqual(findMentionedDishes("sin queso",products),[]);
    assert.deepEqual(findMentionedDishes("un ceviche mixto",products).map(p=>p.nombre_oficial),["Ceviche Mixto"]);
    assert.equal(findMentionedDishes("un ceviche",products).length,2);
    assert.deepEqual(findMentionedDishes("quita choritos y agrega chicha",products).map(p=>p.nombre_oficial),["Choritos a la Chalaca","Chicha Morada Artesanal"]);
});
test("agregar suma sin perder el precio original cuando cambia la carta",()=>{
    const result=run(order(),[{accion:"agregar",nombre_plato:"Ceviche"}],[dish({precio_centimos:1200})]);
    assert.equal(result.order!.items.length,2);assert.equal(summary(result.order)!.total,22);
});
test("agregar combina cantidades y conserva la igualdad de importes",()=>{
    const result=run(order(),[{accion:"agregar",nombre_plato:"Ceviche",cantidad:2}]);const cart=summary(result.order)!;
    assert.equal(cart.cantidad_items,3);assert.equal(cart.total,30);for(const i of cart.items)assert.equal(i.subtotal,i.cantidad*i.precio_unitario);
});
test("cambiar toda una variante conserva su identidad y las modificaciones posteriores pueden referenciarla",()=>{
    const previous=order([[1,"picante"]]);const id=previous.items[0]!.id_item;
    const result=run(previous,[{accion:"modificar",id_item:id,cantidad:1,notas:"sin cebolla"},{accion:"modificar",id_item:id,cantidad:1,notas:"sin cebolla y picante"}]);
    assert.equal(result.order!.items[0]!.id_item,id);assert.equal(result.order!.items[0]!.notas,"sin cebolla y picante");
    assert.equal(summary(result.order)!.cantidad_items,1);
});
test("personalización conserva unidades repartidas entre filas con distinto precio",()=>{
    const original=order([[1,null,1000],[1,null,1200],[1,null,1400]]);
    const result=run(original,[{accion:"modificar",nombre_plato:"Ceviche",cantidad:2,notas:"sin cebolla"}]);
    assert.equal(summary(result.order)!.cantidad_items,3);assert.equal(summary(result.order)!.total,36);
    assert.equal(result.order!.items.filter(i=>i.notas==="sin cebolla").reduce((n,i)=>n+i.cantidad,0),2);
    assert.deepEqual(original.items.map(i=>i.notas),[null,null,null]);
});
test("funcional: modificar y modificar_cantidad desglosan una de las tres porciones",()=>{
    const choritos=dish({nombre_oficial:"Choritos a la Chalaca",precio_centimos:1800});
    const initial=run(null,[{accion:"agregar",nombre_plato:"choritos",cantidad:3}],[choritos]);
    for(const accion of ["modificar","modificar_cantidad"] as const) {
        const result=run(initial.order,[{accion,nombre_plato:"choritos",cantidad:1,notas:"con mucho picante"}],[choritos]);
        const cart=summary(result.order)!;
        assert.equal(cart.cantidad_items,3);assert.equal(cart.total,54);
        assert.deepEqual(cart.items.map(i=>[i.cantidad,i.notas]),[[2,null],[1,"con mucho picante"]]);
        assert.equal(result.operaciones[0]!.accion,accion);
        const response=formatOrderResponse({carrito:cart,operaciones:result.operaciones});
        assert.match(response,/Personalicé 1 Choritos a la Chalaca/);
        assert.match(response,/TOTAL: S\/ 54\.00/);assert.equal(response.match(/TU PEDIDO:/g)?.length,1);
    }
    assert.equal(initial.order!.items[0]!.cantidad,3);
});
test("funcional: una nota con cantidad igual o superior al total aplica a todas las porciones",()=>{
    for(const cantidad of [3,4]) {
        const result=run(order([[3,null]]),[{accion:"modificar",nombre_plato:"Ceviche",cantidad,notas:"picante"}]);
        assert.equal(summary(result.order)!.cantidad_items,cantidad);
        assert.deepEqual(result.order!.items.map(i=>[i.cantidad,i.notas]),[[cantidad,"picante"]]);
    }
});
test("cambiar explícitamente total y preparación respeta el mismo contrato de modificar",()=>{
    const result=run(order([[3,null]]),[
        {accion:"modificar",nombre_plato:"Ceviche",cantidad:2,notas:null},
        {accion:"modificar",nombre_plato:"Ceviche",cantidad:2,notas:"con mucho picante"},
    ]);
    assert.equal(summary(result.order)!.cantidad_items,2);assert.equal(summary(result.order)!.total,20);
    assert.equal(result.order!.items[0]!.notas,"con mucho picante");
    const unchangedNote=run(order([[3,"sin cebolla"]]),[{accion:"modificar",nombre_plato:"Ceviche",cantidad:1,notas:null}]);
    assert.equal(unchangedNote.order!.items[0]!.cantidad,1);assert.equal(unchangedNote.order!.items[0]!.notas,"sin cebolla");
});
test("modificar respeta la variante indicada y conserva precios y otras notas",()=>{
    const original=order([[2,"sin cebolla",1000],[1,"picante",1200]]);
    const action={accion:"modificar" as const,nombre_plato:"Ceviche",cantidad:1,notas:"sin cebolla y con mucho picante"};
    const result=run(original,[{...action,id_item:original.items[0]!.id_item}]);
    assert.equal(summary(result.order)!.cantidad_items,3);assert.equal(summary(result.order)!.total,32);
    assert.deepEqual(result.order!.items.map(i=>[i.cantidad,i.notas,i.precio_centimos]),[[1,"sin cebolla",1000],[1,"picante",1200],[1,"sin cebolla y con mucho picante",1000]]);
});
test("la interpretación conserva las acciones del contrato funcional sin traducirlas a otras",()=>{
    const action={accion:"modificar",nombre_plato:"choritos",cantidad:1,notas:"con mucho picante"};
    assert.deepEqual(parseActions([action]),[action]);
    assert.equal(parseActions([{...action,notas:null}])[0]!.accion,"modificar");
    assert.equal(parseActions([{...action,accion:"modificar_cantidad"}])[0]!.accion,"modificar_cantidad");
});
test("funcional: al personalizar otra porción se toma primero una que aún no tenga esa nota",()=>{
    const result=run(order([[1,"picante"],[2,null]]),[{accion:"modificar",nombre_plato:"Ceviche",cantidad:1,notas:"picante"}]);
    assert.equal(summary(result.order)!.cantidad_items,3);
    assert.equal(result.order!.items.find(i=>i.notas==="picante")!.cantidad,2);
    assert.equal(result.order!.items.find(i=>i.notas===null)!.cantidad,1);
});
test("las negaciones en notas se conservan literalmente",()=>{
    const result=run(order([[2,null]]),[{accion:"modificar",nombre_plato:"Ceviche",cantidad:1,notas:"sin cebolla"}]);
    assert.equal(result.order!.items.find(i=>i.notas)!.notas,"sin cebolla");
});
test("funcional: modificar notas sin cantidad personaliza una porción; todos requiere el total",()=>{
    const result=run(order([[2,null]]),[{accion:"modificar",nombre_plato:"Ceviche",notas:"sin cebolla"}]);
    assert.deepEqual(result.order!.items.map(i=>[i.cantidad,i.notas]),[[1,null],[1,"sin cebolla"]]);
    const all=run(order([[2,null]]),[{accion:"modificar",nombre_plato:"Ceviche",cantidad:2,notas:"sin cebolla"}]);
    assert.deepEqual(all.order!.items.map(i=>[i.cantidad,i.notas]),[[2,"sin cebolla"]]);
});
test("funcional: redefinir solo el total de un plato con variantes lo unifica sin notas",()=>{
    const result=run(order([[1,null],[1,"sin cebolla"]]),[{accion:"modificar",nombre_plato:"Ceviche",cantidad:3}]);
    assert.deepEqual(result.order!.items.map(i=>[i.cantidad,i.notas]),[[3,null]]);
});
test("modificar a cero elimina una variante existente",()=>{
    assert.equal(run(order(),[{accion:"modificar",nombre_plato:"Ceviche",cantidad:0}]).order!.items.length,0);
});
test("funcional: modificar un plato de carta que aún no está en la comanda lo incorpora",()=>{
    const result=run(order([]),[{accion:"modificar",nombre_plato:"Ceviche",cantidad:2,notas:"picante"}]);
    assert.equal(summary(result.order)!.cantidad_items,2);assert.equal(result.order!.items[0]!.notas,"picante");
});
test("quitar sin cantidad elimina todas las variantes incluso si se agotó el plato",()=>{
    const result=run(order([[1,null],[1,"picante"]]),[{accion:"quitar",nombre_plato:"Ceviche"}],[dish({disponible_venta:false})]);
    assert.equal(result.order!.items.length,0);
});
test("quitar una cantidad repartida descuenta exactamente esa cantidad",()=>{
    assert.equal(summary(run(order([[1,null],[2,"picante"]]),[{accion:"quitar",nombre_plato:"Ceviche",cantidad:2}]).order)!.cantidad_items,1);
});
test("quitar cantidad negativa nunca incrementa unidades",()=>{
    assert.throws(()=>run(order(),[{accion:"quitar",nombre_plato:"Ceviche",cantidad:-2}]),/Cantidad inválida/);
});
test("quitar plato ausente produce error",()=>{
    assert.throws(()=>run(order([]),[{accion:"quitar",nombre_plato:"Ceviche"}]),/No encontré/);
});
test("resolver nombres y alias no sustituye un producto inexistente por otro parecido",()=>{
    assert.equal(summary(run(null,[{accion:"agregar",nombre_plato:"cevichito"}]).order)!.cantidad_items,1);
    assert.throws(()=>run(null,[{accion:"agregar",nombre_plato:"Ceviche especial inexistente"}]),/No encontré/);
    assert.throws(()=>run(null,[{accion:"agregar",nombre_plato:"cevichito"}],[dish(),dish({id_plato:randomUUID()})]),/varios platos/);
});
test("agregar 2 choritos resuelve el nombre abreviado sin registrar un alias nuevo",()=>{
    const choritos=dish({nombre_oficial:"Choritos a la Chalaca",alias_busqueda:["chalaquita de choritos","choros","chalaquita"],precio_centimos:1800});
    const result=run(null,[{accion:"agregar",nombre_plato:"choritos",cantidad:2}],[choritos]);
    const cart=summary(result.order)!;
    assert.equal(cart.items[0]!.nombre_oficial,"Choritos a la Chalaca");assert.equal(cart.items[0]!.cantidad,2);assert.equal(cart.total,36);
    assert.match(result.operaciones[0]!.mensaje,/Agregué 2 Choritos a la Chalaca/);
});
test("se reconocen abreviaciones, acentos y singular/plural de los nombres registrados",()=>{
    const products=[
        dish({nombre_oficial:"Choritos a la Chalaca",alias_busqueda:[]}),
        dish({id_plato:randomUUID(),nombre_oficial:"Chicha Morada Artesanal",alias_busqueda:[]}),
        dish({id_plato:randomUUID(),nombre_oficial:"Tequeños de Queso",alias_busqueda:[]}),
    ];
    for(const [reference,official] of [["chorito","Choritos a la Chalaca"],["chicha morada","Chicha Morada Artesanal"],["tequeno","Tequeños de Queso"]]) {
        const result=run(null,[{accion:"agregar",nombre_plato:reference!,cantidad:1}],products);
        assert.equal(result.order!.items[0]!.nombre_oficial,official);
    }
});
test("una abreviación ambigua devuelve las opciones y no elige por orden del catálogo",()=>{
    const chalaca=dish({nombre_oficial:"Choritos a la Chalaca",alias_busqueda:[]});
    const gratinados=dish({id_plato:randomUUID(),nombre_oficial:"Choritos Gratinados",alias_busqueda:[]});
    assert.throws(()=>run(null,[{accion:"agregar",nombre_plato:"choritos",cantidad:2}],[gratinados,chalaca]),error=>{
        assert.ok(error instanceof Error);assert.match(error.message,/Choritos a la Chalaca/);assert.match(error.message,/Choritos Gratinados/);assert.match(error.message,/Cuál deseas/);return true;
    });
});
test("quitar y modificar resuelven abreviaciones contra los productos del carrito",()=>{
    const chalaca=dish({nombre_oficial:"Choritos a la Chalaca",alias_busqueda:[]});
    const gratinados=dish({id_plato:randomUUID(),nombre_oficial:"Choritos Gratinados",alias_busqueda:[]});
    const initial=run(null,[{accion:"agregar",nombre_plato:chalaca.nombre_oficial,cantidad:2}],[chalaca,gratinados]);
    const reduced=run(initial.order,[{accion:"quitar",nombre_plato:"chorito",cantidad:1}],[chalaca,gratinados]);
    assert.equal(reduced.order!.items[0]!.cantidad,1);
    const itemId=reduced.order!.items[0]!.id_item;
    const changed=run(reduced.order,[{accion:"modificar",nombre_plato:"choritos",id_item:itemId,cantidad:3}],[chalaca,gratinados]);
    assert.equal(changed.order!.items[0]!.cantidad,3);
});
test("los nombres parciales de funcional no interpretan comodines SQL como platos",()=>{
    const products=[dish({nombre_oficial:"Choritos a la Chalaca",alias_busqueda:[]}),dish({id_plato:randomUUID(),nombre_oficial:"Tequeños de Queso",alias_busqueda:["dedos de queso"]})];
    for(const reference of ["%","de la","choritos gratinados","choritos con langosta"]) {
        assert.throws(()=>run(null,[{accion:"agregar",nombre_plato:reference,cantidad:1}],products),/No encontré/);
    }
});
test("funcional: una referencia puede aparecer en cualquier parte del nombre o del alias",()=>{
    const pulpo=dish({nombre_oficial:"Pulpo al Olivo",alias_busqueda:["salsa de olivo"]});
    for(const reference of ["olivo","al olivo","salsa"])assert.equal(run(null,[{accion:"agregar",nombre_plato:reference}],[pulpo]).order!.items[0]!.nombre_oficial,pulpo.nombre_oficial);
});
test("un nombre oficial exacto tiene prioridad sobre un alias o una abreviación de otro plato",()=>{
    const exact=dish({nombre_oficial:"Choritos",alias_busqueda:[]});
    const other=dish({id_plato:randomUUID(),nombre_oficial:"Choritos a la Chalaca",alias_busqueda:["choritos"]});
    assert.equal(run(null,[{accion:"agregar",nombre_plato:"Choritos"}],[other,exact]).order!.items[0]!.id_plato,exact.id_plato);
});
test("consultar un confirmado conserva el mismo pedido",()=>{
    const previous=order();previous.estado="confirmado";
    const result=run(previous,[{accion:"ver_carrito"}]);assert.deepEqual(result.order,previous);
});
test("un confirmado no admite cambios ni crea otro borrador",()=>{
    const previous=order();previous.estado="confirmado";
    for(const action of ["agregar","quitar","modificar","cancelar_todo"] as const)assert.throws(()=>run(previous,[{accion:action,nombre_plato:"Ceviche",cantidad:1}]),/confirmado/);
});
test("confirmar exige ítems pero permite cortesías a precio cero",()=>{
    assert.throws(()=>run(order([]),[{accion:"confirmar"}]),/vacío/);
    assert.equal(run(order([[1,null,0]]),[{accion:"confirmar"}]).order!.estado,"confirmado");
});
test("no puede haber acciones después de confirmar",()=>{
    assert.throws(()=>run(order(),[{accion:"confirmar"},{accion:"agregar",nombre_plato:"Ceviche"}]),/última acción/);
});
test("un lote fallido no altera el pedido original",()=>{
    const previous=order(),snapshot=structuredClone(previous);
    assert.throws(()=>run(previous,[{accion:"agregar",nombre_plato:"Ceviche"},{accion:"agregar",nombre_plato:"No existe"}]));
    assert.deepEqual(previous,snapshot);
});
test("funcional: cancelar_todo vacía la comanda y permite volver a pedir",()=>{
    const cancelled=run(order(),[{accion:"cancelar_todo"}]).order!;assert.equal(cancelled.items.length,0);
    assert.equal(summary(cancelled)!.total,0);
    const fresh=run(cancelled,[{accion:"agregar",nombre_plato:"Ceviche"}]).order!;
    assert.equal(fresh.id_pedido,cancelled.id_pedido);assert.equal(fresh.items.length,1);
});
test("confirmar revalida disponibilidad y restricciones",()=>{
    assert.throws(()=>run(order(),[{accion:"confirmar"}],[dish({disponible_venta:false})]),/disponible/);
    assert.throws(()=>run(order(),[{accion:"confirmar"}],[dish()],{...emptyRestrictions(),alergenos_excluidos:["pescado"]}),/alérgeno/);
    assert.throws(()=>run(order(),[{accion:"confirmar"}],[dish({receta_verificada:false})],{...emptyRestrictions(),ingredientes_excluidos:["cebolla"]}),/verificación/);
});
test("restricciones persistentes no se pierden con false ni al cambiar de consulta",()=>{
    const a={...emptyRestrictions(),alergenos_excluidos:["pescado" as const],solo_vegano:true};
    assert.deepEqual(mergeRestrictions(a,emptyRestrictions()),a);
});
test("tope de porciones y aritmética en céntimos",()=>{
    assert.equal(cents("0.10")+cents("0.20"),30);
    assert.throws(()=>run(order([[100,null]]),[{accion:"agregar",nombre_plato:"Ceviche"}]),/100 porciones/);
});
test("la entrada HTTP rechaza identidades externas y tipos inválidos",()=>{
    const valid={request_id:randomUUID(),mensaje:"Hola"};
    assert.equal(parseChatRequest(valid).limit,5);
    for(const invalid of [null,{...valid,cliente_id:"ajeno"},{...valid,session_id:123},{...valid,limit:1.5},{...valid,mensaje:"x".repeat(2001)},{...valid,request_id:"invalid"}])assert.throws(()=>parseChatRequest(invalid));
});
test("la salida de IA se valida antes de usarla",()=>{
    for(const actions of [[{accion:"quitar",cantidad:-1}],[{accion:"agregar",cantidad:0}],[{accion:"personalizar",cantidad:1}],[{accion:"borrar"}]])assert.throws(()=>parseActions(actions));
    assert.throws(()=>parseInterpretation({intencion:"consulta_carta"}, {categorias:[],secciones:[]}));
});
test("fichas de platos validan precios, dietas e ingredientes",()=>{
    assert.throws(()=>parseDish({nombre_oficial:"Plato",id_categoria:1,precio:null,ingredientes:[]}));
    assert.throws(()=>parseDish({nombre_oficial:"Plato",id_categoria:1,precio:0.001,ingredientes:[]}));
    assert.throws(()=>parseDish({nombre_oficial:"Plato",id_categoria:1,precio:10,ingredientes:[],receta_verificada:true}));
    assert.equal(parseDish({nombre_oficial:"Plato",id_categoria:1,precio:10,ingredientes:[],es_vegano:true}).es_vegetariano,true);
});
test("reemplazar pulpo por chicha describe ambas acciones y muestra solo el carrito final",()=>{
    const pulpo=dish({nombre_oficial:"Pulpo al Olivo",precio_centimos:2800});
    const chicha=dish({id_plato:randomUUID(),nombre_oficial:"Chicha Morada Artesanal",precio_centimos:850});
    const initial=run(null,[{accion:"agregar",nombre_plato:pulpo.nombre_oficial}],[pulpo,chicha]);
    const replaced=run(initial.order,[{accion:"agregar",nombre_plato:chicha.nombre_oficial},{accion:"quitar",nombre_plato:pulpo.nombre_oficial}],[pulpo,chicha]);
    const response=formatOrderResponse({carrito:summary(replaced.order),operaciones:replaced.operaciones});
    assert.equal(response.split("\n")[0],"Agregué 1 Chicha Morada Artesanal y eliminé 1 Pulpo al Olivo.");
    assert.equal(response.match(/TU PEDIDO:/g)?.length,1);
    assert.equal(response.match(/TOTAL:/g)?.length,1);
    assert.match(response,/• 1x Chicha Morada Artesanal — S\/ 8\.50/);
    assert.doesNotMatch(response,/• .*Pulpo|Se realizó la operación|c\/u|en_proceso/);
});
test("el formateador conserva operaciones repetidas y precios unitarios cuando hay varias porciones",()=>{
    const result=run(null,[{accion:"agregar",nombre_plato:"Ceviche"},{accion:"agregar",nombre_plato:"Ceviche"}]);
    const response=formatOrderResponse({carrito:summary(result.order),operaciones:result.operaciones});
    assert.match(response,/Agregué 1 Ceviche y agregué 1 Ceviche/);
    assert.match(response,/• 2x Ceviche — S\/ 20\.00/);
    assert.match(response,/S\/ 10\.00 c\/u/);
    assert.equal(response.match(/TU PEDIDO:/g)?.length,1);
});
test("un lote fallido no produce confirmaciones ni repite el error por cada acción",()=>{
    const failed={exito:false,mensaje:"No se aplicó ningún cambio. Plato inexistente."};
    const response=formatOrderResponse({carrito:summary(order()),operaciones:[{accion:"agregar",...failed},{accion:"quitar",...failed}]});
    assert.equal(response.match(/No se aplicó ningún cambio/g)?.length,1);
    assert.equal(response.match(/TU PEDIDO:/g)?.length,1);
    assert.doesNotMatch(response,/Agregué|Eliminé/);
});
