import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

const base=process.env.CI_APP_URL;
assert.ok(base,'CI_APP_URL is required');
const health=await fetch(base+'/health');assert.equal(health.status,200);
const page=await fetch(base+'/');assert.equal(page.status,200);assert.match(await page.text(),/chatForm/);
const pdf=await fetch(base+'/api/carta/pdf');assert.equal(pdf.status,200);
assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
assert.equal((await fetch(base+'/api/platos')).status,401);
const request={request_id:randomUUID(),mensaje:'hola'};
const first=await fetch(base+'/home',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});
assert.equal(first.status,200);const data=await first.json();assert.match(data.respuesta_asistente,/Hola/);
const cookie=first.headers.getSetCookie()[0];assert.match(cookie,/Secure/);assert.match(cookie,/HttpOnly/);
const repeat=await fetch(base+'/home',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie.split(';')[0]},body:JSON.stringify(request)});
assert.equal(repeat.status,200);assert.deepEqual(await repeat.json(),data);
console.log('Runtime image: health, web, PDF, administration, greeting and idempotent retry passed.');
