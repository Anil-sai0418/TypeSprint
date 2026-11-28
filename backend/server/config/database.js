const { Sequelize } = require('sequelize');
require('dotenv').config();
const logger = require('../utils/logger');
const { instrumentSequelize } = require('./metrics');

// Determine connection URL (either from config or default local postgres DB)
// User must ensure the DB 'bro' exists if using default local URL
const DB_URL = process.env.DATABASE_URL || process.env.POSTGRES_URI || "postgres://postgres:postgres@localhost:5432/bro";

const dialectOptions = {
  statement_timeout: 15000,
  idle_in_transaction_session_timeout: 10000
};

// Use SSL in production only if explicitly requested OR if the URL is an external Render URL.
// Render internal URLs (dpg-xyz) do NOT support SSL.
const isRenderExternal = DB_URL.includes('render.com');
const forceSsl = process.env.DB_SSL === 'true' || (process.env.NODE_ENV === 'production' && isRenderExternal && process.env.DB_SSL !== 'false');

if (forceSsl) {
  dialectOptions.ssl = {
    require: true,
    rejectUnauthorized: false
  };
}

const sequelize = new Sequelize(DB_URL, {
  dialect: 'postgres',
  logging: process.env.DB_LOGGING === 'true' ? (msg) => logger.debug(msg, { category: 'DATABASE_QUERY' }) : false,
  dialectOptions,
  pool: {
    max: parseInt(process.env.DB_POOL_MAX) || (process.env.NODE_ENV === 'production' ? 1 : 2), // Keep 1 connection per instance in production for PgBouncer session mode (limit: 15)
    min: parseInt(process.env.DB_POOL_MIN) || 0, // 0 min connections so idle connections are closed immediately
    acquire: 30000,
    idle: 2000, // Release idle connection quickly to free PgBouncer session
    evict: 1000
  }
});

instrumentSequelize(sequelize);

module.exports = sequelize;

