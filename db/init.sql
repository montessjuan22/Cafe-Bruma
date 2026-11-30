-- Base de datos: restaurante
-- Sistema de Pedidos de Cafetería (COP - Pesos Colombianos)

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL CHECK (char_length(trim(name)) > 0),
  email VARCHAR(160) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(30) NOT NULL DEFAULT 'cajero' CHECK (role IN ('admin', 'cajero')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL CHECK (char_length(trim(name)) > 0),
  category VARCHAR(50) NOT NULL CHECK (category IN ('Café', 'Té', 'Sin Café', 'Sándwiches', 'Snacks')),
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK (price >= 0),
  icon_key VARCHAR(50) NOT NULL DEFAULT 'coffee',
  available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  order_number VARCHAR(20) NOT NULL UNIQUE,
  customer_name VARCHAR(120) NOT NULL CHECK (char_length(trim(customer_name)) > 0),
  table_number VARCHAR(30) NOT NULL DEFAULT 'Mostrador',
  order_type VARCHAR(30) NOT NULL DEFAULT 'En mesa' CHECK (order_type IN ('En mesa', 'Para llevar')),
  payment_method VARCHAR(30) NOT NULL DEFAULT 'Efectivo' CHECK (payment_method IN ('Efectivo', 'Tarjeta', 'Nequi / QR')),
  status VARCHAR(30) NOT NULL DEFAULT 'Pendiente' CHECK (status IN ('Pendiente', 'En preparación', 'Entregado')),
  total INTEGER NOT NULL CHECK (total >= 0),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_items (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name VARCHAR(120) NOT NULL,
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  subtotal INTEGER NOT NULL CHECK (subtotal >= 0),
  note VARCHAR(120) NOT NULL DEFAULT ''
);

-- Índices para consultas rápidas (< 1s) y alta concurrencia
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);

-- Regla de negocio a nivel de BD: Un pedido entregado no debe volver a estado pendiente
CREATE OR REPLACE FUNCTION prevent_delivered_revert()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status = 'Entregado' AND NEW.status <> 'Entregado' THEN
    RAISE EXCEPTION 'Un pedido entregado no debe volver a estado pendiente ni modificarse';
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_delivered_revert ON orders;
CREATE TRIGGER trg_prevent_delivered_revert
BEFORE UPDATE ON orders
FOR EACH ROW
EXECUTE FUNCTION prevent_delivered_revert();
