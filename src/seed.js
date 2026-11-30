const bcrypt = require('bcryptjs');
const { pool } = require('./db');

const INITIAL_PRODUCTS = [
  {
    name: 'Café Americano',
    category: 'Café',
    description: 'Espresso doble de origen Huila con agua purificada.',
    price: 5500,
    icon_key: 'americano',
  },
  {
    name: 'Capuccino Clásico',
    category: 'Café',
    description: 'Espresso cremoso con leche vaporizada y espuma sedosa.',
    price: 8500,
    icon_key: 'cappuccino',
  },
  {
    name: 'Latte Vainilla',
    category: 'Café',
    description: 'Café suave de tueste medio con esencia natural de vainilla.',
    price: 9500,
    icon_key: 'latte',
  },
  {
    name: 'Matcha Ceremonial',
    category: 'Té',
    description: 'Té verde japonés batido en leche cremosa (frío o caliente).',
    price: 11500,
    icon_key: 'matcha',
  },
  {
    name: 'Té Chai Especiado',
    category: 'Té',
    description: 'Infusión de té negro con cardamomo, canela y jengibre.',
    price: 9000,
    icon_key: 'chai',
  },
  {
    name: 'Té Limón Helado',
    category: 'Té',
    description: 'Infusión refrescante con limón tahití y hojas de hierbabuena.',
    price: 7500,
    icon_key: 'lemon-tea',
  },
  {
    name: 'Soda de Maracuyá',
    category: 'Sin Café',
    description: 'Agua gasificada con pulpa natural de maracuyá y menta.',
    price: 8800,
    icon_key: 'soda',
  },
  {
    name: 'Milo Frío Granizado',
    category: 'Sin Café',
    description: 'Bebida achocolatada fría con espuma de leche y cacao.',
    price: 9200,
    icon_key: 'chocolate',
  },
  {
    name: 'Sándwich Atún Mayo',
    category: 'Sándwiches',
    description: 'Pan artesanal con atún, lechuga fresca, tomate y mayonesa de la casa.',
    price: 15500,
    icon_key: 'sandwich-tuna',
  },
  {
    name: 'Sándwich Pollo Pesto',
    category: 'Sándwiches',
    description: 'Pechuga asada, queso mozzarella, albahaca y tomate seco en ciabatta.',
    price: 17500,
    icon_key: 'sandwich-chicken',
  },
  {
    name: 'Croissant de Queso',
    category: 'Snacks',
    description: 'Hojaldre francés horneado relleno de queso doble crema.',
    price: 6800,
    icon_key: 'croissant',
  },
  {
    name: 'Almojábana y Pandebono',
    category: 'Snacks',
    description: 'Dúo tradicional colombiano recién salido del horno.',
    price: 6000,
    icon_key: 'pandebono',
  },
];

/**
 * Inicializa menú y datos de desarrollo de manera idempotente.
 * Los usuarios demo (admin123 / cajero123) solo se crean fuera de producción.
 */
async function seedDatabase() {
  const isProduction = process.env.NODE_ENV === 'production';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Usuarios de desarrollo (solo cuando NODE_ENV !== 'production')
    if (!isProduction) {
      const { rows: userRows } = await client.query('SELECT COUNT(*)::int AS count FROM users');
      if (userRows[0].count === 0) {
        const adminHash = await bcrypt.hash('admin123', 10);
        const cashierHash = await bcrypt.hash('cajero123', 10);
        await client.query(
          `INSERT INTO users (name, email, password_hash, role) VALUES
            ($1, $2, $3, 'admin'),
            ($4, $5, $6, 'cajero')`,
          ['Laura Gómez (Admin)', 'admin@cafebruma.co', adminHash, 'Carlos Ruiz (Cajero)', 'cajero@cafebruma.co', cashierHash]
        );
      }
    }

    // Productos base en pesos colombianos (COP)
    const { rows: prodRows } = await client.query('SELECT COUNT(*)::int AS count FROM products');
    if (prodRows[0].count === 0) {
      for (const item of INITIAL_PRODUCTS) {
        await client.query(
          `INSERT INTO products (name, category, description, price, icon_key)
           VALUES ($1, $2, $3, $4, $5)`,
          [item.name, item.category, item.description, item.price, item.icon_key]
        );
      }
    }

    // Pedidos de demostración solo en desarrollo
    if (!isProduction) {
      const { rows: orderRows } = await client.query('SELECT COUNT(*)::int AS count FROM orders');
      if (orderRows[0].count === 0) {
        const { rows: users } = await client.query('SELECT id FROM users ORDER BY id ASC LIMIT 1');
        const { rows: products } = await client.query('SELECT id, name, price FROM products ORDER BY id ASC');
        const userId = users[0] ? users[0].id : null;

        const sampleOrders = [
          {
            order_number: 'PED-1001',
            customer_name: 'Valentina Ríos',
            table_number: 'Mesa 2',
            order_type: 'En mesa',
            payment_method: 'Nequi / QR',
            status: 'Entregado',
            items: [
              { product: products[1], quantity: 2, note: 'Caliente' },
              { product: products[10], quantity: 1, note: '' },
            ],
          },
          {
            order_number: 'PED-1002',
            customer_name: 'Mateo Castro',
            table_number: 'Mesa 5',
            order_type: 'En mesa',
            payment_method: 'Tarjeta',
            status: 'En preparación',
            items: [
              { product: products[8], quantity: 1, note: 'Sin cebolla' },
              { product: products[6], quantity: 1, note: 'Con hielo' },
            ],
          },
          {
            order_number: 'PED-1003',
            customer_name: 'Sofía Mendoza',
            table_number: 'Para llevar',
            order_type: 'Para llevar',
            payment_method: 'Efectivo',
            status: 'Pendiente',
            items: [
              { product: products[0], quantity: 3, note: 'Caliente' },
              { product: products[11], quantity: 2, note: '' },
            ],
          },
        ];

        for (const ord of sampleOrders) {
          let total = 0;
          for (const it of ord.items) {
            total += it.product.price * it.quantity;
          }
          const { rows: inserted } = await client.query(
            `INSERT INTO orders (order_number, customer_name, table_number, order_type, payment_method, status, total, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING id`,
            [
              ord.order_number,
              ord.customer_name,
              ord.table_number,
              ord.order_type,
              ord.payment_method,
              ord.status,
              total,
              userId,
            ]
          );
          const orderId = inserted[0].id;
          for (const it of ord.items) {
            await client.query(
              `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, note)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [
                orderId,
                it.product.id,
                it.product.name,
                it.product.price,
                it.quantity,
                it.product.price * it.quantity,
                it.note,
              ]
            );
          }
        }
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { seedDatabase };
