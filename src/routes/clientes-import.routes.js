const express = require("express");
const multer = require("multer");
const XLSX = require("xlsx");
const fs = require("fs");
const formatoMaestro=require("../services/clientes-maestro-formato");
const pool = require("../config/database");
const { AsyncLocalStorage } = require("node:async_hooks");
const contextoImportacion = new AsyncLocalStorage();
const db = { query: (...args) => (contextoImportacion.getStore() || pool).query(...args) };

// La importación completa usa una sola conexión: un error revierte todo.
function importacionAtomica(fn) {
  return async (req, res) => {
    let c, respuesta, estado = 200;
    const salida = {
      status(n) { estado = n; return this; },
      json(datos) { respuesta = datos; return this; }
    };
    try {
      c = await pool.connect();
      await require("../services/clientes-rotacion").preparar(c);
      await formatoMaestro.prepararEjecucion(c);
      await c.query("BEGIN");
      const lock = await c.query("SELECT pg_try_advisory_xact_lock(73159421) AS obtenido");
      if (!lock.rows[0].obtenido) {
        await c.query("ROLLBACK");
        if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        return res.status(409).json({error: "Ya hay una importación de clientes en curso"});
      }
      await contextoImportacion.run(c, () => fn(req, salida));
      if (respuesta === undefined) throw Error("La importación no produjo una respuesta");
      await c.query(estado >= 400 ? "ROLLBACK" : "COMMIT");
      return res.status(estado).json(respuesta);
    } catch (e) {
      if (c) { try { await c.query("ROLLBACK"); } catch (_) {} }
      return res.status(500).json({error: "Importación cancelada; no se guardaron cambios", detalle: e.message});
    } finally { if (c) c.release(); }
  };
}

const router = express.Router();

const upload = multer({
  dest: "uploads/",
  limits: {
    fileSize: 25 * 1024 * 1024
  }
});

/*
=================================
FUNCIONES DE NORMALIZACIÓN
=================================
*/

function valorCampo(fila, nombre) {
  const clave = Object.keys(fila).find(
    k =>
      String(k)
        .trim()
        .toLowerCase() ===
      String(nombre)
        .trim()
        .toLowerCase()
  );

  return clave ? fila[clave] : null;
}

function valorCampoMultiple(fila, nombres) {
  for (const nombre of nombres) {
    const valor = valorCampo(fila, nombre);

    if (
      valor !== null &&
      valor !== undefined &&
      String(valor).trim() !== ""
    ) {
      return valor;
    }
  }

  return null;
}

function limpiarTexto(valor) {
  if (
    valor === null ||
    valor === undefined
  ) {
    return null;
  }

  const texto = String(valor)
    .trim()
    .replace(/\s+/g, " ");

  return texto === ""
    ? null
    : texto;
}

function normalizarTextoComparacion(valor) {
  const texto = limpiarTexto(valor);

  if (!texto) {
    return "";
  }

  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    // Equivalencia confirmada entre el maestro histórico y Usuarios.
    .replace(/\bCICCOLALO\b/g, "CICCOLALLO")
    .replace(/[.,;:()[\]{}"'`´]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizarCodigo(valor) {
  const texto = limpiarTexto(valor);

  if (!texto) {
    return null;
  }

  return texto.replace(/\.0$/, "");
}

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

function normalizarCategoria(valor) {
  const categoria = String(valor || "")
    .trim()
    .substring(0, 1)
    .toUpperCase();

  return ["A", "B", "C"].includes(categoria)
    ? categoria
    : null;
}

function normalizarModalidad(valor) {
  const modalidad = limpiarTexto(valor);

  if (!modalidad) {
    return null;
  }

  const codigo = modalidad
    .toUpperCase()
    .replace(/\s+/g, "");

  return ["PR", "TA", "WA", "FC", "FW"].includes(codigo)
    ? codigo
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

  let invertidas = false;

  /*
  Algunos maestros traen coordenadas sin el punto
  decimal. Ejemplos:

  -347760188  -> -34.7760188
  -58610785   -> -58.610785

  Recuperamos esos valores antes de validar o invertir
  latitud y longitud.
  */
  function recuperarDecimalCoordenada(valor) {
    if (
      valor === null ||
      !Number.isFinite(valor) ||
      valor === 0
    ) {
      return valor;
    }

    let corregido = valor;

    while (Math.abs(corregido) > 180) {
      corregido = corregido / 10;
    }

    return corregido;
  }

  latitud =
    recuperarDecimalCoordenada(latitud);

  longitud =
    recuperarDecimalCoordenada(longitud);

  /*
  Conservamos la corrección de columnas invertidas
  que ya utilizaba SEC.
  */
  if (
    latitud !== null &&
    longitud !== null &&
    Math.abs(latitud) > 45 &&
    Math.abs(longitud) < 45
  ) {
    const temporal = latitud;

    latitud = longitud;
    longitud = temporal;
    invertidas = true;
  }

  /*
  0 / 0 significa que el maestro no tiene una
  geolocalización útil para ese cliente.
  */
  if (latitud === 0) {
    latitud = null;
  }

  if (longitud === 0) {
    longitud = null;
  }

  /*
  Validación final de rangos GPS.
  */
  if (
    latitud !== null &&
    (latitud < -90 || latitud > 90)
  ) {
    latitud = null;
  }

  if (
    longitud !== null &&
    (longitud < -180 || longitud > 180)
  ) {
    longitud = null;
  }

  return {
    latitud,
    longitud,
    invertidas
  };
}

function tokensNombre(valor) {
  const normalizado =
    normalizarTextoComparacion(valor);

  if (!normalizado) {
    return [];
  }

  return normalizado
    .split(" ")
    .filter(Boolean);
}

function todosLosTokensEstan(
  tokensBuscados,
  tokensCandidato
) {
  if (
    tokensBuscados.length === 0 ||
    tokensCandidato.length === 0
  ) {
    return false;
  }

  return tokensBuscados.every(
    token =>
      tokensCandidato.includes(token)
  );
}

function nombresCompatibles(
  nombreExcel,
  nombreUsuario
) {
  const excel =
    normalizarTextoComparacion(
      nombreExcel
    );

  const usuario =
    normalizarTextoComparacion(
      nombreUsuario
    );

  if (!excel || !usuario) {
    return false;
  }

  if (excel === usuario) {
    return true;
  }

  const tokensExcel =
    tokensNombre(excel);

  const tokensUsuario =
    tokensNombre(usuario);

  /*
  Permite casos seguros como:
  "ROCIO URANGA"
  contra
  "ROCIO URANGA DEL CAMPO"

  También funciona aunque el orden sea:
  "URANGA ROCIO"
  */
  return (
    todosLosTokensEstan(
      tokensExcel,
      tokensUsuario
    ) ||
    todosLosTokensEstan(
      tokensUsuario,
      tokensExcel
    )
  );
}

/*
=================================
BÚSQUEDAS AUXILIARES
=================================
*/

async function buscarFrecuencia(valor) {
  const nombre = limpiarTexto(valor);

  if (!nombre) {
    return null;
  }

  const result = await db.query(
    `
    SELECT id
    FROM frecuencias
    WHERE UPPER(TRIM(nombre)) =
          UPPER(TRIM($1))
    LIMIT 1
    `,
    [nombre]
  );

  return result.rows[0]?.id || null;
}

async function buscarCanal(valor) {
  const nombre = limpiarTexto(valor);

  if (!nombre) {
    return null;
  }

  /*
  Primero intentamos coincidencia exacta ignorando
  mayúsculas/minúsculas y espacios exteriores.
  */
  const exacto = await db.query(
    `
    SELECT id, nombre
    FROM canales
    WHERE deleted_at IS NULL
      AND UPPER(TRIM(nombre)) =
          UPPER(TRIM($1))
    LIMIT 1
    `,
    [nombre]
  );

  if (exacto.rows.length > 0) {
    return exacto.rows[0].id;
  }

  /*
  Si el nombre del Excel no coincide exactamente,
  hacemos una segunda búsqueda normalizada.

  Esto permite resolver diferencias habituales como:
  - mayúsculas/minúsculas
  - tildes
  - puntos, comas o paréntesis
  - espacios dobles
  */
  const canalesResult = await db.query(
    `
    SELECT id, nombre
    FROM canales
    WHERE deleted_at IS NULL
    ORDER BY nombre
    `
  );

  const canalBuscado =
    normalizarTextoComparacion(nombre);

  if (!canalBuscado) {
    return null;
  }

  const coincidencias =
    canalesResult.rows.filter(
      canal =>
        normalizarTextoComparacion(
          canal.nombre
        ) === canalBuscado
    );

  /*
  Solo asignamos automáticamente cuando existe
  una única coincidencia. Si hubiera más de una,
  preferimos no adivinar.
  */
  return coincidencias.length === 1
    ? coincidencias[0].id
    : null;
}

async function obtenerOCrearRuta(valor) {
  const rutaNombre =
    normalizarCodigo(valor);

  if (!rutaNombre) {
    return {
      rutaId: null,
      creada: false,
      nombre: null,
      vendedorIdActual: null
    };
  }

  let result = await db.query(
    `
    SELECT
      id,
      nombre,
      vendedor_id,
      activo
    FROM rutas
    WHERE UPPER(TRIM(nombre)) =
          UPPER(TRIM($1))
    LIMIT 1
    `,
    [rutaNombre]
  );

  if (result.rows.length > 0) {
    /*
    Si la ruta aparece en el maestro actual,
    se considera una ruta vigente.
    */
    if (result.rows[0].activo === false) {
      await db.query(
        `
        UPDATE rutas
        SET
          activo = true,
          updated_at = NOW()
        WHERE id = $1
        `,
        [result.rows[0].id]
      );
    }

    return {
      rutaId: result.rows[0].id,
      creada: false,
      nombre: result.rows[0].nombre,
      vendedorIdActual:
        result.rows[0].vendedor_id
    };
  }

  result = await db.query(
    `
    INSERT INTO rutas (
      nombre,
      activo
    )
    VALUES ($1, true)
    RETURNING
      id,
      nombre,
      vendedor_id
    `,
    [rutaNombre]
  );

  return {
    rutaId: result.rows[0].id,
    creada: true,
    nombre: result.rows[0].nombre,
    vendedorIdActual: null
  };
}

async function cargarVendedores() {
  const result = await db.query(
    `
    SELECT
      id,
      nombre,
      apellido,
      legajo,
      activo
    FROM usuarios
    WHERE deleted_at IS NULL
      AND (
        UPPER(TRIM(rol)) = 'VENDEDOR'
        OR id IN (
          SELECT vendedor_id
          FROM rutas
          WHERE vendedor_id IS NOT NULL
        )
      )
    ORDER BY nombre, apellido
    `
  );

  return result.rows.map(
    vendedor => {
      const nombreCompleto =
        limpiarTexto(
          `${vendedor.nombre || ""} ${vendedor.apellido || ""}`
        ) || "";

      const apellidoNombre =
        limpiarTexto(
          `${vendedor.apellido || ""} ${vendedor.nombre || ""}`
        ) || "";

      return {
        ...vendedor,

        nombre_completo:
          nombreCompleto,

        apellido_nombre:
          apellidoNombre,

        clave_nombre:
          normalizarTextoComparacion(
            nombreCompleto
          ),

        clave_apellido_nombre:
          normalizarTextoComparacion(
            apellidoNombre
          ),

        legajo_normalizado:
          normalizarCodigo(
            vendedor.legajo
          )
      };
    }
  );
}

function buscarVendedor(
  vendedores,
  fila
) {
  /*
  Si en algún momento el maestro incorpora
  legajo, esta búsqueda tiene prioridad porque
  es inequívoca.
  */
  const legajoExcel =
    normalizarCodigo(
      valorCampoMultiple(
        fila,
        [
          "legajo",
          "legajo_vendedor",
          "vendedor_legajo",
          "legajo vendedor"
        ]
      )
    );

  if (legajoExcel) {
    const porLegajo =
      vendedores.filter(
        vendedor =>
          vendedor.legajo_normalizado ===
          legajoExcel
      );

    if (porLegajo.length === 1) {
      return {
        vendedor: porLegajo[0],
        metodo: "LEGAJO",
        valorBuscado: legajoExcel,
        coincidencias: porLegajo
      };
    }

    if (porLegajo.length > 1) {
      return {
        vendedor: null,
        metodo: "LEGAJO_AMBIGUO",
        valorBuscado: legajoExcel,
        coincidencias: porLegajo
      };
    }
  }

  const nombreExcel =
    limpiarTexto(
      valorCampoMultiple(
        fila,
        [
          "vendedor",
          "vendedor_nombre",
          "nombre_vendedor",
          "vendedor nombre"
        ]
      )
    );

  if (!nombreExcel) {
    return {
      vendedor: null,
      metodo: "SIN_DATO",
      valorBuscado: null,
      coincidencias: []
    };
  }

  const clave =
    normalizarTextoComparacion(
      nombreExcel
    );

  /*
  1. Coincidencia exacta:
  Nombre Apellido
  o
  Apellido Nombre
  */
  const exactas =
    vendedores.filter(
      vendedor =>
        vendedor.clave_nombre === clave ||
        vendedor.clave_apellido_nombre === clave
    );

  if (exactas.length === 1) {
    return {
      vendedor: exactas[0],
      metodo: "NOMBRE_EXACTO",
      valorBuscado: nombreExcel,
      coincidencias: exactas
    };
  }

  if (exactas.length > 1) {
    return {
      vendedor: null,
      metodo: "NOMBRE_EXACTO_AMBIGUO",
      valorBuscado: nombreExcel,
      coincidencias: exactas
    };
  }

  /*
  2. Coincidencia flexible, pero segura:
  todos los tokens de uno deben estar incluidos
  en el otro.

  Ejemplo:
  Excel: "Rocio Uranga"
  Usuario: "Rocio Uranga del Campo"
  */
  const flexibles =
    vendedores.filter(
      vendedor =>
        nombresCompatibles(
          nombreExcel,
          vendedor.nombre_completo
        ) ||
        nombresCompatibles(
          nombreExcel,
          vendedor.apellido_nombre
        )
    );

  if (flexibles.length === 1) {
    return {
      vendedor: flexibles[0],
      metodo: "NOMBRE_FLEXIBLE",
      valorBuscado: nombreExcel,
      coincidencias: flexibles
    };
  }

  return {
    vendedor: null,
    metodo:
      flexibles.length > 1
        ? "NOMBRE_FLEXIBLE_AMBIGUO"
        : "NO_ENCONTRADO",
    valorBuscado: nombreExcel,
    coincidencias: flexibles
  };
}

async function guardarAsignacionCliente({
  clienteId,
  modalidad,
  rutaId,
  vendedorId,
  frecuenciaId
}) {
  if (!clienteId || !modalidad) {
    return {
      creada: false,
      existente: false
    };
  }

  const existente = await db.query(
    `
    SELECT id
    FROM clientes_asignaciones
    WHERE cliente_id = $1
      AND modalidad = $2
      AND ruta_id IS NOT DISTINCT FROM $3::uuid
      AND vendedor_id IS NOT DISTINCT FROM $4::uuid
      AND frecuencia_id IS NOT DISTINCT FROM $5::uuid
    ORDER BY activo DESC,updated_at DESC NULLS LAST,created_at DESC,id
    LIMIT 1
    `,
    [
      clienteId,
      modalidad,
      rutaId,
      vendedorId,
      frecuenciaId
    ]
  );

  if (existente.rows.length > 0) {
    await db.query(
      `
      UPDATE clientes_asignaciones
      SET
        activo = true,
        updated_at = NOW()
      WHERE id = $1
      `,
      [existente.rows[0].id]
    );

    return {
      creada: false,
      existente: true
    };
  }

  await db.query(
    `
    INSERT INTO clientes_asignaciones (
      cliente_id,
      modalidad,
      ruta_id,
      vendedor_id,
      frecuencia_id,
      activo
    )
    VALUES ($1, $2, $3, $4, $5, true)
    `,
    [
      clienteId,
      modalidad,
      rutaId,
      vendedorId,
      frecuenciaId
    ]
  );

  return {
    creada: true,
    existente: false
  };
}

function agregarCandidatoRuta(
  mapa,
  rutaResultado,
  vendedorResultado,
  codigoCliente
) {
  if (!rutaResultado.rutaId) {
    return;
  }

  if (
    !mapa.has(
      rutaResultado.rutaId
    )
  ) {
    mapa.set(
      rutaResultado.rutaId,
      {
        rutaId:
          rutaResultado.rutaId,

        ruta:
          rutaResultado.nombre,

        vendedorIdAnterior:
          rutaResultado.vendedorIdActual,

        vendedoresIds:
          new Set(),

        vendedoresExcel:
          new Set(),

        vendedoresResueltos:
          new Map(),

        clientes:
          0,

        clientesConVendedor:
          0,

        clientesSinVendedor:
          0,

        ejemplosClientes:
          []
      }
    );
  }

  const registro =
    mapa.get(
      rutaResultado.rutaId
    );

  registro.clientes++;

  if (
    registro.ejemplosClientes.length < 5
  ) {
    registro.ejemplosClientes.push(
      codigoCliente
    );
  }

  if (
    vendedorResultado.valorBuscado
  ) {
    registro.vendedoresExcel.add(
      vendedorResultado.valorBuscado
    );
  }

  if (vendedorResultado.vendedor) {
    registro.clientesConVendedor++;

    registro.vendedoresIds.add(
      vendedorResultado.vendedor.id
    );

    registro.vendedoresResueltos.set(
      vendedorResultado.vendedor.id,
      vendedorResultado.vendedor.nombre_completo
    );
  } else {
    registro.clientesSinVendedor++;
  }
}

/*
=================================
IMPORTAR CLIENTES
=================================
*/

router.post('/hojas',upload.single('archivo'),async(req,res)=>{
  try{if(!req.file)return res.status(400).json({error:'Seleccioná un Excel.'});const w=XLSX.readFile(req.file.path);const hojas=w.SheetNames.map(hoja=>{const {filas,filasOrigen,filasConsolidadas}=formatoMaestro.leerHoja(w,hoja,XLSX);return {nombre:hoja,filas:filas.length,filas_origen:filasOrigen,filas_consolidadas:filasConsolidadas,clientes:new Set(filas.map(f=>f.codigo_cliente).filter(Boolean)).size,ejecucion_mk:[...new Set(filas.filter(f=>f.__ejecucion_mk).map(f=>f.codigo_cliente).filter(Boolean))]};});res.json({hojas});}
  catch(e){res.status(400).json({error:'No se pudo leer el Excel. Revisá el archivo.'});}
  finally{if(req.file?.path&&fs.existsSync(req.file.path))fs.unlinkSync(req.file.path);}
});

router.post(
  "/",
  upload.single("archivo"),
  importacionAtomica(async (req, res) => {
    let archivoTemporal = null;

    try {
      if (!req.file) {
        return res.status(400).json({
          error:
            "No se recibió archivo Excel"
        });
      }

      archivoTemporal =
        req.file.path;

      const workbook =
        XLSX.readFile(
          req.file.path
        );

      let lectura;
      try { lectura=formatoMaestro.leerHoja(workbook,req.body?.hoja,XLSX); }
      catch(e){return res.status(400).json({error:e.message});}
      const {hoja:hojaImportada,filas,filasOrigen,filasConsolidadas}=lectura;
      // In a raw master, a physical assignment (including MK) owns the client card.
      // Remote attention remains a separate assignment even if its row appeared first.
      if(filas.some(f=>f.__ejecucion_mk))filas.sort((a,b)=>(a.modalidad==='PR'?0:1)-(b.modalidad==='PR'?0:1));
      const idsEjecucionMK=new Set();
      let codigosSeleccionados=null;
      if(req.body?.solo_codigos){
        try{const lista=JSON.parse(req.body.solo_codigos);if(!Array.isArray(lista)||lista.length>10000||lista.some(x=>typeof x!=='string'||!/^\d{1,20}$/.test(x)))throw Error();codigosSeleccionados=new Set(lista);filas.splice(0,filas.length,...filas.filter(f=>codigosSeleccionados.has(f.codigo_cliente)));}
        catch{return res.status(400).json({error:'Lista de clientes seleccionados inválida.'});}
      }
      const hayRotacion=filas.some(f=>f.__rotacion_dias!==null);
      let inicioRotacion=null;
      if(hayRotacion){try{inicioRotacion=require('../services/clientes-rotacion').inicio(req.body?.inicio_rotacion);}catch(e){return res.status(400).json({error:e.message});}}


      if (filas.length === 0) {
        return res.status(400).json({
          error:
            "El archivo Excel no contiene filas para importar"
        });
      }

      const primeraFila =
        filas[0];

      const tieneCodigoCliente =
        Object.keys(
          primeraFila
        ).some(
          clave =>
            String(clave)
              .trim()
              .toLowerCase() ===
            "codigo_cliente"
        );

      if (!tieneCodigoCliente) {
        return res.status(400).json({
          error:
            'El Excel debe contener la columna "codigo_cliente"'
        });
      }

      if(hayRotacion)await require('../services/clientes-rotacion').preparar(db);
      const canalesNuevos = await formatoMaestro.asegurarCanalesMaestro(db,filas);
      const vendedores =
        await cargarVendedores();

      const camposModalidad = ["Modalidad de atencion", "Modalidad de atención", "modalidad_de_atencion", "modalidad_de_atención", "modalidad", "modo", "tipo_modalidad", "tipo modalidad"];
      const maestroHabitual = !filas.some(f => limpiarTexto(valorCampoMultiple(f, camposModalidad)));
      const sincronizarMaestro = maestroHabitual || hayRotacion;
      const filasRecibidas = filas.length;
      const numerosOriginales = new Map(filas.map((f,i)=>[f,f.__numero_fila_origen||i+2]));
      // Compatibilidad puntual con BACK REBESA anterior a la reestructuración
      // confirmada el 15/10/2026. Solo se activa con ambas señales del maestro viejo.
      const rutaDeFila = f => normalizarCodigo(valorCampo(f, "ruta"));
      const vendedorDeFila = f => normalizarTextoComparacion(valorCampoMultiple(f, ["vendedor", "vendedor_nombre", "nombre_vendedor", "vendedor nombre"]));
      const aplicarReestructuracion = maestroHabitual &&
        filas.some(f => rutaDeFila(f) === "12" && vendedorDeFila(f) === "VERA ALAN") &&
        filas.some(f => rutaDeFila(f) === "36" && (!vendedorDeFila(f) || vendedorDeFila(f) === "#N/A"));
      let filasRuta36Retiradas = 0, filasRuta12Corregidas = 0;
      if (aplicarReestructuracion) {
        const juliana = buscarVendedor(vendedores, {vendedor: "Juliana Lazarte"}).vendedor;
        if (!juliana || !juliana.activo) throw Error("Juliana Lazarte no está disponible en Usuarios; no se guardaron cambios");
        const vigentes = filas.filter(f => {
          if (rutaDeFila(f) === "36") { filasRuta36Retiradas++; return false; }
          return normalizarCodigo(valorCampo(f, "codigo_cliente")) !== "55777";
        });
        for (const f of vigentes) {
          if (rutaDeFila(f) === "12" && vendedorDeFila(f) === "VERA ALAN") {
            for (const k of Object.keys(f)) {
              if (["vendedor", "vendedor_nombre", "nombre_vendedor", "vendedor nombre"].includes(k.trim().toLowerCase())) f[k] = "Juliana Lazarte";
              if (["legajo", "legajo_vendedor", "vendedor_legajo", "legajo vendedor"].includes(k.trim().toLowerCase())) f[k] = null;
            }
            f.vendedor = "Juliana Lazarte";
            filasRuta12Corregidas++;
          }
        }
        filas.splice(0, filas.length, ...vigentes);
      }
      const rutasConfiguradas = await db.query("SELECT id,nombre,tipo_atencion,vendedor_id FROM rutas");
      const tiposRuta = new Map(rutasConfiguradas.rows.map(r => [normalizarTextoComparacion(r.nombre), r]));
      const sincronizarPr = new Map();
      const sincronizarTele = new Map();
      const codigosClientes = new Map();
      const telePendientes = new Set();
      let asignacionesTeleCreadas = 0, asignacionesTeleRetiradas = 0;
      // Validar antes de escribir: si una fila de un cliente queda pendiente,
      // se conserva toda su ficha y todas sus asignaciones de esta importación.
      const pendientes = new Map();
      const clientesBloqueados = new Set();
      const rutasPendientes = new Set();
      const frecuenciasCache = new Map();
      const canalesCache = new Map();
      const motivosFila = new Map();
      const vendedoresPorRuta = new Map();
      if (sincronizarMaestro) {
        for (const f of filas) {
          const codigo = normalizarCodigo(valorCampo(f,"codigo_cliente"));
          const ruta = rutaDeFila(f);
          const configuracion = tiposRuta.get(normalizarTextoComparacion(ruta));
          const vendedor = buscarVendedor(vendedores,f).vendedor;
          const frecuencia = limpiarTexto(valorCampo(f,"frecuencia"));
          const fk = (frecuencia || "").toUpperCase();
          if (!frecuenciasCache.has(fk)) frecuenciasCache.set(fk,await buscarFrecuencia(frecuencia));
          let motivo = null;
          if (!configuracion || !["PRESENCIAL","FACE_AND_CALL","FACE_AND_WHATSAPP","TELEVENTA","WHATSAPP"].includes(configuracion.tipo_atencion)) motivo="Ruta sin configuración reconocida: "+(ruta||"vacía");
          else if (hayRotacion && f.modalidad==='PR' && configuracion.tipo_atencion!=='PRESENCIAL') motivo='Atención presencial en una ruta configurada para atención remota: '+ruta;
          else if (!vendedor || ((hayRotacion?f.modalidad==='PR':configuracion.tipo_atencion === "PRESENCIAL") && !vendedor.activo)) motivo="Vendedor no resuelto o inactivo para calle: "+(vendedorDeFila(f)||"vacío");
          else if (!frecuenciasCache.get(fk)) motivo="Frecuencia no encontrada: "+(frecuencia||"vacía");
          if (motivo) {
            if (codigo) {
              pendientes.set(codigo,motivo);
              // Una televenta pendiente no bloquea la nueva PR del mismo cliente.
              if (!configuracion || (hayRotacion?f.modalidad==='PR':configuracion.tipo_atencion === "PRESENCIAL")) clientesBloqueados.add(codigo);
              else telePendientes.add(codigo);
            }
            if (ruta) rutasPendientes.add(normalizarTextoComparacion(ruta));
            motivosFila.set(f,motivo);
          }
          if (vendedor && (!hayRotacion || (f.modalidad==='PR' && configuracion?.tipo_atencion==='PRESENCIAL'))) {
            if (!vendedoresPorRuta.has(ruta)) vendedoresPorRuta.set(ruta,new Set());
            vendedoresPorRuta.get(ruta).add(vendedor.id);
          }
        }
        for (const [ruta,ids] of vendedoresPorRuta) {
          if (ids.size>1) {
            rutasPendientes.add(normalizarTextoComparacion(ruta));
            for (const f of filas.filter(f=>rutaDeFila(f)===ruta)) {
              const motivo="Ruta con varios vendedores en el archivo: "+ruta;
              pendientes.set(normalizarCodigo(valorCampo(f,"codigo_cliente")),motivo);
              if (tiposRuta.get(normalizarTextoComparacion(ruta))?.tipo_atencion === "PRESENCIAL") clientesBloqueados.add(normalizarCodigo(valorCampo(f,"codigo_cliente")));
              else telePendientes.add(normalizarCodigo(valorCampo(f,"codigo_cliente")));
              motivosFila.set(f,motivo);
            }
          }
        }
      }
      let asignacionesPrRetiradas = 0;
      let fichasPrSincronizadas = 0;

      let importados = 0;
      let actualizados = 0;
      let sinCambios = 0;
      let omitidos = 0;
      let suspendidos = 0;
      let reactivados = 0;

      let rutasCreadas = 0;
      let rutasAsignadas = 0;
      let rutasSinCambio = 0;
      let rutasConConflicto = 0;
      let rutasSinVendedorExcel = 0;

      let clientesAsignadosDirectamente = 0;

      let asignacionesCreadas = 0;
      let asignacionesExistentes = 0;
      let filasSinModalidad = 0;
      let modalidadesNoReconocidas = 0;

      let sinCoordenadas = 0;
      let coordenadasInvertidas = 0;

      let vendedoresExactos = 0;
      let vendedoresFlexibles = 0;
      let vendedoresPorLegajo = 0;
      let vendedoresNoEncontrados = 0;
      let vendedoresAmbiguos = 0;

      const errores = [];
      const advertencias = [];
      const codigosImportados = [];

      const vendedoresEncontrados =
        new Set();

      /*
      Acumulamos la relación Ruta -> Vendedor
      durante toda la lectura y recién al final
      actualizamos la tabla rutas.

      Esto evita que "gane el primero" si el Excel
      tiene una inconsistencia.
      */
      const auditoriaRutas =
        new Map();

      /*
      Contamos cuántas veces aparece cada cliente en el maestro.
      Esto permite separar la ficha física del cliente de sus
      múltiples asignaciones comerciales.
      */
      const cantidadFilasPorCliente =
        new Map();

      for (const filaConteo of filas) {
        const codigoConteo =
          normalizarCodigo(
            valorCampo(
              filaConteo,
              "codigo_cliente"
            )
          );

        if (!codigoConteo) {
          continue;
        }

        cantidadFilasPorCliente.set(
          codigoConteo,
          (cantidadFilasPorCliente.get(codigoConteo) || 0) + 1
        );
      }

      /*
      La ficha tradicional de clientes se procesa una sola vez
      por código durante la importación. Las demás filas del mismo
      cliente se conservan únicamente como asignaciones comerciales.
      */
      const clientesMaestroProcesados =
        new Set();

      for (
        let indice = 0;
        indice < filas.length;
        indice++
      ) {
        const fila =
          filas[indice];

        const numeroFila = numerosOriginales.get(fila) || indice + 2;

        try {
          const codigoCliente =
            normalizarCodigo(
              valorCampo(
                fila,
                "codigo_cliente"
              )
            );

          if (!codigoCliente) {
            omitidos++;

            errores.push({
              fila: numeroFila,
              motivo:
                "La fila no tiene codigo_cliente"
            });

            continue;
          }

          codigosImportados.push(
            codigoCliente
          );

          if (sincronizarMaestro && (motivosFila.has(fila) || clientesBloqueados.has(codigoCliente))) {
            omitidos++;
            errores.push({fila:numeroFila,codigo_cliente:codigoCliente,motivo:motivosFila.get(fila)||("Otra fila del mismo cliente está pendiente: "+pendientes.get(codigoCliente))});
            continue;
          }

          const cantidadFilasCliente =
            cantidadFilasPorCliente.get(
              codigoCliente
            ) || 1;

          const clienteRepetidoEnMaestro =
            cantidadFilasCliente > 1;

          const procesarFichaMaestra =
            !clientesMaestroProcesados.has(
              codigoCliente
            );

          const nombre =
            limpiarTexto(
              valorCampo(
                fila,
                "nombre"
              )
            );

          const direccion =
            limpiarTexto(
              valorCampo(
                fila,
                "direccion"
              )
            );

          const localidad =
            limpiarTexto(
              valorCampo(
                fila,
                "localidad"
              )
            );

          const coordenadas =
            normalizarCoordenadas(
              valorCampo(
                fila,
                "latitud"
              ),
              valorCampo(
                fila,
                "longitud"
              )
            );

          if (
            coordenadas.invertidas
          ) {
            coordenadasInvertidas++;
          }

          if (
            coordenadas.latitud === null ||
            coordenadas.longitud === null
          ) {
            sinCoordenadas++;
          }

          const categoria =
            normalizarCategoria(
              valorCampo(
                fila,
                "categoria"
              )
            );

          const modalidadExcel =
            valorCampoMultiple(
              fila,
              [
                "Modalidad de atencion",
                "Modalidad de atención",
                "modalidad de atencion",
                "modalidad de atención",
                "modalidad_de_atencion",
                "modalidad_de_atención",
                "modalidad",
                "modo",
                "tipo_modalidad",
                "tipo modalidad"
              ]
            );

          let modalidad = normalizarModalidad(modalidadExcel);
          if (maestroHabitual) {
            const nombreRuta = normalizarCodigo(valorCampo(fila, "ruta"));
            const configuracion = tiposRuta.get(normalizarTextoComparacion(nombreRuta));
            if (!configuracion || !["PRESENCIAL", "FACE_AND_CALL", "FACE_AND_WHATSAPP", "TELEVENTA", "WHATSAPP"].includes(configuracion.tipo_atencion)) {
              throw Error("Ruta sin configuración de atención reconocida: " + (nombreRuta || "vacía"));
            }
            // Solo PRESENCIAL genera PR. Las otras modalidades existentes se conservan.
            modalidad = configuracion.tipo_atencion === "PRESENCIAL" ? "PR" : null;
          }

          if (!limpiarTexto(modalidadExcel)) {
            filasSinModalidad++;
          } else if (!modalidad) {
            modalidadesNoReconocidas++;

            advertencias.push({
              fila: numeroFila,
              codigo_cliente:
                codigoCliente,
              modalidad:
                limpiarTexto(modalidadExcel),
              motivo:
                `Modalidad no reconocida: ` +
                `${limpiarTexto(modalidadExcel)}. ` +
                `Se importó el cliente, pero no se creó la asignación comercial.`
            });
          }

          const frecuenciaExcel =
            valorCampo(
              fila,
              "frecuencia"
            );

          const canalExcel =
            valorCampo(
              fila,
              "canal"
            );

          const fkFila=(limpiarTexto(frecuenciaExcel)||'').toUpperCase();
          if(!frecuenciasCache.has(fkFila))frecuenciasCache.set(fkFila,await buscarFrecuencia(frecuenciaExcel));
          const frecuenciaId=frecuenciasCache.get(fkFila);

          const ckFila=normalizarTextoComparacion(canalExcel);
          if(!canalesCache.has(ckFila))canalesCache.set(ckFila,await buscarCanal(canalExcel));
          const canalId=canalesCache.get(ckFila);

          if (
            limpiarTexto(
              frecuenciaExcel
            ) &&
            !frecuenciaId
          ) {
            advertencias.push({
              fila: numeroFila,
              codigo_cliente:
                codigoCliente,
              motivo:
                `No se encontró la frecuencia: ` +
                `${limpiarTexto(frecuenciaExcel)}`
            });
          }

          if (
            limpiarTexto(
              canalExcel
            ) &&
            !canalId
          ) {
            advertencias.push({
              fila: numeroFila,
              codigo_cliente:
                codigoCliente,
              motivo:
                `No se encontró el canal: ` +
                `${limpiarTexto(canalExcel)}`
            });
          }

          const rutaResultado =
            await obtenerOCrearRuta(
              valorCampo(
                fila,
                "ruta"
              )
            );

          const rutaId =
            rutaResultado.rutaId;

          if (
            rutaResultado.creada
          ) {
            rutasCreadas++;
          }

          const vendedorResultado =
            buscarVendedor(
              vendedores,
              fila
            );

          const vendedor =
            vendedorResultado.vendedor;

          if (sincronizarMaestro) {
            if (!frecuenciaId) throw Error("Frecuencia no encontrada: " + frecuenciaExcel);
            if (!vendedor || (modalidad === "PR" && !vendedor.activo)) throw Error("Vendedor no resuelto o inactivo para calle: " + (vendedorResultado.valorBuscado || "vacío"));
          }

          if (vendedor) {
            vendedoresEncontrados.add(
              vendedor.id
            );

            if (
              vendedorResultado.metodo ===
              "LEGAJO"
            ) {
              vendedoresPorLegajo++;
            }

            if (
              vendedorResultado.metodo ===
              "NOMBRE_EXACTO"
            ) {
              vendedoresExactos++;
            }

            if (
              vendedorResultado.metodo ===
              "NOMBRE_FLEXIBLE"
            ) {
              vendedoresFlexibles++;
            }

            if (
              vendedor.activo === false
            ) {
              advertencias.push({
                fila: numeroFila,
                codigo_cliente:
                  codigoCliente,
                vendedor:
                  vendedor.nombre_completo,
                motivo:
                  "El vendedor está inactivo, pero fue encontrado"
              });
            }
          } else if (
            vendedorResultado.valorBuscado
          ) {
            const ambiguo =
              vendedorResultado.metodo
                .includes("AMBIGUO");

            if (ambiguo) {
              vendedoresAmbiguos++;
            } else {
              vendedoresNoEncontrados++;
            }

            advertencias.push({
              fila: numeroFila,
              codigo_cliente:
                codigoCliente,
              vendedor:
                vendedorResultado.valorBuscado,
              coincidencias:
                vendedorResultado
                  .coincidencias
                  .map(v =>
                    v.nombre_completo
                  ),
              metodo:
                vendedorResultado.metodo,
              motivo:
                ambiguo
                  ? `El vendedor "${vendedorResultado.valorBuscado}" ` +
                    `coincide con más de un usuario. No se asignó automáticamente.`
                  : `No se encontró el vendedor ` +
                    `"${vendedorResultado.valorBuscado}" en Usuarios`
            });
          }

          /*
          Registramos la relación que trae el Excel
          para auditarla al final.
          */
          if(!hayRotacion || tiposRuta.get(normalizarTextoComparacion(rutaDeFila(fila)))?.tipo_atencion!=='PRESENCIAL' || modalidad==='PR'){
          agregarCandidatoRuta(
            auditoriaRutas,
            rutaResultado,
            vendedorResultado,
            codigoCliente
          );
          }

          /*
          =============================
          BUSCAR CLIENTE EXISTENTE
          =============================
          */

          const existente =
            await db.query(
              `
              SELECT *
              FROM clientes
              WHERE codigo_cliente = $1
                AND deleted_at IS NULL
              ORDER BY
                updated_at DESC NULLS LAST,
                created_at DESC NULLS LAST
              LIMIT 1
              `,
              [codigoCliente]
            );

          /*
          Si hay ruta, el vendedor efectivo se obtiene
          desde la ruta.

          Solo si NO hay ruta se guarda vendedor directo
          en clientes.vendedor_id.
          */
          const vendedorDirecto =
            !rutaId &&
            vendedor
              ? vendedor.id
              : null;

          let clienteIdProcesado = null;

          if (
            existente.rows.length > 0
          ) {
            const clienteActual =
              existente.rows[0];

            clienteIdProcesado =
              clienteActual.id;

            if (
              clienteActual.activo === false
            ) {
              reactivados++;
            }

            if (
              vendedorDirecto &&
              clienteActual.vendedor_id !==
                vendedorDirecto
            ) {
              clientesAsignadosDirectamente++;
            }

            /*
            Las coordenadas corregidas manualmente
            desde SEC tienen prioridad.
            */
            const latitudActual =
              normalizarNumero(
                clienteActual.latitud
              );

            const longitudActual =
              normalizarNumero(
                clienteActual.longitud
              );

            const tieneCoordenadasActuales =
              latitudActual !== null &&
              longitudActual !== null &&
              latitudActual !== 0 &&
              longitudActual !== 0;

            const valoresNuevos = {
              nombre:
                nombre ??
                clienteActual.nombre,

              direccion:
                direccion ??
                clienteActual.direccion,

              localidad:
                localidad ??
                clienteActual.localidad,

              latitud:
                tieneCoordenadasActuales
                  ? clienteActual.latitud
                  : coordenadas.latitud,

              longitud:
                tieneCoordenadasActuales
                  ? clienteActual.longitud
                  : coordenadas.longitud,

              categoria:
                categoria ??
                clienteActual.categoria,

              /*
              COMPATIBILIDAD CON SEC ACTUAL:
              si el cliente aparece más de una vez en el maestro,
              sus campos operativos tradicionales NO se pisan con
              una de las múltiples asignaciones. Las asignaciones
              completas quedan en clientes_asignaciones.
              */
              frecuencia_id:
                clienteRepetidoEnMaestro
                  ? clienteActual.frecuencia_id
                  : (
                      frecuenciaId ??
                      clienteActual.frecuencia_id
                    ),

              canal_id:
                canalId ??
                clienteActual.canal_id,

              ruta_id:
                clienteRepetidoEnMaestro
                  ? clienteActual.ruta_id
                  : (
                      rutaId ??
                      clienteActual.ruta_id
                    ),

              vendedor_id:
                clienteRepetidoEnMaestro
                  ? clienteActual.vendedor_id
                  : (
                      rutaId
                        ? null
                        : vendedorDirecto
                    ),

              radio_geocerca:
                30,

              activo:
                true
            };

            const cambio =
              String(
                clienteActual.nombre ?? ""
              ) !==
                String(
                  valoresNuevos.nombre ?? ""
                ) ||

              String(
                clienteActual.direccion ?? ""
              ) !==
                String(
                  valoresNuevos.direccion ?? ""
                ) ||

              String(
                clienteActual.localidad ?? ""
              ) !==
                String(
                  valoresNuevos.localidad ?? ""
                ) ||

              Number(
                clienteActual.latitud
              ) !==
                Number(
                  valoresNuevos.latitud
                ) ||

              Number(
                clienteActual.longitud
              ) !==
                Number(
                  valoresNuevos.longitud
                ) ||

              clienteActual.categoria !==
                valoresNuevos.categoria ||

              clienteActual.frecuencia_id !==
                valoresNuevos.frecuencia_id ||

              clienteActual.canal_id !==
                valoresNuevos.canal_id ||

              clienteActual.ruta_id !==
                valoresNuevos.ruta_id ||

              clienteActual.vendedor_id !==
                valoresNuevos.vendedor_id ||

              Number(
                clienteActual.radio_geocerca
              ) !== 30 ||

              clienteActual.activo !== true;

            if (procesarFichaMaestra) {
              await db.query(
              `
              UPDATE clientes
              SET
                nombre = $1,
                direccion = $2,
                localidad = $3,
                latitud = $4,
                longitud = $5,
                radio_geocerca = 30,
                categoria = $6,
                frecuencia_id = $7,
                canal_id = $8,
                ruta_id = $9,
                vendedor_id = $10,
                activo = true,
                updated_at =
                  CASE
                    WHEN $11::boolean = true
                    THEN NOW()
                    ELSE updated_at
                  END
              WHERE id = $12
              `,
              [
                valoresNuevos.nombre,
                valoresNuevos.direccion,
                valoresNuevos.localidad,
                valoresNuevos.latitud,
                valoresNuevos.longitud,
                valoresNuevos.categoria,
                valoresNuevos.frecuencia_id,
                valoresNuevos.canal_id,
                valoresNuevos.ruta_id,
                valoresNuevos.vendedor_id,
                cambio,
                clienteActual.id
              ]
            );

              if (cambio) {
                actualizados++;
              } else {
                sinCambios++;
              }

              clientesMaestroProcesados.add(
                codigoCliente
              );
            }

          } else {
            /*
            =============================
            CREAR CLIENTE NUEVO
            =============================
            */

            const nuevoCliente =
              await db.query(
              `
              INSERT INTO clientes (
                codigo_cliente,
                nombre,
                direccion,
                localidad,
                latitud,
                longitud,
                radio_geocerca,
                categoria,
                frecuencia_id,
                canal_id,
                ruta_id,
                vendedor_id,
                activo
              )
              VALUES (
                $1,
                $2,
                $3,
                $4,
                $5,
                $6,
                30,
                $7,
                $8,
                $9,
                $10,
                $11,
                true
              )
              RETURNING id
              `,
              [
                codigoCliente,
                nombre,
                direccion,
                localidad,
                coordenadas.latitud,
                coordenadas.longitud,
                categoria,
                frecuenciaId,
                canalId,
                rutaId,
                vendedorDirecto
              ]
            );

            clienteIdProcesado =
              nuevoCliente.rows[0].id;

            if (vendedorDirecto) {
              clientesAsignadosDirectamente++;
            }

            importados++;

            clientesMaestroProcesados.add(
              codigoCliente
            );
          }

          if(fila.__ejecucion_mk && clienteIdProcesado)idsEjecucionMK.add(clienteIdProcesado);

          /*
          =============================
          GUARDAR ASIGNACIÓN COMERCIAL
          =============================

          El cliente físico sigue siendo único en clientes.
          Cada fila válida del maestro conserva además su
          modalidad + ruta + vendedor + frecuencia.
          */
          if (sincronizarMaestro && clienteIdProcesado) {
            codigosClientes.set(clienteIdProcesado,codigoCliente);
            if (!sincronizarPr.has(clienteIdProcesado)) sincronizarPr.set(clienteIdProcesado, []);
            if (modalidad === "PR") sincronizarPr.get(clienteIdProcesado).push({rutaId, vendedorId: vendedor.id, frecuenciaId});
            if (!sincronizarTele.has(clienteIdProcesado)) sincronizarTele.set(clienteIdProcesado, []);
            if (modalidad !== "PR") {
              const tipo = tiposRuta.get(normalizarTextoComparacion(rutaResultado.nombre)).tipo_atencion;
              const predeterminada = {FACE_AND_CALL:"FC",FACE_AND_WHATSAPP:"FW",TELEVENTA:"TA",WHATSAPP:"WA"}[tipo];
              sincronizarTele.get(clienteIdProcesado).push({rutaId,vendedorId:vendedor.id,frecuenciaId,predeterminada,modalidad,rotacionDias:fila.__rotacion_dias});
            }
          }

          if (
            clienteIdProcesado &&
            modalidad
          ) {
            const resultadoAsignacion =
              await guardarAsignacionCliente({
                clienteId:
                  clienteIdProcesado,
                modalidad,
                rutaId,
                vendedorId:
                  vendedor
                    ? vendedor.id
                    : null,
                frecuenciaId
              });

            if(fila.__rotacion_dias!==null){
              await db.query(`UPDATE clientes_asignaciones SET rotacion_dias=$6,rotacion_inicio=$7::date,updated_at=NOW()
                WHERE cliente_id=$1 AND modalidad=$2 AND ruta_id IS NOT DISTINCT FROM $3::uuid
                AND vendedor_id IS NOT DISTINCT FROM $4::uuid AND frecuencia_id IS NOT DISTINCT FROM $5::uuid AND activo=true`,
                [clienteIdProcesado,modalidad,rutaId,vendedor?vendedor.id:null,frecuenciaId,fila.__rotacion_dias,inicioRotacion]);
            }
            if (resultadoAsignacion.creada) {
              asignacionesCreadas++;
            } else if (resultadoAsignacion.existente) {
              asignacionesExistentes++;
            }
          }

        } catch (errorFila) {
          throw new Error("Fallo procesando fila " + numeroFila + ": " + errorFila.message);

        }
      }

      const ejecucionMK=await formatoMaestro.marcarEjecucion(db,[...idsEjecucionMK]);
      if(hayRotacion){
        const normales=[...codigosClientes.keys()].filter(id=>!idsEjecucionMK.has(id));
        if(normales.length)await db.query(`UPDATE clientes SET es_ejecucion=false,ejecucion_semanal=false,semana_ejecucion=NULL,updated_at=now()
          WHERE id=ANY($1::uuid[]) AND deleted_at IS NULL
          AND (es_ejecucion IS DISTINCT FROM false OR ejecucion_semanal IS DISTINCT FROM false OR semana_ejecucion IS NOT NULL)`,[normales]);
      }

      /*
      =================================
      RESOLVER RUTA -> VENDEDOR
      =================================
      */

      if (pendientes.size) advertencias.push({motivo:"Se conservaron las asignaciones pendientes; las presenciales válidas se procesaron",clientes:[...pendientes.keys()]});

      const detalleRutas = [];

      for (
        const registro
        of auditoriaRutas.values()
      ) {
        const vendedoresIds =
          [...registro.vendedoresIds];

        const vendedoresExcel =
          [...registro.vendedoresExcel];

        if (
          vendedoresIds.length === 1 &&
          !rutasPendientes.has(normalizarTextoComparacion(registro.ruta))
        ) {
          const vendedorId =
            vendedoresIds[0];

          const cambioRuta =
            await db.query(
              `
              UPDATE rutas
              SET
                vendedor_id = $1,
                activo = true,
                updated_at =
                  CASE
                    WHEN vendedor_id
                      IS DISTINCT FROM $1
                    THEN NOW()
                    ELSE updated_at
                  END
              WHERE id = $2
              RETURNING
                id,
                nombre,
                vendedor_id
              `,
              [
                vendedorId,
                registro.rutaId
              ]
            );

          if (
            registro.vendedorIdAnterior !==
            vendedorId
          ) {
            rutasAsignadas++;
          } else {
            rutasSinCambio++;
          }

          detalleRutas.push({
            ruta:
              registro.ruta,
            clientes:
              registro.clientes,
            estado:
              "ASIGNADA",
            vendedor:
              registro
                .vendedoresResueltos
                .get(vendedorId),
            vendedor_id:
              vendedorId,
            vendedores_excel:
              vendedoresExcel
          });

        } else if (
          vendedoresIds.length > 1 || rutasPendientes.has(normalizarTextoComparacion(registro.ruta))
        ) {
          /*
          Nunca asignamos automáticamente una ruta
          si el Excel trae más de un vendedor real.
          */
          rutasConConflicto++;

          detalleRutas.push({
            ruta:
              registro.ruta,
            clientes:
              registro.clientes,
            estado:
              "CONFLICTO",
            vendedores:
              vendedoresIds.map(
                id =>
                  registro
                    .vendedoresResueltos
                    .get(id)
              ),
            vendedores_excel:
              vendedoresExcel
          });

          advertencias.push({
            ruta:
              registro.ruta,
            motivo:
              `La ruta ${registro.ruta} aparece con más de un vendedor ` +
              `en el Excel. No se modificó el vendedor de la ruta.`,
            vendedores:
              vendedoresIds.map(
                id =>
                  registro
                    .vendedoresResueltos
                    .get(id)
              )
          });

        } else {
          /*
          Ningún vendedor pudo resolverse para la ruta.
          No borramos una asignación anterior porque
          sería riesgoso hacerlo automáticamente.
          */
          rutasSinVendedorExcel++;

          detalleRutas.push({
            ruta:
              registro.ruta,
            clientes:
              registro.clientes,
            estado:
              "SIN_VENDEDOR_RESUELTO",
            vendedor_anterior_id:
              registro.vendedorIdAnterior,
            vendedores_excel:
              vendedoresExcel,
            clientes_sin_vendedor_resuelto:
              registro.clientesSinVendedor
          });
        }
      }

      if (sincronizarMaestro) {
        for (const [clienteId, filasPr] of sincronizarPr) {
          const unicas = [...new Map(filasPr.map(a => [JSON.stringify([a.rutaId,a.vendedorId,a.frecuenciaId]),a])).values()];
          const actuales = await db.query("SELECT id,ruta_id,vendedor_id,frecuencia_id FROM clientes_asignaciones WHERE cliente_id=$1 AND modalidad='PR' AND activo=true ORDER BY id FOR UPDATE", [clienteId]);
          const claves = new Set(unicas.map(a => JSON.stringify([a.rutaId,a.vendedorId,a.frecuenciaId])));
          const vistas = new Set(), retirar = [];
          for (const a of actuales.rows) {
            const k = JSON.stringify([a.ruta_id,a.vendedor_id,a.frecuencia_id]);
            if (!claves.has(k) || vistas.has(k)) retirar.push(a.id);
            else vistas.add(k);
          }
          if (retirar.length) {
            await db.query("UPDATE clientes_asignaciones SET activo=false,updated_at=NOW() WHERE cliente_id=$1 AND modalidad='PR' AND id=ANY($2::uuid[])", [clienteId,retirar]);
            asignacionesPrRetiradas += retirar.length;
          }
          // Preferir la PR que ya era principal; si cambió, elegir una vigente.
          // Se conservan todas las PR del maestro, incluidas distintas frecuencias.
          if (unicas.length) {
            const ficha = await db.query("SELECT ruta_id,frecuencia_id FROM clientes WHERE id=$1",[clienteId]);
            const anterior = ficha.rows[0];
            const principal = unicas.find(a=>a.rutaId===anterior?.ruta_id && a.frecuenciaId===anterior?.frecuencia_id) || unicas[0];
            await db.query("UPDATE clientes SET ruta_id=$2,frecuencia_id=$3,vendedor_id=NULL,updated_at=NOW() WHERE id=$1 AND (ruta_id IS DISTINCT FROM $2::uuid OR frecuencia_id IS DISTINCT FROM $3::uuid OR vendedor_id IS NOT NULL)",[clienteId,principal.rutaId,principal.frecuenciaId]);
            fichasPrSincronizadas++;
          }
        }
      }

      if (sincronizarMaestro) {
        for (const [clienteId, filasTele] of sincronizarTele) {
          if (telePendientes.has(codigosClientes.get(clienteId))) continue;
          // Solo administrar las asignaciones de rutas no presenciales.
          // WA/TA de una ruta presencial puede ser otra atención: se conserva.
          const actuales = await db.query(`SELECT a.id,a.modalidad,a.ruta_id,a.vendedor_id,a.frecuencia_id
            FROM clientes_asignaciones a JOIN rutas r ON r.id=a.ruta_id
            WHERE a.cliente_id=$1 AND a.activo=true AND a.modalidad<>'PR'
              AND ($2::boolean OR r.tipo_atencion IN ('FACE_AND_CALL','FACE_AND_WHATSAPP','TELEVENTA','WHATSAPP'))
            ORDER BY a.id FOR UPDATE OF a`,[clienteId,hayRotacion]);
          const deseadas = new Map();
          for (const filaTele of filasTele) {
            // Conservar las modalidades de la cartera existente. Para una nueva
            // relación usar el tipo de atención configurado en su ruta.
            const modalidades = hayRotacion?[filaTele.modalidad]:[...new Set(actuales.rows.filter(a=>a.ruta_id===filaTele.rutaId).map(a=>a.modalidad))];
            if (!modalidades.length) modalidades.push(filaTele.predeterminada);
            for (const modalidadTele of modalidades) {
              if (!modalidadTele) throw Error("Ruta de televentas sin modalidad configurada");
              const clave = JSON.stringify([modalidadTele,filaTele.rutaId,filaTele.vendedorId,filaTele.frecuenciaId]);
              deseadas.set(clave,{...filaTele,modalidad:modalidadTele});
            }
          }
          const vistas = new Set(), retirar = [];
          for (const a of actuales.rows) {
            const k=JSON.stringify([a.modalidad,a.ruta_id,a.vendedor_id,a.frecuencia_id]);
            if (!deseadas.has(k)||vistas.has(k)) retirar.push(a.id); else vistas.add(k);
          }
          if (retirar.length) {
            await db.query("UPDATE clientes_asignaciones SET activo=false,updated_at=NOW() WHERE cliente_id=$1 AND id=ANY($2::uuid[])",[clienteId,retirar]);
            asignacionesTeleRetiradas += retirar.length;
          }
          for (const a of deseadas.values()) {
            const guardada=await guardarAsignacionCliente({clienteId,modalidad:a.modalidad,rutaId:a.rutaId,vendedorId:a.vendedorId,frecuenciaId:a.frecuenciaId});
            if(hayRotacion&&a.rotacionDias!==null)await db.query(`UPDATE clientes_asignaciones SET rotacion_dias=$6,rotacion_inicio=$7::date WHERE cliente_id=$1 AND modalidad=$2 AND ruta_id IS NOT DISTINCT FROM $3::uuid AND vendedor_id IS NOT DISTINCT FROM $4::uuid AND frecuencia_id IS NOT DISTINCT FROM $5::uuid AND activo=true`,[clienteId,a.modalidad,a.rutaId,a.vendedorId,a.frecuenciaId,a.rotacionDias,inicioRotacion]);
            if (guardada.creada) asignacionesTeleCreadas++;
          }
          // Si el cliente solo tiene atención remota, actualizar también su ficha.
          if (!(sincronizarPr.get(clienteId)||[]).length && filasTele.length) {
            const a=filasTele[0];
            await db.query("UPDATE clientes SET ruta_id=$2,frecuencia_id=$3,vendedor_id=NULL,updated_at=NOW() WHERE id=$1 AND (ruta_id IS DISTINCT FROM $2::uuid OR frecuencia_id IS DISTINCT FROM $3::uuid OR vendedor_id IS NOT NULL)",[clienteId,a.rutaId,a.frecuenciaId]);
          }
        }
      }

      if (aplicarReestructuracion) {
        // Retirar la asignación obsoleta, no los clientes redistribuidos.
        await db.query(`UPDATE clientes_asignaciones a SET activo=false,updated_at=NOW()
          FROM rutas r WHERE a.ruta_id=r.id AND TRIM(r.nombre)='36' AND a.activo=true`);
        await db.query("UPDATE rutas SET activo=false,vendedor_id=NULL,updated_at=NOW() WHERE TRIM(nombre)='36'");
        await db.query(`UPDATE clientes_asignaciones a SET activo=false,updated_at=NOW()
          FROM clientes c WHERE a.cliente_id=c.id AND c.codigo_cliente='55777' AND c.deleted_at IS NULL AND a.activo=true`);
        await db.query("UPDATE clientes SET activo=false,updated_at=NOW() WHERE codigo_cliente='55777' AND deleted_at IS NULL");
      }

      /*
      =================================
      SUSPENDER CLIENTES AUSENTES
      =================================
      */

      if (
        codigosImportados.length > 0 && omitidos === 0 && req.body?.suspender_ausentes === "true"
      ) {
        const codigosUnicos = [
          ...new Set(
            codigosImportados
          )
        ];

        const resultadoSuspendidos =
          await db.query(
            `
            UPDATE clientes
            SET
              activo = false,
              updated_at = NOW()
            WHERE deleted_at IS NULL
              AND activo = true
              AND codigo_cliente
                <> ALL($1::text[])
            RETURNING id
            `,
            [codigosUnicos]
          );

        suspendidos =
          resultadoSuspendidos
            .rows.length;
      }

      /*
      =================================
      AUDITORÍA FINAL DEL PADRÓN
      =================================
      */

      const rutasProblemaResult =
        await db.query(
          `
          SELECT
            r.id AS ruta_id,
            r.nombre AS ruta,
            COUNT(c.id)::int
              AS clientes_activos
          FROM rutas r
          INNER JOIN clientes c
            ON c.ruta_id = r.id
           AND c.deleted_at IS NULL
           AND c.activo = true
          WHERE r.activo = true
            AND r.vendedor_id IS NULL
          GROUP BY
            r.id,
            r.nombre
          ORDER BY
            r.nombre
          `
        );

      const clientesSinRutaResult =
        await db.query(
          `
          SELECT
            COUNT(*)::int AS total
          FROM clientes
          WHERE deleted_at IS NULL
            AND activo = true
            AND ruta_id IS NULL
          `
        );

      const clientesSinRutaNiVendedorResult =
        await db.query(
          `
          SELECT
            COUNT(*)::int AS total
          FROM clientes
          WHERE deleted_at IS NULL
            AND activo = true
            AND ruta_id IS NULL
            AND vendedor_id IS NULL
          `
        );

      const clientesSinFrecuenciaResult =
        await db.query(
          `
          SELECT
            COUNT(*)::int AS total
          FROM clientes
          WHERE deleted_at IS NULL
            AND activo = true
            AND frecuencia_id IS NULL
          `
        );

      const clientesSinCoordenadasResult =
        await db.query(
          `
          SELECT
            COUNT(*)::int AS total
          FROM clientes
          WHERE deleted_at IS NULL
            AND activo = true
            AND (
              latitud IS NULL
              OR longitud IS NULL
              OR latitud = 0
              OR longitud = 0
            )
          `
        );

      const rutasSinVendedor =
        rutasProblemaResult.rows;

      const clientesAfectadosPorRutasSinVendedor =
        rutasSinVendedor.reduce(
          (
            acumulado,
            ruta
          ) =>
            acumulado +
            Number(
              ruta.clientes_activos || 0
            ),
          0
        );

      res.json({
        mensaje: omitidos > 0 ? "Importación finalizada con pendientes; se conservaron sus datos anteriores" : "Importación finalizada",
        maestroHabitual,
        hojaImportada,
        canalesNuevos,
        ejecucionMK,
        filasOrigen,
        filasConsolidadas,
        inicioRotacion,
        rotaciones: {cada7:filas.filter(f=>f.__rotacion_dias===7).length,cada14:filas.filter(f=>f.__rotacion_dias===14).length},
        clientesPendientes: [...pendientes].map(([codigo_cliente,motivo])=>({codigo_cliente,motivo})),
        suspensionDeAusentesOmitida: omitidos > 0 || req.body?.suspender_ausentes !== "true",
        reestructuracion: {aplicada: aplicarReestructuracion, filas_ruta_36_retiradas: filasRuta36Retiradas, filas_ruta_12_corregidas: filasRuta12Corregidas, cliente_baja: aplicarReestructuracion ? "55777" : null},
        asignacionesPrRetiradas,
        asignacionesTeleCreadas,
        asignacionesTeleRetiradas,
        fichasPrSincronizadas,

        filas: filasRecibidas,
        filasProcesadas: filas.length,

        importados,
        actualizados,
        sinCambios,
        reactivados,
        suspendidos,
        omitidos,

        sinCoordenadas,
        coordenadasInvertidas,

        rutasCreadas,
        rutasAsignadas,
        rutasSinCambio,
        rutasConConflicto,
        rutasSinVendedorExcel,

        clientesAsignadosDirectamente,

        clientesConMultiplesFilas:
          [...cantidadFilasPorCliente.values()]
            .filter(cantidad => cantidad > 1)
            .length,

        asignacionesComerciales: {
          creadas:
            asignacionesCreadas,

          ya_existentes:
            asignacionesExistentes,

          filas_sin_modalidad:
            filasSinModalidad,

          modalidades_no_reconocidas:
            modalidadesNoReconocidas
        },

        vendedoresEncontrados:
          vendedoresEncontrados.size,

        resolucionVendedores: {
          por_legajo:
            vendedoresPorLegajo,

          por_nombre_exacto:
            vendedoresExactos,

          por_nombre_flexible:
            vendedoresFlexibles,

          no_encontrados:
            vendedoresNoEncontrados,

          ambiguos:
            vendedoresAmbiguos
        },

        auditoriaFinal: {
          rutas_sin_vendedor:
            rutasSinVendedor.length,

          clientes_afectados_por_rutas_sin_vendedor:
            clientesAfectadosPorRutasSinVendedor,

          detalle_rutas_sin_vendedor:
            rutasSinVendedor,

          clientes_sin_ruta:
            clientesSinRutaResult
              .rows[0]
              .total,

          clientes_sin_ruta_ni_vendedor:
            clientesSinRutaNiVendedorResult
              .rows[0]
              .total,

          clientes_sin_frecuencia:
            clientesSinFrecuenciaResult
              .rows[0]
              .total,

          clientes_sin_coordenadas:
            clientesSinCoordenadasResult
              .rows[0]
              .total
        },

        detalleRutas,

        advertencias,
        errores
      });

    } catch (error) {
      console.error(
        "ERROR IMPORTANDO EXCEL",
        error
      );

      res.status(500).json({
        error:
          "Error general al importar Excel",

        detalle:
          error.message
      });

    } finally {
      if (
        archivoTemporal &&
        fs.existsSync(
          archivoTemporal
        )
      ) {
        try {
          fs.unlinkSync(
            archivoTemporal
          );
        } catch (errorBorrado) {
          console.error(
            "NO SE PUDO BORRAR ARCHIVO TEMPORAL:",
            errorBorrado.message
          );
        }
      }
    }
  })
);

module.exports = router;
