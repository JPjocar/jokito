import OpenAI from "openai";
import "dotenv/config";

if (!process.env.OPENAI_API_KEY) {
    console.warn("ADVERTENCIA: OPENAI_API_KEY no está definida en las variables de entorno.");
}

export const openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY
});

