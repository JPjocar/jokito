import express,{type Request,type Response,type NextFunction} from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { searchRouter } from "./routes/search.routes.js";
import { dishRouter } from "./routes/dish.routes.js";
import { verifyDatabaseSchema } from "./config/db.js";
import { AppError } from "./lib/errors.js";
export function createApp() {
    const app=express();app.disable("x-powered-by");
    const publicDir=fileURLToPath(new URL(import.meta.url.includes("/dist/")?"../../public/":"../public/",import.meta.url));
    if(process.env.TRUST_PROXY_HOPS) app.set("trust proxy",Number(process.env.TRUST_PROXY_HOPS));
    app.use((_req,res,next)=>{
        res.setHeader("X-Content-Type-Options","nosniff");res.setHeader("X-Frame-Options","DENY");
        res.setHeader("Referrer-Policy","same-origin");res.setHeader("Cache-Control","no-store");
        res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
        next();
    });
    app.use(express.json({limit:"32kb",strict:true}));
    app.use("/",searchRouter);
    app.use("/api",dishRouter);
    app.get("/health",async(_req,res)=>{
        try {
            await verifyDatabaseSchema();
            res.json({status:"ok"});
        }catch{res.status(503).json({status:"unavailable"});}
    });
    app.get("/admin",(_req,res)=>res.sendFile(path.join(publicDir,"admin.html")));
    app.use(express.static(publicDir,{index:"index.html",maxAge:0}));
    app.use((_req,res)=>{res.status(404).json({success:false,error:"Recurso inexistente."});});
    app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{
        let status=500,message="Error interno del servidor.",code="INTERNAL_ERROR";
        if(error instanceof AppError){status=error.status;message=error.message;code=error.code;}
        else if(error && typeof error==="object") {
            const err=error as {type?:string;code?:string};
            if(err.type==="entity.parse.failed"){status=400;message="JSON inválido.";code="INVALID_JSON";}
            if(err.type==="entity.too.large"){status=413;message="La solicitud es demasiado grande.";code="BODY_TOO_LARGE";}
            if(err.code==="23505"){status=409;message="Ya existe un registro con esos datos.";code="DUPLICATE";}
            if(["23503","23514","22P02"].includes(err.code||"")){status=400;message="Los datos no cumplen las reglas del sistema.";code="INVALID_DATA";}
        }
        if(status>=500)console.error("Error HTTP:",error instanceof Error?error.message:error);
        res.status(status).json({success:false,error:message,code,retryable:error instanceof AppError ? error.retryable : status>=500});
    });
    return app;
}
