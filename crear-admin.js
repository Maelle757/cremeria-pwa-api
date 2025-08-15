// crear-admin.js
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');
require('dotenv').config();

const crearAdmin = async () => {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
  });

  const usuario = 'admin'; // Elige tu nombre de usuario
  const nombreCompleto = 'Administrador Principal';
  const contrasenaPlana = 'temporal'; // Elige tu contraseña

  // Encriptamos la contraseña
  const salt = await bcrypt.genSalt(10);
  const contrasenaHash = await bcrypt.hash(contrasenaPlana, salt);

  const sql = `
    INSERT INTO administradores (usuario, nombre_completo, contrasena_hash) 
    VALUES (?, ?, ?)
  `;

  try {
    await connection.execute(sql, [usuario, nombreCompleto, contrasenaHash]);
    console.log(`¡Administrador '${usuario}' creado con éxito!`);
  } catch (error) {
    console.error('Error al crear el administrador:', error.message);
  } finally {
    await connection.end();
  }
};

crearAdmin();