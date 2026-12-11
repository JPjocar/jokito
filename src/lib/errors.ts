export class AppError extends Error {
    constructor(
        public readonly status: number,
        message: string,
        public readonly code = "INVALID_REQUEST",
        public readonly retryable = status >= 500 || ["SESSION_BUSY", "REQUEST_EXPIRED", "RATE_LIMIT"].includes(code),
    ) { super(message); }
}
export function invariant(condition: unknown, message: string): asserts condition {
    if (!condition) throw new AppError(422, message, "BUSINESS_RULE");
}
