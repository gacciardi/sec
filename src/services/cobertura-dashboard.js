'use strict';
const rotacionVisitaSEC=require('./clientes-rotacion');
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


const RESUMEN_DIA_DASHBOARD_SQL=`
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
`;
module.exports={DIA_SQL,CLIENTES_DIA_DASHBOARD_SQL,RESUMEN_DIA_DASHBOARD_SQL};
