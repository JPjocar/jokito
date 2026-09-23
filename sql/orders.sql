-- Tablas para gestión de pedidos y comandas estructuradas
CREATE TABLE IF NOT EXISTS pedidos (
    id_pedido UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    id_sesion UUID NOT NULL REFERENCES sesiones_chat(id_sesion) ON DELETE CASCADE,
    cliente_id VARCHAR(100) NOT NULL,
    estado VARCHAR(50) NOT NULL DEFAULT 'en_proceso' CHECK (estado IN ('en_proceso', 'confirmado', 'cancelado', 'en_cocina')),
    total NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (total >= 0),
    notas TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS items_pedido (
    id_item UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    id_pedido UUID NOT NULL REFERENCES pedidos(id_pedido) ON DELETE CASCADE,
    id_plato UUID NOT NULL REFERENCES platos(id_plato) ON DELETE RESTRICT,
    cantidad INTEGER NOT NULL DEFAULT 1 CHECK (cantidad > 0),
    precio_unitario NUMERIC(10, 2) NOT NULL CHECK (precio_unitario >= 0),
    subtotal NUMERIC(10, 2) NOT NULL CHECK (subtotal >= 0),
    notas TEXT, -- Personalización / notas: 'Muy picante', 'Sin cebolla', etc.
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pedidos_sesion ON pedidos(id_sesion);
CREATE INDEX IF NOT EXISTS idx_items_pedido_id_pedido ON items_pedido(id_pedido);

