const alertasOperativasSEC=require('../services/dashboard-alertas');
const validezVisitasSEC=require('../services/visitas-validez');
const agendaExcepcionalSEC=require('../services/sec-agenda-excepcional');
const rotacionVisitaSEC=require('../services/clientes-rotacion');
﻿const express = require("express");
const db = agendaExcepcionalSEC.optimizar(require("../config/database"));

const {clasificar:estadoSeguimiento}=require('../services/dashboard-estado-gps');
const router = express.Router();
router.use(validezVisitasSEC.middleware(db));
router.use(agendaExcepcionalSEC.middleware(db));
router.use("/produccion",require("../services/produccion").router(db));

const DIA_SQL = (fecha) => `
  (
    (EXTRACT(ISODOW FROM ${fecha})=1 AND f.lunes=true)
    OR (EXTRACT(ISODOW FROM ${fecha})=2 AND f.martes=true)
    OR (EXTRACT(ISODOW FROM ${fecha})=3 AND f.miercoles=true)
    OR (EXTRACT(ISODOW FROM ${fecha})=4 AND f.jueves=true)
    OR (EXTRACT(ISODOW FROM ${fecha})=5 AND f.viernes=true)
    OR (EXTRACT(ISODOW FROM ${fecha})=6 AND f.sabado=true)
  )
`;

// Shared daily agenda keeps the drill-down aligned with the dashboard count.
const CLIENTES_DIA_DASHBOARD_SQL=`
      WITH clientes_dia AS (

        /*
        =================================
        1. PLAN COMERCIAL TRADICIONAL
        =================================
        Incluye al titular normal y, si hay
        un reemplazo vigente de la ruta,
        asigna esos clientes al reemplazante.
        */

        SELECT DISTINCT
          COALESCE(
            reemplazo.vendedor_reemplazo_id,
            r.vendedor_id,
            asig.vendedor_id
          ) AS vendedor_id,
          c.id AS cliente_id

        FROM clientes_asignaciones asig

        INNER JOIN clientes c
          ON c.id = asig.cliente_id

        INNER JOIN modalidades_atencion ma
          ON ma.codigo = asig.modalidad
         AND ma.activo = true
         AND (
           ma.enviar_apk = true
           OR c.es_ejecucion = true
         )

        LEFT JOIN rutas r
          ON r.id = asig.ruta_id
         AND r.activo = true

        LEFT JOIN frecuencias f
          ON f.id = asig.frecuencia_id

        LEFT JOIN LATERAL (
          SELECT
            rr.vendedor_reemplazo_id
          FROM reemplazos_ruta rr
          WHERE rr.ruta_id = r.id
            AND rr.activo = true
            AND CURRENT_DATE
                BETWEEN rr.fecha_desde AND rr.fecha_hasta
          ORDER BY rr.created_at DESC
          LIMIT 1
        ) reemplazo ON true

        WHERE asig.activo = true
 AND ${rotacionVisitaSEC.sql('asig',"public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)")}
          AND c.deleted_at IS NULL
          AND c.activo = true
          AND (
            (
              asig.ruta_id IS NOT NULL
              AND r.tipo_atencion = 'PRESENCIAL'
              AND COALESCE(
                    reemplazo.vendedor_reemplazo_id,
                    r.vendedor_id
                  ) IS NOT NULL
            )
            OR
            (
              asig.ruta_id IS NULL
              AND asig.vendedor_id IS NOT NULL
            )
          )
          AND ${DIA_SQL("public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)")}

          /*
          Los clientes de Ejecución sólo cuentan
          en la semana que tienen asignada.
          */
          AND (
            COALESCE(c.es_ejecucion, false) = false
            OR (
              c.es_ejecucion = true
              AND (COALESCE((to_jsonb(c)->>'ejecucion_semanal')::boolean,false) OR c.semana_ejecucion = LEAST(
                  CEIL(
                    EXTRACT(DAY FROM public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)) / 7.0
                  )::int,
                  5
                ))
            )
          )

        UNION

        /*
        =================================
        2. CLIENTES EXTRA DEL DÍA
        =================================
        */

        SELECT DISTINCT
          e.vendedor_id,
          e.cliente_id

        FROM clientes_extra_dia e

        JOIN clientes c
          ON c.id = e.cliente_id

        WHERE e.fecha = CURRENT_DATE
          AND e.activo = true
          AND c.deleted_at IS NULL
          AND c.activo = true

        UNION

        /*
        =================================
        3. PLAN TRADE MARKETING
        =================================
        */

        SELECT DISTINCT
          tvp.trade_id AS vendedor_id,
          tvp.cliente_id

        FROM trade_visit_plan tvp

        JOIN frecuencias f
          ON f.id = tvp.frecuencia_id

        JOIN clientes c
          ON c.id = tvp.cliente_id

        WHERE tvp.activo = true
          AND c.deleted_at IS NULL
          AND c.activo = true
          AND tvp.semana =
              LEAST(
                CEIL(
                  EXTRACT(DAY FROM public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(tvp.trade_id)::uuid,(tvp.ruta_trade_id)::uuid)) / 7.0
                )::int,
                5
              )
          AND ${DIA_SQL("public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(tvp.trade_id)::uuid,(tvp.ruta_trade_id)::uuid)")}

          /*
          Si el Trade hoy está cubriendo una
          ruta comercial, no se suma además
          su recorrido Trade.
          */
          AND NOT EXISTS (
            SELECT 1
            FROM reemplazos_ruta rr
            JOIN rutas r2
              ON r2.id = rr.ruta_id
             AND r2.activo = true
            WHERE rr.vendedor_reemplazo_id = tvp.trade_id
              AND rr.activo = true
              AND CURRENT_DATE
                  BETWEEN rr.fecha_desde AND rr.fecha_hasta
          )

      )
`;

/*
=================================
DASHBOARD GENERAL VENDEDORES
=================================
*/

router.get("/vendedores", async (req, res) => {
  try {
    const result = await db.query(`
      ${CLIENTES_DIA_DASHBOARD_SQL},

      programados AS (
        SELECT
          vendedor_id,
          COUNT(DISTINCT cliente_id) AS programados
        FROM clientes_dia
        GROUP BY vendedor_id
      ),

      /*
      Sólo cuentan como visitados para el avance
      los clientes que estaban programados hoy
      para ese mismo vendedor.
      */
      permanencias_dia AS (
        SELECT vi.vendedor_id,vi.cliente_id,
          BOOL_OR(vi.estado_visita='CERRADO') AS cerrado,
          MAX(vi.minimo_configurado_segundos) AS minimo,
          MAX(vi.permanencia_acumulada_segundos) AS acumulada
        FROM public.sec_visitas_gestionadas vi
        INNER JOIN clientes_dia cd ON cd.vendedor_id=vi.vendedor_id AND cd.cliente_id=vi.cliente_id
        WHERE vi.fecha=CURRENT_DATE
        GROUP BY vi.vendedor_id,vi.cliente_id
      ),
      visitados AS (
        SELECT vendedor_id,COUNT(*) AS visitados,
          COUNT(*) FILTER(WHERE cerrado) AS cerrados,
          COUNT(*) FILTER(WHERE NOT cerrado AND minimo>0 AND acumulada<minimo) AS baja_permanencia
        FROM permanencias_dia
        GROUP BY vendedor_id
      )
      SELECT
        u.id AS vendedor_id,
        u.nombre || ' ' || u.apellido AS vendedor,
        u.legajo,
        ARRAY(SELECT r.nombre FROM rutas r LEFT JOIN LATERAL (
 SELECT rr.vendedor_reemplazo_id FROM reemplazos_ruta rr WHERE rr.ruta_id=r.id AND rr.activo=true
 AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta ORDER BY rr.created_at DESC LIMIT 1
 ) reemplazo ON true WHERE r.activo=true AND COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id)=u.id) AS rutas,
        COALESCE(p.programados,0) AS programados,
        COALESCE(v.visitados,0) AS visitados,
        COALESCE(v.cerrados,0) AS cerrados,
        COALESCE(v.baja_permanencia,0) AS baja_permanencia,
        lg.fecha_hora AS ultimo_gps,
        va.hora_llegada AS llegada_actual,
        va.cliente_actual,
        va.visita_valida AS visita_actual_valida,
        va.estado_visita AS estado_visita_actual,
        se.estado AS estado_sesion,
        se.cierre_sesion
      FROM usuarios u
      LEFT JOIN LATERAL (
        SELECT estado,cierre_sesion
        FROM sesiones_vendedores
        WHERE vendedor_id=u.id AND fecha=CURRENT_DATE
        ORDER BY inicio_sesion DESC,created_at DESC,id DESC
        LIMIT 1
      ) se ON true
      LEFT JOIN programados p
        ON p.vendedor_id = u.id
      LEFT JOIN visitados v
        ON v.vendedor_id = u.id
      LEFT JOIN LATERAL (
        SELECT fecha_hora
        FROM gps_logs
        WHERE vendedor_id = u.id
          AND fecha_hora >= CURRENT_DATE::timestamp
          AND fecha_hora < (CURRENT_DATE+1)::timestamp
        ORDER BY fecha_hora DESC
        LIMIT 1
      ) lg ON true
      LEFT JOIN LATERAL (
        SELECT
          vi.hora_llegada,
          vi.visita_valida,
          vi.estado_visita,
          c.nombre AS cliente_actual
        FROM public.sec_visitas_clasificadas vi
        LEFT JOIN clientes c
          ON c.id = vi.cliente_id
        WHERE vi.vendedor_id = u.id
          AND vi.fecha = CURRENT_DATE
          AND vi.hora_salida IS NULL
        ORDER BY vi.hora_llegada DESC
        LIMIT 1
      ) va ON true
      WHERE UPPER(TRIM(u.rol)) IN ('VENDEDOR', 'TRADE_MARKETING')
        AND u.deleted_at IS NULL
        AND u.activo = true
      ORDER BY u.apellido, u.nombre
    `);

    const datos = result.rows.map(r => {
      const programados = Number(r.programados || 0);
      const visitados = Number(r.visitados || 0);
      const pendientes = Math.max(programados - visitados, 0);

      return {
        vendedor_id: r.vendedor_id,
        vendedor: r.vendedor,
        legajo: r.legajo,
        rutas: r.rutas || [],
        programados,
        visitados,
        gestionados: visitados,
        atendidos: Math.max(0,visitados-Number(r.cerrados||0)),
        cerrados: Number(r.cerrados||0),
        baja_permanencia: Number(r.baja_permanencia||0),
        pendientes,
        cobertura: programados > 0
          ? Number(Math.min((visitados / programados) * 100, 100).toFixed(2))
          : 0,
        ultimo_gps: r.ultimo_gps,
        llegada_actual: r.llegada_actual,
        cliente_actual: r.cliente_actual,
        visita_actual_valida: r.visita_actual_valida===true,
        estado_visita_actual: r.estado_visita_actual||null,
        ...estadoSeguimiento(r)
      };
    });

    if(req.query?.incluir_alertas==='1')return res.json({vendedores:datos,alertas:alertasOperativasSEC(result.rows.map(r=>({...r,hora_llegada:r.llegada_actual})))});
    res.json(datos);

  } catch (error) {
    res.status(500).json({
      error: "Error al obtener dashboard vendedores",
      detalle: error.message
    });
  }
});

/*
=================================
ALERTAS OPERATIVAS
=================================
*/

router.get("/alertas-operativas", async (req, res) => {
  try {
    const result = await db.query(`
      WITH clientes_dia AS (

        /*
        =================================
        1. PLAN COMERCIAL TRADICIONAL
        =================================
        Incluye al titular normal y, si hay
        un reemplazo vigente de la ruta,
        asigna esos clientes al reemplazante.
        */

        SELECT DISTINCT
          COALESCE(
            reemplazo.vendedor_reemplazo_id,
            r.vendedor_id,
            asig.vendedor_id
          ) AS vendedor_id,
          c.id AS cliente_id

        FROM clientes_asignaciones asig

        INNER JOIN clientes c
          ON c.id = asig.cliente_id

        INNER JOIN modalidades_atencion ma
          ON ma.codigo = asig.modalidad
         AND ma.activo = true
         AND (
           ma.enviar_apk = true
           OR c.es_ejecucion = true
         )

        LEFT JOIN rutas r
          ON r.id = asig.ruta_id
         AND r.activo = true

        LEFT JOIN frecuencias f
          ON f.id = asig.frecuencia_id

        LEFT JOIN LATERAL (
          SELECT
            rr.vendedor_reemplazo_id
          FROM reemplazos_ruta rr
          WHERE rr.ruta_id = r.id
            AND rr.activo = true
            AND CURRENT_DATE
                BETWEEN rr.fecha_desde AND rr.fecha_hasta
          ORDER BY rr.created_at DESC
          LIMIT 1
        ) reemplazo ON true

        WHERE asig.activo = true
 AND ${rotacionVisitaSEC.sql('asig',"public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)")}
          AND c.deleted_at IS NULL
          AND c.activo = true
          AND (
            (
              asig.ruta_id IS NOT NULL
              AND r.tipo_atencion = 'PRESENCIAL'
              AND COALESCE(
                    reemplazo.vendedor_reemplazo_id,
                    r.vendedor_id
                  ) IS NOT NULL
            )
            OR
            (
              asig.ruta_id IS NULL
              AND asig.vendedor_id IS NOT NULL
            )
          )
          AND ${DIA_SQL("public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)")}

          /*
          Los clientes de Ejecución sólo cuentan
          en la semana que tienen asignada.
          */
          AND (
            COALESCE(c.es_ejecucion, false) = false
            OR (
              c.es_ejecucion = true
              AND (COALESCE((to_jsonb(c)->>'ejecucion_semanal')::boolean,false) OR c.semana_ejecucion = LEAST(
                  CEIL(
                    EXTRACT(DAY FROM public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)) / 7.0
                  )::int,
                  5
                ))
            )
          )

        UNION

        /*
        =================================
        2. CLIENTES EXTRA DEL DÍA
        =================================
        */

        SELECT DISTINCT
          e.vendedor_id,
          e.cliente_id

        FROM clientes_extra_dia e

        JOIN clientes c
          ON c.id = e.cliente_id

        WHERE e.fecha = CURRENT_DATE
          AND e.activo = true
          AND c.deleted_at IS NULL
          AND c.activo = true

        UNION

        /*
        =================================
        3. PLAN TRADE MARKETING
        =================================
        */

        SELECT DISTINCT
          tvp.trade_id AS vendedor_id,
          tvp.cliente_id

        FROM trade_visit_plan tvp

        JOIN frecuencias f
          ON f.id = tvp.frecuencia_id

        JOIN clientes c
          ON c.id = tvp.cliente_id

        WHERE tvp.activo = true
          AND c.deleted_at IS NULL
          AND c.activo = true
          AND tvp.semana =
              LEAST(
                CEIL(
                  EXTRACT(DAY FROM public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(tvp.trade_id)::uuid,(tvp.ruta_trade_id)::uuid)) / 7.0
                )::int,
                5
              )
          AND ${DIA_SQL("public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(tvp.trade_id)::uuid,(tvp.ruta_trade_id)::uuid)")}

          /*
          Si el Trade hoy está cubriendo una
          ruta comercial, no se suma además
          su recorrido Trade.
          */
          AND NOT EXISTS (
            SELECT 1
            FROM reemplazos_ruta rr
            JOIN rutas r2
              ON r2.id = rr.ruta_id
             AND r2.activo = true
            WHERE rr.vendedor_reemplazo_id = tvp.trade_id
              AND rr.activo = true
              AND CURRENT_DATE
                  BETWEEN rr.fecha_desde AND rr.fecha_hasta
          )

      ),

      programados AS (
        SELECT
          vendedor_id,
          COUNT(DISTINCT cliente_id) AS programados
        FROM clientes_dia
        GROUP BY vendedor_id
      ),

      /*
      Sólo cuentan como visitados para el avance
      los clientes que estaban programados hoy
      para ese mismo vendedor.
      */
      visitados AS (
        SELECT
          vi.vendedor_id,
          COUNT(DISTINCT vi.cliente_id) AS visitados,
          COUNT(DISTINCT vi.cliente_id) FILTER(WHERE vi.estado_visita='CERRADO') AS cerrados
        FROM public.sec_visitas_gestionadas vi
        INNER JOIN clientes_dia cd
          ON cd.vendedor_id = vi.vendedor_id
         AND cd.cliente_id = vi.cliente_id
        WHERE vi.fecha = CURRENT_DATE
        GROUP BY vi.vendedor_id
      )
      SELECT
        u.id AS vendedor_id,
        u.nombre || ' ' || u.apellido AS vendedor,
        u.legajo,
        COALESCE(p.programados,0) AS programados,
        COALESCE(v.visitados,0) AS visitados,
        COALESCE(v.cerrados,0) AS cerrados,
        lg.fecha_hora AS ultimo_gps,
        va.hora_llegada,
        va.cliente_actual
      FROM usuarios u
      LEFT JOIN programados p
        ON p.vendedor_id = u.id
      LEFT JOIN visitados v
        ON v.vendedor_id = u.id
      LEFT JOIN LATERAL (
        SELECT fecha_hora
        FROM gps_logs
        WHERE vendedor_id = u.id
          AND fecha_hora >= CURRENT_DATE::timestamp
          AND fecha_hora < (CURRENT_DATE+1)::timestamp
        ORDER BY fecha_hora DESC
        LIMIT 1
      ) lg ON true
      LEFT JOIN LATERAL (
        SELECT
          vi.hora_llegada,
          c.nombre AS cliente_actual
        FROM visitas vi
        LEFT JOIN clientes c
          ON c.id = vi.cliente_id
        WHERE vi.vendedor_id = u.id
          AND vi.fecha = CURRENT_DATE
          AND vi.hora_salida IS NULL
        ORDER BY vi.hora_llegada DESC
        LIMIT 1
      ) va ON true
      WHERE UPPER(TRIM(u.rol)) IN ('VENDEDOR', 'TRADE_MARKETING')
        AND u.deleted_at IS NULL
        AND u.activo = true
    `);

    res.json(alertasOperativasSEC(result.rows));

  } catch (error) {
    res.status(500).json({
      error: "Error al obtener alertas operativas",
      detalle: error.message
    });
  }
});

/*
=================================
DETALLE INDIVIDUAL VENDEDOR
=================================
*/


router.get("/vendedores/:id/baja-permanencia",async(req,res)=>{
 try{
  const {id}=req.params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return res.status(400).json({error:'Vendedor inválido'});
  const resultado=await db.query(`
    ${CLIENTES_DIA_DASHBOARD_SQL},
    permanencias AS (
      SELECT vi.vendedor_id,vi.cliente_id,
        BOOL_OR(vi.estado_visita='CERRADO') AS cerrado,
        MAX(vi.minimo_configurado_segundos) AS minimo_segundos,
        MAX(vi.permanencia_acumulada_segundos) AS permanencia_segundos
      FROM public.sec_visitas_gestionadas vi
      INNER JOIN clientes_dia cd ON cd.vendedor_id=vi.vendedor_id AND cd.cliente_id=vi.cliente_id
      WHERE vi.fecha=CURRENT_DATE AND vi.vendedor_id=$1
      GROUP BY vi.vendedor_id,vi.cliente_id
    )
    SELECT p.cliente_id,c.codigo_cliente,c.nombre AS cliente,
      COALESCE(ca.nombre,'Sin canal (mínimo de kiosco)') AS canal,
      p.permanencia_segundos,p.minimo_segundos
    FROM permanencias p
    JOIN clientes c ON c.id=p.cliente_id
    LEFT JOIN canales ca ON ca.id=c.canal_id AND ca.sec_empresa_id=c.sec_empresa_id
    WHERE NOT p.cerrado AND p.minimo_segundos>0 AND p.permanencia_segundos<p.minimo_segundos
    ORDER BY c.nombre,c.codigo_cliente,c.id
  `,[id]);
  res.json({clientes:resultado.rows,total:resultado.rows.length});
 }catch(error){res.status(500).json({error:'No se pudieron consultar los clientes con baja permanencia'});}
});

router.get("/vendedores/:id", async (req, res) => {
  try {
    const { id } = req.params;

    const vendedorResult = await db.query(
      `
      SELECT
        id,
        nombre,
        apellido,
        legajo,
        UPPER(TRIM(rol)) AS rol,
        ARRAY(
          SELECT r.nombre
          FROM rutas r
          LEFT JOIN LATERAL (
            SELECT rr.vendedor_reemplazo_id
            FROM reemplazos_ruta rr
            WHERE rr.ruta_id=r.id AND rr.activo=true
              AND CURRENT_DATE BETWEEN rr.fecha_desde AND rr.fecha_hasta
            ORDER BY rr.created_at DESC LIMIT 1
          ) reemplazo ON true
          WHERE r.activo=true
            AND COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id)=usuarios.id
          ORDER BY r.nombre
        ) AS rutas
      FROM usuarios
      WHERE id = $1
        AND deleted_at IS NULL
      LIMIT 1
      `,
      [id]
    );

    if (vendedorResult.rows.length === 0) {
      return res.status(404).json({
        error: "Vendedor no encontrado"
      });
    }

    const gpsResult = await db.query(
      `
      SELECT
        latitud,
        longitud,
        fecha_hora
      FROM gps_logs
      WHERE vendedor_id = $1
        AND fecha_hora >= CURRENT_DATE::timestamp
          AND fecha_hora < (CURRENT_DATE+1)::timestamp
      ORDER BY fecha_hora DESC
      LIMIT 1
      `,
      [id]
    );

    const clientesDiaResult = await db.query(
      `
      WITH clientes_dia AS (

        /*
        =================================
        1. PLAN COMERCIAL TRADICIONAL
        =================================
        Incluye al titular normal y también
        al reemplazante vigente de la ruta.
        */

        SELECT DISTINCT ON (c.id)
          c.id,
          c.codigo_cliente,
          c.nombre,
          c.direccion,
          c.localidad,
          c.latitud,
          c.longitud,

          ca.nombre AS canal,
          f.nombre AS frecuencia,
          r.nombre AS ruta,

          c.es_ejecucion
            AS programa_ejecucion,

          c.semana_ejecucion,

          CASE
            WHEN reemplazo.vendedor_reemplazo_id IS NOT NULL
            THEN 'REEMPLAZO DE RUTA'
            ELSE NULL
          END::text AS motivo,

          2 AS prioridad_origen

        FROM clientes_asignaciones asig

        INNER JOIN clientes c
          ON c.id = asig.cliente_id

        INNER JOIN modalidades_atencion ma
          ON ma.codigo = asig.modalidad
         AND ma.activo = true
         AND (ma.enviar_apk = true OR c.es_ejecucion = true)

        LEFT JOIN canales ca
          ON ca.id = c.canal_id

        LEFT JOIN frecuencias f
          ON f.id = asig.frecuencia_id

        LEFT JOIN rutas r
          ON r.id = asig.ruta_id
         AND r.activo = true

        LEFT JOIN LATERAL (
          SELECT
            rr.vendedor_reemplazo_id
          FROM reemplazos_ruta rr
          WHERE rr.ruta_id = r.id
            AND rr.activo = true
            AND CURRENT_DATE
                BETWEEN rr.fecha_desde
                    AND rr.fecha_hasta
          ORDER BY rr.created_at DESC
          LIMIT 1
        ) reemplazo ON true

        WHERE asig.activo = true
 AND ${rotacionVisitaSEC.sql('asig',"public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)")}
          AND c.deleted_at IS NULL
          AND c.activo = true

          AND (
            (
              asig.ruta_id IS NOT NULL
              AND r.tipo_atencion = 'PRESENCIAL'
              AND COALESCE(
                    reemplazo.vendedor_reemplazo_id,
                    r.vendedor_id
                  ) = $1
            )
            OR
            (
              asig.ruta_id IS NULL
              AND asig.vendedor_id = $1
            )
          )

          AND ${DIA_SQL("public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)")}

          /*
          =================================
          FILTRO SEMANA DE EJECUCIÓN
          =================================
          Un cliente tradicional entra todos
          los días que marque su frecuencia.

          Si además es cliente de Ejecución,
          sólo debe entrar en la semana que
          tiene asignada, exactamente igual
          que en Plan de Trabajo.
          */
          AND (
            COALESCE(c.es_ejecucion, false) = false

            OR (
              c.es_ejecucion = true
              AND (COALESCE((to_jsonb(c)->>'ejecucion_semanal')::boolean,false) OR c.semana_ejecucion = LEAST(
                  CEIL(
                    EXTRACT(DAY FROM public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(COALESCE(reemplazo.vendedor_reemplazo_id,r.vendedor_id,asig.vendedor_id))::uuid,(asig.ruta_id)::uuid)
                    ) / 7.0
                  )::int,
                  5
                ))
            )
          )

        UNION ALL

        /*
        =================================
        2. CLIENTES EXTRA DEL DÍA
        =================================
        */

        SELECT DISTINCT ON (c.id)
          c.id,
          c.codigo_cliente,
          c.nombre,
          c.direccion,
          c.localidad,
          c.latitud,
          c.longitud,

          ca.nombre AS canal,
          f.nombre AS frecuencia,
          r.nombre AS ruta,

          c.es_ejecucion
            AS programa_ejecucion,

          c.semana_ejecucion,

          e.motivo,
          0 AS prioridad_origen

        FROM clientes_extra_dia e

        JOIN clientes c
          ON c.id = e.cliente_id

        LEFT JOIN canales ca
          ON ca.id = c.canal_id

        LEFT JOIN frecuencias f
          ON f.id = c.frecuencia_id

        LEFT JOIN rutas r
          ON r.id = e.ruta_id

        WHERE e.vendedor_id = $1
          AND e.fecha = CURRENT_DATE
          AND e.activo = true
          AND c.deleted_at IS NULL
          AND c.activo = true

        UNION ALL

        /*
        =================================
        3. PLAN TRADE MARKETING
        =================================
        Usa la frecuencia y la ruta propias
        del Plan Trade.

        "Todas las semanas" funciona porque
        internamente se guarda una asignación
        para cada semana del 1 al 5.
        */

        SELECT DISTINCT ON (c.id)
          c.id,
          c.codigo_cliente,
          c.nombre,
          c.direccion,
          c.localidad,
          c.latitud,
          c.longitud,

          ca.nombre AS canal,
          f.nombre AS frecuencia,
          r_trade.nombre AS ruta,

          c.es_ejecucion
            AS programa_ejecucion,

          c.semana_ejecucion,

          'PLAN TRADE'::text AS motivo,
          1 AS prioridad_origen

        FROM trade_visit_plan tvp

        JOIN clientes c
          ON c.id = tvp.cliente_id

        LEFT JOIN canales ca
          ON ca.id = c.canal_id

        JOIN frecuencias f
          ON f.id = tvp.frecuencia_id

        LEFT JOIN rutas r_trade
          ON r_trade.id = tvp.ruta_trade_id

        WHERE tvp.trade_id = $1
          AND tvp.activo = true
          AND c.deleted_at IS NULL
          AND c.activo = true

          AND tvp.semana =
              LEAST(
                CEIL(
                  EXTRACT(DAY FROM public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(tvp.trade_id)::uuid,(tvp.ruta_trade_id)::uuid)
                  ) / 7.0
                )::int,
                5
              )

          AND ${DIA_SQL("public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,(tvp.trade_id)::uuid,(tvp.ruta_trade_id)::uuid)")}

          /*
          Si el Trade hoy está cubriendo una
          ruta comercial, no se suma además
          su recorrido Trade.
          */
          AND NOT EXISTS (
            SELECT 1

            FROM reemplazos_ruta rr

            JOIN rutas r2
              ON r2.id = rr.ruta_id
             AND r2.activo = true

            WHERE
              rr.vendedor_reemplazo_id =
                tvp.trade_id

              AND rr.activo = true

              AND CURRENT_DATE
                  BETWEEN rr.fecha_desde
                      AND rr.fecha_hasta
          )

      ),

      /*
      =================================
      UNIFICACIÓN
      =================================
      Si el mismo cliente entra por más de
      un origen, se muestra una sola vez.

      Prioridad:
      0 = Extra del día
      1 = Trade
      2 = Tradicional
      */

      unificados AS (
        SELECT DISTINCT ON (id)
          *
        FROM clientes_dia
        ORDER BY
          id,
          prioridad_origen
      )

      SELECT *
      FROM unificados
      ORDER BY nombre
      `,
      [id]
    );

    const visitasResult = await db.query(
      `
      SELECT
        v.id,
        v.visita_valida,
        v.estado_visita,
        v.gestionada,v.resultado_confirmado,v.confirmado_en,v.confirmado_por,v.compra_confirmada,
        v.minimo_configurado_segundos,
        v.permanencia_computable_segundos,v.permanencia_acumulada_segundos,v.permanencia_baja,v.cumple_permanencia,v.visita_por_deteccion,
        c.id AS cliente_id,
        c.codigo_cliente,
        CASE WHEN c.deleted_at IS NULL THEN c.es_ejecucion ELSE NULL END AS es_ejecucion,
        c.nombre AS cliente,
        c.direccion,
        c.localidad,
        v.hora_llegada,
        v.hora_salida,
        CASE
          WHEN v.hora_llegada IS NULL
          THEN 0

          WHEN v.hora_salida IS NULL
          THEN GREATEST(
            0,
            EXTRACT(
              EPOCH FROM (
                NOW() - v.hora_llegada
              )
            )::INTEGER
          )

          ELSE GREATEST(
            0,
            EXTRACT(
              EPOCH FROM (
                v.hora_salida - v.hora_llegada
              )
            )::INTEGER
          )
        END AS permanencia_segundos,
        COALESCE(
          v.latitud_llegada,
          c.latitud
        ) AS latitud_llegada,
        COALESCE(
          v.longitud_llegada,
          c.longitud
        ) AS longitud_llegada
      FROM public.sec_visitas_clasificadas v
      LEFT JOIN clientes c
        ON c.id = v.cliente_id
      WHERE v.vendedor_id = $1
        AND v.fecha = CURRENT_DATE
      ORDER BY v.hora_llegada DESC
      `,
      [id]
    );

    const visitadosIds = new Set(
      visitasResult.rows
        .filter(v => v.cliente_id && v.gestionada === true)
        .map(v => String(v.cliente_id))
    );

    const programados =
      clientesDiaResult.rows.length;

    const visitadosProgramados =
      clientesDiaResult.rows.filter(
        c =>
          visitadosIds.has(
            String(c.id)
          )
      ).length;

    const pendientes =
      clientesDiaResult.rows.filter(
        c =>
          !visitadosIds.has(
            String(c.id)
          )
      );

    const cobertura =
      programados > 0
        ? Number(
            Math.min(
              (visitadosProgramados / programados) * 100,
              100
            ).toFixed(2)
          )
        : 0;

    const cerradosIds=new Set(visitasResult.rows.filter(v=>v.estado_visita==='CERRADO').map(v=>String(v.cliente_id)));
    const cerradosProgramados=clientesDiaResult.rows.filter(c=>cerradosIds.has(String(c.id))).length;
    res.json({
      vendedor:
        vendedorResult.rows[0],

      ultimo_gps:
        gpsResult.rows[0] || null,

      resumen: {
        programados,
        visitados: visitadosProgramados,
        gestionados: visitadosProgramados,
        atendidos: visitadosProgramados-cerradosProgramados,
        cerrados: cerradosProgramados,
        pendientes: pendientes.length,
        cobertura
      },

      pendientes,

      visitas:
        visitasResult.rows
    });

  } catch (error) {

    console.error(
      "ERROR DETALLE VENDEDOR:",
      error
    );

    res.status(500).json({
      error:
        "Error al obtener detalle del vendedor",

      detalle:
        error.message
    });
  }
});

module.exports = router;







