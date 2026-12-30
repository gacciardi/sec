require("dotenv").config();

const express = require("express");
const cors = require("cors");
const db = require("./config/database");

const alertasRoutes = require("./routes/alertas.routes");
const gpsLogsRoutes = require("./routes/gps-logs.routes");
const visitasRoutes = require("./routes/visitas.routes");
const clientesRoutes = require("./routes/clientes.routes");
const frecuenciasRoutes = require("./routes/frecuencias.routes");
const clientesImportRoutes = require("./routes/clientes-import.routes");
const usuariosRoutes = require("./routes/usuarios.routes");
const canalesRoutes = require("./routes/canales.routes");
const coberturaRoutes = require("./routes/cobertura.routes");
const pendientesRoutes = require("./routes/pendientes.routes");
const mapaRoutes = require("./routes/mapa.routes");
const dashboardRoutes = require("./routes/dashboard.routes");
const configuracionRoutes = require("./routes/configuracion.routes");
const rutasRoutes = require("./routes/rutas.routes");
const clientesExtraRoutes = require("./routes/clientes-extra.routes");
const localizadorRoutes = require("./routes/localizador.routes");
const diagnosticoRoutes = require("./routes/diagnostico.routes");
const auditoriaRoutes = require("./routes/auditoria.routes");
const reemplazosRutaRoutes = require("./routes/reemplazos-ruta.routes");
const fotosRoutes = require("./routes/fotos.routes");
const diagnosticoRutasRoutes = require("./routes/diagnostico-rutas.routes");

const app = express();

app.use(cors());
app.use('/webhooks/whatsapp',express.raw({type:'application/json',limit:'1mb'}),require('./routes/whatsapp-webhook-sec')(db));
// La confirmación de hasta 10.000 contactos supera el límite JSON habitual.
// El resto de SEC conserva su límite original.
app.use('/distribucion/telefonos-clientes/confirmar', express.json({limit:'1mb'}), (err,req,res,next)=>{
  if(err?.type==='entity.too.large')return res.status(413).json({error:'La selección supera el límite de importación. Importá hasta 10.000 contactos por archivo.'});
  if(err?.type==='entity.parse.failed')return res.status(400).json({error:'No se pudo leer la confirmación. Volvé a intentar desde la revisión.'});
  next(err);
});
app.use('/distribucion/master/configuracion/empresas',express.json({limit:'3mb'}));
app.use('/distribucion/safe-pdi',express.json({limit:'512kb'}),(err,req,res,next)=>{
  if(err?.type==='entity.too.large')return res.status(413).json({error:'El PDI supera el tamaño permitido. Reducí las observaciones.'});
  if(err?.type==='entity.parse.failed')return res.status(400).json({error:'No se pudo leer el PDI. Actualizá antes de reintentar.'});
  next(err);
});
app.use('/distribucion/safe/informes',express.json({limit:'512kb'}));
app.use(express.json());

console.log("APP.JS CARGADO");
setTimeout(()=>require('./services/safe-flota-importar-20261204').aplicar(db).then(r=>console.log('Flota Safe importada:',JSON.stringify(r))).catch(e=>console.error('Importación flota Safe pendiente:',e.message)),6000);
setTimeout(()=>require('./services/retirar-telefono-compartido-20261203').aplicar(db).then(r=>console.log('Retiro de teléfono compartido:',JSON.stringify(r))).catch(e=>console.error('Retiro de teléfono pendiente:',e.message)),1000);
setTimeout(()=>require('./services/safe-logistica').activar(db).then(()=>require('./services/safe-pdi').activar(db)).then(()=>require('./services/safe-taller').activar(db)).then(()=>console.log('Bases de logística, PDI y Taller Safe disponibles')).catch(e=>console.error('Bases Safe pendientes:',e.message)),2000);
setTimeout(()=>require('./services/sec-optimizar-consultas')().catch(e=>console.error('Optimización pendiente:',e.message)),1000);

// Ajuste provisional solicitado el 01/12: se audita y se ejecuta una sola vez.
setTimeout(()=>require('./services/clientes-rotacion-ajuste-diciembre').aplicar(db)
 .then(r=>console.log('Ajuste de rotación MK:',JSON.stringify(r)))
 .catch(e=>console.error('Ajuste de rotación MK no aplicado:',e.message)),5000);


db.query("SELECT NOW()")
  .then((result) => {
    console.log("Conectado a PostgreSQL");
    console.log(result.rows[0]);
  })
  .catch((err) => {
    console.error("Error PostgreSQL:", err.message);
  });

app.get("/", (req, res) => {
  res.send("SEC FUNCIONANDO");
});

app.get("/test-clientes-extra", (req, res) => {
  res.json({
    ok: true,
    mensaje: "Clientes extra conectado"
  });
});

app.get("/usuarios-test", (req, res) => {
  res.send("USUARIOS TEST OK");
});

const distribucionSEC=require("./routes/distribucion.routes");
const contextoComercial=require("./routes/sec-comercial-empresa").middleware(db,distribucionSEC.actorSEC);
app.use(['/usuarios','/canales','/frecuencias','/clientes','/visitas','/gps-logs','/alertas','/cobertura','/pendientes','/mapa','/dashboard','/rutas','/clientes-extra','/localizador','/reemplazos-ruta','/fotos','/diagnostico-rutas','/diagnostico','/auditoria','/configuracion'],contextoComercial);
app.use("/usuarios", usuariosRoutes);

app.get("/canales-directo", (req, res) => {
  res.send("CANALES DIRECTO OK");
});

app.get("/canales", async (req, res) => {
  const result = await db.query(`
    SELECT id, nombre, permanencia_minima, activo
    FROM canales
    WHERE deleted_at IS NULL
    ORDER BY nombre
  `);

  res.json(result.rows);
});

app.use("/frecuencias", frecuenciasRoutes);
app.use("/clientes", clientesRoutes);
app.use("/visitas/confirmacion", require("./services/visitas-confirmaciones").router(db));
app.use("/visitas", require("./services/visitas-confirmaciones").avisar(db));
app.use("/visitas", visitasRoutes);
app.use("/gps-logs", require("./routes/distribucion-gps-apk")(require("./config/database")));
app.use("/gps-logs", require("./services/visitas-confirmaciones").avisar(db));
app.use("/gps-logs", gpsLogsRoutes);
app.use("/alertas", alertasRoutes);
app.use("/clientes/importar-excel", clientesImportRoutes);
app.use("/cobertura", coberturaRoutes);
app.use("/pendientes", pendientesRoutes);
app.use("/mapa", mapaRoutes);
app.use("/dashboard", dashboardRoutes);
app.use("/configuracion", require("./routes/distribucion-master").autorizarAdmin(db));
app.use("/configuracion", configuracionRoutes);
app.use("/rutas", rutasRoutes);
app.use("/clientes-extra", clientesExtraRoutes);
app.use("/localizador", localizadorRoutes);
app.use("/diagnostico", diagnosticoRoutes);
app.use("/auditoria", auditoriaRoutes);
app.use("/reemplazos-ruta", reemplazosRutaRoutes);
app.use("/fotos", fotosRoutes);
app.use("/diagnostico-rutas", diagnosticoRutasRoutes);
app.use(require("./routes/distribucion-seguimiento-cliente")(db).publicRouter);
app.use("/distribucion", require("./routes/sec-agenda-excepcional")(db, distribucionSEC.actorSEC));
app.use("/distribucion", require("./routes/sec-recuperar-visitas-gps")(db,distribucionSEC.actorSEC));
app.use("/distribucion", distribucionSEC);
const PORT = process.env.PORT || 7890;

app.listen(PORT, () => {
  console.log("Servidor SEC iniciado en puerto " + PORT);

  setInterval(async () => {
    try {
      await fetch(
        "https://sec-backend-gg4j.onrender.com/alertas/control-login",
        {
          method: "POST"
        }
      );
    } catch (error) {
      console.log(
        "Control login pendiente:",
        error.message
      );
    }
  }, 5 * 60 * 1000);
});




