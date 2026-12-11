import readline from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { AppError } from "./src/lib/errors.js";
import type { AdjuntoChat } from "./src/types/menu.types.js";
const base=process.env.JOKITO_URL||"http://localhost:3000";
let cookie="";
let sessionId:string|undefined;
async function request(path:string,body?:unknown) {
    const response=await fetch(base+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{})},
        ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(110000)});
    const setCookie=response.headers.getSetCookie();if(setCookie.length)cookie=setCookie.map(c=>c.split(";")[0]).join("; ");
    const data=await response.json() as {success:boolean;error?:string;respuesta_asistente?:string;session_id?:string;code?:string;retryable?:boolean;adjuntos?:AdjuntoChat[]};
    if(data.session_id)sessionId=data.session_id;
    if(!response.ok)throw new AppError(response.status,data.error||"Error HTTP "+response.status,data.code||"HTTP_ERROR",data.retryable??true);
    return data;
}
const rl=readline.createInterface({input:process.stdin,output:process.stdout});
try {
    await request("/api/session");
    console.log("Jokito. Escribe salir para terminar. El comando reintentar conserva el identificador del mensaje fallido.");
    let pending:{request_id:string;mensaje:string;session_id:string}|null=null;
    while(true) {
        const line=(await rl.question("Tú: ")).trim();if(line==="salir")break;if(!line)continue;
        if(line!=="reintentar") {
            if(pending){console.log("Hay un mensaje pendiente. Escribe reintentar antes de enviar otro.");continue;}
            if(!sessionId)throw new Error("No se recibió una sesión válida.");
            pending={request_id:randomUUID(),mensaje:line,session_id:sessionId};
        }
        if(!pending){console.log("No hay un mensaje pendiente.");continue;}
        try {
            const data=await request("/home",pending);console.log("Jokito: "+data.respuesta_asistente);
            for(const attachment of data.adjuntos??[])console.log(attachment.nombre+": "+new URL(attachment.url,base).href);
            pending=null;
        }
        catch(error){if(error instanceof AppError && !error.retryable)pending=null;console.error(error instanceof Error?error.message:error);}
    }
} finally {rl.close();}
