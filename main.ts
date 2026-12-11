import { createApp } from "./src/app.js";
import { validateEnvironment } from "./src/config/env.js";
import { pool, verifyDatabaseSchema } from "./src/config/db.js";
async function start():Promise<void> {
    validateEnvironment();
    const port=Number(process.env.PORT||3000);
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error("PORT inválido.");
    await verifyDatabaseSchema();
    const server=createApp().listen(port,()=>console.log("Jokito disponible en http://localhost:"+port));
    server.on("error",error=>{console.error(error.message);process.exitCode=1;void pool.end();});
    let closing=false;
    function shutdown():void {
        if(closing)return;closing=true;
        const deadline=setTimeout(()=>process.exit(1),125000);deadline.unref();
        server.close(()=>{void pool.end().then(()=>{clearTimeout(deadline);process.exitCode=0;}).catch(()=>process.exit(1));});
    }
    process.on("SIGINT",shutdown);process.on("SIGTERM",shutdown);
}
void start().catch(async(error:unknown)=>{
    console.error("No se pudo iniciar Jokito:",error instanceof Error?error.message:error);
    process.exitCode=1;
    await pool.end();
});
