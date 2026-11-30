# Café Bruma · Sistema POS de Cafetería (COP)

Sistema web completo de punto de venta para la cafetería **Café Bruma**, con precios y cálculos automáticos en pesos colombianos (COP), control de roles (`admin` y `cajero`), tablero de cocina en tiempo real (`/cocina` vía Server-Sent Events), inventario con recetas, control de caja por turno, reportes ejecutivos, auditoría y base de datos PostgreSQL 16 (`restaurante`) en Docker.

![Pantalla de inicio de sesión - Café Bruma](docs/screenshots/login-desktop.png)

## Funcionalidades principales
- **Seguridad y usuarios:** Autenticación JWT sin secreto por defecto (`JWT_SECRET` obligatorio en `.env`), contraseñas con `bcryptjs`, cabeceras `helmet` con CSP estricta, rate limiting en `/api/auth/login`, registro público cerrado y gestión completa de usuarios por el administrador.
- **Pedidos completos (COP):** Menú por categorías dinámicas, modificadores por producto (tamaño, tipo de leche, extras), edición de pedidos en estado `Pendiente`, máquina de estados estricta (`Pendiente → En preparación → Listo → Entregado` o `Cancelado` solo por admin con motivo obligatorio), validación de mesas contra catálogo, descuentos (`%` o fijo), propina, cálculo de cambio en efectivo, pago mixto y recibo imprimible de **80 mm**.
- **Cocina y tiempo real:** Tablero `/cocina` actualizado en vivo por **Server-Sent Events** (SSE) con contador de minutos de espera y aviso sonoro en pedidos nuevos; los cajeros reciben alertas en vivo cuando un pedido pasa a `Listo`. Paginación y filtros por fecha, cajero, modalidad y método de pago.
- **Inventario y caja:** Descuento automático de insumos por receta al vender, restauración al editar o cancelar, alertas de stock bajo, desactivación automática de productos sin stock, y apertura/cierre de caja por turno con retiros/gastos y cálculo de diferencia.
- **Reportes y auditoría (admin):** Dashboard diario (ventas, pedidos, ticket promedio, ventas por hora, por método de pago y top productos), reportes por rango de fechas, exportación a **CSV** y **Excel (`.xls`)**, y registro de auditoría (`audit_logs`).
- **Calidad y operación:** Interfaz responsive (escritorio, tablet y móvil) y accesible (teclado, tecla `Escape` en modales, contraste WCAG AA, `skip-link`, `ARIA`), respaldos automáticos con `pg_dump` y CI con GitHub Actions.

---

## Requisitos previos
- Node.js 20+ (probado en Node 24)
- Docker y Docker Compose

## Variables de entorno
Copia `.env.example` a `.env` y configura tus valores:

```env
PORT=3000
NODE_ENV=development
DATABASE_URL=postgresql://restaurante_user:restaurante_pass@127.0.0.1:5433/restaurante
JWT_SECRET=cambia_este_secreto_largo_y_aleatorio_en_produccion
LOGIN_RATE_LIMIT_MAX=15
```

> **Importante:** `JWT_SECRET` es obligatorio. La aplicación falla al iniciar si no está definido en `.env` o en las variables de entorno.

---

## Instalación y despliegue

### Opción A: Desarrollo local (BD en Docker + App en Node)
1. Inicia la base de datos `restaurante` en Docker:
   ```bash
   docker compose up -d db
   ```
2. Instala las dependencias:
   ```bash
   npm install
   ```
3. Aplica las migraciones e inicia el servidor:
   ```bash
   npm run migrate
   npm start
   ```
4. Abre `http://localhost:3000` (o `http://localhost:3000/cocina` para la pantalla de cocina).

### Opción B: Despliegue en producción con Docker (`app` + `db`)
1. Configura `.env` con `NODE_ENV=production` y un `JWT_SECRET` seguro y aleatorio.
2. Construye e inicia ambos contenedores:
   ```bash
   docker compose up -d --build
   ```
3. Aplica migraciones dentro del contenedor si es una actualización:
   ```bash
   docker exec cafeteria-app npm run migrate
   ```

## Credenciales de desarrollo
Cuando `NODE_ENV` es distinto de `production`, `src/seed.js` crea dos usuarios iniciales si la tabla `users` está vacía:
- **Administrador:** `admin@cafebruma.co` / `admin123`
- **Cajero:** `cajero@cafebruma.co` / `cajero123`

---

## Migraciones y respaldos
- **Migraciones numeradas** en `db/migrations/` (`001` a `005`), ejecutadas automáticamente al iniciar o con `npm run migrate`.
- **Respaldo y restauración:** Consulta [docs/RESPALDO_Y_RESTAURACION.md](docs/RESPALDO_Y_RESTAURACION.md) o ejecuta:
  ```bash
  npm run backup
  ```

---

## Referencia de Endpoints API

| Módulo | Método y Ruta | Acceso | Descripción |
| :--- | :--- | :--- | :--- |
| Salud | `GET /api/health` | Público | Verifica conexión con PostgreSQL (`restaurante`) |
| Auth | `POST /api/auth/login` | Público (rate limit) | Inicio de sesión y emisión de JWT |
| Auth | `GET /api/auth/me` | Autenticado | Perfil del usuario actual |
| Usuarios | `GET / POST /api/users` | Admin | Listar y crear usuarios |
| Usuarios | `PATCH /api/users/:id` | Admin | Activar/desactivar y cambiar rol |
| Usuarios | `PATCH /api/users/:id/password` | Admin | Restablecer contraseña |
| Categorías | `GET /api/categories` | Autenticado | Listar categorías activas |
| Categorías | `POST / PATCH /api/categories` | Admin | Crear y renombrar/desactivar categorías |
| Productos | `GET /api/products` | Autenticado | Consultar menú en COP |
| Productos | `POST / PATCH / DELETE /api/products` | Admin | Crear, editar y desactivar (soft-delete) |
| Recetas | `GET / PUT /api/products/:id/recipe` | Auth / Admin | Consultar y configurar insumos del producto |
| Mesas | `GET / POST / PATCH /api/tables` | Auth / Admin | Catálogo de mesas válidas |
| Modificadores | `GET / POST / PATCH /api/modifiers` | Auth / Admin | Modificadores y extras con precio adicional |
| Pedidos | `GET / POST /api/orders` | Autenticado | Listar (paginado y filtrado) y registrar pedido |
| Pedidos | `PUT /api/orders/:id` | Autenticado | Editar pedido mientras esté en `Pendiente` |
| Pedidos | `PATCH /api/orders/:id/status` | Auth / Admin (`Cancelado`) | Transición estricta de estados |
| Cocina / Vivo | `GET /api/orders/kitchen` | Autenticado | Pedidos activos para tablero de cocina |
| Cocina / Vivo | `GET /api/orders/stream` | Autenticado (SSE) | Stream en tiempo real (`order:created`, `order:updated`, `order:status`) |
| Inventario | `GET / POST / PATCH /api/ingredients` | Auth / Admin | Insumos y alertas de stock bajo |
| Inventario | `POST /api/ingredients/:id/adjust` | Admin | Reabastecer o ajustar stock |
| Caja | `GET /api/cash-register/current` y `/history` | Autenticado | Estado de caja abierta e historial de cierres |
| Caja | `POST /api/cash-register/open` `/movements` `/close` | Autenticado | Apertura, retiros/gastos/ingresos y cierre con arqueo |
| Reportes | `GET /api/reports/dashboard` | Admin | Dashboard del día (ventas, ticket, horas, métodos, top) |
| Reportes | `GET /api/reports/range` y `/export` | Admin | Reporte por rango y descarga `csv` / `excel` |
| Auditoría | `GET /api/reports/audit` | Admin | Consulta de `audit_logs` |

---

## Pruebas automáticas y CI
Ejecuta toda la suite de errores, reglas de negocio, SSE, inventario, caja, reportes, accesibilidad, respaldo y concurrencia:
```bash
npm run test:errors
```
El workflow de GitHub Actions en [.github/workflows/ci.yml](.github/workflows/ci.yml) ejecuta automáticamente las migraciones y esta suite de pruebas en cada `push` y `pull_request`.
