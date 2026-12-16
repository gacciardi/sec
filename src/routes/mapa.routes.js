const agendaExcepcionalSEC=require('../services/sec-agenda-excepcional');
const express = require("express");
const db = require("../config/database");

const router = express.Router();
router.use(agendaExcepcionalSEC.middleware(db));

router.get("/clientes-estado", async (req, res) => {
  try {
    const result = await db.query(`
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
          WHEN v.cliente_id IS NOT NULL THEN 'VISITADO'
          WHEN (
            (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE((SELECT rr.vendedor_reemplazo_id FROM public.reemplazos_ruta rr WHERE rr.ruta_id=c.ruta_id AND rr.activo AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1),(SELECT rv.vendedor_id FROM public.rutas rv WHERE rv.id=c.ruta_id),c.vendedor_id))::uuid,(c.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END))=1 AND fr.lunes=true)
            OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE((SELECT rr.vendedor_reemplazo_id FROM public.reemplazos_ruta rr WHERE rr.ruta_id=c.ruta_id AND rr.activo AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1),(SELECT rv.vendedor_id FROM public.rutas rv WHERE rv.id=c.ruta_id),c.vendedor_id))::uuid,(c.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END))=2 AND fr.martes=true)
            OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE((SELECT rr.vendedor_reemplazo_id FROM public.reemplazos_ruta rr WHERE rr.ruta_id=c.ruta_id AND rr.activo AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1),(SELECT rv.vendedor_id FROM public.rutas rv WHERE rv.id=c.ruta_id),c.vendedor_id))::uuid,(c.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END))=3 AND fr.miercoles=true)
            OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE((SELECT rr.vendedor_reemplazo_id FROM public.reemplazos_ruta rr WHERE rr.ruta_id=c.ruta_id AND rr.activo AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1),(SELECT rv.vendedor_id FROM public.rutas rv WHERE rv.id=c.ruta_id),c.vendedor_id))::uuid,(c.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END))=4 AND fr.jueves=true)
            OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE((SELECT rr.vendedor_reemplazo_id FROM public.reemplazos_ruta rr WHERE rr.ruta_id=c.ruta_id AND rr.activo AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1),(SELECT rv.vendedor_id FROM public.rutas rv WHERE rv.id=c.ruta_id),c.vendedor_id))::uuid,(c.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END))=5 AND fr.viernes=true)
            OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE((SELECT rr.vendedor_reemplazo_id FROM public.reemplazos_ruta rr WHERE rr.ruta_id=c.ruta_id AND rr.activo AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1),(SELECT rv.vendedor_id FROM public.rutas rv WHERE rv.id=c.ruta_id),c.vendedor_id))::uuid,(c.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END))=6 AND fr.sabado=true)
          ) THEN 'PENDIENTE'
          ELSE 'NO_PROGRAMADO'
        END AS estado
      FROM clientes c
      LEFT JOIN canales ca ON ca.id = c.canal_id
      LEFT JOIN frecuencias fr ON fr.id = c.frecuencia_id
      LEFT JOIN (
        SELECT DISTINCT cliente_id
        FROM visitas
        WHERE fecha = CURRENT_DATE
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
