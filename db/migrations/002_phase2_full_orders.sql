-- Migración 002: Fase 2 - Pedidos completos
-- Máquina de estados estricta, edición de pendientes, modificadores, descuentos/propina/cambio/pago mixto y catálogo de mesas.

-- 1. Catálogo de mesas configurable por el administrador
CREATE TABLE IF NOT EXISTS dining_tables (
  id SERIAL PRIMARY KEY,
  name VARCHAR(40) NOT NULL UNIQUE CHECK (char_length(trim(name)) > 0),
  capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity > 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO dining_tables (name, capacity) VALUES
  ('Mostrador', 1),
  ('Para llevar', 1),
  ('Mesa 1', 4),
  ('Mesa 2', 4),
  ('Mesa 3', 4),
  ('Mesa 4', 4),
  ('Mesa 5', 6),
  ('Mesa 6', 6),
  ('Barra 1', 2)
ON CONFLICT (name) DO NOTHING;

-- 2. Catálogo de modificadores de producto
CREATE TABLE IF NOT EXISTS product_modifiers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(80) NOT NULL CHECK (char_length(trim(name)) > 0),
  group_name VARCHAR(50) NOT NULL CHECK (char_length(trim(group_name)) > 0),
  extra_price INTEGER NOT NULL DEFAULT 0 CHECK (extra_price >= 0),
  applies_to_category VARCHAR(50),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (name, group_name)
);

INSERT INTO product_modifiers (name, group_name, extra_price, applies_to_category) VALUES
  ('Normal (9 oz)', 'Tamaño', 0, 'Café'),
  ('Grande (12 oz)', 'Tamaño', 2000, 'Café'),
  ('Leche entera', 'Tipo de leche', 0, 'Café'),
  ('Leche deslactosada', 'Tipo de leche', 800, 'Café'),
  ('Leche de almendras', 'Tipo de leche', 2500, 'Café'),
  ('Leche de avena', 'Tipo de leche', 2500, 'Café'),
  ('Shot extra espresso', 'Extras', 2500, 'Café'),
  ('Sin azúcar', 'Extras', 0, NULL),
  ('Con hielo', 'Extras', 0, NULL),
  ('Extra queso', 'Extras', 2000, 'Sándwiches')
ON CONFLICT (name, group_name) DO NOTHING;

-- 3. Nuevas columnas en orders para descuentos, propina, efectivo/cambio, cancelación y pago mixto
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS subtotal INTEGER NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  ADD COLUMN IF NOT EXISTS discount_type VARCHAR(20) NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent', 'fixed')),
  ADD COLUMN IF NOT EXISTS discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  ADD COLUMN IF NOT EXISTS discount_amount INTEGER NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  ADD COLUMN IF NOT EXISTS tip_amount INTEGER NOT NULL DEFAULT 0 CHECK (tip_amount >= 0),
  ADD COLUMN IF NOT EXISTS cash_received INTEGER CHECK (cash_received IS NULL OR cash_received >= 0),
  ADD COLUMN IF NOT EXISTS change_amount INTEGER NOT NULL DEFAULT 0 CHECK (change_amount >= 0),
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS table_id INTEGER REFERENCES dining_tables(id) ON DELETE SET NULL;

-- Backfill subtotal para pedidos ya existentes
UPDATE orders SET subtotal = total WHERE subtotal = 0 AND total > 0;

-- Actualizar CHECK de payment_method para soportar 'Mixto'
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_method_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_payment_method_check
  CHECK (payment_method IN ('Efectivo', 'Tarjeta', 'Nequi / QR', 'Mixto'));

-- Actualizar CHECK de status para soportar 'Listo' y 'Cancelado'
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_status_check
  CHECK (status IN ('Pendiente', 'En preparación', 'Listo', 'Entregado', 'Cancelado'));

-- 4. Modificadores guardados en cada línea del pedido
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS modifiers JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS modifiers_total INTEGER NOT NULL DEFAULT 0 CHECK (modifiers_total >= 0);

-- 5. Detalle de pagos (soporte para pago mixto)
CREATE TABLE IF NOT EXISTS order_payments (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method VARCHAR(30) NOT NULL CHECK (method IN ('Efectivo', 'Tarjeta', 'Nequi / QR')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_payments_order_id ON order_payments(order_id);

-- 6. Máquina de estados estricta en PostgreSQL:
-- Pendiente -> En preparación | Cancelado
-- En preparación -> Listo | Cancelado
-- Listo -> Entregado | Cancelado
-- Entregado y Cancelado son estados terminales (prohibido cambiar, saltar o retroceder).
CREATE OR REPLACE FUNCTION prevent_delivered_revert()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    IF OLD.status = 'Entregado' THEN
      RAISE EXCEPTION 'Un pedido entregado no debe volver a estado pendiente ni modificarse';
    END IF;

    IF OLD.status = 'Cancelado' THEN
      RAISE EXCEPTION 'Un pedido cancelado no puede cambiar de estado';
    END IF;

    IF NEW.status = 'Cancelado' THEN
      IF NEW.cancellation_reason IS NULL OR char_length(trim(NEW.cancellation_reason)) = 0 THEN
        RAISE EXCEPTION 'Debe indicar un motivo para cancelar el pedido';
      END IF;
    ELSIF NOT (
      (OLD.status = 'Pendiente' AND NEW.status = 'En preparación') OR
      (OLD.status = 'En preparación' AND NEW.status = 'Listo') OR
      (OLD.status = 'Listo' AND NEW.status = 'Entregado')
    ) THEN
      RAISE EXCEPTION 'Transición de estado no permitida: de % a %', OLD.status, NEW.status;
    END IF;
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
