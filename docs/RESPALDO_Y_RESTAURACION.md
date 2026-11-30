# Respaldo Automático y Restauración de la Base de Datos (`restaurante`)

## 1. Respaldo manual o bajo demanda
Desde la raíz del proyecto:
```bash
npm run backup
```
El script [scripts/backup-db.js](../scripts/backup-db.js) utiliza `pg_dump` (local o vía `docker exec restaurante-db pg_dump`), genera un archivo SQL limpio en `backups/restaurante_YYYY-MM-DD_HH-mm-ss.sql` y mantiene automáticamente los últimos 14 respaldos (`BACKUP_RETENTION=14`).

## 2. Programación automática

### Linux / macOS (`cron`)
Para ejecutar un respaldo diario a las 23:00 (11:00 p.m.):
```cron
0 23 * * * /ruta/al/proyecto/scripts/backup.sh >> /ruta/al/proyecto/backups/backup.log 2>&1
```

### Windows (Programador de Tareas)
Crear una tarea diaria que ejecute:
```powershell
powershell.exe -ExecutionPolicy Bypass -File "D:\Ejercicio de pruebas\cafeteria-app\scripts\backup.ps1"
```

## 3. Restauración ante fallos
1. Asegúrate de que el contenedor `restaurante-db` esté en ejecución:
   ```bash
   docker compose up -d db
   ```
2. Restaura el respaldo deseado sobre la base de datos `restaurante`:
   - **Con Docker:**
     ```bash
     Get-Content "backups\restaurante_YYYY-MM-DD_HH-mm-ss.sql" -Raw | docker exec -i restaurante-db psql -U restaurante_user -d restaurante
     ```
   - **En Linux/macOS con `psql` local:**
     ```bash
     psql "$DATABASE_URL" -f backups/restaurante_YYYY-MM-DD_HH-mm-ss.sql
     ```
3. Verifica que las tablas y datos se restauraron:
   ```bash
   docker exec restaurante-db psql -U restaurante_user -d restaurante -c "SELECT COUNT(*) FROM orders;"
   ```
