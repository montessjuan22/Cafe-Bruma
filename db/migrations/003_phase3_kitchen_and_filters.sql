-- Migración 003: Fase 3 - Índices para filtros de pedidos (cajero, modalidad, método de pago) y tablero de cocina

CREATE INDEX IF NOT EXISTS idx_orders_created_by ON orders(created_by);
CREATE INDEX IF NOT EXISTS idx_orders_order_type ON orders(order_type);
CREATE INDEX IF NOT EXISTS idx_orders_payment_method ON orders(payment_method);
CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at ASC);
