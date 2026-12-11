-- Canonical installation. Run through npm run db:migrate (transactional, versioned).
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE TABLE IF NOT EXISTS categorias_canonicas (
 id_categoria SERIAL PRIMARY KEY, nombre TEXT NOT NULL, descripcion TEXT
);
CREATE TABLE IF NOT EXISTS secciones_menu (
 id_seccion SERIAL PRIMARY KEY, nombre TEXT NOT NULL, descripcion TEXT
);
CREATE TABLE IF NOT EXISTS ingredientes (
 id_ingrediente SERIAL PRIMARY KEY, nombre TEXT NOT NULL,
 alergenos TEXT[] NOT NULL DEFAULT '{}', alergenos_verificados BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS platos (
 id_plato UUID PRIMARY KEY DEFAULT gen_random_uuid(), nombre_oficial TEXT NOT NULL,
 id_categoria INTEGER NOT NULL REFERENCES categorias_canonicas(id_categoria),
 id_seccion INTEGER REFERENCES secciones_menu(id_seccion), precio NUMERIC(10,2) NOT NULL CHECK(precio>=0),
 disponible_venta BOOLEAN NOT NULL DEFAULT TRUE, nivel_picante SMALLINT NOT NULL DEFAULT 0 CHECK(nivel_picante BETWEEN 0 AND 3),
 tiempo_preparacion_minutos SMALLINT NOT NULL DEFAULT 15 CHECK(tiempo_preparacion_minutos BETWEEN 1 AND 180),
 temperatura TEXT NOT NULL DEFAULT 'frío', es_vegetariano BOOLEAN NOT NULL DEFAULT FALSE,
 es_vegano BOOLEAN NOT NULL DEFAULT FALSE, sabores TEXT[] NOT NULL DEFAULT '{}', texturas TEXT[] NOT NULL DEFAULT '{}',
 tecnicas TEXT[] NOT NULL DEFAULT '{}', ocasiones TEXT[] NOT NULL DEFAULT '{}', alias_busqueda TEXT[] NOT NULL DEFAULT '{}',
 receta_verificada BOOLEAN NOT NULL DEFAULT FALSE, embedding VECTOR(1536),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 CHECK(NOT es_vegano OR es_vegetariano)
);
CREATE TABLE IF NOT EXISTS plato_ingrediente (
 id_plato UUID NOT NULL REFERENCES platos(id_plato) ON DELETE CASCADE,
 id_ingrediente INTEGER NOT NULL REFERENCES ingredientes(id_ingrediente),
 es_ingrediente_principal BOOLEAN NOT NULL DEFAULT TRUE, PRIMARY KEY(id_plato,id_ingrediente)
);
CREATE TABLE IF NOT EXISTS info_restaurante (
 id_restaurante SERIAL PRIMARY KEY, nombre TEXT NOT NULL, descripcion TEXT NOT NULL, ciudad TEXT NOT NULL,
 direccion TEXT NOT NULL, referencia TEXT, telefono_contacto TEXT, horario_atencion TEXT NOT NULL,
 metodos_pago TEXT[] NOT NULL DEFAULT '{}', politica_delivery TEXT, politica_reservas TEXT
);
CREATE TABLE IF NOT EXISTS sesiones_chat (
 id_sesion UUID PRIMARY KEY DEFAULT gen_random_uuid(), cliente_id VARCHAR(100) NOT NULL,
 estado TEXT NOT NULL DEFAULT 'activa', restricciones JSONB NOT NULL DEFAULT '{"alergenos_excluidos":[],"ingredientes_excluidos":[],"solo_vegetariano":false,"solo_vegano":false}',
 processing_token UUID, processing_until TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS mensajes_chat (
 orden BIGSERIAL PRIMARY KEY, id_sesion UUID NOT NULL REFERENCES sesiones_chat(id_sesion),
 rol TEXT NOT NULL CHECK(rol IN ('user','assistant')), contenido TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pedidos (
 id_pedido UUID PRIMARY KEY DEFAULT gen_random_uuid(), id_sesion UUID NOT NULL REFERENCES sesiones_chat(id_sesion),
 cliente_id VARCHAR(100) NOT NULL, estado VARCHAR(50) NOT NULL DEFAULT 'en_proceso',
 total NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK(total>=0), notas TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS items_pedido (
 id_item UUID PRIMARY KEY DEFAULT gen_random_uuid(), id_pedido UUID NOT NULL REFERENCES pedidos(id_pedido),
 id_plato UUID NOT NULL REFERENCES platos(id_plato), nombre_oficial TEXT NOT NULL,
 cantidad INTEGER NOT NULL CHECK(cantidad BETWEEN 1 AND 100), precio_unitario NUMERIC(10,2) NOT NULL CHECK(precio_unitario>=0),
 subtotal NUMERIC(10,2) NOT NULL CHECK(subtotal=cantidad*precio_unitario), notas TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS solicitudes_chat (
 id_sesion UUID NOT NULL REFERENCES sesiones_chat(id_sesion), request_id UUID NOT NULL,
 payload_hash TEXT NOT NULL, estado TEXT NOT NULL CHECK(estado IN ('procesando','completa','fallida')),
 attempt_token UUID NOT NULL, respuesta JSONB,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(id_sesion,request_id)
);
