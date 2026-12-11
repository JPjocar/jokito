import { AppError } from "./errors.js";
export function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new AppError(400, "Se esperaba un objeto JSON.");
    return value as Record<string, unknown>;
}
export function text(value: unknown, name: string, max = 200, allowEmpty = false): string {
    if (typeof value !== "string" || value.trim().length > max || (!allowEmpty && !value.trim())) throw new AppError(400, name + ": texto válido de hasta " + max + " caracteres.");
    return value.trim();
}
export function number(value: unknown, name: string, min: number, max: number, integer = false): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) throw new AppError(400, name + ": número " + (integer ? "entero " : "") + "entre " + min + " y " + max + ".");
    return value;
}
export function boolean(value: unknown, name: string): boolean {
    if (typeof value !== "boolean") throw new AppError(400, name + ": se esperaba un booleano.");
    return value;
}
export function choice<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
    if (typeof value !== "string" || !allowed.includes(value as T)) throw new AppError(400, name + ": valor no permitido.");
    return value as T;
}
export function strings(value: unknown, name: string, allowed?: readonly string[], max = 30): string[] {
    if (!Array.isArray(value) || value.length > max) throw new AppError(400, name + ": lista de hasta " + max + " elementos.");
    return [...new Set(value.map(item => allowed ? choice(item, allowed, name) : text(item, name)))];
}
export function uuid(value: unknown, name: string): string {
    const result = text(value, name, 36);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result)) throw new AppError(400, name + ": UUID inválido.");
    return result;
}
export function keys(data: Record<string, unknown>, allowed: readonly string[]): void {
    if (Object.keys(data).some(key => !allowed.includes(key))) throw new AppError(400, "La solicitud contiene campos no admitidos.");
}
