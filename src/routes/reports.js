const express = require('express');
const { pool } = require('../db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.use(requireAuth, requireAdmin);

function getBogotaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

function escapeCsvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function queryRangeMetrics(dateFrom, dateTo) {
  const { rows: summaryRows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status <> 'Cancelado')::int AS orders_count,
       COUNT(*) FILTER (WHERE status = 'Cancelado')::int AS cancelled_count,
       COALESCE(SUM(total) FILTER (WHERE status <> 'Cancelado'), 0)::bigint AS sales_total
     FROM orders
     WHERE (created_at AT TIME ZONE 'America/Bogota')::date BETWEEN $1::date AND $2::date`,
    [dateFrom, dateTo]
  );

  const ordersCount = summaryRows[0].orders_count;
  const salesTotal = Number(summaryRows[0].sales_total);
  const cancelledCount = summaryRows[0].cancelled_count;
  const avgTicket = ordersCount > 0 ? Math.round(salesTotal / ordersCount) : 0;

  const { rows: topProducts } = await pool.query(
    `SELECT
       oi.product_id,
       oi.product_name,
       SUM(oi.quantity)::int AS quantity_sold,
       SUM(oi.subtotal)::bigint AS revenue
     FROM order_items oi
     JOIN orders o ON o.id = oi.order_id
     WHERE o.status <> 'Cancelado'
       AND (o.created_at AT TIME ZONE 'America/Bogota')::date BETWEEN $1::date AND $2::date
     GROUP BY oi.product_id, oi.product_name
     ORDER BY quantity_sold DESC, revenue DESC
     LIMIT 10`,
    [dateFrom, dateTo]
  );

  const { rows: byPayment } = await pool.query(
    `SELECT
       op.method,
       COALESCE(SUM(op.amount), 0)::bigint AS total,
       COUNT(DISTINCT o.id)::int AS orders_count
     FROM order_payments op
     JOIN orders o ON o.id = op.order_id
     WHERE o.status <> 'Cancelado'
       AND (o.created_at AT TIME ZONE 'America/Bogota')::date BETWEEN $1::date AND $2::date
     GROUP BY op.method
     ORDER BY total DESC`,
    [dateFrom, dateTo]
  );

  const { rows: dailySales } = await pool.query(
    `SELECT
       to_char((o.created_at AT TIME ZONE 'America/Bogota')::date, 'YYYY-MM-DD') AS date,
       COUNT(*) FILTER (WHERE o.status <> 'Cancelado')::int AS orders_count,
       COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'Cancelado'), 0)::bigint AS sales_total
     FROM orders o
     WHERE (o.created_at AT TIME ZONE 'America/Bogota')::date BETWEEN $1::date AND $2::date
     GROUP BY (o.created_at AT TIME ZONE 'America/Bogota')::date
     ORDER BY (o.created_at AT TIME ZONE 'America/Bogota')::date ASC`,
    [dateFrom, dateTo]
  );

  return {
    date_from: dateFrom,
    date_to: dateTo,
    sales_total: salesTotal,
    orders_count: ordersCount,
    cancelled_count: cancelledCount,
    avg_ticket: avgTicket,
    top_products: topProducts.map((p) => ({ ...p, revenue: Number(p.revenue) })),
    sales_by_payment: byPayment.map((p) => ({ ...p, total: Number(p.total) })),
    daily_sales: dailySales.map((d) => ({ ...d, sales_total: Number(d.sales_total) })),
  };
}

// GET /api/reports/dashboard — Dashboard del día (solo admin)
router.get('/dashboard', async (req, res, next) => {
  try {
    const targetDate = req.query.date ? String(req.query.date).trim() : getBogotaToday();
    if (!ISO_DATE_RE.test(targetDate)) {
      return res.status(400).json({ error: 'Formato de fecha inválido (usa YYYY-MM-DD).' });
    }

    const base = await queryRangeMetrics(targetDate, targetDate);

    const { rows: hourlyRows } = await pool.query(
      `SELECT
         EXTRACT(HOUR FROM (o.created_at AT TIME ZONE 'America/Bogota'))::int AS hour,
         COUNT(*) FILTER (WHERE o.status <> 'Cancelado')::int AS orders_count,
         COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'Cancelado'), 0)::bigint AS sales_total
       FROM orders o
       WHERE (o.created_at AT TIME ZONE 'America/Bogota')::date = $1::date
       GROUP BY hour
       ORDER BY hour ASC`,
      [targetDate]
    );

    const hourlyMap = new Map(hourlyRows.map((r) => [r.hour, r]));
    const salesByHour = Array.from({ length: 24 }, (_, h) => {
      const hit = hourlyMap.get(h);
      return {
        hour: h,
        label: `${String(h).padStart(2, '0')}:00`,
        orders_count: hit ? hit.orders_count : 0,
        sales_total: hit ? Number(hit.sales_total) : 0,
      };
    });

    return res.json({
      date: targetDate,
      sales_total: base.sales_total,
      orders_count: base.orders_count,
      cancelled_count: base.cancelled_count,
      avg_ticket: base.avg_ticket,
      top_products: base.top_products,
      sales_by_payment: base.sales_by_payment,
      sales_by_hour: salesByHour,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/reports/range — Reporte por rango de fechas (solo admin)
router.get('/range', async (req, res, next) => {
  try {
    const today = getBogotaToday();
    const dateFrom = req.query.date_from ? String(req.query.date_from).trim() : today;
    const dateTo = req.query.date_to ? String(req.query.date_to).trim() : today;

    if (!ISO_DATE_RE.test(dateFrom) || !ISO_DATE_RE.test(dateTo)) {
      return res.status(400).json({ error: 'Formato de fecha inválido (usa YYYY-MM-DD).' });
    }
    if (dateFrom > dateTo) {
      return res.status(400).json({ error: 'La fecha inicial no puede ser mayor que la final.' });
    }

    const report = await queryRangeMetrics(dateFrom, dateTo);
    return res.json(report);
  } catch (err) {
    return next(err);
  }
});

// GET /api/reports/export — Exportar ventas a CSV o Excel (.xls) (solo admin)
router.get('/export', async (req, res, next) => {
  try {
    const today = getBogotaToday();
    const dateFrom = req.query.date_from ? String(req.query.date_from).trim() : today;
    const dateTo = req.query.date_to ? String(req.query.date_to).trim() : today;
    const format = req.query.format === 'excel' ? 'excel' : 'csv';

    if (!ISO_DATE_RE.test(dateFrom) || !ISO_DATE_RE.test(dateTo)) {
      return res.status(400).json({ error: 'Formato de fecha inválido (usa YYYY-MM-DD).' });
    }
    if (dateFrom > dateTo) {
      return res.status(400).json({ error: 'La fecha inicial no puede ser mayor que la final.' });
    }

    const { rows } = await pool.query(
      `SELECT
         o.order_number,
         to_char(o.created_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI') AS fecha_hora,
         o.customer_name,
         o.table_number,
         o.order_type,
         o.payment_method,
         o.status,
         o.subtotal,
         o.discount_amount,
         o.tip_amount,
         o.total,
         COALESCE(u.name, 'Sistema') AS cajero
       FROM orders o
       LEFT JOIN users u ON u.id = o.created_by
       WHERE (o.created_at AT TIME ZONE 'America/Bogota')::date BETWEEN $1::date AND $2::date
       ORDER BY o.created_at DESC, o.id DESC`,
      [dateFrom, dateTo]
    );

    const headers = [
      'Pedido',
      'Fecha y Hora',
      'Cliente',
      'Mesa',
      'Modalidad',
      'Método de Pago',
      'Estado',
      'Subtotal (COP)',
      'Descuento (COP)',
      'Propina (COP)',
      'Total (COP)',
      'Cajero',
    ];

    if (format === 'excel') {
      const xmlRows = rows
        .map(
          (r) => `<Row>
            <Cell><Data ss:Type="String">${escapeXml(r.order_number)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(r.fecha_hora)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(r.customer_name)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(r.table_number)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(r.order_type)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(r.payment_method)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(r.status)}</Data></Cell>
            <Cell><Data ss:Type="Number">${Number(r.subtotal)}</Data></Cell>
            <Cell><Data ss:Type="Number">${Number(r.discount_amount)}</Data></Cell>
            <Cell><Data ss:Type="Number">${Number(r.tip_amount)}</Data></Cell>
            <Cell><Data ss:Type="Number">${Number(r.total)}</Data></Cell>
            <Cell><Data ss:Type="String">${escapeXml(r.cajero)}</Data></Cell>
          </Row>`
        )
        .join('\n');

      const headerXml = headers
        .map((h) => `<Cell><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
        .join('');

      const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Worksheet ss:Name="Ventas Cafe Bruma">
    <Table>
      <Row>${headerXml}</Row>
      ${xmlRows}
    </Table>
  </Worksheet>
</Workbook>`;

      res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="reporte_cafe_bruma_${dateFrom}_${dateTo}.xls"`
      );
      return res.send(`\uFEFF${workbookXml}`);
    }

    const csvLines = [headers.map(escapeCsvCell).join(',')];
    for (const r of rows) {
      csvLines.push(
        [
          r.order_number,
          r.fecha_hora,
          r.customer_name,
          r.table_number,
          r.order_type,
          r.payment_method,
          r.status,
          r.subtotal,
          r.discount_amount,
          r.tip_amount,
          r.total,
          r.cajero,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="reporte_cafe_bruma_${dateFrom}_${dateTo}.csv"`
    );
    return res.send(`\uFEFF${csvLines.join('\r\n')}`);
  } catch (err) {
    return next(err);
  }
});

// GET /api/reports/audit — Logs de auditoría (solo admin)
router.get('/audit', async (req, res, next) => {
  try {
    const { entity_type, action } = req.query;
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
      return res.status(400).json({ error: 'El límite de auditoría debe estar entre 1 y 200.' });
    }

    const conditions = [];
    const params = [];

    if (entity_type && entity_type !== 'Todos') {
      params.push(String(entity_type));
      conditions.push(`entity_type = $${params.length}`);
    }
    if (action && action !== 'Todas') {
      params.push(String(action));
      conditions.push(`action = $${params.length}`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(rawLimit);

    const { rows } = await pool.query(
      `SELECT id, user_id, user_name, user_email, action, entity_type, entity_id, details, created_at
       FROM audit_logs
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params
    );

    return res.json({ logs: rows });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
