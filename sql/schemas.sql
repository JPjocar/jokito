CREATE EXTENSION IF NOT EXISTS vector
SELECT extname, extversion 
FROM pg_extension 
WHERE extname = 'vector';


CREATE TABLE menu (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
	name VARCHAR,
	category_id UUID NOT NULL,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE menu_sections (
	id UUID PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
	menu_id UUID NOT NULL REFERENCES menu(id),
	parent_id UUID REFERENCES menu_sections(id),
	name VARCHAR(150) NOT NULL,
	description TEXT,
	sort_order INTEGER NOT NULL DEFAULT 0, --Q EES
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE items (
	id UUID PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
	menu_id UUID NOT NULL,
	category_id UUID NOT NULL,
	external_code VARCHAR(100),
	name VARCHAR(200) NOT NULL,
	description TEXT NOT NULL,
	item_type VARCHAR(50) NOT NULL, -- definir que tipo
	cuisine_type VARCHAR(100),
	price NUMERIC(10, 2) NOT NULL CHECK(price >= 0),
	currency CHAR NOT NULL DEFAULT 'PEN',
	available BOOLEAN NOT NULL DEFAULT TRUE,
	active BOOLEAN NOT NULL DEFAULT TRUE,
	spice_level SMALLINT CHECK (spice_level >= 0 AND spice_level <=5),
	prep_time_minutes SMALLINT CHECK(prep_time_minutes >= 0),
	calories_kcal INTEGER CHECK(calories_kcal >= 0),
	serving_size VARCHAR(100), --q carajo es?
	image_url TEXT,
	sort_order INTEGER NOT NULL DEFAULT 0,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)

CREATE TABLE menu_items (
	menu_id UUID NOT NULL REFERENCES menu(id),
	item_id UUID NOT NULL REFERENCES items(id),
	sort_order INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY(menu_id, item_id)
)

CREATE TABLE categories (
	id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
	parent_id UUID REFERENCES categories(id),
	name VARCHAR(150) NOT NULL,
	created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
CREATE TABLE items_categories (
	item_id UUID NOT NULL REFERENCES items(id),
	category_id UUID NOT NULL REFERENCES categories(id),
	PRIMARY KEY(item_id, category_id)
)
CREATE TABLE item_search (
	item_id UUID PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
	search_text TEXT NOT NULL,
	embedding VECTOR(1536),
	embedding_model VARCHAR(100) NOT NULL,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()

)
