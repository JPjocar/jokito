-- Preserve document attachments when a chat is reloaded; leave all existing messages intact.
ALTER TABLE mensajes_chat ADD COLUMN IF NOT EXISTS adjuntos JSONB NOT NULL DEFAULT '[]';
ALTER TABLE mensajes_chat ADD CONSTRAINT mensajes_adjuntos_array CHECK(jsonb_typeof(adjuntos)='array');
