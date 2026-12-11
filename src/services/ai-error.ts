import OpenAI from "openai";
import { AppError } from "../lib/errors.js";

const unavailable = "El asistente no está disponible temporalmente. Solicita ayuda al personal. Tu pedido no cambió.";
const quotaCodes = new Set(["insufficient_quota", "credit_balance_exhausted", "billing_hard_limit_reached"]);

/** Keep provider credentials and response bodies out of both customer replies and logs. */
export function aiError(error: unknown, operation: string): AppError {
    let code = "AI_UNAVAILABLE", retryable = true;
    let message = "No pude comunicarme con el asistente. Intenta nuevamente en unos momentos; tu pedido no cambió.";
    let operatorMessage = "Fallo inesperado de la integración de IA.";
    if (error instanceof OpenAI.APIError) {
        if (quotaCodes.has(error.code || "")) {
            code = "AI_QUOTA_EXCEEDED"; retryable = false; message = unavailable;
            operatorMessage = "La cuenta de API no tiene saldo o alcanzó su presupuesto. Revisa la facturación de OpenAI.";
        } else if (error.status === 429) {
            code = "AI_RATE_LIMIT";
            message = "El asistente está ocupado. Espera un momento y reintenta; tu pedido no cambió.";
            operatorMessage = "Se alcanzó un límite temporal de solicitudes de OpenAI.";
        } else if ([400, 401, 403, 404].includes(error.status || 0)) {
            code = "AI_CONFIGURATION"; retryable = false; message = unavailable;
            operatorMessage = "Revisa la credencial, permisos, modelo y contrato de la API de OpenAI.";
        } else if (error instanceof OpenAI.APIConnectionError) {
            code = "AI_CONNECTION_ERROR";
            operatorMessage = "No se pudo conectar con OpenAI o la conexión excedió el tiempo permitido.";
        } else {
            operatorMessage = "OpenAI devolvió un fallo temporal.";
        }
    } else if (error instanceof SyntaxError || error instanceof AppError && error.code !== "AI_UNAVAILABLE") {
        code = "AI_INVALID_RESPONSE";
        message = "No pude interpretar el mensaje con seguridad. Intenta reformularlo; tu pedido no cambió.";
        operatorMessage = "La respuesta del modelo no cumple el contrato de interpretación.";
    }
    // Log only known metadata. APIError.message can include sensitive credentials.
    console.error("Fallo de IA:", {
        operation, code, status: error instanceof OpenAI.APIError ? error.status : undefined,
        request_id: error instanceof OpenAI.APIError ? error.requestID : undefined,
        detail: operatorMessage,
    });
    return new AppError(503, message, code, retryable);
}
