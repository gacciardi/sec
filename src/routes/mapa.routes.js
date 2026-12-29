const validezVisitasSEC=require('../services/visitas-validez');
const agendaExcepcionalSEC=require('../services/sec-agenda-excepcional');
const express = require("express");
const db = agendaExcepcionalSEC.optimizar(require("../config/database"));

const router = express.Router();
router.use(validezVisitasSEC.middleware(db));
router.use(agendaExcepcionalSEC.middleware(db));

router.get("/clientes-estado", async (req, res) => {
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
        c.latitud,
        c.longitud,
        c.radio_geocerca,
        ca.nombre AS canal,
        fr.nombre AS frecuencia,
        CASE
          WHEN v.visita_valida THEN 'VISITADO'
          WHEN v.cerrado THEN 'CERRADO'
          WHEN v.cliente_id IS NOT NULL THEN 'PASO_DETECTADO'
          WHEN (
            (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=1 AND fr.lunes=true)
            OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=2 AND fr.martes=true)
            OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=3 AND fr.miercoles=true)
            OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=4 AND fr.jueves=true)
            OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=5 AND fr.viernes=true)
            OR (EXTRACT(ISODOW FROM c.fecha_agenda_sec)=6 AND fr.sabado=true)
          ) THEN 'PENDIENTE'
          ELSE 'NO_PROGRAMADO'
        END AS estado
      FROM clientes_agenda_sec c
      LEFT JOIN canales ca ON ca.id = c.canal_id
      LEFT JOIN frecuencias fr ON fr.id = c.frecuencia_id
      LEFT JOIN (
        SELECT cliente_id,BOOL_OR(visita_valida) AS visita_valida,BOOL_OR(estado_visita='CERRADO') AS cerrado
        FROM public.sec_visitas_clasificadas
        WHERE fecha = CURRENT_DATE GROUP BY cliente_id
      ) v ON v.cliente_id = c.id
      WHERE c.deleted_at IS NULL
        AND c.activo = true
        AND c.latitud IS NOT NULL
        AND c.longitud IS NOT NULL
      ORDER BY c.nombre
    `);

    res.json(result.rows);
  } catch (error) {
    res.status(500).json({
      error: "Error al obtener mapa inteligente",
      detalle: error.message
    });
  }
});

module.exports = router;

