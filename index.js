// 1. IMPORTAR LIBRERÍAS
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const cors = require('cors');
require('dotenv').config();

// 2. CREAR LA APLICACIÓN EXPRESS
const app = express();
const PORT = process.env.PORT || 3000;

// 3. MIDDLEWARES
app.use(cors());
app.use(express.json());

// 4. CONFIGURAR LA CONEXIÓN A LA BASE DE DATOS
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// --- API ENDPOINTS ---

app.get('/api/ciudades', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM ciudades ORDER BY nombre_ciudad ASC');
    res.json(rows);
  } catch (error) {
    console.error("Error al consultar ciudades:", error);
    res.status(500).json({ error: 'Error al obtener los datos del servidor' });
  }
});
// Endpoint para obtener el resumen del DASHBOARD
// EN: cremeria-backend/index.js
app.get('/api/admin/detalles-ciudad/:id_ciudad', async (req, res) => {
  try {
    const { id_ciudad } = req.params;
    const sql = `
      SELECT 
        r.IdRuta,
        (
          SELECT tipo_registro FROM checklists 
          WHERE IdRuta_registrada = r.IdRuta AND DATE(fecha_hora_registro) = CURDATE() 
          ORDER BY fecha_hora_registro DESC LIMIT 1
        ) as estado,
        (
          SELECT MAX(kilometraje) - MIN(kilometraje) 
          FROM checklists 
          WHERE IdRuta_registrada = r.IdRuta AND DATE(fecha_hora_registro) = CURDATE() AND tipo_registro IN ('salida', 'regreso')
        ) as km_recorridos
      FROM datos_rutas r
      WHERE r.Ciudad = ?
      ORDER BY r.IdRuta;
    `;
    const [rutas] = await pool.query(sql, [id_ciudad]);
    const rutasConEstado = rutas.map(ruta => {
      if (ruta.estado === 'salida') ruta.estado = 'en-ruta';
      else if (ruta.estado === 'regreso') ruta.estado = 'regresado';
      else ruta.estado = 'en-planta';
      return ruta;
    });
    res.json(rutasConEstado);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// NUEVO Endpoint 2: Detalles de Incidentes de Equipos
app.get('/api/admin/detalles-incidentes', async (req, res) => {
  try {
    const sql = `
      SELECT 
        IdRuta_registrada,
        celular_pantalla_rota,
        celular_bateria_hinchada,
        celular_perdido,
        impresora_perdida
      FROM checklists
      WHERE 
        DATE(fecha_hora_registro) = CURDATE() AND 
        tipo_registro = 'regreso' AND
        (celular_pantalla_rota = 1 OR celular_bateria_hinchada = 1 OR celular_perdido = 1 OR impresora_perdida = 1);
    `;
    const [incidentes] = await pool.query(sql);
    res.json(incidentes);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
// EN: cremeria-backend/index.js

// NUEVO Endpoint para Reportes Históricos con Filtros
app.get('/api/admin/reporte-checklists', async (req, res) => {
  try {
    const { fecha_desde, fecha_hasta, id_ciudad } = req.query;

    // Construcción de la consulta SQL dinámica
    let sql = `
      SELECT 
        c.*, 
        r.Ciudad as id_ciudad_ruta, 
        ci.nombre_ciudad,
        u.numero_unidad
      FROM checklists c
      LEFT JOIN datos_rutas r ON c.IdRuta_registrada = r.IdRuta
      LEFT JOIN ciudades ci ON r.Ciudad = ci.id_ciudad
      LEFT JOIN unidades u ON c.id_unidad = u.id_unidad
      WHERE 1=1
    `;
    
    const params = [];

    if (fecha_desde && fecha_hasta) {
      sql += ' AND DATE(c.fecha_hora_registro) BETWEEN ? AND ?';
      params.push(fecha_desde, fecha_hasta);
    } else {
      // Si no hay fechas, por defecto muestra solo los de hoy
      sql += ' AND DATE(c.fecha_hora_registro) = CURDATE()';
    }

    if (id_ciudad) {
      sql += ' AND r.Ciudad = ?';
      params.push(id_ciudad);
    }
    
    sql += ' ORDER BY c.fecha_hora_registro DESC';

    const [rows] = await pool.query(sql, params);
    res.json(rows);

  } catch (error) {
    console.error("Error al generar el reporte:", error);
    res.status(500).json({ error: 'Error del servidor al generar el reporte' });
  }
});
// Endpoint para el DASHBOARD ROBUSTO
app.get('/api/admin/dashboard-summary', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    // Consulta 1: Estado general de rutas por ciudad (la que ya teníamos)
    const [estadoPorCiudad] = await connection.query(`
      SELECT
       c.id_ciudad,
        c.nombre_ciudad,
        COUNT(r.IdRuta) AS total_rutas,
        SUM(CASE WHEN checklists_hoy.estado = 'salida' THEN 1 ELSE 0 END) AS en_ruta,
        SUM(CASE WHEN checklists_hoy.estado = 'regreso' THEN 1 ELSE 0 END) AS regresado
      FROM ciudades c
      LEFT JOIN datos_rutas r ON c.id_ciudad = r.Ciudad
      LEFT JOIN (
        SELECT IdRuta_registrada, (SELECT tipo_registro FROM checklists WHERE IdRuta_registrada = cl.IdRuta_registrada AND DATE(fecha_hora_registro) = CURDATE() ORDER BY fecha_hora_registro DESC LIMIT 1) as estado
        FROM checklists cl WHERE DATE(cl.fecha_hora_registro) = CURDATE() GROUP BY cl.IdRuta_registrada
      ) AS checklists_hoy ON r.IdRuta = checklists_hoy.IdRuta_registrada
      GROUP BY c.id_ciudad ORDER BY c.nombre_ciudad;
    `);
    const estadoRutas = estadoPorCiudad.map(row => ({
      ...row,
      en_planta: row.total_rutas - row.en_ruta - row.regresado
    }));

    // Consulta 2: Indicadores de incidentes y equipos (KPIs de Flota)
    const [indicadoresEquipos] = await connection.query(`
      SELECT
        SUM(CASE WHEN celular_pantalla_rota = 1 THEN 1 ELSE 0 END) AS pantallas_rotas,
        SUM(CASE WHEN celular_bateria_hinchada = 1 THEN 1 ELSE 0 END) AS baterias_hinchadas,
        SUM(CASE WHEN celular_perdido = 1 THEN 1 ELSE 0 END) AS celulares_perdidos,
        SUM(CASE WHEN impresora_perdida = 1 THEN 1 ELSE 0 END) AS impresoras_perdidas
      FROM checklists
      WHERE DATE(fecha_hora_registro) = CURDATE() AND tipo_registro = 'regreso';
    `);

    // Consulta 3: Primera salida y última llegada
    const [primeraSalida] = await connection.query(`
      SELECT IdRuta_registrada, TIME(fecha_hora_registro) as hora 
      FROM checklists WHERE DATE(fecha_hora_registro) = CURDATE() AND tipo_registro = 'salida' 
      ORDER BY fecha_hora_registro ASC LIMIT 1;
    `);
    const [ultimaLlegada] = await connection.query(`
      SELECT IdRuta_registrada, TIME(fecha_hora_registro) as hora 
      FROM checklists WHERE DATE(fecha_hora_registro) = CURDATE() AND tipo_registro = 'regreso' 
      ORDER BY fecha_hora_registro DESC LIMIT 1;
    `);
    
    // Consulta 4: Rango de temperaturas
    const [rangoTemperaturas] = await connection.query(`
      SELECT
        MIN(temperatura_thermo) as min_temp,
        AVG(temperatura_thermo) as avg_temp,
        MAX(temperatura_thermo) as max_temp
      FROM checklists
      WHERE DATE(fecha_hora_registro) = CURDATE() AND temperatura_thermo != 0;
    `);

    // Consulta 5: Kilometraje total
    const [kilometraje] = await connection.query(`
      SELECT 
        SUM(km_regreso.kilometraje - km_salida.kilometraje) as total_km
      FROM (
        SELECT IdRuta_registrada, kilometraje FROM checklists 
        WHERE DATE(fecha_hora_registro) = CURDATE() AND tipo_registro = 'salida'
      ) as km_salida
      JOIN (
        SELECT IdRuta_registrada, kilometraje FROM checklists 
        WHERE DATE(fecha_hora_registro) = CURDATE() AND tipo_registro = 'regreso'
      ) as km_regreso ON km_salida.IdRuta_registrada = km_regreso.IdRuta_registrada
      WHERE km_regreso.kilometraje > km_salida.kilometraje;
    `);

    // Juntamos todo en un solo objeto de respuesta
    const dashboardData = {
      estadoRutas: estadoRutas,
      indicadores: indicadoresEquipos[0],
      horarios: {
        primera_salida: primeraSalida[0] || null,
        ultima_llegada: ultimaLlegada[0] || null
      },
      temperaturas: rangoTemperaturas[0],
      kilometraje: kilometraje[0]
    };
    
    connection.release();
    res.json(dashboardData);
  } catch (error) {
    console.error("Error al obtener resumen del dashboard:", error);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

app.get('/api/vigilantes/:id_ciudad', async (req, res) => {
  try {
    const idCiudad = req.params.id_ciudad;
    const [rows] = await pool.query('SELECT id_vigilante, nombre_completo FROM vigilantes WHERE id_ciudad = ?', [idCiudad]);
    if (rows.length === 0) {
      return res.status(404).json({ message: 'No se encontraron vigilantes para esta ciudad' });
    }
    res.json(rows);
  } catch (error) {
    console.error("Error al consultar vigilantes:", error);
    res.status(500).json({ error: 'Error al obtener los datos del servidor' });
  }
});

// ENDPOINT CORREGIDO PARA EL ESTADO
app.get('/api/rutas-con-estado/:id_ciudad', async (req, res) => {
  try {
    const idCiudad = req.params.id_ciudad;
    const sql = `
      SELECT
        r.*,
        (
          SELECT tipo_registro 
          FROM checklists 
          WHERE IdRuta_registrada = r.IdRuta AND DATE(fecha_hora_registro) = CURDATE()
          ORDER BY fecha_hora_registro DESC
          LIMIT 1
        ) AS estado
      FROM datos_rutas r
      WHERE r.Ciudad = ?
      ORDER BY r.IdRuta ASC
    `;
    const [rows] = await pool.query(sql, [idCiudad]);
    
    const rutasConEstado = rows.map(ruta => {
      if (ruta.estado === 'salida') {
        ruta.estado = 'en-ruta';
      } else if (ruta.estado === 'regreso') {
        ruta.estado = 'regresado'; // <-- Esta es la corrección clave
      }
      return ruta;
    });

    res.json(rutasConEstado);
  } catch (error) {
    console.error("Error al consultar rutas con estado:", error);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

app.get('/api/checklist/ultimo/:id_ruta', async (req, res) => {
  try {
    const idRuta = req.params.id_ruta;
    const sql = `
      SELECT * 
      FROM checklists 
      WHERE IdRuta_registrada = ? AND DATE(fecha_hora_registro) = CURDATE() AND tipo_registro = 'salida'
      ORDER BY fecha_hora_registro DESC
      LIMIT 1
    `;
    const [rows] = await pool.query(sql, [idRuta]);

    if (rows.length > 0) {
      const checklist = rows[0];
      if (checklist.id_unidad) {
        const [unidadRows] = await pool.query('SELECT numero_unidad FROM unidades WHERE id_unidad = ?', [checklist.id_unidad]);
        if (unidadRows.length > 0) {
          checklist.numero_unidad_registrado = unidadRows[0].numero_unidad;
        }
      }
      res.json(checklist);
    } else {
      res.status(404).json({ message: 'No se encontró un registro de salida para esta ruta hoy.' });
    }
  } catch (error) {
    console.error("Error al obtener el último checklist:", error);
    res.status(500).json({ error: 'Error del servidor' });
  }
});
// Endpoint para el LOGIN de administradores
app.post('/api/admin/login', async (req, res) => {
  try {
    const { usuario, contrasena } = req.body;

    // 1. Validamos que nos hayan enviado los datos necesarios
    if (!usuario || !contrasena) {
      return res.status(400).json({ error: 'Usuario y contraseña son requeridos.' });
    }

    // 2. Buscamos al administrador en la base de datos por su nombre de usuario
    const sql = 'SELECT * FROM administradores WHERE usuario = ?';
    const [rows] = await pool.query(sql, [usuario]);

    // Si no encontramos al usuario, enviamos un error de "no autorizado"
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Credenciales inválidas.' });
    }

    const admin = rows[0];

    // 3. Comparamos la contraseña enviada con el hash guardado en la BD
    // bcrypt.compare hace toda la magia de la desencriptación de forma segura
    const contrasenaValida = await bcrypt.compare(contrasena, admin.contrasena_hash);

    // Si las contraseñas no coinciden, enviamos el mismo error genérico
    if (!contrasenaValida) {
      return res.status(401).json({ error: 'Credenciales inválidas.' });
    }

    // 4. ¡ÉXITO! Las credenciales son correctas. Creamos el token.
    // El token contiene información "no sensible" del usuario (payload)
    const payload = {
      id: admin.id_admin,
      usuario: admin.usuario,
      nombre: admin.nombre_completo
    };

    // Firmamos el token con nuestra clave secreta del archivo .env
    // y le damos una duración de 8 horas.
    const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '8h' });

    // 5. Enviamos el token de vuelta al frontend
    res.json({
      message: 'Login exitoso',
      token: token,
      admin: payload // También enviamos los datos del admin
    });

  } catch (error) {
    console.error("Error en el login:", error.message);
    res.status(500).json({ error: 'Error interno del servidor.' });
  }
});

app.post('/api/checklists', async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    
    const datos = req.body;
    let id_unidad_final = null;

    if (datos.numero_unidad_registrado) {
      const [unidades] = await connection.query('SELECT id_unidad FROM unidades WHERE numero_unidad = ?', [datos.numero_unidad_registrado]);
      if (unidades.length > 0) {
        id_unidad_final = unidades[0].id_unidad;
      } else {
        throw new Error(`La unidad con el número '${datos.numero_unidad_registrado}' no existe.`);
      }
    }

    const sql = `
      INSERT INTO checklists (
        IdRuta_registrada, id_unidad, numero_vendedor_registrado, numero_ayudante_registrado, tipo_registro,
        kilometraje, temperatura_thermo, tiene_sello_diesel, licencia_vigente, celular_modelo,
        celular_cristal_templado, celular_pantalla_rota, celular_bateria_hinchada, celular_porcentaje_pila,
        celular_perdido, impresora_tiene_pila, impresora_estetica_ok, impresora_imprime_ticket,
        impresora_tiene_funda, impresora_perdida
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const values = [
      datos.IdRuta_registrada, id_unidad_final, datos.numero_vendedor_registrado, datos.numero_ayudante_registrado,
      datos.tipo_registro, datos.kilometraje, datos.temperatura_thermo, datos.tiene_sello_diesel,
      datos.licencia_vigente, datos.celular_modelo, datos.celular_cristal_templado,
      datos.celular_pantalla_rota, datos.celular_bateria_hinchada, datos.celular_porcentaje_pila,
      datos.celular_perdido, datos.impresora_tiene_pila, datos.impresora_estetica_ok,
      datos.impresora_imprime_ticket, datos.impresora_tiene_funda, datos.impresora_perdida
    ];

    await connection.query(sql, values);
    await connection.commit();
    res.status(201).json({ message: 'Checklist registrado con éxito' });

  } catch (error) {
    await connection.rollback();
    console.error("Error al registrar checklist:", error.message);
    res.status(500).json({ error: 'Error al guardar los datos en el servidor', details: error.message });
  } finally {
    connection.release();
  }
});


// 5. INICIAR EL SERVIDOR
app.listen(PORT, () => {
  console.log(`Servidor corriendo en el puerto ${PORT}`);
});