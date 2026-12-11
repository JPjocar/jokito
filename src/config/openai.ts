import OpenAI from "openai";
import "dotenv/config";
import { AppError } from "../lib/errors.js";
let client: OpenAI | undefined;
export function getOpenAI(): OpenAI {
    if (!process.env.OPENAI_API_KEY) throw new AppError(503, "El asistente no está disponible temporalmente.", "AI_UNAVAILABLE");
    return client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 20000, maxRetries: 1 });
}
