'use strict';
const {periodo,detenciones}=require('../services/distribucion-informes'),fuentes=require('./distribucion-fuentes-gps');
const distancia=require('../services/distribucion-aviso-cercania').distanciaMetros;
module.exports=function(db,prepararBase,options={}){
 const r=require('express').Router(),env=options.env||process.env;let ready;
 async function preparar(){if(!ready)ready=(async()=>{await prepararBase();await db.query(`CREATE TABLE IF NOT EXISTS distribucion.informes_config(empresa_id uuid PRIMARY KEY REFERENCES distribucion.empresas(id),detencion_minutos integer NOT NULL DEFAULT 15 CHECK(detencion_minutos BETWEEN 5 AND 240),actualizado_en timestamptz NOT NULL DEFAULT now(),actor_id uuid)`);})().catch(e=>{ready=null;throw e;});await ready;}
 const wrap=f=>(q,s,n)=>Promise.resolve().then(()=>f(q,s)).catch(e=>n(e.code==='57014'?Object.assign(Error('El informe tardó demasiado. Volvé a consultar o elegí un período más corto.'),{status:503}):e));
 const acceso=(q,s,n)=>!q.actor?.consulta_comercial&&['ADMIN','SUPERVISOR','OPERADOR'].includes(q.actor?.rol)?n():n(Object.assign(Error('Solo oficina de Distribución.'),{status:403}));
 r.use('/informes-rendimiento',acceso);
 r.put('/informes-rendimiento/config',wrap(async(q,s)=>{const minutos=q.body?.detencion_minutos;if(!Number.isInteger(minutos)||minutos<5||minutos>240)throw Object.assign(Error('Ingresá entre 5 y 240 minutos.'),{status:400});await preparar();await db.query('INSERT INTO distribucion.informes_config(empresa_id,detencion_minutos,actor_id) VALUES($1,$2,$3) ON CONFLICT(empresa_id) DO UPDATE SET detencion_minutos=excluded.detencion_minutos,actor_id=excluded.actor_id,actualizado_en=now()',[q.actor.empresa_id,minutos,q.actor.id]);s.json({ok:true});}));


 r.get('/informes-rendimiento/clientes-sin-telefono.xlsx',wrap(async(q,s)=>{
  await preparar();const servicio=require('../services/distribucion-clientes-sin-telefono');
  const filas=await servicio.listar(db,q.actor.empresa_id),buffer=await servicio.excel(filas);
  const fecha=new Date().toLocaleDateString('en-CA',{timeZone:'America/Argentina/Buenos_Aires'});
  s.set({'Cache-Control':'no-store','Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename="clientes-sin-telefono-'+fecha+'.xlsx"'}).send(Buffer.from(buffer));
 }));

 r.get('/informes-rendimiento/fallidos',wrap(async(q,s)=>{
  const hoy=new Date().toLocaleDateString('en-CA',{timeZone:'America/Argentina/Buenos_Aires'});
  await preparar();await require('../services/whatsapp-confirmaciones-sec').preparar(db);
  const datos=await require('../services/whatsapp-fallidos-informe').listar(db,q.actor.empresa_id,q.query.desde||hoy,q.query.hasta||q.query.desde||hoy);
  s.set('Cache-Control','no-store').json({...datos,generado_en:new Date().toISOString()});
 }));

 r.get('/informes-rendimiento/mensajes',wrap(async(q,s)=>{
  const hoy=new Date().toLocaleDateString('en-CA',{timeZone:'America/Argentina/Buenos_Aires'});
  const [desde,hasta]=periodo(q.query.desde||hoy,q.query.hasta||q.query.desde||hoy);
  const pagina=Number(q.query.pagina||0),buscar=String(q.query.buscar||'').trim().toLowerCase();
  if(!Number.isInteger(pagina)||pagina<0||pagina>10000||buscar.length>100)throw Object.assign(Error('Filtro inválido.'),{status:400});
  await preparar();await require('../services/whatsapp-confirmaciones-sec').preparar(db);
  const args=[q.actor.empresa_id,desde,hasta,buscar];
  const base=`FROM distribucion.avisos_cercania_preparados a LEFT JOIN distribucion.whatsapp_confirmaciones w ON w.empresa_id=a.empresa_id AND w.mensaje_id=a.meta_mensaje_id
   WHERE a.empresa_id=$1 AND a.fecha BETWEEN $2::date AND $3::date AND ($4='' OR strpos(lower(concat_ws(' ',a.codigo_cliente,a.cliente_nombre,a.despacho,a.interno)),$4)>0)`;
  const total=(await db.query('SELECT count(*)::int AS total '+base,args)).rows[0].total;
  const filas=(await db.query(`SELECT a.fecha,a.despacho,a.interno,a.codigo_cliente,a.cliente_nombre,a.detectado_en,round(a.distancia_metros)::int AS metros,a.fuente,
   CASE WHEN a.envio_estado='NO_ENVIADO' OR (a.envio_estado='REVISAR_RESULTADO' AND a.meta_mensaje_id IS NULL AND a.envio_detalle LIKE '%Código 80008.%') THEN 'NO_ENVIADO' ELSE coalesce(a.envio_estado,'PREPARADO') END AS estado,
   CASE WHEN a.meta_mensaje_id IS NULL AND a.envio_detalle LIKE '%Código 80008.%' THEN 'No enviado: Meta limitó las consultas a la cuenta (80008).' ELSE a.envio_detalle END AS motivo,
   w.entregado_en,w.leido_en,w.fallido_en,w.codigo_error `+base+' ORDER BY a.detectado_en DESC,a.reparto_id,a.codigo_cliente LIMIT 100 OFFSET $5',[...args,pagina*100])).rows;
  s.set('Cache-Control','no-store').json({total,pagina,filas});
 }));

 r.get('/informes-rendimiento',wrap(async(q,s)=>{
  await preparar();await require('../services/whatsapp-confirmaciones-sec').preparar(db);const reloj=(await db.query("SELECT now() AS ahora,(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date::text AS hoy")).rows[0];
  const [desde,hasta]=periodo(q.query.desde||reloj.hoy,q.query.hasta||q.query.desde||reloj.hoy),empresa=q.actor.empresa_id,args=[empresa,desde,hasta];
  const minutos=(await db.query('SELECT detencion_minutos FROM distribucion.informes_config WHERE empresa_id=$1',[empresa])).rows[0]?.detencion_minutos||15;
  const tablas=(await db.query("SELECT to_regclass('distribucion.telefonos_clientes') AS telefonos,to_regclass('distribucion.cusat_puntos') AS cusat,to_regclass('distribucion.whatsapp_sec_operaciones') AS operaciones")).rows[0];
  const {base,phone}=require('../services/distribucion-clientes-sin-telefono').coberturaBase(!!tablas.telefonos);
  const cobertura=(await db.query(`SELECT count(*)::int AS clientes,count(*) FILTER(WHERE ${phone} IS NULL)::int AS sin_telefono,count(*) FILTER(WHERE ${phone} IS NOT NULL AND ${phone} !~ '^\\+[1-9][0-9]{7,14}$')::int AS telefono_invalido,count(*) FILTER(WHERE ${phone} ~ '^\\+[1-9][0-9]{7,14}$')::int AS con_telefono ${base}`,[empresa])).rows[0];
  const pendientes=(await db.query(`SELECT dc.codigo,c.nombre,c.direccion,c.localidad ${base} AND (${phone} IS NULL OR ${phone} !~ '^\\+[1-9][0-9]{7,14}$') ORDER BY c.nombre,dc.codigo LIMIT 201`,[empresa])).rows;
  const mensajes=(await db.query(`SELECT count(*)::int AS detecciones,count(DISTINCT codigo_cliente)::int AS clientes_detectados,count(*) FILTER(WHERE envio_estado='ACEPTADO_META')::int AS aceptados_meta,count(*) FILTER(WHERE envio_estado='REVISAR_RESULTADO' AND NOT (envio_estado='NO_ENVIADO' OR (envio_estado='REVISAR_RESULTADO' AND meta_mensaje_id IS NULL AND envio_detalle LIKE '%Código 80008.%')))::int AS revisar,count(*) FILTER(WHERE (envio_estado='NO_ENVIADO' OR (envio_estado='REVISAR_RESULTADO' AND meta_mensaje_id IS NULL AND envio_detalle LIKE '%Código 80008.%')))::int AS no_enviados,count(*) FILTER(WHERE envio_estado='ENVIANDO')::int AS enviando,count(*) FILTER(WHERE envio_estado='OMITIDO')::int AS omitidos,count(*) FILTER(WHERE envio_estado IS NULL)::int AS preparados FROM distribucion.avisos_cercania_preparados WHERE empresa_id=$1 AND fecha BETWEEN $2::date AND $3::date`,args)).rows[0];
  const pruebas=tablas.operaciones?(await db.query("SELECT count(*)::int AS intentos,count(*) FILTER(WHERE estado='ACEPTADO_META')::int AS aceptados_meta FROM distribucion.whatsapp_sec_operaciones WHERE empresa_id=$1 AND tipo='PRUEBA' AND (creado_en AT TIME ZONE 'America/Argentina/Buenos_Aires')::date BETWEEN $2::date AND $3::date",args)).rows[0]:{intentos:0,aceptados_meta:0};
  const recibos=(await db.query("SELECT count(*) FILTER(WHERE w.entregado_en IS NOT NULL)::int AS entregados,count(*) FILTER(WHERE w.leido_en IS NOT NULL)::int AS leidos,count(*) FILTER(WHERE w.fallido_en IS NOT NULL AND w.entregado_en IS NULL)::int AS fallidos FROM distribucion.avisos_cercania_preparados a JOIN distribucion.whatsapp_confirmaciones w ON w.empresa_id=a.empresa_id AND w.mensaje_id=a.meta_mensaje_id WHERE a.empresa_id=$1 AND a.fecha BETWEEN $2::date AND $3::date",args)).rows[0];
  const hook=(await db.query("SELECT verificado_en,ultimo_evento_en,to_jsonb(c)->>'suscrito_en' AS suscrito_en,to_jsonb(c)->>'conexion_error' AS conexion_error FROM distribucion.whatsapp_webhook_control c WHERE empresa_id=$1",[empresa])).rows[0];
  const disponible=env.WHATSAPP_WEBHOOK_LIVE==='true'&&!!hook?.verificado_en&&!!hook?.suscrito_en&&!hook?.conexion_error;
  const plan=(await db.query(`SELECT r.id,r.fecha::text,r.despacho,r.principal_id AS vehiculo_id,r.conductor_id,v.interno,v.patente,trim(coalesce(m.nombre,'')||' '||coalesce(m.apellido,'')) AS conductor FROM distribucion.repartos r JOIN distribucion.vehiculos v ON v.empresa_id=r.empresa_id AND v.id=r.principal_id AND v.activo LEFT JOIN distribucion.miembros m ON m.empresa_id=r.empresa_id AND m.id=r.conductor_id WHERE r.empresa_id=$1 AND r.fecha BETWEEN $2::date AND $3::date ORDER BY r.fecha,v.interno,r.despacho`,args)).rows;
  const origenes=new Map((await fuentes.fuentes(db,empresa,env)).map(f=>[f.vehiculo_id,f]));
  const gps=(await db.query(`SELECT g.conductor_id,g.fecha,g.latitud,g.longitud,g.precision_metros,g.velocidad FROM distribucion.gps g WHERE g.empresa_id=$1 AND g.fecha>=($2::date::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') AND g.fecha<(($3::date+1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') AND EXISTS(SELECT 1 FROM distribucion.repartos r WHERE r.empresa_id=g.empresa_id AND r.conductor_id=g.conductor_id AND r.fecha=(g.fecha AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) ORDER BY g.fecha LIMIT 100001`,args)).rows;
  const sat=tablas.cusat?(await db.query(`SELECT p.vehiculo_id,p.reporte AS fecha,p.latitud,p.longitud,p.velocidad FROM distribucion.cusat_puntos p WHERE p.empresa_id=$1 AND p.reporte>=($2::date::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') AND p.reporte<(($3::date+1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') AND EXISTS(SELECT 1 FROM distribucion.repartos r WHERE r.empresa_id=p.empresa_id AND r.principal_id=p.vehiculo_id AND r.fecha=(p.reporte AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) ORDER BY p.reporte LIMIT 100001`,args)).rows:[];
  if(gps.length>100000||sat.length>100000)throw Object.assign(Error('Hay demasiados puntos GPS. Elegí un período más corto.'),{status:400});
  // Resolver primero las entregas del período evita multiplicar todo el padrón por cada reparto.
  const clientes=(await db.query(`WITH entregas AS MATERIALIZED (
   SELECT DISTINCT r.principal_id AS vehiculo_id,r.fecha,dc.codigo,dc.cliente_id
   FROM distribucion.repartos r
   JOIN distribucion.pedidos p ON p.empresa_id=r.empresa_id AND p.reparto_id=r.id
   JOIN distribucion.clientes dc ON dc.empresa_id=p.empresa_id AND dc.codigo=p.codigo_cliente
   WHERE r.empresa_id=$1 AND r.fecha BETWEEN $2::date AND $3::date
  )
  SELECT e.vehiculo_id,e.fecha::text,e.codigo,c.nombre,c.latitud,c.longitud
  FROM entregas e
  JOIN LATERAL (
   SELECT c.nombre,c.latitud,c.longitud FROM public.clientes c
   WHERE c.id=e.cliente_id AND c.deleted_at IS NULL
     AND c.latitud BETWEEN -90 AND 90 AND c.longitud BETWEEN -180 AND 180
   LIMIT 1
  ) c ON true`,args)).rows;
  const detencionesLista=[],camiones=[],grupos=new Map();for(const p of plan){const k=p.vehiculo_id+':'+p.fecha;if(!grupos.has(k))grupos.set(k,[]);grupos.get(k).push(p);}
  for(const viajes of grupos.values()){
   const p=viajes[0],f=origenes.get(p.vehiculo_id),raw=f?.fuente==='CUSAT'?sat.filter(x=>x.vehiculo_id===p.vehiculo_id):gps.filter(x=>viajes.some(v=>v.conductor_id===x.conductor_id));
   const puntos=raw.filter(x=>new Date(x.fecha).toLocaleDateString('en-CA',{timeZone:'America/Argentina/Buenos_Aires'})===p.fecha&&fuentes.permite(f,f?.fuente,x.fecha));
   const ultimo=puntos.at(-1),edad=ultimo?(new Date(reloj.ahora)-new Date(ultimo.fecha))/60000:null;
   const etiqueta={fecha:p.fecha,interno:p.interno,patente:p.patente,conductor:[...new Set(viajes.map(v=>v.conductor))].join(', '),despachos:viajes.map(v=>v.despacho).join(', '),fuente:f?.fuente||'SIN_CONFIGURAR'};
   camiones.push({...etiqueta,ultimo_reporte:ultimo?.fecha||null,estado:!ultimo?'SIN_REPORTE':p.fecha!==reloj.hoy?'HISTORICO':edad>=0&&edad<=2?'RECIENTE':'SIN_SENAL_RECIENTE'});
   for(const d of detenciones(puntos,minutos,f?.fuente,new Date(reloj.ahora).getTime())){let cerca=null;for(const c of clientes.filter(c=>c.vehiculo_id===p.vehiculo_id&&c.fecha===p.fecha)){const m=distancia(d,{latitud:Number(c.latitud),longitud:Number(c.longitud)});if(m<=100&&(!cerca||m<cerca.metros))cerca={codigo:c.codigo,nombre:c.nombre,metros:Math.round(m)};}detencionesLista.push({...etiqueta,...d,cerca_cliente:cerca});}
  }
  s.set('Cache-Control','no-store').json({desde,hasta,generado_en:reloj.ahora,detencion_minutos:minutos,cobertura,clientes_sin_telefono:pendientes.slice(0,200),hay_mas_clientes_sin_telefono:pendientes.length>200,mensajes:{...mensajes,entregados:disponible?recibos.entregados:null,leidos:disponible?recibos.leidos:null,fallidos:disponible?recibos.fallidos:null,confirmacion_meta_disponible:disponible,confirmaciones_desde:hook?.verificado_en||null,ultimo_evento:hook?.ultimo_evento_en||null},pruebas,camiones,detenciones:detencionesLista.sort((a,b)=>Date.parse(b.desde)-Date.parse(a.desde))});
 }));return r;
};
