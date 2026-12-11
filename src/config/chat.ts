// The current user message is included in this conversation budget; the system prompt is separate.
export const MAX_CONVERSATION_MESSAGES = 10;
export const RECENT_CORRECTION_TURNS = Math.floor((MAX_CONVERSATION_MESSAGES - 1) / 2);
