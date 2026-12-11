-- Internal before/after snapshots for atomic corrections of recent draft changes.
-- Existing cached responses and customer orders remain intact.
ALTER TABLE solicitudes_chat ADD COLUMN IF NOT EXISTS cambio_pedido JSONB;
ALTER TABLE solicitudes_chat ADD CONSTRAINT solicitudes_cambio_pedido_object
    CHECK(cambio_pedido IS NULL OR jsonb_typeof(cambio_pedido)='object');
