// One-shot CLI uses the same HTTP flow as the web and interactive CLI.
import { randomUUID } from "node:crypto";
import type { AdjuntoChat } from "./src/types/menu.types.js";
const base=process.env.JOKITO_URL||"http://localhost:3000";
const message=process.argv.slice(2).join(" ").trim();
if(!message)throw new Error('Uso: npm run search -- "¿Qué entradas tienen?"');
const session=await fetch(base+"/api/session");
if(!session.ok)throw new Error("No se pudo abrir la sesión.");
const cookie=session.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
const initial=await session.json() as {session_id:string};
const response=await fetch(base+"/home",{method:"POST",headers:{"Content-Type":"application/json",Cookie:cookie},
    body:JSON.stringify({request_id:randomUUID(),session_id:initial.session_id,mensaje:message}),signal:AbortSignal.timeout(110000)});
const result=await response.json() as {respuesta_asistente?:string;error?:string;adjuntos?:AdjuntoChat[]};
if(!response.ok){console.error(result.error);process.exitCode=1;}else {
    console.log(result.respuesta_asistente);
    for(const attachment of result.adjuntos??[])console.log(attachment.nombre+": "+new URL(attachment.url,base).href);
}
