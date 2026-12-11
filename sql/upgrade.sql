-- Additive upgrade for the schema used by the previous application.
-- Fail rather than silently discard duplicates or inconsistent historical amounts.
ALTER TABLE ingredientes ADD COLUMN IF NOT EXISTS alergenos TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE ingredientes ADD COLUMN IF NOT EXISTS alergenos_verificados BOOLEAN NOT NULL DEFAULT FALSE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='ingredientes' AND column_name='alergeno_principal') THEN
  EXECUTE 'UPDATE ingredientes SET alergenos=ARRAY(SELECT DISTINCT a FROM unnest(alergenos || ARRAY[alergeno_principal::text]) a WHERE a IS NOT NULL AND a<>''ninguno'')';
  ALTER TABLE ingredientes ALTER COLUMN alergeno_principal DROP NOT NULL;
 END IF;
END $$;
ALTER TABLE platos ADD COLUMN IF NOT EXISTS receta_verificada BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sesiones_chat ADD COLUMN IF NOT EXISTS restricciones JSONB NOT NULL DEFAULT '{"alergenos_excluidos":[],"ingredientes_excluidos":[],"solo_vegetariano":false,"solo_vegano":false}';
ALTER TABLE sesiones_chat ADD COLUMN IF NOT EXISTS processing_token UUID;
ALTER TABLE sesiones_chat ADD COLUMN IF NOT EXISTS processing_until TIMESTAMPTZ;
ALTER TABLE mensajes_chat ADD COLUMN IF NOT EXISTS orden BIGSERIAL;
ALTER TABLE items_pedido ADD COLUMN IF NOT EXISTS nombre_oficial TEXT;
UPDATE items_pedido i SET nombre_oficial=p.nombre_oficial FROM platos p WHERE p.id_plato=i.id_plato AND i.nombre_oficial IS NULL;
ALTER TABLE items_pedido ALTER COLUMN nombre_oficial SET NOT NULL;
DO $$ DECLARE constraint_name TEXT; BEGIN
 FOR constraint_name IN SELECT conname FROM pg_constraint WHERE conrelid='pedidos'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%estado%' LOOP
  EXECUTE format('ALTER TABLE pedidos DROP CONSTRAINT %I',constraint_name);
 END LOOP;
END $$;
ALTER TABLE pedidos ADD CONSTRAINT pedidos_estado_valid CHECK(estado IN ('en_proceso','confirmado','cancelado','en_cocina','entregado'));
-- Legacy subtotal columns remain writable; both old and fresh installations enforce the same invariant.
ALTER TABLE items_pedido ADD CONSTRAINT items_amount_consistent CHECK(subtotal=cantidad*precio_unitario);
ALTER TABLE items_pedido ADD CONSTRAINT items_quantity_valid CHECK(cantidad BETWEEN 1 AND 100);
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pedidos p WHERE p.total<>(SELECT COALESCE(SUM(i.subtotal),0) FROM items_pedido i WHERE i.id_pedido=p.id_pedido)) THEN
  RAISE EXCEPTION 'Hay pedidos cuyo total no coincide con sus líneas. Revisa esos registros antes de migrar.';
 END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS categorias_nombre_unique ON categorias_canonicas(LOWER(nombre));
CREATE UNIQUE INDEX IF NOT EXISTS secciones_nombre_unique ON secciones_menu(LOWER(nombre));
CREATE UNIQUE INDEX IF NOT EXISTS ingredientes_nombre_unique ON ingredientes(LOWER(nombre));
CREATE UNIQUE INDEX IF NOT EXISTS platos_nombre_unique ON platos(LOWER(nombre_oficial));
CREATE UNIQUE INDEX IF NOT EXISTS sesiones_cliente_activa ON sesiones_chat(cliente_id) WHERE estado='activa';
CREATE UNIQUE INDEX IF NOT EXISTS pedido_borrador_unico ON pedidos(id_sesion) WHERE estado='en_proceso';
CREATE INDEX IF NOT EXISTS mensajes_sesion_orden ON mensajes_chat(id_sesion,created_at,orden);
CREATE INDEX IF NOT EXISTS pedidos_sesion_fecha ON pedidos(id_sesion,created_at DESC,id_pedido);
CREATE INDEX IF NOT EXISTS items_pedido_pedido ON items_pedido(id_pedido);
CREATE INDEX IF NOT EXISTS plato_ingrediente_ingrediente ON plato_ingrediente(id_ingrediente);
CREATE UNIQUE INDEX IF NOT EXISTS solicitud_request_unique ON solicitudes_chat(request_id);
