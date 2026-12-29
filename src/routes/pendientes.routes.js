const validezVisitasSEC=require('../services/visitas-validez');
const agendaExcepcionalSEC=require('../services/sec-agenda-excepcional');
const express = require("express");
const db = agendaExcepcionalSEC.optimizar(require("../config/database"));

const router = express.Router();
router.use(validezVisitasSEC.middleware(db));
router.use(agendaExcepcionalSEC.middleware(db));

router.get("/hoy", async (req, res) => {
  try {
    const result = await db.query(`
WITH rutas_agenda_sec AS MATERIALIZED (
 SELECT r.id,public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(coalesce(rr.vendedor_reemplazo_id,r.vendedor_id))::uuid,(r.id)::uuid) AS fecha_agenda_sec
 FROM public.rutas r
 LEFT JOIN LATERAL (SELECT vendedor_reemplazo_id FROM public.reemplazos_ruta rr WHERE rr.ruta_id=r.id AND rr.activo AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1) rr ON true
 WHERE coalesce(rr.vendedor_reemplazo_id,r.vendedor_id) IS NOT NULL
),clientes_agenda_sec AS MATERIALIZED (
 SELECT c.*,coalesce(ra.fecha_agenda_sec,public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(c.vendedor_id)::uuid,(c.ruta_id)::uuid)) AS fecha_agenda_sec
 FROM public.clientes c LEFT JOIN rutas_agenda_sec ra ON ra.id=c.ruta_id
 WHERE c.deleted_at IS NULL AND c.activo=true
)

      SELECT
        c.id,
        c.codigo_cliente,
        c.nombre,
        c.direccion,
        ca.nombre AS canal,
        fr.nombre AS frecuencia,
        c.latitud,
        c.longitud
      FROM clientes_agenda_sec c
      LEFT JOIN canales ca ON ca.id = c.canal_id
      LEFT JOIN frecuencias fr ON fr.id = c.frecuencia_id
      WHERE c.deleted_at IS NULL
      AND c.activo = true
      AND c.id NOT IN (
        SELECT DISTINCT cliente_id
        FROM public.sec_visitas_gestionadas
        WHERE fecha = CURRENT_DATE
      )
      AND (
        (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=1 AND fr.lunes=true)
        OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=2 AND fr.martes=true)
        OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=3 AND fr.miercoles=true)
        OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=4 AND fr.jueves=true)
        OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=5 AND fr.viernes=true)
        OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=6 AND fr.sabado=true)
      )
      ORDER BY c.nombre
    `);

    res.json(result.rows);

  } catch (error) {
    res.status(500).json({
      error: "Error al obtener pendientes",
      detalle: error.message
    });
  }
});

module.exports = router;

