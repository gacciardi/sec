const {RESUMEN_DIA_DASHBOARD_SQL}=require('../services/cobertura-dashboard');
const validezVisitasSEC=require('../services/visitas-validez');
const agendaExcepcionalSEC=require('../services/sec-agenda-excepcional');
const express = require("express");
const db = agendaExcepcionalSEC.optimizar(require("../config/database"));

const router = express.Router();
router.use(validezVisitasSEC.middleware(db));
router.use(agendaExcepcionalSEC.middleware(db));

console.log("RUTA COBERTURA CARGADA");

router.get("/hoy", async (req, res) => {
  try {
    const result = await db.query(`
      ${RESUMEN_DIA_DASHBOARD_SQL}
      SELECT CURRENT_DATE AS fecha,
        COALESCE(SUM(p.programados),0) AS programados,
        COALESCE(SUM(v.visitados),0) AS visitados,
        COALESCE(SUM(v.cerrados),0) AS cerrados
      FROM usuarios u
      LEFT JOIN programados p ON p.vendedor_id=u.id
      LEFT JOIN visitados v ON v.vendedor_id=u.id
      WHERE UPPER(TRIM(u.rol)) IN ('VENDEDOR','TRADE_MARKETING')
        AND u.deleted_at IS NULL AND u.activo=true
    `);

    const datos = result.rows[0];

    const programados = Number(datos.programados);
    const visitados = Number(datos.visitados);
    const pendientes = Math.max(programados - visitados, 0);

    const cobertura = programados > 0
      ? Number(((visitados / programados) * 100).toFixed(2))
      : 0;

    res.json({
      fecha: datos.fecha,
      programados,
      visitados,
      gestionados: visitados,
      atendidos: visitados-Number(datos.cerrados||0),
      cerrados: Number(datos.cerrados||0),
      pendientes,
      cobertura
    });

  } catch (error) {
    console.error("ERROR COBERTURA HOY:", error);

    res.status(500).json({
      error: "Error al obtener cobertura",
      detalle: error.message
    });
  }
});

module.exports = router;

