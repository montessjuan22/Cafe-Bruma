/**
 * Registra un evento en la tabla audit_logs dentro de la transacción o pool recibido.
 */
async function recordAuditLog(dbClient, { user, action, entityType, entityId = null, details = {} }) {
  await dbClient.query(
    `INSERT INTO audit_logs (user_id, user_name, user_email, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      user?.id || null,
      user?.name || 'Sistema',
      user?.email || null,
      action,
      entityType,
      entityId,
      JSON.stringify(details || {}),
    ]
  );
}

module.exports = { recordAuditLog };
