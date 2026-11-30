-- Migración 004: Fase 4 - Categorías dinámicas, Inventario con recetas y Apertura/Cierre de Caja

-- 1. Catálogo dinámico de categorías (quitar CHECK fijo en products.category)
CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) NOT NULL UNIQUE CHECK (char_length(trim(name)) > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO categories (name) VALUES
  ('Café'),
  ('Té'),
  ('Sin Café'),
  ('Sándwiches'),
  ('Snacks')
ON CONFLICT (name) DO NOTHING;

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_category_check;

-- 2. Inventario de insumos y recetas por producto
CREATE TABLE IF NOT EXISTS ingredients (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE CHECK (char_length(trim(name)) > 0),
  unit VARCHAR(20) NOT NULL CHECK (char_length(trim(unit)) > 0),
  stock NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (stock >= 0),
  min_stock NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS product_recipes (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE RESTRICT,
  quantity_required NUMERIC(12, 2) NOT NULL CHECK (quantity_required > 0),
  UNIQUE (product_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id SERIAL PRIMARY KEY,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  delta NUMERIC(12, 2) NOT NULL,
  reason VARCHAR(160) NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_recipes_product ON product_recipes(product_id);
CREATE INDEX IF NOT EXISTS idx_product_recipes_ingredient ON product_recipes(ingredient_id);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_ing ON inventory_movements(ingredient_id, created_at DESC);

-- Insumos base iniciales con stock amplio para operación normal
INSERT INTO ingredients (name, unit, stock, min_stock) VALUES
  ('Café en grano', 'g', 10000, 1000),
  ('Leche entera', 'ml', 25000, 3000),
  ('Vasos cafetería', 'und', 800, 80),
  ('Pan artesanal', 'und', 300, 30),
  ('Queso mozzarella', 'g', 5000, 500)
ON CONFLICT (name) DO NOTHING;

-- Vincular recetas base de forma idempotente (solo si aún no hay recetas)
INSERT INTO product_recipes (product_id, ingredient_id, quantity_required)
SELECT p.id, i.id, 18
FROM products p, ingredients i
WHERE p.category = 'Café' AND i.name = 'Café en grano'
ON CONFLICT DO NOTHING;

INSERT INTO product_recipes (product_id, ingredient_id, quantity_required)
SELECT p.id, i.id, 1
FROM products p, ingredients i
WHERE p.category IN ('Café', 'Té', 'Sin Café') AND i.name = 'Vasos cafetería'
ON CONFLICT DO NOTHING;

INSERT INTO product_recipes (product_id, ingredient_id, quantity_required)
SELECT p.id, i.id, 180
FROM products p, ingredients i
WHERE p.name IN ('Capuccino Clásico', 'Latte Vainilla', 'Matcha Ceremonial') AND i.name = 'Leche entera'
ON CONFLICT DO NOTHING;

INSERT INTO product_recipes (product_id, ingredient_id, quantity_required)
SELECT p.id, i.id, 1
FROM products p, ingredients i
WHERE p.category = 'Sándwiches' AND i.name = 'Pan artesanal'
ON CONFLICT DO NOTHING;

-- 3. Apertura y cierre de caja por turno
CREATE TABLE IF NOT EXISTS cash_registers (
  id SERIAL PRIMARY KEY,
  opened_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  opening_amount INTEGER NOT NULL CHECK (opening_amount >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'Abierta' CHECK (status IN ('Abierta', 'Cerrada')),
  sales_cash INTEGER NOT NULL DEFAULT 0,
  sales_card INTEGER NOT NULL DEFAULT 0,
  sales_nequi INTEGER NOT NULL DEFAULT 0,
  total_sales INTEGER NOT NULL DEFAULT 0,
  total_withdrawals INTEGER NOT NULL DEFAULT 0,
  total_inflows INTEGER NOT NULL DEFAULT 0,
  expected_cash INTEGER,
  counted_cash INTEGER CHECK (counted_cash IS NULL OR counted_cash >= 0),
  difference_amount INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS cash_movements (
  id SERIAL PRIMARY KEY,
  cash_register_id INTEGER NOT NULL REFERENCES cash_registers(id) ON DELETE CASCADE,
  type VARCHAR(20) NOT NULL CHECK (type IN ('Retiro', 'Gasto', 'Ingreso')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  description VARCHAR(200) NOT NULL CHECK (char_length(trim(description)) > 0),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS cash_register_id INTEGER REFERENCES cash_registers(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_orders_cash_register ON orders(cash_register_id);
CREATE INDEX IF NOT EXISTS idx_cash_registers_status ON cash_registers(status);
