const agendaExcepcionalSEC=require('../services/sec-agenda-excepcional');
const rotacionVisitaSEC=require('../services/clientes-rotacion');
﻿const express = require("express");
const db = require("../config/database");
const ExcelJS = require("exceljs");

const router = express.Router();
router.use(agendaExcepcionalSEC.middleware(db));

/*
=================================
FUNCIONES
=================================
*/

function normalizarNumero(valor) {
  if (
    valor === null ||
    valor === undefined ||
    valor === ""
  ) {
    return null;
  }

  const numero = Number(
    String(valor)
      .trim()
      .replace(",", ".")
  );

  return Number.isFinite(numero)
    ? numero
    : null;
}

function normalizarCoordenadas(
  latitudOriginal,
  longitudOriginal
) {
  let latitud =
    normalizarNumero(latitudOriginal);

  let longitud =
    normalizarNumero(longitudOriginal);

  if (
    latitud !== null &&
    longitud !== null &&
    Math.abs(latitud) > 45 &&
    Math.abs(longitud) < 45
  ) {
    const temporal = latitud;

    latitud = longitud;
    longitud = temporal;
  }

  return {
    latitud,
    longitud
  };
}

/*
=================================
GET CLIENTES PAGINADO
=================================
*/

router.get("/", async (req, res) => {
  try {
    const buscar =
      String(
        req.query.buscar || ""
      ).trim();

    const vendedorFiltro =
      req.query.vendedor_id || null;

    const rutaFiltro =
      req.query.ruta_id || null;

    const estado =
      String(
        req.query.estado || "todos"
      ).toLowerCase();

    const limit = Math.min(
      Math.max(
        Number(req.query.limit || 50),
        1
      ),
      200
    );

    const offset = Math.max(
      Number(req.query.offset || 0),
      0
    );

    let where = `
      WHERE c.deleted_at IS NULL
    `;

    const params = [];

    /*
    ===============================
    BUSCADOR
    ===============================
    */

    const busquedaClientes = require('../services/clientes-busqueda').condiciones(req.query, params);
    where += busquedaClientes.where;

    /*
    ===============================
    FILTRO POR VENDEDOR EFECTIVO
    ===============================
    */

    if (vendedorFiltro) {
      params.push(vendedorFiltro);

      const posicion =
        params.length;

      /*
      El filtro por vendedor debe considerar al vendedor
      EFECTIVO de la asignación comercial. Si existe un
      reemplazo vigente en la ruta, el cliente pertenece
      temporalmente al reemplazante.

      Se conserva el criterio presencial utilizado por la APK:
      - asignación activa
      - modalidad activa y habilitada para APK
      - ruta PRESENCIAL
      - reemplazo vigente, si existe
      - asignación directa cuando no hay ruta
      */
      where += `
        AND EXISTS (
          SELECT 1
          FROM clientes_asignaciones af

          INNER JOIN modalidades_atencion maf
            ON maf.codigo = af.modalidad
           AND maf.activo = true
           AND maf.enviar_apk = true

          LEFT JOIN rutas rf
            ON rf.id = af.ruta_id
           AND rf.activo = true

          LEFT JOIN LATERAL (
            SELECT
              rr.vendedor_reemplazo_id
            FROM reemplazos_ruta rr
            WHERE rr.ruta_id = af.ruta_id
              AND rr.activo = true
              AND CURRENT_DATE
                  BETWEEN rr.fecha_desde
                      AND rr.fecha_hasta
            ORDER BY rr.created_at DESC
            LIMIT 1
          ) reemplazo_filtro
            ON true

          WHERE af.cliente_id = c.id
            AND af.activo = true
            AND (
              (
                af.ruta_id IS NOT NULL
                AND rf.tipo_atencion = 'PRESENCIAL'
                AND COALESCE(
                  reemplazo_filtro.vendedor_reemplazo_id,
                  rf.vendedor_id
                ) = $${posicion}::uuid
              )
              OR
              (
                af.ruta_id IS NULL
                AND af.vendedor_id = $${posicion}::uuid
              )
            )
        )
      `;
    }

    /*
    ===============================
    FILTRO POR RUTA
    ===============================
    */

    if (rutaFiltro) {
      params.push(rutaFiltro);

      const posicion =
        params.length;

      where += `
        AND c.ruta_id =
          $${posicion}::uuid
      `;
    }

    /*
    ===============================
    FILTRO POR ESTADO
    ===============================
    */

    if (estado === "activos") {
      where += `
        AND c.activo = true
      `;
    }

    if (
      estado === "suspendidos" ||
      estado === "inactivos"
    ) {
      where += `
        AND c.activo = false
      `;
    }

    /*
    ===============================
    TOTAL
    ===============================
    */

    const totalResult =
      await db.query(
        `
        SELECT
          COUNT(*)::int AS total

        FROM clientes c

        LEFT JOIN rutas r
          ON r.id = c.ruta_id

        LEFT JOIN usuarios uc
          ON uc.id = c.vendedor_id

        LEFT JOIN usuarios ur
          ON ur.id = r.vendedor_id

        LEFT JOIN LATERAL (
          SELECT
            COUNT(*)::int AS cantidad_asignaciones,
            JSON_AGG(
              JSON_BUILD_OBJECT(
                'id', a.id,
                'modalidad', a.modalidad,
                'ruta_id', a.ruta_id,
                'ruta', ar.nombre,
                'vendedor_id', a.vendedor_id,
                'vendedor',
                  TRIM(
                    COALESCE(au.nombre, '') ||
                    ' ' ||
                    COALESCE(au.apellido, '')
                  ),
                'frecuencia_id', a.frecuencia_id,
                'frecuencia', af.nombre
              )
              ORDER BY
                ar.nombre,
                au.apellido,
                au.nombre,
                af.nombre
            ) AS asignaciones
          FROM clientes_asignaciones a
          LEFT JOIN rutas ar
            ON ar.id = a.ruta_id
          LEFT JOIN usuarios au
            ON au.id = a.vendedor_id
          LEFT JOIN frecuencias af
            ON af.id = a.frecuencia_id
          WHERE a.cliente_id = c.id
            AND a.activo = true
        ) asig_resumen
          ON true

        ${where}
        `,
        params
      );

    /*
    ===============================
    PAGINACIÓN
    ===============================
    */

    params.push(limit);

    const posicionLimit =
      params.length;

    params.push(offset);

    const posicionOffset =
      params.length;

    /*
    ===============================
    LISTADO
    ===============================
    */

    const result =
      await db.query(
        `
        SELECT
          c.id,
          c.codigo_cliente,
          c.nombre,
          c.direccion,
          c.localidad,
          c.latitud,
          c.longitud,
          c.radio_geocerca,
          c.categoria,
          c.canal_id,
          c.frecuencia_id,
          c.ruta_id,
          c.activo,

          c.es_ejecucion
            AS programa_ejecucion,

          c.semana_ejecucion,

          c.created_at,
          c.updated_at,

          ca.nombre AS canal,
          fr.nombre AS frecuencia,

          r.nombre AS ruta,

          /*
          Vendedor guardado directamente
          en el cliente.
          */
          c.vendedor_id
            AS vendedor_directo_id,

          CASE
            WHEN uc.id IS NOT NULL
            THEN TRIM(
              COALESCE(uc.nombre, '') ||
              ' ' ||
              COALESCE(uc.apellido, '')
            )
            ELSE NULL
          END AS vendedor_directo,

          /*
          Vendedor titular de la ruta.
          */
          r.vendedor_id
            AS vendedor_ruta_id,

          CASE
            WHEN ur.id IS NOT NULL
            THEN TRIM(
              COALESCE(ur.nombre, '') ||
              ' ' ||
              COALESCE(ur.apellido, '')
            )
            ELSE NULL
          END AS vendedor_ruta,

          /*
          Vendedor efectivo:
          primero el de la ruta;
          si no existe, el directo.
          */
          COALESCE(
            r.vendedor_id,
            c.vendedor_id
          ) AS vendedor_id,

          CASE
            WHEN ur.id IS NOT NULL
            THEN TRIM(
              COALESCE(ur.nombre, '') ||
              ' ' ||
              COALESCE(ur.apellido, '')
            )

            WHEN uc.id IS NOT NULL
            THEN TRIM(
              COALESCE(uc.nombre, '') ||
              ' ' ||
              COALESCE(uc.apellido, '')
            )

            ELSE NULL
          END AS vendedor,

          CASE
            WHEN r.vendedor_id IS NOT NULL
            THEN 'RUTA'

            WHEN c.vendedor_id IS NOT NULL
            THEN 'CLIENTE'

            ELSE 'SIN_ASIGNAR'
          END AS origen_vendedor,

          COALESCE(asig_resumen.cantidad_asignaciones, 0)::int
            AS cantidad_asignaciones,

          COALESCE(
            asig_resumen.asignaciones,
            '[]'::json
          ) AS asignaciones

        FROM clientes c

        LEFT JOIN canales ca
          ON ca.id = c.canal_id

        LEFT JOIN frecuencias fr
          ON fr.id = c.frecuencia_id

        LEFT JOIN rutas r
          ON r.id = c.ruta_id

        LEFT JOIN usuarios uc
          ON uc.id = c.vendedor_id

        LEFT JOIN usuarios ur
          ON ur.id = r.vendedor_id

        LEFT JOIN LATERAL (
          SELECT
            COUNT(*)::int AS cantidad_asignaciones,
            JSON_AGG(
              JSON_BUILD_OBJECT(
                'id', a.id,
                'modalidad', a.modalidad,
                'ruta_id', a.ruta_id,
                'ruta', ar.nombre,
                'vendedor_id', a.vendedor_id,
                'vendedor',
                  TRIM(
                    COALESCE(au.nombre, '') ||
                    ' ' ||
                    COALESCE(au.apellido, '')
                  ),
                'vendedor_efectivo_id',
                  COALESCE(
                    reemplazo_asig.vendedor_reemplazo_id,
                    ar.vendedor_id,
                    a.vendedor_id
                  ),
                'vendedor_efectivo',
                  TRIM(
                    COALESCE(ue.nombre, '') ||
                    ' ' ||
                    COALESCE(ue.apellido, '')
                  ),
                'origen_vendedor',
                  CASE
                    WHEN reemplazo_asig.id IS NOT NULL
                    THEN 'REEMPLAZO'
                    WHEN ar.vendedor_id IS NOT NULL
                    THEN 'TITULAR'
                    WHEN a.vendedor_id IS NOT NULL
                    THEN 'DIRECTO'
                    ELSE 'SIN_ASIGNAR'
                  END,
                'frecuencia_id', a.frecuencia_id,
                'frecuencia', af.nombre
              )
              ORDER BY
                ar.nombre,
                ue.apellido,
                ue.nombre,
                af.nombre
            ) AS asignaciones
          FROM clientes_asignaciones a
          LEFT JOIN rutas ar
            ON ar.id = a.ruta_id
          LEFT JOIN usuarios au
            ON au.id = a.vendedor_id
          LEFT JOIN LATERAL (
            SELECT
              rr.id,
              rr.vendedor_reemplazo_id
            FROM reemplazos_ruta rr
            WHERE rr.ruta_id = a.ruta_id
              AND rr.activo = true
              AND CURRENT_DATE
                  BETWEEN rr.fecha_desde
                      AND rr.fecha_hasta
            ORDER BY rr.created_at DESC
            LIMIT 1
          ) reemplazo_asig
            ON true
          LEFT JOIN usuarios ue
            ON ue.id = COALESCE(
              reemplazo_asig.vendedor_reemplazo_id,
              ar.vendedor_id,
              a.vendedor_id
            )
          LEFT JOIN frecuencias af
            ON af.id = a.frecuencia_id
          WHERE a.cliente_id = c.id
            AND a.activo = true
        ) asig_resumen
          ON true

        ${where}

        ORDER BY
          ${busquedaClientes.orden}c.nombre ASC,
          c.codigo_cliente ASC,
          c.id ASC

        LIMIT $${posicionLimit}
        OFFSET $${posicionOffset}
        `,
        params
      );

    res.json({
      total:
        totalResult.rows[0].total,

      limit,
      offset,

      clientes:
        result.rows
    });

  } catch (error) {
    console.error(
      "ERROR OBTENIENDO CLIENTES:",
      error
    );

    res.status(error.status === 400 ? 400 : 500).json({
      error:
        error.status === 400 ? error.message : "Error al obtener clientes",

      detalle:
        error.message
    });
  }
});

/*
=================================
PLAN DE TRABAJO POR RUTA Y FECHA
=================================
*/

router.get(
  "/plan-trabajo/ruta/:ruta_id",
  async (req, res) => {
    try {

      const { ruta_id } = req.params;

      const fecha =
        String(req.query.fecha || "").trim();

      if (
        fecha &&
        !/^\d{4}-\d{2}-\d{2}$/.test(fecha)
      ) {
        return res.status(400).json({
          error:
            "La fecha debe tener formato AAAA-MM-DD"
        });
      }

      const fechaConsulta =
        fecha || null;

      /*
      =================================
      DATOS DE LA RUTA
      TITULAR + REEMPLAZO VIGENTE
      =================================
      */

      const rutaResult =
        await db.query(
          `
          SELECT

            r.id AS ruta_id,

            r.nombre AS ruta,

            r.vendedor_id
              AS vendedor_titular_id,

            TRIM(
              COALESCE(
                titular.nombre,
                ''
              )
              || ' ' ||
              COALESCE(
                titular.apellido,
                ''
              )
            )
              AS vendedor_titular,

            reemplazo.id
              AS reemplazo_id,

            reemplazo.vendedor_reemplazo_id,

            TRIM(
              COALESCE(
                vendedor_reemplazo.nombre,
                ''
              )
              || ' ' ||
              COALESCE(
                vendedor_reemplazo.apellido,
                ''
              )
            )
              AS vendedor_reemplazo,

            reemplazo.fecha_desde,

            reemplazo.fecha_hasta,

            reemplazo.motivo,

            COALESCE(
              reemplazo.vendedor_reemplazo_id,
              r.vendedor_id
            )
              AS vendedor_efectivo_id,

            CASE

              WHEN reemplazo.id IS NOT NULL
              THEN
                TRIM(
                  COALESCE(
                    vendedor_reemplazo.nombre,
                    ''
                  )
                  || ' ' ||
                  COALESCE(
                    vendedor_reemplazo.apellido,
                    ''
                  )
                )

              ELSE
                TRIM(
                  COALESCE(
                    titular.nombre,
                    ''
                  )
                  || ' ' ||
                  COALESCE(
                    titular.apellido,
                    ''
                  )
                )

            END
              AS vendedor_efectivo,

            CASE

              WHEN reemplazo.id IS NOT NULL
              THEN 'REEMPLAZO'

              ELSE 'TITULAR'

            END
              AS origen_vendedor

          FROM rutas r

          LEFT JOIN usuarios titular
            ON titular.id =
               r.vendedor_id

          LEFT JOIN LATERAL (

            SELECT
              rr.*

            FROM reemplazos_ruta rr

            WHERE
              rr.ruta_id = r.id

              AND rr.activo = true

              AND
              COALESCE(
                $2::date,
                CURRENT_DATE
              )
              BETWEEN
                rr.fecha_desde
              AND
                rr.fecha_hasta

            ORDER BY
              rr.created_at DESC

            LIMIT 1

          ) reemplazo
            ON true

          LEFT JOIN usuarios
            vendedor_reemplazo

            ON vendedor_reemplazo.id =
               reemplazo.vendedor_reemplazo_id

          WHERE
            r.id = $1

            AND r.activo = true

          LIMIT 1
          `,
          [
            ruta_id,
            fechaConsulta
          ]
        );

      if (
        rutaResult.rows.length === 0
      ) {
        return res.status(404).json({
          error:
            "Ruta no encontrada"
        });
      }

      const ruta =
        rutaResult.rows[0];

      /*
      =================================
      PLAN DE TRABAJO TRADE MARKETING
      =================================
      Para rutas cuyo vendedor efectivo es TRADE_MARKETING,
      el plan sale de trade_visit_plan y no de la ruta
      comercial original del cliente.
      */

      const rolRutaResult = await db.query(
        `
          SELECT rol
          FROM usuarios
          WHERE id = $1
          LIMIT 1
        `,
        [ruta.vendedor_efectivo_id]
      );

      const rolRuta =
        String(
          rolRutaResult.rows[0]?.rol || ""
        ).trim().toUpperCase();

      if (rolRuta === "TRADE_MARKETING") {

        const tradeResult = await db.query(
          `
            WITH parametros AS (
              SELECT
                COALESCE(
                  $2::date,
                  CURRENT_DATE
                ) AS fecha_consulta
            ),

            programados_trade AS (
              SELECT DISTINCT
                tvp.cliente_id,
                tvp.semana AS semana_trade,
                tvp.frecuencia_id,
                tvp.ruta_trade_id
              FROM trade_visit_plan tvp
              INNER JOIN frecuencias fr_trade
                ON fr_trade.id = tvp.frecuencia_id
              CROSS JOIN parametros p
              WHERE tvp.ruta_trade_id = $1
                AND tvp.trade_id = $3
                AND tvp.activo = true
                AND tvp.semana =
                  (
                    ((EXTRACT(DAY FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END))::int - 1) / 7) + 1
                  )
                AND (
                  (
                    EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)) = 1
                    AND fr_trade.lunes = true
                  )
                  OR (
                    EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)) = 2
                    AND fr_trade.martes = true
                  )
                  OR (
                    EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)) = 3
                    AND fr_trade.miercoles = true
                  )
                  OR (
                    EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)) = 4
                    AND fr_trade.jueves = true
                  )
                  OR (
                    EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)) = 5
                    AND fr_trade.viernes = true
                  )
                  OR (
                    EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)) = 6
                    AND fr_trade.sabado = true
                  )
                )
            ),

            visitas_trade AS (
              SELECT
                v.cliente_id,
                MIN(v.hora_llegada) AS hora_llegada,
                MAX(v.hora_salida) AS hora_salida,
                SUM(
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
                    )::int
                  )
                  ELSE GREATEST(
                    0,
                    EXTRACT(
                      EPOCH FROM (
                        v.hora_salida - v.hora_llegada
                      )
                    )::int
                  )
                END
              )::int AS permanencia_segundos,
                COUNT(*)::int AS cantidad_visitas,
                JSON_AGG(
                  JSON_BUILD_OBJECT(
                    'hora_llegada', v.hora_llegada,
                    'hora_salida', v.hora_salida,
                    'permanencia_segundos',
                      CASE
                        WHEN v.hora_llegada IS NULL THEN 0
                        WHEN v.hora_salida IS NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (NOW() - v.hora_llegada))::int)
                        ELSE GREATEST(0, EXTRACT(EPOCH FROM (v.hora_salida - v.hora_llegada))::int)
                      END
                  ) ORDER BY v.hora_llegada
                ) AS detalle_visitas,
                STRING_AGG(
                  DISTINCT TRIM(
                    COALESCE(uv.nombre, '') ||
                    ' ' ||
                    COALESCE(uv.apellido, '')
                  ),
                  ', '
                ) AS vendedores_visita
              FROM visitas v
              LEFT JOIN usuarios uv
                ON uv.id = v.vendedor_id
              CROSS JOIN parametros p
              WHERE v.vendedor_id = $3
                AND v.fecha = p.fecha_consulta
              GROUP BY v.cliente_id
            ),

            universo AS (
              SELECT cliente_id
              FROM programados_trade

              UNION

              SELECT cliente_id
              FROM visitas_trade
            )

            SELECT
              c.id,
              c.codigo_cliente,
              c.nombre,
              c.direccion,
              c.localidad,
              c.latitud,
              c.longitud,
              c.radio_geocerca,

              ca.nombre AS canal,

              fr_trade.nombre AS frecuencia,

              c.es_ejecucion
                AS programa_ejecucion,

              c.semana_ejecucion,

              true AS programa_trade,

              pt.semana_trade,

              r_trade.nombre AS ruta,

              (pt.cliente_id IS NOT NULL)
                AS programado,

              (vt.cliente_id IS NOT NULL)
                AS visitado,

              false AS es_ejecucion,

              NULL::text AS motivo_ejecucion,

              vt.hora_llegada,
              vt.hora_salida,

              COALESCE(
                vt.permanencia_segundos,
                0
              )::int AS permanencia_segundos,

              COALESCE(
                vt.cantidad_visitas,
                0
              )::int AS cantidad_visitas,

              COALESCE(vt.detalle_visitas, '[]'::json) AS detalle_visitas,

              vt.vendedores_visita,

              CASE
                WHEN c.latitud IS NULL
                  OR c.longitud IS NULL
                  OR c.latitud = 0
                  OR c.longitud = 0
                THEN false
                ELSE true
              END AS tiene_coordenadas

            FROM universo u

            INNER JOIN clientes c
              ON c.id = u.cliente_id

            LEFT JOIN programados_trade pt
              ON pt.cliente_id = c.id

            LEFT JOIN visitas_trade vt
              ON vt.cliente_id = c.id

            LEFT JOIN canales ca
              ON ca.id = c.canal_id

            LEFT JOIN frecuencias fr_trade
              ON fr_trade.id = pt.frecuencia_id

            LEFT JOIN rutas r_trade
              ON r_trade.id = pt.ruta_trade_id

            WHERE c.deleted_at IS NULL

            ORDER BY
              CASE
                WHEN vt.cliente_id IS NOT NULL
                THEN 1
                ELSE 0
              END,
              c.nombre ASC
          `,
          [
            ruta_id,
            fechaConsulta,
            ruta.vendedor_efectivo_id
          ]
        );

        const clientesTrade =
          tradeResult.rows;

        const programadosTrade =
          clientesTrade.filter(
            cliente => cliente.programado
          ).length;

        const visitadosTrade =
          clientesTrade.filter(
            cliente =>
              cliente.programado &&
              cliente.visitado
          ).length;

        const pendientesTrade =
          clientesTrade.filter(
            cliente =>
              cliente.programado &&
              !cliente.visitado
          ).length;

        const sinCoordenadasTrade =
          clientesTrade.filter(
            cliente =>
              cliente.programado &&
              !cliente.tiene_coordenadas
          ).length;

        const noProgramadosVisitadosTrade =
          clientesTrade.filter(
            cliente =>
              !cliente.programado &&
              cliente.visitado
          ).length;

        const permanenciaTotalTrade =
          clientesTrade.reduce(
            (acumulado, cliente) =>
              acumulado +
              Number(
                cliente.permanencia_segundos || 0
              ),
            0
          );

        const coberturaTrade =
          programadosTrade > 0
            ? Math.round(
                (
                  visitadosTrade /
                  programadosTrade
                ) * 100
              )
            : 0;

        return res.json({
          fecha:
            fechaConsulta ||
            new Date()
              .toISOString()
              .slice(0, 10),

          ruta,

          resumen: {
            total: programadosTrade,
            programados: programadosTrade,
            visitados: visitadosTrade,
            pendientes: pendientesTrade,
            sin_coordenadas:
              sinCoordenadasTrade,
            no_programados_visitados:
              noProgramadosVisitadosTrade,
            permanencia_total_segundos:
              permanenciaTotalTrade,
            cobertura_porcentaje:
              coberturaTrade
          },

          clientes:
            clientesTrade
        });
      }

      /*
      =================================
      CLIENTES PROGRAMADOS DE LA RUTA
      =================================
      */

      const result =
        await db.query(
          `
          WITH parametros AS (

            SELECT
              COALESCE(
                $2::date,
                CURRENT_DATE
              )
                AS fecha_consulta

          ),

          programados AS (

            SELECT DISTINCT ON (asig.cliente_id)

              asig.cliente_id,
              asig.frecuencia_id,
              asig.ruta_id,
              asig.modalidad

            FROM clientes_asignaciones asig

            INNER JOIN clientes c
              ON c.id = asig.cliente_id

            LEFT JOIN frecuencias fr
              ON fr.id =
                 asig.frecuencia_id

            CROSS JOIN parametros p

            WHERE

              c.deleted_at IS NULL

              AND c.activo = true

              AND asig.activo = true
 AND ${rotacionVisitaSEC.sql('asig',"(CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)")}

              AND asig.ruta_id = $1

              AND (
                c.es_ejecucion = false

                OR (
                  c.es_ejecucion = true
                  AND (COALESCE((to_jsonb(c)->>'ejecucion_semanal')::boolean,false) OR c.semana_ejecucion = (
                      ((EXTRACT(DAY FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END))::int - 1) / 7) + 1
                    ))
                )
              )

              AND (

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)
                  ) = 1

                  AND fr.lunes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)
                  ) = 2

                  AND fr.martes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)
                  ) = 3

                  AND fr.miercoles = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)
                  ) = 4

                  AND fr.jueves = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)
                  ) = 5

                  AND fr.viernes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((p.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((p.fecha_consulta)::date,($3)::uuid,(asig.ruta_id)::uuid) ELSE ((p.fecha_consulta)::date)::date END)
                  ) = 6

                  AND fr.sabado = true
                )

              )

          ),

          visitas_dia AS (

            SELECT

              v.cliente_id,

              MIN(
                v.hora_llegada
              )
                AS hora_llegada,

              MAX(
                v.hora_salida
              )
                AS hora_salida,

              SUM(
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
                    )::int
                  )
                  ELSE GREATEST(
                    0,
                    EXTRACT(
                      EPOCH FROM (
                        v.hora_salida - v.hora_llegada
                      )
                    )::int
                  )
                END
              )::int AS permanencia_segundos,

              COUNT(*)::int
                AS cantidad_visitas,

              JSON_AGG(
                JSON_BUILD_OBJECT(
                  'hora_llegada', v.hora_llegada,
                  'hora_salida', v.hora_salida,
                  'permanencia_segundos',
                    CASE
                      WHEN v.hora_llegada IS NULL THEN 0
                      WHEN v.hora_salida IS NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (NOW() - v.hora_llegada))::int)
                      ELSE GREATEST(0, EXTRACT(EPOCH FROM (v.hora_salida - v.hora_llegada))::int)
                    END
                ) ORDER BY v.hora_llegada
              ) AS detalle_visitas,

              STRING_AGG(

                DISTINCT

                TRIM(
                  COALESCE(
                    usuario_visita.nombre,
                    ''
                  )
                  || ' ' ||
                  COALESCE(
                    usuario_visita.apellido,
                    ''
                  )
                ),

                ', '

              )
                AS vendedores_visita

            FROM visitas v

            LEFT JOIN usuarios
              usuario_visita

              ON usuario_visita.id =
                 v.vendedor_id

            CROSS JOIN parametros p

            WHERE

              v.fecha =
                p.fecha_consulta

              AND v.vendedor_id = $3

              AND EXISTS (
                SELECT 1
                FROM clientes_asignaciones asig_visita
                WHERE asig_visita.cliente_id = v.cliente_id
                  AND asig_visita.ruta_id = $1
                  AND asig_visita.activo = true
              )

            GROUP BY
              v.cliente_id

          ),

           ejecuciones_dia AS (

            SELECT DISTINCT
              ced.cliente_id,
              ced.motivo

            FROM clientes_extra_dia ced

            INNER JOIN clientes c
              ON c.id = ced.cliente_id

            CROSS JOIN parametros p

            WHERE
              ced.fecha = p.fecha_consulta

              AND ced.activo = true

              AND c.deleted_at IS NULL

              AND c.activo = true

              AND ced.ruta_id = $1

          ),

          universo AS (

            SELECT
              cliente_id

            FROM programados

            UNION

            SELECT
              cliente_id

            FROM visitas_dia

            UNION

            SELECT
              cliente_id

            FROM ejecuciones_dia

          )

          SELECT

            c.id,

            c.codigo_cliente,

            c.nombre,

            c.direccion,

            c.localidad,

            c.latitud,

            c.longitud,

            c.radio_geocerca,

            ca.nombre
              AS canal,

            fr.nombre
              AS frecuencia,

            c.es_ejecucion
              AS programa_ejecucion,

            c.semana_ejecucion,

            r.nombre
              AS ruta,

            programados.modalidad,

            (
              programados.cliente_id
              IS NOT NULL
            )
              AS programado,

            (
              visitas_dia.cliente_id
              IS NOT NULL
            )
              AS visitado,

            (
              ejecuciones_dia.cliente_id
              IS NOT NULL
            )
              AS es_ejecucion,

            ejecuciones_dia.motivo
              AS motivo_ejecucion,

            visitas_dia.hora_llegada,

            visitas_dia.hora_salida,

            COALESCE(
              visitas_dia.permanencia_segundos,
              0
            )::int
              AS permanencia_segundos,

            COALESCE(
              visitas_dia.cantidad_visitas,
              0
            )::int
              AS cantidad_visitas,

            COALESCE(visitas_dia.detalle_visitas, '[]'::json) AS detalle_visitas,

            visitas_dia.vendedores_visita,

            CASE

              WHEN
                c.latitud IS NULL

                OR c.longitud IS NULL

                OR c.latitud = 0

                OR c.longitud = 0

              THEN false

              ELSE true

            END
              AS tiene_coordenadas

          FROM universo

          INNER JOIN clientes c

            ON c.id =
               universo.cliente_id

          LEFT JOIN programados

            ON programados.cliente_id =
               c.id

           LEFT JOIN visitas_dia

            ON visitas_dia.cliente_id =
               c.id

          LEFT JOIN ejecuciones_dia

            ON ejecuciones_dia.cliente_id =
               c.id

          LEFT JOIN canales ca

            ON ca.id =
               c.canal_id

          LEFT JOIN frecuencias fr

            ON fr.id =
               programados.frecuencia_id

          LEFT JOIN rutas r

            ON r.id =
               programados.ruta_id

          WHERE
            c.deleted_at IS NULL

          ORDER BY

            CASE

              WHEN
                visitas_dia.cliente_id
                IS NOT NULL

              THEN 1

              ELSE 0

            END,

            c.nombre ASC
          `,
          [
            ruta_id,
            fechaConsulta,
            ruta.vendedor_efectivo_id
          ]
        );

      const clientes =
        result.rows;

      /*
      =================================
      RESUMEN
      =================================
      */

      const programados =
        clientes.filter(
          function(cliente) {
            return cliente.programado;
          }
        ).length;

      const visitados =
        clientes.filter(
          function(cliente) {
            return (
              cliente.programado &&
              cliente.visitado
            );
          }
        ).length;

      const pendientes =
        clientes.filter(
          function(cliente) {
            return (
              cliente.programado &&
              !cliente.visitado
            );
          }
        ).length;

      const sinCoordenadas =
        clientes.filter(
          function(cliente) {
            return (
              cliente.programado &&
              !cliente.tiene_coordenadas
            );
          }
        ).length;

      const noProgramadosVisitados =
        clientes.filter(
          function(cliente) {
            return (
              !cliente.programado &&
              cliente.visitado
            );
          }
        ).length;

      const permanenciaTotal =
        clientes.reduce(
          function(
            acumulado,
            cliente
          ) {

            return (
              acumulado +
              Number(
                cliente
                  .permanencia_segundos
                || 0
              )
            );

          },
          0
        );

      let cobertura = 0;

      if (programados > 0) {

        cobertura =
          Math.round(
            (
              visitados /
              programados
            )
            * 100
          );

      }

      /*
      =================================
      RESPUESTA
      =================================
      */

      res.json({

        fecha:
          fechaConsulta ||
          new Date()
            .toISOString()
            .slice(0, 10),

        ruta: ruta,

        resumen: {

          total:
            programados,

          programados:
            programados,

          visitados:
            visitados,

          pendientes:
            pendientes,

          sin_coordenadas:
            sinCoordenadas,

          no_programados_visitados:
            noProgramadosVisitados,

          permanencia_total_segundos:
            permanenciaTotal,

          cobertura_porcentaje:
            cobertura

        },

        clientes:
          clientes

      });

    } catch (error) {

      console.error(
        "ERROR PLAN DE TRABAJO POR RUTA:",
        error
      );

      res.status(500).json({

        error:
          "Error al obtener el plan de trabajo por ruta",

        detalle:
          error.message

      });

    }
  }
);

/*
=================================
PLAN DE TRABAJO POR VENDEDOR Y FECHA
=================================
*/

router.get(
  "/plan-trabajo/:vendedor_id",
  async (req, res) => {
    try {
      const { vendedor_id } = req.params;
      const fecha = String(req.query.fecha || "").trim();

      if (fecha && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
        return res.status(400).json({
          error: "La fecha debe tener formato AAAA-MM-DD"
        });
      }

      const fechaConsulta = fecha || null;

      const vendedorResult = await db.query(
        `
        SELECT
          id,
          TRIM(
            COALESCE(nombre, '') || ' ' || COALESCE(apellido, '')
          ) AS vendedor
        FROM usuarios
        WHERE id = $1
          AND rol = 'VENDEDOR'
        LIMIT 1
        `,
        [vendedor_id]
      );

      if (vendedorResult.rows.length === 0) {
        return res.status(404).json({ error: "Vendedor no encontrado" });
      }

      const result = await db.query(
        `
        WITH parametros AS (
          SELECT COALESCE($2::date, CURRENT_DATE) AS fecha_consulta
        ),

        rutas_efectivas AS (
          SELECT
            r.id AS ruta_id,
            COALESCE(
              reemplazo.vendedor_reemplazo_id,
              r.vendedor_id
            ) AS vendedor_efectivo_id
          FROM rutas r
          CROSS JOIN parametros par
          LEFT JOIN LATERAL (
            SELECT
              rr.vendedor_reemplazo_id
            FROM reemplazos_ruta rr
            WHERE rr.ruta_id = r.id
              AND rr.activo = true
              AND par.fecha_consulta
                  BETWEEN rr.fecha_desde
                      AND rr.fecha_hasta
            ORDER BY rr.created_at DESC
            LIMIT 1
          ) reemplazo
            ON true
          WHERE r.activo = true
        ),

        programados AS (
          SELECT DISTINCT ON (asig.cliente_id)
            asig.cliente_id,
            asig.frecuencia_id,
            asig.ruta_id,
            asig.modalidad
          FROM clientes_asignaciones asig

          INNER JOIN clientes c
            ON c.id = asig.cliente_id

          INNER JOIN modalidades_atencion ma
            ON ma.codigo = asig.modalidad
           AND ma.activo = true
           -- Ejecución cambia la semana de visita, no la modalidad autorizada.
           AND ma.enviar_apk = true

          LEFT JOIN rutas r
            ON r.id = asig.ruta_id
           AND r.activo = true

          LEFT JOIN rutas_efectivas re
            ON re.ruta_id = asig.ruta_id

          LEFT JOIN frecuencias fr
            ON fr.id = asig.frecuencia_id

          CROSS JOIN parametros par

          WHERE c.deleted_at IS NULL
            AND c.activo = true
            AND asig.activo = true
 AND ${rotacionVisitaSEC.sql('asig',"(CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END)")}

            AND (
              (
                asig.ruta_id IS NOT NULL
                AND r.tipo_atencion = 'PRESENCIAL'
                AND re.vendedor_efectivo_id = $1
              )
              OR
              (
                asig.ruta_id IS NULL
                AND asig.vendedor_id = $1
              )
            )

            AND (
              c.es_ejecucion = false
              OR (
                c.es_ejecucion = true
                AND (COALESCE((to_jsonb(c)->>'ejecucion_semanal')::boolean,false) OR c.semana_ejecucion = (((EXTRACT(DAY FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END))::int - 1) / 7) + 1))
              )
            )

            AND (
              (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END)) = 1 AND fr.lunes = true)
              OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END)) = 2 AND fr.martes = true)
              OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END)) = 3 AND fr.miercoles = true)
              OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END)) = 4 AND fr.jueves = true)
              OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END)) = 5 AND fr.viernes = true)
              OR (EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((par.fecha_consulta)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((par.fecha_consulta)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((par.fecha_consulta)::date)::date END)) = 6 AND fr.sabado = true)
            )

          ORDER BY
            asig.cliente_id,
            asig.updated_at DESC,
            asig.created_at DESC
        ),

        visitas_dia AS (
          SELECT
            v.cliente_id,
            MIN(v.hora_llegada) AS hora_llegada,
            MAX(v.hora_salida) AS hora_salida,
            SUM(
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
                  )::int
                )
                ELSE GREATEST(
                  0,
                  EXTRACT(
                    EPOCH FROM (
                      v.hora_salida - v.hora_llegada
                    )
                  )::int
                )
              END
            )::int AS permanencia_segundos,
            COUNT(*)::int AS cantidad_visitas,

            JSON_AGG(
              JSON_BUILD_OBJECT(
                'hora_llegada', v.hora_llegada,
                'hora_salida', v.hora_salida,
                'permanencia_segundos',
                CASE
                  WHEN v.hora_llegada IS NULL THEN 0
                  WHEN v.hora_salida IS NULL THEN GREATEST(0, EXTRACT(EPOCH FROM (NOW() - v.hora_llegada))::int)
                  ELSE GREATEST(0, EXTRACT(EPOCH FROM (v.hora_salida - v.hora_llegada))::int)
                END
              ) ORDER BY v.hora_llegada
            ) AS detalle_visitas
          FROM visitas v
          CROSS JOIN parametros par
          WHERE v.vendedor_id = $1
            AND v.fecha = par.fecha_consulta
          GROUP BY v.cliente_id
        ),

        ejecuciones_dia AS (
          SELECT DISTINCT
            ced.cliente_id,
            ced.motivo
          FROM clientes_extra_dia ced
          CROSS JOIN parametros par
          WHERE ced.vendedor_id = $1
            AND ced.fecha = par.fecha_consulta
            AND ced.activo = true
        ),

        universo AS (
          SELECT cliente_id FROM programados

          UNION

          SELECT cliente_id FROM visitas_dia

          UNION

          SELECT cliente_id FROM ejecuciones_dia
        )

        SELECT
          c.id,
          c.codigo_cliente,
          c.nombre,
          c.direccion,
          c.localidad,
          c.latitud,
          c.longitud,
          c.radio_geocerca,
          ca.nombre AS canal,
          fr.nombre AS frecuencia,
          c.es_ejecucion AS programa_ejecucion,
          c.semana_ejecucion,
          r.nombre AS ruta,
          p.modalidad,

          (p.cliente_id IS NOT NULL) AS programado,

          (vd.cliente_id IS NOT NULL) AS visitado,

          (ed.cliente_id IS NOT NULL) AS es_ejecucion,

          ed.motivo AS motivo_ejecucion,

          vd.hora_llegada,
          vd.hora_salida,
          COALESCE(vd.permanencia_segundos, 0)::int AS permanencia_segundos,
          COALESCE(vd.cantidad_visitas, 0)::int AS cantidad_visitas,
          COALESCE(vd.detalle_visitas, '[]'::json) AS detalle_visitas,

          CASE
            WHEN c.latitud IS NULL OR c.longitud IS NULL
              OR c.latitud = 0 OR c.longitud = 0
            THEN false
            ELSE true
          END AS tiene_coordenadas

        FROM universo u

        INNER JOIN clientes c
          ON c.id = u.cliente_id

        LEFT JOIN programados p
          ON p.cliente_id = c.id

        LEFT JOIN visitas_dia vd
          ON vd.cliente_id = c.id

        LEFT JOIN ejecuciones_dia ed
          ON ed.cliente_id = c.id

        LEFT JOIN canales ca
          ON ca.id = c.canal_id

        LEFT JOIN frecuencias fr
          ON fr.id = p.frecuencia_id

        LEFT JOIN rutas r
          ON r.id = p.ruta_id

        WHERE c.deleted_at IS NULL

        ORDER BY
          CASE WHEN vd.cliente_id IS NOT NULL THEN 1 ELSE 0 END,
          c.nombre ASC
        `,
        [vendedor_id, fechaConsulta]
      );

      const clientes = result.rows;
      const total = clientes.filter(c => c.programado).length;
      const visitados = clientes.filter(c => c.programado && c.visitado).length;
      const pendientes = clientes.filter(c => c.programado && !c.visitado).length;
      const sinCoordenadas = clientes.filter(c => c.programado && !c.tiene_coordenadas).length;
      const noProgramadosVisitados = clientes.filter(c => !c.programado && c.visitado).length;
      const permanenciaTotal = clientes.reduce(
        (acumulado, c) => acumulado + Number(c.permanencia_segundos || 0),
        0
      );
      const cobertura = total > 0 ? Math.round((visitados / total) * 100) : 0;

      res.json({
        fecha: fechaConsulta || new Date().toISOString().slice(0, 10),
        vendedor: vendedorResult.rows[0],
        resumen: {
          total,
          visitados,
          pendientes,
          sin_coordenadas: sinCoordenadas,
          no_programados_visitados: noProgramadosVisitados,
          permanencia_total_segundos: permanenciaTotal,
          cobertura_porcentaje: cobertura
        },
        clientes
      });
    } catch (error) {
      console.error("ERROR PLAN DE TRABAJO:", error);
      res.status(500).json({
        error: "Error al obtener el plan de trabajo",
        detalle: error.message
      });
    }
  }
);

/*
=================================
CLIENTES DEL VENDEDOR HOY
INCLUYE REEMPLAZOS DE RUTA
=================================
*/

router.get(
  "/vendedor/:vendedor_id/hoy",
  async (req, res) => {
    try {

      const { vendedor_id } = req.params;

      /*
      =================================
      TIPO DE USUARIO
      =================================
      Si es TRADE_MARKETING, el plan se
      toma de trade_visit_plan.
      Para el vendedor normal se conserva
      exactamente la lógica existente.
      =================================
      */

      const usuarioResult = await db.query(
        `
          SELECT
            id,
            rol
          FROM usuarios
          WHERE id = $1
          LIMIT 1
        `,
        [vendedor_id]
      );

      if (usuarioResult.rows.length === 0) {
        return res.status(404).json({
          error: "Usuario no encontrado"
        });
      }

      const rolUsuario =
        String(
          usuarioResult.rows[0].rol || ""
        ).trim().toUpperCase();

      /*
      =================================
      TRADE MARKETING
      =================================
      - usa trade_visit_plan
      - respeta semana 1..5
      - respeta la frecuencia del plan Trade
      - NO modifica ruta/vendedor comercial
      - devuelve ruta Trade como "ruta"
        para que la APK pueda trabajar con
        Ruta 40 / 41
      =================================
      */

      /*
      =================================
      TRADE COMO REEMPLAZO COMERCIAL
      =================================
      Si un usuario Trade tiene hoy un
      reemplazo de ruta vigente, no carga
      su recorrido Trade. Continúa por la
      lógica normal de rutas efectivas.
      */

      let tieneReemplazoComercial = false;

      if (rolUsuario === "TRADE_MARKETING") {

        const reemplazoComercialResult =
          await db.query(
            `
              SELECT rr.id
              FROM reemplazos_ruta rr
              INNER JOIN rutas r
                ON r.id = rr.ruta_id
              WHERE rr.vendedor_reemplazo_id = $1
                AND rr.activo = true
                AND r.activo = true
                AND CURRENT_DATE
                    BETWEEN rr.fecha_desde
                        AND rr.fecha_hasta
              LIMIT 1
            `,
            [vendedor_id]
          );

        tieneReemplazoComercial =
          reemplazoComercialResult.rows.length > 0;
      }

      if (
        rolUsuario === "TRADE_MARKETING" &&
        !tieneReemplazoComercial
      ) {

        const result = await db.query(
          `
            SELECT DISTINCT

              c.id,
              c.codigo_cliente,
              c.nombre,
              c.direccion,
              c.localidad,
              c.latitud,
              c.longitud,
              c.radio_geocerca,
              c.categoria,

              ca.nombre AS canal,

              fr_trade.nombre
                AS frecuencia,

              c.es_ejecucion
                AS programa_ejecucion,

              c.semana_ejecucion,

              r_trade.nombre
                AS ruta,

              tvp.trade_id
                AS vendedor_id,

              TRIM(
                COALESCE(u_trade.nombre, '') ||
                ' ' ||
                COALESCE(u_trade.apellido, '')
              ) AS vendedor,

              true
                AS programa_trade,

              tvp.semana
                AS semana_trade,

              tvp.ruta_trade_id,

              r_comercial.nombre
                AS ruta_comercial

            FROM trade_visit_plan tvp

            INNER JOIN clientes c
              ON c.id = tvp.cliente_id

            INNER JOIN usuarios u_trade
              ON u_trade.id = tvp.trade_id

            LEFT JOIN rutas r_trade
              ON r_trade.id = tvp.ruta_trade_id

            LEFT JOIN frecuencias fr_trade
              ON fr_trade.id = tvp.frecuencia_id

            LEFT JOIN canales ca
              ON ca.id = c.canal_id

            LEFT JOIN rutas r_comercial
              ON r_comercial.id = c.ruta_id

            WHERE tvp.trade_id = $1

              AND tvp.activo = true

              AND c.deleted_at IS NULL

              AND c.activo = true

              AND tvp.semana =
                (
                  (
                    EXTRACT(DAY FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                    )::int - 1
                  ) / 7
                ) + 1

              AND (

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 1
                  AND fr_trade.lunes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 2
                  AND fr_trade.martes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 3
                  AND fr_trade.miercoles = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 4
                  AND fr_trade.jueves = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 5
                  AND fr_trade.viernes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(tvp.ruta_trade_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 6
                  AND fr_trade.sabado = true
                )

              )

            ORDER BY
              c.nombre ASC
          `,
          [vendedor_id]
        );

        return res.json(
          result.rows
        );
      }

      /*
      =================================
      VENDEDOR NORMAL
      INCLUYE REEMPLAZOS DE RUTA
      USA ASIGNACIONES COMERCIALES
      + TIPO DE RUTA
      + CONFIGURACION DINAMICA APK
      =================================
      */

      const result = await db.query(
        `
          WITH rutas_efectivas AS (

            SELECT
              r.id AS ruta_id,

              COALESCE(
                reemplazo.vendedor_reemplazo_id,
                r.vendedor_id
              ) AS vendedor_efectivo_id

            FROM rutas r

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

            ) reemplazo
              ON true

            WHERE r.activo = true
          ),

          asignaciones_apk AS (

            SELECT DISTINCT ON (asig.cliente_id)

              asig.cliente_id,
              asig.frecuencia_id,
              asig.ruta_id,
              asig.vendedor_id
                AS vendedor_asignado_id,
              asig.modalidad,

              r.nombre
                AS ruta,

              COALESCE(
                re.vendedor_efectivo_id,
                asig.vendedor_id
              ) AS vendedor_efectivo_id,

              fr.nombre
                AS frecuencia

            FROM clientes_asignaciones asig

            INNER JOIN clientes c_apk
              ON c_apk.id = asig.cliente_id
             AND c_apk.deleted_at IS NULL
             AND c_apk.activo = true

            INNER JOIN modalidades_atencion ma
              ON ma.codigo = asig.modalidad
             AND ma.activo = true
             -- Ejecución no habilita Televentas en una ruta presencial.
             AND ma.enviar_apk = true

            LEFT JOIN rutas r
              ON r.id = asig.ruta_id
             AND r.activo = true

            LEFT JOIN rutas_efectivas re
              ON re.ruta_id = asig.ruta_id

            LEFT JOIN frecuencias fr
              ON fr.id = asig.frecuencia_id

            WHERE asig.activo = true
 AND ${rotacionVisitaSEC.sql('asig',"(CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)")}

              AND (

                (
                  asig.ruta_id IS NOT NULL
                  AND r.tipo_atencion = 'PRESENCIAL'
                  AND re.vendedor_efectivo_id = $1
                )

                OR

                (
                  asig.ruta_id IS NULL
                  AND asig.vendedor_id = $1
                )

              )

              AND (

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 1
                  AND fr.lunes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 2
                  AND fr.martes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 3
                  AND fr.miercoles = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 4
                  AND fr.jueves = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 5
                  AND fr.viernes = true
                )

                OR

                (
                  EXTRACT(ISODOW FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(asig.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END)
                  ) = 6
                  AND fr.sabado = true
                )

              )

            ORDER BY
              asig.cliente_id,
              asig.updated_at DESC,
              asig.created_at DESC
          )

          SELECT

            c.id,
            c.codigo_cliente,
            c.nombre,
            c.direccion,
            c.localidad,
            c.latitud,
            c.longitud,
            c.radio_geocerca,
            c.categoria,

            ca.nombre AS canal,

            a.frecuencia,

            c.es_ejecucion
              AS programa_ejecucion,

            c.semana_ejecucion,

            a.ruta,

            a.vendedor_efectivo_id
              AS vendedor_id,

            CASE

              WHEN u_efectivo.id IS NOT NULL
              THEN TRIM(
                COALESCE(u_efectivo.nombre, '') ||
                ' ' ||
                COALESCE(u_efectivo.apellido, '')
              )

              ELSE NULL

            END AS vendedor,

            false
              AS programa_trade,

            NULL::int
              AS semana_trade,

            NULL::uuid
              AS ruta_trade_id,

            a.ruta
              AS ruta_comercial,

            a.modalidad

          FROM asignaciones_apk a

          INNER JOIN clientes c
            ON c.id = a.cliente_id

          LEFT JOIN canales ca
            ON ca.id = c.canal_id

          LEFT JOIN usuarios u_efectivo
            ON u_efectivo.id =
               a.vendedor_efectivo_id

          WHERE c.deleted_at IS NULL
            AND c.activo = true

            AND (
              c.es_ejecucion = false

              OR (
                c.es_ejecucion = true
                AND (COALESCE((to_jsonb(c)->>'ejecucion_semanal')::boolean,false) OR c.semana_ejecucion = (
                    ((EXTRACT(DAY FROM (CASE WHEN EXISTS(SELECT 1 FROM public.sec_agenda_excepciones sec_ex WHERE sec_ex.empresa_id=public.sec_empresa_datos_actual() AND sec_ex.fecha_operativa=((CURRENT_DATE)::date)::date AND sec_ex.activo) THEN public.sec_fecha_agenda_comercial((CURRENT_DATE)::date,($1)::uuid,(a.ruta_id)::uuid) ELSE ((CURRENT_DATE)::date)::date END))::int - 1) / 7) + 1
                  ))
              )
            )

          ORDER BY
            c.nombre ASC
        `,
        [vendedor_id]
      );

      res.json(
        result.rows
      );

    } catch (error) {

      console.error(
        "ERROR CLIENTES VENDEDOR HOY:",
        error
      );

      res.status(500).json({
        error:
          "Error al obtener clientes del vendedor",

        detalle:
          error.message
      });

    }
  }
);

/*
=================================
CREAR CLIENTE
=================================
*/

router.post("/", async (req, res) => {
  const client = await db.connect();
  try {
    const {
      codigo_cliente,
      nombre,
      direccion,
      localidad,
      latitud,
      longitud,
      radio_geocerca,
      canal_id,
      frecuencia_id,
      vendedor_id,
      ruta_id,
      categoria
    } = req.body;

    if (
      !nombre ||
      !String(nombre).trim()
    ) {
      return res.status(400).json({
        error:
          "Falta dato obligatorio: nombre"
      });
    }

    const coordenadas =
      normalizarCoordenadas(
        latitud,
        longitud
      );

    const radio =
      normalizarNumero(
        radio_geocerca
      ) || 30;

    await client.query("BEGIN");

    const result =
      await client.query(
        `
        INSERT INTO clientes (
          codigo_cliente,
          nombre,
          direccion,
          localidad,
          latitud,
          longitud,
          radio_geocerca,
          canal_id,
          frecuencia_id,
          vendedor_id,
          ruta_id,
          categoria,
          activo
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          $11,
          $12,
          true
        )
        RETURNING *
        `,
        [
          codigo_cliente || null,
          String(nombre).trim(),
          direccion || null,
          localidad || null,
          coordenadas.latitud,
          coordenadas.longitud,
          radio,
          canal_id || null,
          frecuencia_id || null,
          vendedor_id || null,
          ruta_id || null,
          categoria || null
        ]
      );

    const clienteCreado = result.rows[0];

    if (ruta_id || vendedor_id || frecuencia_id) {
      await client.query(
        `
        INSERT INTO clientes_asignaciones (
          cliente_id, modalidad, ruta_id, vendedor_id, frecuencia_id, activo
        )
        VALUES ($1, 'PR', $2, $3, $4, true)
        `,
        [
          clienteCreado.id,
          ruta_id || null,
          vendedor_id || null,
          frecuencia_id || null
        ]
      );
    }

    await client.query("COMMIT");

    res.status(201).json({
      mensaje:
        "Cliente creado correctamente",

      cliente:
        clienteCreado
    });

  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}

    console.error(
      "ERROR CREANDO CLIENTE:",
      error
    );

    res.status(500).json({
      error:
        "Error al crear cliente",

      detalle:
        error.message
    });
  } finally {
    client.release();
  }
});

/*
=================================
EXPORTAR PADRON ACTUALIZADO CSV
=================================
*/

router.get(
  "/exportar/csv",
  async (req, res) => {
    try {

      const result = await db.query(`
        SELECT
          c.codigo_cliente,
          c.nombre,
          c.direccion,
          c.localidad,
          c.latitud,
          c.longitud,
          c.categoria,

          fr.nombre AS frecuencia,
          ca.nombre AS canal,
          r.nombre AS ruta,

          TRIM(
            COALESCE(
              ur.nombre,
              ud.nombre,
              ''
            )
            || ' ' ||
            COALESCE(
              ur.apellido,
              ud.apellido,
              ''
            )
          ) AS vendedor

        FROM clientes c

        LEFT JOIN frecuencias fr
          ON fr.id = c.frecuencia_id

        LEFT JOIN canales ca
          ON ca.id = c.canal_id

        LEFT JOIN rutas r
          ON r.id = c.ruta_id

        LEFT JOIN usuarios ur
          ON ur.id = r.vendedor_id

        LEFT JOIN usuarios ud
          ON ud.id = c.vendedor_id

        WHERE c.deleted_at IS NULL
          AND c.activo = true

        ORDER BY
          r.nombre,
          c.codigo_cliente
      `);

      const columnas = [
        "codigo_cliente",
        "nombre",
        "direccion",
        "localidad",
        "latitud",
        "longitud",
        "categoria",
        "frecuencia",
        "canal",
        "ruta",
        "vendedor"
      ];

      function valorCsv(valor) {

        if (
          valor === null ||
          valor === undefined
        ) {
          return "";
        }

        const texto =
          String(valor)
            .replace(/"/g, '""');

        return '"' + texto + '"';
      }

      const filas = [];

      filas.push(
        columnas.join(",")
      );

      result.rows.forEach(cliente => {

        filas.push(
          columnas
            .map(columna =>
              valorCsv(
                cliente[columna]
              )
            )
            .join(",")
        );

      });

      /*
      BOM UTF-8 para que Excel
      respete correctamente ñ y acentos.
      */
      const csv =
        "\uFEFF" +
        filas.join("\r\n");

      const fecha =
        new Date()
          .toISOString()
          .slice(0, 10);

      const nombreArchivo =
        "clientes_SEC_actualizados_" +
        fecha +
        ".csv";

      res.setHeader(
        "Content-Type",
        "text/csv; charset=utf-8"
      );

      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${nombreArchivo}"`
      );

      res.send(csv);

    } catch (error) {

      console.error(
        "ERROR EXPORTANDO CLIENTES:",
        error
      );

      res.status(500).json({
        error:
          "Error al exportar padrón de clientes",

        detalle:
          error.message
      });

    }
  }
);

/*
=================================
EXPORTAR HISTORIAL DE COORDENADAS
=================================
*/

router.get(
  "/exportar/coordenadas",
  async (req, res) => {
    try {
      const desde = String(req.query.desde || "").trim();
      const hasta = String(req.query.hasta || "").trim();
      const vendedorId = String(req.query.vendedor_id || "").trim();
      const rutaId = String(req.query.ruta_id || "").trim();

      const fechaValida = valor =>
        !valor || /^\d{4}-\d{2}-\d{2}$/.test(valor);

      if (!fechaValida(desde) || !fechaValida(hasta)) {
        return res.status(400).json({
          error: "Las fechas deben tener formato AAAA-MM-DD"
        });
      }

      if (desde && hasta && desde > hasta) {
        return res.status(400).json({
          error: "La fecha desde no puede ser posterior a la fecha hasta"
        });
      }

      const params = [];
      let where = "WHERE 1 = 1";

      if (desde) {
        params.push(desde);
        where += ` AND h.created_at >= $${params.length}::date`;
      }

      if (hasta) {
        params.push(hasta);
        where += ` AND h.created_at < ($${params.length}::date + INTERVAL '1 day')`;
      }

      if (vendedorId) {
        params.push(vendedorId);
        where += `
          AND COALESCE(r.vendedor_id, c.vendedor_id)
              = $${params.length}::uuid
        `;
      }

      if (rutaId) {
        params.push(rutaId);
        where += `
          AND c.ruta_id = $${params.length}::uuid
        `;
      }

      const result = await db.query(
        `
        SELECT
          h.created_at,
          c.codigo_cliente,
          c.nombre,
          c.direccion,
          c.localidad,
          r.nombre AS ruta,
          TRIM(
            COALESCE(ur.nombre, ud.nombre, '') || ' ' ||
            COALESCE(ur.apellido, ud.apellido, '')
          ) AS vendedor_titular,
          h.latitud_anterior,
          h.longitud_anterior,
          h.latitud_nueva,
          h.longitud_nueva,
          h.origen,
          um.legajo AS legajo_modifico,
          TRIM(
            COALESCE(um.nombre, '') || ' ' ||
            COALESCE(um.apellido, '')
          ) AS usuario_modifico
        FROM clientes_coordenadas_historial h
        INNER JOIN clientes c
          ON c.id = h.cliente_id
        LEFT JOIN rutas r
          ON r.id = c.ruta_id
        LEFT JOIN usuarios ur
          ON ur.id = r.vendedor_id
        LEFT JOIN usuarios ud
          ON ud.id = c.vendedor_id
        LEFT JOIN usuarios um
          ON um.id = h.vendedor_id
        ${where}
        ORDER BY h.created_at DESC
        `,
        params
      );

      function distanciaMetros(lat1, lon1, lat2, lon2) {
        const aLat1 = Number(lat1);
        const aLon1 = Number(lon1);
        const aLat2 = Number(lat2);
        const aLon2 = Number(lon2);

        if (
          !Number.isFinite(aLat1) ||
          !Number.isFinite(aLon1) ||
          !Number.isFinite(aLat2) ||
          !Number.isFinite(aLon2)
        ) {
          return null;
        }

        const R = 6371000;
        const rad = Math.PI / 180;
        const dLat = (aLat2 - aLat1) * rad;
        const dLon = (aLon2 - aLon1) * rad;

        const a =
          Math.sin(dLat / 2) ** 2 +
          Math.cos(aLat1 * rad) *
          Math.cos(aLat2 * rad) *
          Math.sin(dLon / 2) ** 2;

        return Math.round(
          R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
        );
      }

      const workbook = new ExcelJS.Workbook();

      workbook.creator = "SEC";
      workbook.created = new Date();

      const hoja = workbook.addWorksheet(
        "Cambios de coordenadas",
        {
          views: [
            {
              state: "frozen",
              ySplit: 1
            }
          ]
        }
      );

      hoja.columns = [
        { header: "Fecha / Hora", key: "fecha_hora", width: 22 },
        { header: "Código Cliente", key: "codigo_cliente", width: 16 },
        { header: "Cliente", key: "cliente", width: 30 },
        { header: "Dirección", key: "direccion", width: 30 },
        { header: "Localidad", key: "localidad", width: 22 },
        { header: "Ruta", key: "ruta", width: 12 },
        { header: "Vendedor Titular", key: "vendedor_titular", width: 28 },
        { header: "Latitud Anterior", key: "latitud_anterior", width: 18 },
        { header: "Longitud Anterior", key: "longitud_anterior", width: 18 },
        { header: "Latitud Nueva", key: "latitud_nueva", width: 18 },
        { header: "Longitud Nueva", key: "longitud_nueva", width: 18 },
        { header: "Distancia (m)", key: "distancia_metros", width: 16 },
        { header: "Origen", key: "origen", width: 18 },
        { header: "Legajo Modificó", key: "legajo_modifico", width: 16 },
        { header: "Usuario Modificó", key: "usuario_modifico", width: 28 }
      ];

      hoja.getRow(1).font = { bold: true };
      hoja.autoFilter = {
        from: "A1",
        to: "O1"
      };

      result.rows.forEach(item => {
        hoja.addRow({
          fecha_hora: item.created_at ? new Date(item.created_at) : null,
          codigo_cliente: item.codigo_cliente,
          cliente: item.nombre,
          direccion: item.direccion,
          localidad: item.localidad,
          ruta: item.ruta,
          vendedor_titular: item.vendedor_titular,
          latitud_anterior:
            item.latitud_anterior !== null &&
            item.latitud_anterior !== undefined
              ? Number(item.latitud_anterior)
              : null,
          longitud_anterior:
            item.longitud_anterior !== null &&
            item.longitud_anterior !== undefined
              ? Number(item.longitud_anterior)
              : null,
          latitud_nueva:
            item.latitud_nueva !== null &&
            item.latitud_nueva !== undefined
              ? Number(item.latitud_nueva)
              : null,
          longitud_nueva:
            item.longitud_nueva !== null &&
            item.longitud_nueva !== undefined
              ? Number(item.longitud_nueva)
              : null,
          distancia_metros: distanciaMetros(
            item.latitud_anterior,
            item.longitud_anterior,
            item.latitud_nueva,
            item.longitud_nueva
          ),
          origen: item.origen,
          legajo_modifico: item.legajo_modifico,
          usuario_modifico: item.usuario_modifico
        });
      });

      hoja.getColumn("A").numFmt = "dd/mm/yyyy hh:mm";
      hoja.getColumn("H").numFmt = "0.000000";
      hoja.getColumn("I").numFmt = "0.000000";
      hoja.getColumn("J").numFmt = "0.000000";
      hoja.getColumn("K").numFmt = "0.000000";
      hoja.getColumn("L").numFmt = "0";

      const fecha = new Date().toISOString().slice(0, 10);

      const partesNombre = ["cambios_coordenadas_SEC"];
      if (desde) partesNombre.push("desde_" + desde);
      if (hasta) partesNombre.push("hasta_" + hasta);
      partesNombre.push(fecha);

      const nombreArchivo =
        partesNombre.join("_") +
        ".xlsx";

      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      );

      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${nombreArchivo}"`
      );

      res.setHeader(
        "X-Registros-Exportados",
        String(result.rows.length)
      );

      await workbook.xlsx.write(res);
      res.end();

    } catch (error) {
      console.error(
        "ERROR EXPORTANDO CAMBIOS DE COORDENADAS:",
        error
      );

      res.status(500).json({
        error: "Error al exportar cambios de coordenadas",
        detalle: error.message
      });
    }
  }
);

/*
=================================
GESTIÓN DE EJECUCIÓN
NO MODIFICA TODAVÍA EL RECORRIDO
DEL VENDEDOR.
=================================
*/

/*
GET /clientes/ejecucion/resumen

Devuelve el estado general de la clasificación
de clientes de Ejecución.
*/
router.get(
  "/ejecucion/resumen",
  async (req, res) => {
    try {
      const result =
        await db.query(`
          SELECT

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
            )::int
              AS clientes_activos,

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
                AND es_ejecucion = true
            )::int
              AS ejecucion_total,

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
                AND es_ejecucion = true
                AND semana_ejecucion = 1
            )::int
              AS semana_1,

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
                AND es_ejecucion = true
                AND semana_ejecucion = 2
            )::int
              AS semana_2,

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
                AND es_ejecucion = true
                AND semana_ejecucion = 3
            )::int
              AS semana_3,

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
                AND es_ejecucion = true
                AND semana_ejecucion = 4
            )::int
              AS semana_4,

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
                AND es_ejecucion = true
                AND semana_ejecucion = 5
            )::int
              AS semana_5,

            COUNT(*) FILTER (
              WHERE deleted_at IS NULL
                AND activo = true
                AND es_ejecucion = true
                AND semana_ejecucion IS NULL
                AND NOT COALESCE((to_jsonb(clientes)->>'ejecucion_semanal')::boolean,false)
            )::int
              AS ejecucion_sin_semana

          FROM clientes
        `);

      res.json(
        result.rows[0]
      );

    } catch (error) {
      console.error(
        "ERROR RESUMEN EJECUCION:",
        error
      );

      res.status(500).json({
        error:
          "Error al obtener resumen de Ejecución",

        detalle:
          error.message
      });
    }
  }
);

/*
GET /clientes/ejecucion

Filtros:
buscar
estado = todos | ejecucion | normal
semana = 1..5
ruta_id
limit
offset
*/
router.get(
  "/ejecucion",
  async (req, res) => {
    try {
      const buscar =
        String(
          req.query.buscar || ""
        ).trim();

      const estado =
        String(
          req.query.estado || "todos"
        )
          .trim()
          .toLowerCase();

      const rutaId =
        String(
          req.query.ruta_id || ""
        ).trim() || null;

      const semanaTexto =
        String(
          req.query.semana || ""
        ).trim();

      let semana = null;

      if (semanaTexto) {
        semana =
          Number(
            semanaTexto
          );

        if (
          !Number.isInteger(semana) ||
          semana < 1 ||
          semana > 5
        ) {
          return res.status(400).json({
            error:
              "La semana de Ejecución debe ser un número entre 1 y 5"
          });
        }
      }

      if (
        ![
          "todos",
          "ejecucion",
          "normal"
        ].includes(estado)
      ) {
        return res.status(400).json({
          error:
            "Estado de Ejecución inválido"
        });
      }

      const limit =
        Math.min(
          Math.max(
            Number(
              req.query.limit || 100
            ),
            1
          ),
          500
        );

      const offset =
        Math.max(
          Number(
            req.query.offset || 0
          ),
          0
        );

      let where = `
        WHERE c.deleted_at IS NULL
          AND c.activo = true
      `;

      const params = [];

      if (buscar) {
        params.push(
          `%${buscar.toLowerCase()}%`
        );

        const posicion =
          params.length;

        where += `
          AND (
            LOWER(
              COALESCE(
                c.codigo_cliente,
                ''
              )
            ) LIKE $${posicion}

            OR LOWER(
              COALESCE(
                c.nombre,
                ''
              )
            ) LIKE $${posicion}

            OR LOWER(
              COALESCE(
                c.direccion,
                ''
              )
            ) LIKE $${posicion}

            OR LOWER(
              COALESCE(
                c.localidad,
                ''
              )
            ) LIKE $${posicion}

            OR LOWER(
              COALESCE(
                r.nombre,
                ''
              )
            ) LIKE $${posicion}
          )
        `;
      }

      if (
        estado === "ejecucion"
      ) {
        where += `
          AND c.es_ejecucion = true
        `;
      }

      if (
        estado === "normal"
      ) {
        where += `
          AND c.es_ejecucion = false
        `;
      }

      if (semana !== null) {
        params.push(
          semana
        );

        const posicion =
          params.length;

        where += `
          AND c.es_ejecucion = true
          AND c.semana_ejecucion =
              $${posicion}::int
        `;
      }

      if (rutaId) {
        params.push(
          rutaId
        );

        const posicion =
          params.length;

        where += `
          AND c.ruta_id =
              $${posicion}::uuid
        `;
      }

      const totalResult =
        await db.query(
          `
          SELECT
            COUNT(*)::int
              AS total

          FROM clientes c

          LEFT JOIN rutas r
            ON r.id =
               c.ruta_id

          ${where}
          `,
          params
        );

      params.push(
        limit
      );

      const posicionLimit =
        params.length;

      params.push(
        offset
      );

      const posicionOffset =
        params.length;

      const result =
        await db.query(
          `
          SELECT

            c.id,

            c.codigo_cliente,

            c.nombre,

            c.direccion,

            c.localidad,

            c.categoria,

            c.ruta_id,

            r.nombre
              AS ruta,

            c.frecuencia_id,

            fr.nombre
              AS frecuencia,

            c.es_ejecucion,

            c.semana_ejecucion,
            COALESCE((to_jsonb(c)->>'ejecucion_semanal')::boolean,false) AS ejecucion_semanal,

            r.vendedor_id
              AS vendedor_ruta_id,

            TRIM(
              COALESCE(
                ur.nombre,
                ''
              )
              || ' ' ||
              COALESCE(
                ur.apellido,
                ''
              )
            )
              AS vendedor_ruta

          FROM clientes c

          LEFT JOIN rutas r
            ON r.id =
               c.ruta_id

          LEFT JOIN frecuencias fr
            ON fr.id =
               c.frecuencia_id

          LEFT JOIN usuarios ur
            ON ur.id =
               r.vendedor_id

          ${where}

          ORDER BY
            CASE
              WHEN c.es_ejecucion = true
              THEN 0
              ELSE 1
            END,

            c.semana_ejecucion
              NULLS LAST,

            r.nombre
              NULLS LAST,

            c.nombre,

            c.codigo_cliente

          LIMIT
            $${posicionLimit}

          OFFSET
            $${posicionOffset}
          `,
          params
        );

      res.json({
        total:
          totalResult.rows[0].total,

        limit,
        offset,

        clientes:
          result.rows
      });

    } catch (error) {
      console.error(
        "ERROR LISTANDO EJECUCION:",
        error
      );

      res.status(500).json({
        error:
          "Error al obtener clientes de Ejecución",

        detalle:
          error.message
      });
    }
  }
);

/*
PATCH /clientes/ejecucion/masivo

BODY:
{
  "cliente_ids": ["uuid", ...]
  // o
  "codigos_cliente": ["1001", "1002", ...],

  "es_ejecucion": true,
  "semana_ejecucion": 1
}

Si es_ejecucion = false:
semana_ejecucion se limpia automáticamente.
*/
router.patch(
  "/ejecucion/masivo",
  async (req, res) => {
    try {
      await require("../services/clientes-maestro-formato").prepararEjecucion(db);
      const {
        cliente_ids,
        codigos_cliente,
        es_ejecucion,
        semana_ejecucion
      } = req.body || {};

      if (
        typeof es_ejecucion !==
        "boolean"
      ) {
        return res.status(400).json({
          error:
            "Debe indicar es_ejecucion como true o false"
        });
      }

      let semana = null;

      if (es_ejecucion) {
        semana =
          Number(
            semana_ejecucion
          );

        if (
          !Number.isInteger(semana) ||
          semana < 1 ||
          semana > 5
        ) {
          return res.status(400).json({
            error:
              "Para marcar clientes como Ejecución debe indicar una semana entre 1 y 5"
          });
        }
      }

      const ids =
        Array.isArray(cliente_ids)
          ? [
              ...new Set(
                cliente_ids
                  .map(valor =>
                    String(valor || "")
                      .trim()
                  )
                  .filter(Boolean)
              )
            ]
          : [];

      const codigos =
        Array.isArray(
          codigos_cliente
        )
          ? [
              ...new Set(
                codigos_cliente
                  .map(valor =>
                    String(valor || "")
                      .trim()
                      .replace(/\.0$/, "")
                  )
                  .filter(Boolean)
              )
            ]
          : [];

      if (
        ids.length === 0 &&
        codigos.length === 0
      ) {
        return res.status(400).json({
          error:
            "Debe indicar al menos un cliente o código de cliente"
        });
      }

      let result;

      if (ids.length > 0) {
        result =
          await db.query(
            `
            UPDATE clientes
            SET
              es_ejecucion = $1,
              semana_ejecucion = $2,
            ejecucion_semanal = false,
              updated_at = NOW()

            WHERE deleted_at IS NULL
              AND id =
                  ANY($3::uuid[])

            RETURNING
              id,
              codigo_cliente,
              nombre,
              es_ejecucion,
              semana_ejecucion
            `,
            [
              es_ejecucion,
              semana,
              ids
            ]
          );

      } else {
        result =
          await db.query(
            `
            UPDATE clientes
            SET
              es_ejecucion = $1,
              semana_ejecucion = $2,
            ejecucion_semanal = false,
              updated_at = NOW()

            WHERE deleted_at IS NULL
              AND codigo_cliente =
                  ANY($3::text[])

            RETURNING
              id,
              codigo_cliente,
              nombre,
              es_ejecucion,
              semana_ejecucion
            `,
            [
              es_ejecucion,
              semana,
              codigos
            ]
          );
      }

      /*
      Control de códigos no encontrados.
      Permite que el Supervisor informe exactamente
      cuáles códigos no pudieron actualizarse.
      */
      const codigosEncontrados =
        new Set(
          result.rows
            .map(cliente =>
              String(
                cliente.codigo_cliente || ""
              )
                .trim()
                .replace(/\.0$/, "")
            )
            .filter(Boolean)
        );

      const codigosNoEncontrados =
        codigos.length > 0
          ? codigos.filter(
              codigo =>
                !codigosEncontrados.has(
                  String(codigo)
                    .trim()
                    .replace(/\.0$/, "")
                )
            )
          : [];

      const cantidadIngresados =
        ids.length > 0
          ? ids.length
          : codigos.length;

      res.json({
        mensaje:
          es_ejecucion
            ? "Clientes marcados como Ejecución"
            : "Clientes quitados de Ejecución",

        ingresados:
          cantidadIngresados,

        encontrados:
          result.rows.length,

        actualizados:
          result.rows.length,

        no_encontrados:
          codigosNoEncontrados.length,

        codigos_no_encontrados:
          codigosNoEncontrados,

        clientes:
          result.rows
      });

    } catch (error) {
      console.error(
        "ERROR ACTUALIZACION MASIVA EJECUCION:",
        error
      );

      res.status(500).json({
        error:
          "Error al actualizar clientes de Ejecución",

        detalle:
          error.message
      });
    }
  }
);

/*
PATCH /clientes/:id/ejecucion

BODY:
{
  "es_ejecucion": true,
  "semana_ejecucion": 1
}
*/
router.patch(
  "/:id/ejecucion",
  async (req, res) => {
    try {
      await require("../services/clientes-maestro-formato").prepararEjecucion(db);
      const { id } =
        req.params;

      const {
        es_ejecucion,
        semana_ejecucion
      } = req.body || {};

      if (
        typeof es_ejecucion !==
        "boolean"
      ) {
        return res.status(400).json({
          error:
            "Debe indicar es_ejecucion como true o false"
        });
      }

      let semana = null;

      if (es_ejecucion) {
        semana =
          Number(
            semana_ejecucion
          );

        if (
          !Number.isInteger(semana) ||
          semana < 1 ||
          semana > 5
        ) {
          return res.status(400).json({
            error:
              "Para marcar el cliente como Ejecución debe indicar una semana entre 1 y 5"
          });
        }
      }

      const result =
        await db.query(
          `
          UPDATE clientes
          SET
            es_ejecucion = $1,
            semana_ejecucion = $2,
            ejecucion_semanal = false,
            updated_at = NOW()

          WHERE id = $3
            AND deleted_at IS NULL

          RETURNING
            id,
            codigo_cliente,
            nombre,
            ruta_id,
            frecuencia_id,
            es_ejecucion,
            semana_ejecucion
          `,
          [
            es_ejecucion,
            semana,
            id
          ]
        );

      if (
        result.rows.length === 0
      ) {
        return res.status(404).json({
          error:
            "Cliente no encontrado"
        });
      }

      res.json({
        mensaje:
          es_ejecucion
            ? "Cliente marcado como Ejecución"
            : "Cliente quitado de Ejecución",

        cliente:
          result.rows[0]
      });

    } catch (error) {
      console.error(
        "ERROR ACTUALIZANDO EJECUCION:",
        error
      );

      res.status(500).json({
        error:
          "Error al actualizar Ejecución del cliente",

        detalle:
          error.message
      });
    }
  }
);


/*
=================================
TRADE MARKETING - ADMINISTRACION
=================================
*/

/*
GET /clientes/trade/plan
Filtros opcionales:
trade_id, ruta_trade_id, frecuencia_id, semana, activo
*/
router.get(
  "/trade/plan",
  async (req, res) => {
    try {
      const {
        trade_id,
        ruta_trade_id,
        frecuencia_id,
        semana,
        activo
      } = req.query;

      const params = [];
      const where = [
        "c.deleted_at IS NULL"
      ];

      if (trade_id) {
        params.push(trade_id);
        where.push(
          `tvp.trade_id = $${params.length}::uuid`
        );
      }

      if (ruta_trade_id) {
        params.push(ruta_trade_id);
        where.push(
          `tvp.ruta_trade_id = $${params.length}::uuid`
        );
      }

      if (frecuencia_id) {
        params.push(frecuencia_id);
        where.push(
          `tvp.frecuencia_id = $${params.length}::uuid`
        );
      }

      if (semana) {
        const numeroSemana = Number(semana);

        if (
          !Number.isInteger(numeroSemana) ||
          numeroSemana < 1 ||
          numeroSemana > 5
        ) {
          return res.status(400).json({
            error: "La semana debe estar entre 1 y 5"
          });
        }

        params.push(numeroSemana);
        where.push(
          `tvp.semana = $${params.length}`
        );
      }

      if (
        activo === "true" ||
        activo === "false"
      ) {
        params.push(activo === "true");
        where.push(
          `tvp.activo = $${params.length}`
        );
      }

      const result = await db.query(
        `
          SELECT
            tvp.id,
            tvp.cliente_id,
            c.codigo_cliente,
            c.nombre AS cliente,
            c.direccion,
            c.localidad,

            tvp.trade_id,
            u.legajo AS legajo_trade,
            TRIM(
              COALESCE(u.nombre, '') || ' ' ||
              COALESCE(u.apellido, '')
            ) AS trade,

            tvp.ruta_trade_id,
            r.nombre AS ruta_trade,

            tvp.frecuencia_id,
            f.nombre AS frecuencia,

            tvp.semana,
            tvp.activo,
            tvp.created_at,
            tvp.updated_at

          FROM trade_visit_plan tvp

          INNER JOIN clientes c
            ON c.id = tvp.cliente_id

          INNER JOIN usuarios u
            ON u.id = tvp.trade_id

          LEFT JOIN rutas r
            ON r.id = tvp.ruta_trade_id

          INNER JOIN frecuencias f
            ON f.id = tvp.frecuencia_id

          WHERE ${where.join(" AND ")}

          ORDER BY
            u.apellido,
            u.nombre,
            r.nombre,
            tvp.semana,
            f.nombre,
            c.nombre
        `,
        params
      );

      res.json(result.rows);

    } catch (error) {
      console.error(
        "ERROR LISTANDO PLAN TRADE:",
        error
      );

      res.status(500).json({
        error: "Error al listar Plan Trade",
        detalle: error.message
      });
    }
  }
);

/*
POST /clientes/trade/validar-codigos
BODY:
{
  codigos: ["53523","12551",...]
}
*/
router.post(
  "/trade/validar-codigos",
  async (req, res) => {
    try {
      const codigosEntrada =
        Array.isArray(req.body?.codigos)
          ? req.body.codigos
          : [];

      const codigos = [
        ...new Set(
          codigosEntrada
            .map(codigo =>
              String(codigo ?? "").trim()
            )
            .filter(Boolean)
        )
      ];

      if (codigos.length === 0) {
        return res.status(400).json({
          error: "No se ingresaron códigos de cliente"
        });
      }

      const encontradosResult =
        await db.query(
          `
            SELECT
              id,
              codigo_cliente,
              nombre,
              direccion,
              localidad
            FROM clientes
            WHERE deleted_at IS NULL
              AND codigo_cliente = ANY($1::text[])
            ORDER BY codigo_cliente
          `,
          [codigos]
        );

      const encontrados =
        encontradosResult.rows;

      const encontradosSet =
        new Set(
          encontrados.map(cliente =>
            String(cliente.codigo_cliente)
          )
        );

      const noEncontrados =
        codigos.filter(
          codigo =>
            !encontradosSet.has(
              String(codigo)
            )
        );

      const idsClientes =
        encontrados.map(
          cliente => cliente.id
        );

      let asignacionesActivas = [];

      if (idsClientes.length > 0) {
        const asignacionesResult =
          await db.query(
            `
              SELECT
                tvp.id,
                c.codigo_cliente,
                c.nombre AS cliente,
                u.legajo AS legajo_trade,
                TRIM(
                  COALESCE(u.nombre, '') || ' ' ||
                  COALESCE(u.apellido, '')
                ) AS trade,
                r.nombre AS ruta_trade,
                f.nombre AS frecuencia,
                tvp.semana,
                tvp.activo

              FROM trade_visit_plan tvp

              INNER JOIN clientes c
                ON c.id = tvp.cliente_id

              INNER JOIN usuarios u
                ON u.id = tvp.trade_id

              LEFT JOIN rutas r
                ON r.id = tvp.ruta_trade_id

              INNER JOIN frecuencias f
                ON f.id = tvp.frecuencia_id

              WHERE tvp.cliente_id =
                ANY($1::uuid[])
                AND tvp.activo = true

              ORDER BY
                c.codigo_cliente,
                tvp.semana,
                f.nombre
            `,
            [idsClientes]
          );

        asignacionesActivas =
          asignacionesResult.rows;
      }

      res.json({
        ingresados:
          codigosEntrada.length,

        unicos:
          codigos.length,

        encontrados:
          encontrados.length,

        no_encontrados:
          noEncontrados.length,

        codigos_no_encontrados:
          noEncontrados,

        clientes:
          encontrados,

        asignaciones_activas:
          asignacionesActivas
      });

    } catch (error) {
      console.error(
        "ERROR VALIDANDO CODIGOS TRADE:",
        error
      );

      res.status(500).json({
        error:
          "Error al validar códigos Trade",
        detalle:
          error.message
      });
    }
  }
);

/*
POST /clientes/trade/asignar-masivo

BODY:
{
  codigos: ["53523","12551"],
  trade_id: "...",
  ruta_trade_id: "...",
  frecuencia_id: "...",
  semana: 2,
  reemplazar_existentes: true
}
*/
router.post(
  "/trade/asignar-masivo",
  async (req, res) => {

    const client =
      await db.connect();

    try {
      const {
        codigos,
        trade_id,
        ruta_trade_id,
        frecuencia_id,
        semana,
        reemplazar_existentes
      } = req.body || {};

      const codigosLimpios = [
        ...new Set(
          (
            Array.isArray(codigos)
              ? codigos
              : []
          )
            .map(codigo =>
              String(codigo ?? "").trim()
            )
            .filter(Boolean)
        )
      ];

      const semanaTexto =
        String(semana ?? "")
          .trim()
          .toUpperCase();

      const todasLasSemanas =
        semanaTexto === "TODAS";

      const numeroSemana =
        todasLasSemanas
          ? null
          : Number(semana);

      const semanasAsignar =
        todasLasSemanas
          ? [1, 2, 3, 4, 5]
          : [numeroSemana];

      if (codigosLimpios.length === 0) {
        return res.status(400).json({
          error:
            "Debe ingresar al menos un código de cliente"
        });
      }

      if (!trade_id) {
        return res.status(400).json({
          error:
            "Debe seleccionar un responsable Trade"
        });
      }

      if (!ruta_trade_id) {
        return res.status(400).json({
          error:
            "Debe seleccionar una Ruta Trade"
        });
      }

      if (!frecuencia_id) {
        return res.status(400).json({
          error:
            "Debe seleccionar un día/frecuencia"
        });
      }

      if (
        !todasLasSemanas &&
        (
          !Number.isInteger(numeroSemana) ||
          numeroSemana < 1 ||
          numeroSemana > 5
        )
      ) {
        return res.status(400).json({
          error:
            "La semana debe estar entre 1 y 5 o ser TODAS"
        });
      }

      await client.query("BEGIN");

      const tradeResult =
        await client.query(
          `
            SELECT id
            FROM usuarios
            WHERE id = $1
              AND activo = true
              AND UPPER(TRIM(rol)) =
                'TRADE_MARKETING'
            LIMIT 1
          `,
          [trade_id]
        );

      if (
        tradeResult.rows.length === 0
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error:
            "El responsable seleccionado no es un usuario Trade activo"
        });
      }

      const rutaResult =
        await client.query(
          `
            SELECT id
            FROM rutas
            WHERE id = $1
              AND activo = true
            LIMIT 1
          `,
          [ruta_trade_id]
        );

      if (
        rutaResult.rows.length === 0
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error:
            "La Ruta Trade seleccionada no existe o está inactiva"
        });
      }

      const frecuenciaResult =
        await client.query(
          `
            SELECT id
            FROM frecuencias
            WHERE id = $1
            LIMIT 1
          `,
          [frecuencia_id]
        );

      if (
        frecuenciaResult.rows.length === 0
      ) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error:
            "La frecuencia seleccionada no existe"
        });
      }

      const clientesResult =
        await client.query(
          `
            SELECT
              id,
              codigo_cliente,
              nombre
            FROM clientes
            WHERE deleted_at IS NULL
              AND codigo_cliente =
                ANY($1::text[])
          `,
          [codigosLimpios]
        );

      const clientes =
        clientesResult.rows;

      const encontradosSet =
        new Set(
          clientes.map(cliente =>
            String(cliente.codigo_cliente)
          )
        );

      const noEncontrados =
        codigosLimpios.filter(
          codigo =>
            !encontradosSet.has(
              String(codigo)
            )
        );

      if (clientes.length === 0) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error:
            "Ninguno de los códigos ingresados existe en SEC",
          codigos_no_encontrados:
            noEncontrados
        });
      }

      const idsClientes =
        clientes.map(
          cliente => cliente.id
        );

      if (reemplazar_existentes === true) {
        await client.query(
          `
            UPDATE trade_visit_plan
            SET
              activo = false,
              updated_at = NOW()
            WHERE cliente_id =
              ANY($1::uuid[])
              AND activo = true
          `,
          [idsClientes]
        );
      } else {
        const conflictosResult =
          await client.query(
            `
              SELECT
                c.codigo_cliente,
                c.nombre,
                u.legajo,
                TRIM(
                  COALESCE(u.nombre, '') ||
                  ' ' ||
                  COALESCE(u.apellido, '')
                ) AS trade,
                r.nombre AS ruta_trade,
                f.nombre AS frecuencia,
                tvp.semana

              FROM trade_visit_plan tvp

              INNER JOIN clientes c
                ON c.id = tvp.cliente_id

              INNER JOIN usuarios u
                ON u.id = tvp.trade_id

              LEFT JOIN rutas r
                ON r.id = tvp.ruta_trade_id

              INNER JOIN frecuencias f
                ON f.id = tvp.frecuencia_id

              WHERE tvp.cliente_id =
                ANY($1::uuid[])
                AND tvp.activo = true
            `,
            [idsClientes]
          );

        if (
          conflictosResult.rows.length > 0
        ) {
          await client.query("ROLLBACK");

          return res.status(409).json({
            error:
              "Hay clientes con asignaciones Trade activas. Active 'Reemplazar asignación existente' o revise los conflictos.",
            conflictos:
              conflictosResult.rows
          });
        }
      }

      const insertados = [];

      for (const cliente of clientes) {

        for (const semanaAsignar of semanasAsignar) {

          const resultado =
            await client.query(
              `
                INSERT INTO trade_visit_plan (
                  cliente_id,
                  trade_id,
                  ruta_trade_id,
                  frecuencia_id,
                  semana,
                  activo,
                  created_at,
                  updated_at
                )
                VALUES (
                  $1,$2,$3,$4,$5,true,
                  NOW(),NOW()
                )

                ON CONFLICT (
                  cliente_id,
                  trade_id,
                  semana,
                  frecuencia_id
                )

                DO UPDATE SET
                  ruta_trade_id =
                    EXCLUDED.ruta_trade_id,
                  activo = true,
                  updated_at = NOW()

                RETURNING *
              `,
              [
                cliente.id,
                trade_id,
                ruta_trade_id,
                frecuencia_id,
                semanaAsignar
              ]
            );

          insertados.push(
            resultado.rows[0]
          );
        }
      }

      await client.query("COMMIT");

      res.json({
        mensaje:
          "Asignación Trade realizada correctamente",

        ingresados:
          codigosLimpios.length,

        encontrados:
          clientes.length,

        asignados:
          clientes.length,

        registros_generados:
          insertados.length,

        todas_las_semanas:
          todasLasSemanas,

        no_encontrados:
          noEncontrados.length,

        codigos_no_encontrados:
          noEncontrados
      });

    } catch (error) {

      await client.query("ROLLBACK");

      console.error(
        "ERROR ASIGNANDO TRADE MASIVO:",
        error
      );

      res.status(500).json({
        error:
          "Error al realizar la asignación Trade",
        detalle:
          error.message
      });

    } finally {
      client.release();
    }
  }
);

/*
PATCH /clientes/trade/plan/:id
BODY:
{
  trade_id,
  ruta_trade_id,
  frecuencia_id,
  semana,
  activo
}
*/
router.patch(
  "/trade/plan/:id",
  async (req, res) => {

    const client =
      await db.connect();

    try {
      const {
        trade_id,
        ruta_trade_id,
        frecuencia_id,
        semana,
        activo
      } = req.body || {};

      const semanaTexto =
        String(semana ?? "")
          .trim()
          .toUpperCase();

      const todasLasSemanas =
        semanaTexto === "TODAS";

      const numeroSemana =
        todasLasSemanas
          ? null
          : Number(semana);

      if (
        !trade_id ||
        !ruta_trade_id ||
        !frecuencia_id
      ) {
        return res.status(400).json({
          error:
            "Faltan datos de la asignación Trade"
        });
      }

      if (
        !todasLasSemanas &&
        (
          !Number.isInteger(numeroSemana) ||
          numeroSemana < 1 ||
          numeroSemana > 5
        )
      ) {
        return res.status(400).json({
          error:
            "La semana debe estar entre 1 y 5 o ser TODAS"
        });
      }

      await client.query("BEGIN");

      const actualResult =
        await client.query(
          `
            SELECT
              id,
              cliente_id
            FROM trade_visit_plan
            WHERE id = $1
            LIMIT 1
          `,
          [req.params.id]
        );

      if (
        actualResult.rows.length === 0
      ) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error:
            "Asignación Trade no encontrada"
        });
      }

      const clienteId =
        actualResult.rows[0].cliente_id;

      if (todasLasSemanas) {

        /*
        Si se elige TODAS:
        - se inactivan las asignaciones activas
          actuales de ese cliente;
        - se crean/reactivan semanas 1..5
          con la nueva asignación elegida.
        */

        await client.query(
          `
            UPDATE trade_visit_plan
            SET
              activo = false,
              updated_at = NOW()
            WHERE cliente_id = $1
              AND activo = true
          `,
          [clienteId]
        );

        const asignaciones = [];

        for (
          const semanaAsignar
          of [1, 2, 3, 4, 5]
        ) {
          const resultado =
            await client.query(
              `
                INSERT INTO trade_visit_plan (
                  cliente_id,
                  trade_id,
                  ruta_trade_id,
                  frecuencia_id,
                  semana,
                  activo,
                  created_at,
                  updated_at
                )
                VALUES (
                  $1,$2,$3,$4,$5,$6,
                  NOW(),NOW()
                )

                ON CONFLICT (
                  cliente_id,
                  trade_id,
                  semana,
                  frecuencia_id
                )

                DO UPDATE SET
                  ruta_trade_id =
                    EXCLUDED.ruta_trade_id,
                  activo =
                    EXCLUDED.activo,
                  updated_at = NOW()

                RETURNING *
              `,
              [
                clienteId,
                trade_id,
                ruta_trade_id,
                frecuencia_id,
                semanaAsignar,
                activo !== false
              ]
            );

          asignaciones.push(
            resultado.rows[0]
          );
        }

        await client.query("COMMIT");

        return res.json({
          mensaje:
            "Asignación Trade actualizada para todas las semanas",
          todas_las_semanas: true,
          asignaciones
        });
      }

      const result =
        await client.query(
          `
            UPDATE trade_visit_plan
            SET
              trade_id = $1,
              ruta_trade_id = $2,
              frecuencia_id = $3,
              semana = $4,
              activo = $5,
              updated_at = NOW()
            WHERE id = $6
            RETURNING *
          `,
          [
            trade_id,
            ruta_trade_id,
            frecuencia_id,
            numeroSemana,
            activo !== false,
            req.params.id
          ]
        );

      await client.query("COMMIT");

      res.json({
        mensaje:
          "Asignación Trade actualizada",
        todas_las_semanas: false,
        asignacion:
          result.rows[0]
      });

    } catch (error) {

      await client.query("ROLLBACK");

      console.error(
        "ERROR ACTUALIZANDO PLAN TRADE:",
        error
      );

      res.status(500).json({
        error:
          "Error al actualizar Plan Trade",
        detalle:
          error.message
      });

    } finally {
      client.release();
    }
  }
);

/*
GET /clientes/trade/exportar/csv
*/
router.get(
  "/trade/exportar/csv",
  async (req, res) => {
    try {
      const result =
        await db.query(
          `
            SELECT
              c.codigo_cliente,
              c.nombre AS cliente,
              u.legajo AS legajo_trade,
              TRIM(
                COALESCE(u.nombre, '') ||
                ' ' ||
                COALESCE(u.apellido, '')
              ) AS trade,
              r.nombre AS ruta_trade,
              f.nombre AS frecuencia,
              tvp.semana,
              CASE
                WHEN tvp.activo
                THEN 'SI'
                ELSE 'NO'
              END AS activo

            FROM trade_visit_plan tvp

            INNER JOIN clientes c
              ON c.id = tvp.cliente_id

            INNER JOIN usuarios u
              ON u.id = tvp.trade_id

            LEFT JOIN rutas r
              ON r.id = tvp.ruta_trade_id

            INNER JOIN frecuencias f
              ON f.id = tvp.frecuencia_id

            WHERE c.deleted_at IS NULL

            ORDER BY
              u.apellido,
              u.nombre,
              r.nombre,
              tvp.semana,
              f.nombre,
              c.codigo_cliente
          `
        );

      const columnas = [
        "codigo_cliente",
        "cliente",
        "legajo_trade",
        "trade",
        "ruta_trade",
        "frecuencia",
        "semana",
        "activo"
      ];

      const valorCsv =
        valor => {
          const texto =
            String(valor ?? "")
              .replace(/"/g, '""');

          return `"${texto}"`;
        };

      const filas = [
        columnas.join(",")
      ];

      result.rows.forEach(
        fila => {
          filas.push(
            columnas
              .map(
                columna =>
                  valorCsv(
                    fila[columna]
                  )
              )
              .join(",")
          );
        }
      );

      const csv =
        "\uFEFF" +
        filas.join("\r\n");

      const fecha =
        new Date()
          .toISOString()
          .slice(0, 10);

      res.setHeader(
        "Content-Type",
        "text/csv; charset=utf-8"
      );

      res.setHeader(
        "Content-Disposition",
        `attachment; filename="plan_trade_${fecha}.csv"`
      );

      res.send(csv);

    } catch (error) {
      console.error(
        "ERROR EXPORTANDO PLAN TRADE:",
        error
      );

      res.status(500).json({
        error:
          "Error al exportar Plan Trade",
        detalle:
          error.message
      });
    }
  }
);

/*
=================================
GET CLIENTE POR ID
=================================
*/

router.get("/:id", async (req, res) => {
  try {
    const { id } =
      req.params;

    const result =
      await db.query(
        `
        SELECT
          c.*,

          ca.nombre AS canal,
          fr.nombre AS frecuencia,
          r.nombre AS ruta,

          c.vendedor_id
            AS vendedor_directo_id,

          r.vendedor_id
            AS vendedor_ruta_id,

          COALESCE(
            r.vendedor_id,
            c.vendedor_id
          ) AS vendedor_efectivo_id,

          CASE
            WHEN ur.id IS NOT NULL
            THEN TRIM(
              COALESCE(ur.nombre, '') ||
              ' ' ||
              COALESCE(ur.apellido, '')
            )

            WHEN uc.id IS NOT NULL
            THEN TRIM(
              COALESCE(uc.nombre, '') ||
              ' ' ||
              COALESCE(uc.apellido, '')
            )

            ELSE NULL
          END AS vendedor

        FROM clientes c

        LEFT JOIN canales ca
          ON ca.id = c.canal_id

        LEFT JOIN frecuencias fr
          ON fr.id = c.frecuencia_id

        LEFT JOIN rutas r
          ON r.id = c.ruta_id

        LEFT JOIN usuarios uc
          ON uc.id = c.vendedor_id

        LEFT JOIN usuarios ur
          ON ur.id = r.vendedor_id

        WHERE c.id = $1
          AND c.deleted_at IS NULL
        `,
        [id]
      );

    if (
      result.rows.length === 0
    ) {
      return res.status(404).json({
        error:
          "Cliente no encontrado"
      });
    }

    res.json(result.rows[0]);

  } catch (error) {
    console.error(
      "ERROR OBTENIENDO CLIENTE:",
      error
    );

    res.status(500).json({
      error:
        "Error al obtener cliente",

      detalle:
        error.message
    });
  }
});

/*
=================================
ACTUALIZAR SOLO UBICACIÓN
=================================
*/

router.put("/:id/ubicacion", async (req, res) => {
  try {
    const { id } = req.params;

    const {
      latitud,
      longitud,
      radio_geocerca
    } = req.body;

    const coordenadas =
      normalizarCoordenadas(
        latitud,
        longitud
      );

    if (
      coordenadas.latitud === null ||
      coordenadas.longitud === null
    ) {
      return res.status(400).json({
        error: "Coordenadas inválidas"
      });
    }

    const radio =
      normalizarNumero(
        radio_geocerca
      ) || 15;

    const result =
      await db.query(
        `
        UPDATE clientes
        SET
          latitud = $1,
          longitud = $2,
          radio_geocerca = $3,
          updated_at = NOW()
        WHERE id = $4
          AND deleted_at IS NULL
        RETURNING *
        `,
        [
          coordenadas.latitud,
          coordenadas.longitud,
          radio,
          id
        ]
      );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Cliente no encontrado"
      });
    }

    res.json({
      mensaje: "Ubicación actualizada correctamente",
      cliente: result.rows[0]
    });

  } catch (error) {
    console.error(
      "ERROR ACTUALIZANDO UBICACIÓN:",
      error
    );

    res.status(500).json({
      error: "Error al actualizar ubicación",
      detalle: error.message
    });
  }
});

/*
=================================
ACTUALIZAR CLIENTE
=================================
*/

router.put("/:id", async (req, res) => {
  const client = await db.connect();
  try {
    const { id } =
      req.params;

    const {
      codigo_cliente,
      nombre,
      direccion,
      localidad,
      latitud,
      longitud,
      radio_geocerca,
      canal_id,
      frecuencia_id,
      vendedor_id,
      ruta_id,
      categoria,
      activo
    } = req.body;

    if (
      !nombre ||
      !String(nombre).trim()
    ) {
      return res.status(400).json({
        error:
          "Falta dato obligatorio: nombre"
      });
    }

    const coordenadas =
      normalizarCoordenadas(
        latitud,
        longitud
      );

    const radio =
      normalizarNumero(
        radio_geocerca
      ) || 30;

    await client.query("BEGIN");

    /*
    La ruta determina el vendedor. No se permite guardar un
    vendedor distinto del titular de la ruta porque al volver
    a cargar la grilla el vendedor de la ruta tiene prioridad
    y el cambio aparenta haberse deshecho.
    */
    let vendedorValidado =
      vendedor_id || null;

    if (ruta_id) {
      const rutaResult =
        await client.query(
          `
          SELECT
            r.id,
            r.nombre,
            r.vendedor_id,
            TRIM(
              COALESCE(u.nombre, '') || ' ' ||
              COALESCE(u.apellido, '')
            ) AS vendedor
          FROM rutas r
          LEFT JOIN usuarios u
            ON u.id = r.vendedor_id
          WHERE r.id = $1
            AND r.activo = true
          `,
          [ruta_id]
        );

      if (rutaResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error:
            "La ruta seleccionada no existe o está inactiva"
        });
      }

      const rutaSeleccionada =
        rutaResult.rows[0];

      if (
        vendedor_id &&
        rutaSeleccionada.vendedor_id &&
        vendedor_id !==
          rutaSeleccionada.vendedor_id
      ) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error:
            `La ruta ${rutaSeleccionada.nombre} pertenece a ${rutaSeleccionada.vendedor || "otro vendedor"}. Seleccioná una ruta correspondiente al vendedor elegido.`
        });
      }

      vendedorValidado =
        rutaSeleccionada.vendedor_id ||
        vendedorValidado;
    }

    const clienteAnteriorResult =
      await client.query(
        `
        SELECT
          ruta_id,
          frecuencia_id
        FROM clientes
        WHERE id = $1
          AND deleted_at IS NULL
        FOR UPDATE
        `,
        [id]
      );

    if (clienteAnteriorResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error:
          "Cliente no encontrado"
      });
    }

    const clienteAnterior =
      clienteAnteriorResult.rows[0];

    const result =
      await client.query(
        `
        UPDATE clientes
        SET
          codigo_cliente = $1,
          nombre = $2,
          direccion = $3,
          localidad = $4,
          latitud = $5,
          longitud = $6,
          radio_geocerca = $7,
          canal_id = $8,
          frecuencia_id = $9,
          vendedor_id = $10,
          ruta_id = $11,
          categoria = $12,

          activo =
            COALESCE(
              $13::boolean,
              activo
            ),

          updated_at = NOW()

        WHERE id = $14
          AND deleted_at IS NULL

        RETURNING *
        `,
        [
          codigo_cliente || null,
          String(nombre).trim(),
          direccion || null,
          localidad || null,
          coordenadas.latitud,
          coordenadas.longitud,
          radio,
          canal_id || null,
          frecuencia_id || null,
          vendedorValidado,
          ruta_id || null,
          categoria || null,

          activo === undefined
            ? null
            : activo,

          id
        ]
      );

    if (
      result.rows.length === 0
    ) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error:
          "Cliente no encontrado"
      });
    }

    const asignacionPr = await client.query(
      `
      SELECT id
      FROM clientes_asignaciones
      WHERE cliente_id = $1
        AND modalidad = 'PR'
        AND activo = true
        AND ruta_id IS NOT DISTINCT FROM $2::uuid
        AND frecuencia_id IS NOT DISTINCT FROM $3::uuid
      LIMIT 1
      `,
      [
        id,
        clienteAnterior.ruta_id,
        clienteAnterior.frecuencia_id
      ]
    );

    if (asignacionPr.rows.length > 0) {
      await client.query(
        `
        UPDATE clientes_asignaciones
        SET ruta_id = $2,
            vendedor_id = $3,
            frecuencia_id = $4,
            activo = true,
            updated_at = NOW()
        WHERE id = $1
        `,
        [
          asignacionPr.rows[0].id,
          ruta_id || null,
          vendedorValidado,
          frecuencia_id || null
        ]
      );
    } else if (ruta_id || vendedorValidado || frecuencia_id) {
      const cantidadPrResult =
        await client.query(
          `
          SELECT COUNT(*)::int AS cantidad
          FROM clientes_asignaciones
          WHERE cliente_id = $1
            AND modalidad = 'PR'
            AND activo = true
          `,
          [id]
        );

      if (cantidadPrResult.rows[0].cantidad > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error:
            "El cliente tiene más de una asignación presencial y no se pudo determinar cuál modificar. Usá el botón Asignaciones para editar la frecuencia correspondiente."
        });
      }

      await client.query(
        `
        INSERT INTO clientes_asignaciones (
          cliente_id, modalidad, ruta_id, vendedor_id, frecuencia_id, activo
        )
        VALUES ($1, 'PR', $2, $3, $4, true)
        `,
        [
          id,
          ruta_id || null,
          vendedorValidado,
          frecuencia_id || null
        ]
      );
    }

    await client.query("COMMIT");

    res.json({
      mensaje:
        "Cliente actualizado correctamente",

      cliente:
        result.rows[0]
    });

  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) {}

    console.error(
      "ERROR ACTUALIZANDO CLIENTE:",
      error
    );

    res.status(500).json({
      error:
        "Error al actualizar cliente",

      detalle:
        error.message
    });
  } finally {
    client.release();
  }
});

/*
=================================
SUSPENDER CLIENTE
=================================
*/

router.patch(
  "/:id/suspender",
  async (req, res) => {
    try {
      const { id } =
        req.params;

      const result =
        await db.query(
          `
          UPDATE clientes
          SET
            activo = false,
            updated_at = NOW()
          WHERE id = $1
            AND deleted_at IS NULL
          RETURNING *
          `,
          [id]
        );

      if (
        result.rows.length === 0
      ) {
        return res.status(404).json({
          error:
            "Cliente no encontrado"
        });
      }

      res.json({
        mensaje:
          "Cliente suspendido correctamente",

        cliente:
          result.rows[0]
      });

    } catch (error) {
      res.status(500).json({
        error:
          "Error al suspender cliente",

        detalle:
          error.message
      });
    }
  }
);

/*
=================================
REACTIVAR CLIENTE
=================================
*/

router.patch(
  "/:id/reactivar",
  async (req, res) => {
    try {
      const { id } =
        req.params;

      const result =
        await db.query(
          `
          UPDATE clientes
          SET
            activo = true,
            updated_at = NOW()
          WHERE id = $1
            AND deleted_at IS NULL
          RETURNING *
          `,
          [id]
        );

      if (
        result.rows.length === 0
      ) {
        return res.status(404).json({
          error:
            "Cliente no encontrado"
        });
      }

      res.json({
        mensaje:
          "Cliente reactivado correctamente",

        cliente:
          result.rows[0]
      });

    } catch (error) {
      res.status(500).json({
        error:
          "Error al reactivar cliente",

        detalle:
          error.message
      });
    }
  }
);

/*
=================================
ELIMINAR CLIENTE
SOFT DELETE
=================================
*/

router.delete("/:id", async (req, res) => {
  try {
    const { id } =
      req.params;

    const result =
      await db.query(
        `
        UPDATE clientes
        SET
          deleted_at = NOW(),
          activo = false,
          updated_at = NOW()
        WHERE id = $1
          AND deleted_at IS NULL
        RETURNING *
        `,
        [id]
      );

    if (
      result.rows.length === 0
    ) {
      return res.status(404).json({
        error:
          "Cliente no encontrado"
      });
    }

    res.json({
      mensaje:
        "Cliente eliminado correctamente"
    });

  } catch (error) {
    console.error(
      "ERROR ELIMINANDO CLIENTE:",
      error
    );

    res.status(500).json({
      error:
        "Error al eliminar cliente",

      detalle:
        error.message
    });
  }
});
/*
=================================
ASIGNACIONES COMERCIALES CLIENTE
=================================
*/

/*
GET /clientes/:id/asignaciones
Lista todas las asignaciones del cliente
*/

router.get("/:id/asignaciones", async (req, res) => {
  try {
    const { id } = req.params;

    const result = await db.query(
      `
      SELECT
        a.id,
        a.cliente_id,
        a.modalidad,
        ma.descripcion AS modalidad_nombre,
        a.ruta_id,
        r.nombre AS ruta,
        a.vendedor_id,
        TRIM(
          COALESCE(u.nombre, '') || ' ' ||
          COALESCE(u.apellido, '')
        ) AS vendedor,
        a.frecuencia_id,
        f.nombre AS frecuencia,
        a.activo,
        a.created_at,
        a.updated_at
      FROM clientes_asignaciones a

      LEFT JOIN modalidades_atencion ma
        ON ma.codigo = a.modalidad

      LEFT JOIN rutas r
        ON r.id = a.ruta_id

      LEFT JOIN usuarios u
        ON u.id = a.vendedor_id

      LEFT JOIN frecuencias f
        ON f.id = a.frecuencia_id

      WHERE a.cliente_id = $1

      ORDER BY
        a.activo DESC,
        a.modalidad,
        vendedor
      `,
      [id]
    );

    res.json(result.rows);

  } catch (error) {
    console.error(
      "ERROR OBTENIENDO ASIGNACIONES DEL CLIENTE:",
      error
    );

    res.status(500).json({
      error:
        "Error al obtener asignaciones del cliente",
      detalle:
        error.message
    });
  }
});


/*
POST /clientes/:id/asignaciones
Agrega una nueva asignación
*/

router.post("/:id/asignaciones", async (req, res) => {
  const client = await db.connect();

  try {
    const { id } = req.params;

    const {
      modalidad,
      ruta_id,
      vendedor_id,
      frecuencia_id
    } = req.body || {};

    if (!modalidad) {
      return res.status(400).json({
        error:
          "Debe seleccionar una modalidad"
      });
    }

    await client.query("BEGIN");

    const clienteResult =
      await client.query(
        `
        SELECT id
        FROM clientes
        WHERE id = $1
          AND deleted_at IS NULL
        `,
        [id]
      );

    if (clienteResult.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        error:
          "Cliente no encontrado"
      });
    }

    const modalidadResult =
      await client.query(
        `
        SELECT codigo
        FROM modalidades_atencion
        WHERE codigo = $1
          AND activo = true
        `,
        [modalidad]
      );

    if (modalidadResult.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error:
          "La modalidad seleccionada no existe o está inactiva"
      });
    }

    const result =
      await client.query(
        `
        INSERT INTO clientes_asignaciones (
          cliente_id,
          modalidad,
          ruta_id,
          vendedor_id,
          frecuencia_id,
          activo
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          true
        )
        RETURNING *
        `,
        [
          id,
          modalidad,
          ruta_id || null,
          vendedor_id || null,
          frecuencia_id || null
        ]
      );

    await client.query("COMMIT");

    res.status(201).json({
      mensaje:
        "Asignación creada correctamente",
      asignacion:
        result.rows[0]
    });

  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (_) {}

    console.error(
      "ERROR CREANDO ASIGNACION:",
      error
    );

    res.status(500).json({
      error:
        "Error al crear asignación",
      detalle:
        error.message
    });

  } finally {
    client.release();
  }
});


/*
PUT /clientes/:clienteId/asignaciones/:asignacionId
Actualiza una asignación individual
*/

router.put(
  "/:clienteId/asignaciones/:asignacionId",
  async (req, res) => {

    const client = await db.connect();

    try {
      const {
        clienteId,
        asignacionId
      } = req.params;

      const {
        modalidad,
        ruta_id,
        vendedor_id,
        frecuencia_id,
        activo
      } = req.body || {};

      if (!modalidad) {
        return res.status(400).json({
          error:
            "Debe seleccionar una modalidad"
        });
      }

      await client.query("BEGIN");

      const modalidadResult =
        await client.query(
          `
          SELECT codigo
          FROM modalidades_atencion
          WHERE codigo = $1
          `,
          [modalidad]
        );

      if (modalidadResult.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(400).json({
          error:
            "La modalidad seleccionada no existe"
        });
      }

      const result =
        await client.query(
          `
          UPDATE clientes_asignaciones
          SET
            modalidad = $1,
            ruta_id = $2,
            vendedor_id = $3,
            frecuencia_id = $4,
            activo = $5,
            updated_at = NOW()
          WHERE id = $6
            AND cliente_id = $7
          RETURNING *
          `,
          [
            modalidad,
            ruta_id || null,
            vendedor_id || null,
            frecuencia_id || null,
            activo !== false,
            asignacionId,
            clienteId
          ]
        );

      if (result.rows.length === 0) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          error:
            "Asignación no encontrada"
        });
      }

      await client.query("COMMIT");

      res.json({
        mensaje:
          "Asignación actualizada correctamente",
        asignacion:
          result.rows[0]
      });

    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch (_) {}

      console.error(
        "ERROR ACTUALIZANDO ASIGNACION:",
        error
      );

      res.status(500).json({
        error:
          "Error al actualizar asignación",
        detalle:
          error.message
      });

    } finally {
      client.release();
    }
  }
);

module.exports = router;
