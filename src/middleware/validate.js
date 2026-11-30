/**
 * Ejecuta validación con un esquema Zod y responde 400 con el primer error legible en español.
 */
function parseWithSchema(schema, payload) {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      error: firstIssue?.message || 'Datos de entrada inválidos.',
      errors: parsed.error.issues.map((i) => i.message),
    };
  }
  return { ok: true, data: parsed.data };
}

module.exports = { parseWithSchema };
