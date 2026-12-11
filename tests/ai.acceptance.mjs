// Acceptance test with generated data only: no database access or real conversation/menu input.
import 'dotenv/config';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {applyActions,summary,emptyRestrictions,formatOrderResponse} from '../dist/src/domain/order.js';
import {restorePreparation,correctionContext} from '../dist/src/domain/order-correction.js';

const originalFetch=globalThis.fetch;
let calls=0;
globalThis.fetch=async(input,init)=>{
    const request=new Request(input,init);
    assert.equal(new URL(request.url).origin,'https://api.openai.com');
    assert.ok(++calls<=8,'Synthetic acceptance HTTP budget exceeded');
    const body=await request.clone().json();
    for(const message of body.messages)message.content=message.content
        .replaceAll('Calamares Cevichería','Restaurante Ficticio').replaceAll('Arequipa','Ciudad Ficticia').replaceAll('Cayma','Barrio Ficticio');
    try {return await originalFetch(new Request(request,{body:JSON.stringify(body)}));}
    catch(error){console.error('Synthetic transport:',error.cause?.code||error.code||error.name);throw error;}
};
process.env.CHAT_MODEL ||= 'gpt-4o-mini';
const {AiService}=await import('../dist/src/services/ai.service.js');
const base={disponible_venta:true,es_vegetariano:true,es_vegano:true,ingredientes:[],alergenos:[],receta_verificada:true};
const food={...base,id_plato:randomUUID(),nombre_oficial:'Bocados de Prueba',alias_busqueda:['bocados'],precio_centimos:3000};
const drink={...base,id_plato:randomUUID(),nombre_oficial:'Bebida de Prueba',alias_busqueda:['bebida','bebidas'],precio_centimos:700};
const dishes=[food,drink],menu={categorias:['entradas','bebidas'],secciones:[],platos:dishes};
const history=[];
let order=null,recent=null;
async function turn(message) {
    const parsed=await AiService.interpretarPedido(message,history,summary(order),menu,emptyRestrictions(),correctionContext(recent));
    const before=parsed.correccion_de?restorePreparation(order,recent):order;
    const result=applyActions(before,parsed.acciones_pedido,dishes,emptyRestrictions());
    order=result.order;
    const reply=formatOrderResponse({carrito:summary(order),operaciones:result.operaciones});
    history.push({rol:'user',contenido:message},{rol:'assistant',contenido:reply});
    recent={request_id:randomUUID(),mensaje:message,antes:before,despues:order,acciones:parsed.acciones_pedido};
    return parsed;
}
await turn('agregame 2 bocados');
assert.equal(summary(order).cantidad_items,2);
const partial=await turn('a uno colocale mucho picante');
assert.equal(partial.correccion_de,null);assert.equal(partial.acciones_pedido.length,1);
assert.equal(summary(order).cantidad_items,2);assert.equal(summary(order).total,60);
assert.equal(order.items.filter(i=>i.notas).reduce((n,i)=>n+i.cantidad,0),1);
assert.match(order.items.find(i=>i.notas).notas,/mucho picante/i);
console.log('PASS real model: two portions, only one with much spice, total 60');

await turn('quisiera tambien 4 bebidas');
assert.equal(summary(order).cantidad_items,6);assert.equal(summary(order).total,88);
const foodBefore=structuredClone(order.items.filter(i=>i.id_plato===food.id_plato));
const drinkPreference=await turn('pero a 2 colocale mucho limon');
assert.equal(drinkPreference.correccion_de,null);
assert.deepEqual(order.items.filter(i=>i.id_plato===food.id_plato),foodBefore,
    'Synthetic follow-up plan: '+JSON.stringify(drinkPreference.acciones_pedido));
assert.equal(order.items.filter(i=>i.id_plato===drink.id_plato&&i.notas).reduce((n,i)=>n+i.cantidad,0),2);
assert.equal(summary(order).cantidad_items,6);assert.equal(summary(order).total,88);
console.log('PASS real model: but add much lemon to two means two of four drinks; food and total 88 remain');
// Seed a deliberately mistaken response using synthetic state to exercise a subsequent clarification.
const before=structuredClone(order),spicy=order.items.find(i=>i.id_plato===food.id_plato&&i.notas);
const wrongAction={accion:'modificar',nombre_plato:food.nombre_oficial,id_item:spicy.id_item,cantidad:1,notas:'sin azúcar'};
const wrong=applyActions(order,[wrongAction],dishes,emptyRestrictions());order=wrong.order;
recent={request_id:randomUUID(),mensaje:'a una bebida normal ponle sin azúcar',antes:before,despues:order,acciones:[wrongAction]};
history.push({rol:'user',contenido:recent.mensaje},{rol:'assistant',contenido:formatOrderResponse({carrito:summary(order),operaciones:wrong.operaciones})});
const previousNote=spicy.notas;
const correctionId=recent.request_id;
const correction=await turn('dije a una bebida, no al bocado');
assert.equal(correction.correccion_de,correctionId);
assert.equal(order.items.find(i=>i.id_item===spicy.id_item).notas,previousNote);
assert.equal(order.items.filter(i=>i.id_plato===drink.id_plato&&i.notas?.includes('azúcar')).reduce((n,i)=>n+i.cantidad,0),1);
assert.equal(order.items.filter(i=>i.id_plato===drink.id_plato&&i.notas?.includes('lim')).reduce((n,i)=>n+i.cantidad,0),2);
assert.equal(summary(order).total,88);assert.equal(summary(order).cantidad_items,6);
console.log('PASS real model: clarification repairs the food note and changes one drink, without undoing additions');

const compound=await turn('quitame 1 bocado y agregame 2 bebidas más');
assert.equal(compound.correccion_de,null);
assert.equal(order.items.filter(i=>i.id_plato===food.id_plato).reduce((n,i)=>n+i.cantidad,0),1);
assert.equal(order.items.filter(i=>i.id_plato===drink.id_plato).reduce((n,i)=>n+i.cantidad,0),6);
assert.equal(summary(order).total,72);
console.log('PASS real model: compound remove/add changes only requested quantities, total 72');
console.log(JSON.stringify({synthetic_acceptance:'passed',http_calls:calls}));
