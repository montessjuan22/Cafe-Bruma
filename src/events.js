// Gestor ligero de Server-Sent Events (SSE) para actualizaciones en tiempo real (Cocina y Caja)

const clients = new Set();

/**
 * Registra una respuesta HTTP como cliente SSE y envía heartbeat periódico.
 */
function addSseClient(req, res, user) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const clientInfo = { res, userId: user.id, role: user.role };
  clients.add(clientInfo);

  // Evento inicial de confirmación de conexión
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: Date.now() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      clients.delete(clientInfo);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(clientInfo);
  });
}

/**
 * Emite un evento SSE a todos los clientes conectados (cocina y cajeros).
 */
function broadcastOrderEvent(eventName, payload) {
  const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.res.write(serialized);
    } catch {
      clients.delete(client);
    }
  }
}

module.exports = { addSseClient, broadcastOrderEvent };
