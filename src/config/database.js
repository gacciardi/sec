const { Pool } = require("pg");
require("dotenv").config();

const config = {
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 8000,
  statement_timeout: 12000,
  idle_in_transaction_session_timeout: 30000
};

// Si estamos en Render, usa SSL.
// Si estamos local, no.
if (
  process.env.DATABASE_URL &&
  process.env.DATABASE_URL.includes("render.com")
) {
  config.ssl = {
    rejectUnauthorized: false
  };
}

const pool = new Pool(config);

module.exports = require('../services/sec-contexto-empresa').instalar(pool);