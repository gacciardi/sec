const express=require('express'),crypto=require('node:crypto'),multer=require('multer');

const db=require('../config/database'),importador=require('./distribucion-importador');

const router=express.Router(),upload=multer({storage:multer.memoryStorage(),limits:{fileSize:25*1024*1024}});
router.use(require('./distribucion-ingreso-conductor')(db));
const asistenciaMecanica=require('./distribucion-asistencia-mecanica')(db);
router.use(asistenciaMecanica.publicRouter);
const master=require('./distribucion-master')(db,alta,audit);

const hash=t=>crypto.createHash('sha256').update(t).digest('hex');

function clave(s){const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(s,salt,64).toString('hex');}

function verifica(s,h){try{const [salt,value]=h.split(':');return crypto.timingSafeEqual(crypto.scryptSync(s,salt,64),Buffer.from(value,'hex'));}catch{return false;}}

function error(msg,status=400){return Object.assign(new Error(msg),{status});}

const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);

async function transaction(fn){const c=await db.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}

async function audit(c,a,action,detail){await c.query('INSERT INTO distribucion.auditoria(empresa_id,actor_id,accion,detalle) VALUES($1,$2,$3,$4)',[a.empresa_id,a.id,action,JSON.stringify(detail)]);}

function credenciales(b){for(const k of ['legajo','nombre','apellido'])if(typeof b[k]!=='string'||!b[k].trim()||b[k].length>(k==='legajo'?20:100))throw error('Completar '+k);if(typeof b.clave!=='string'||b.clave.length<8||b.clave.length>128)throw error('Clave: entre 8 y 128 caracteres');}

async function alta(c,empresa,b,rol){

 credenciales(b);
 if(rol==='MECANICO')await require('./distribucion-mecanico-acceso').prepararPerfil(c);

 const enlace=await c.query(`

  SELECT e.id AS empresa_id,s.id AS sector_id

  FROM distribucion.empresas de

  JOIN public.empresas e ON lower(e.codigo)=lower(de.codigo)

  JOIN public.sectores s ON s.empresa_id=e.id

  WHERE de.id=$1 AND de.activo=true AND e.activo=true

    AND s.activo=true AND upper(s.codigo)='DISTRIBUCION'

 `,[empresa]);

 if(enlace.rowCount!==1)throw error('Empresa o sector Distribucion no disponible',409);

 const vinculo=enlace.rows[0];

 const u=await c.query(`

  INSERT INTO public.usuarios

   (nombre,apellido,email,rol,legajo,activo,empresa_id,sector_id)

  VALUES($1,$2,$3,$8,$4,$5,$6,$7) RETURNING id

 `,[b.nombre.trim(),b.apellido.trim(),

    b.email||`${crypto.randomUUID()}@sec.invalid`,

    b.legajo.trim(),b.activo!==false,

    vinculo.empresa_id,vinculo.sector_id,rol==='MECANICO'?'MECANICO':'CONDUCTOR']);

 const r=await c.query(`

  INSERT INTO distribucion.miembros

   (empresa_id,usuario_id,legajo,nombre,apellido,telefono,rol,clave_hash,activo)

  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)

  RETURNING id,legajo,nombre,apellido,telefono,rol,activo

 `,[empresa,u.rows[0].id,b.legajo.trim(),b.nombre.trim(),

    b.apellido.trim(),b.telefono||'',rol,clave(b.clave),b.activo!==false]);

 return r.rows[0];

}

// Una sola inicialización por empresa, protegida por una clave del servidor.

router.post('/inicializar',wrap(async(req,res)=>{

 const secret=process.env.SEC_DISTRIBUCION_BOOTSTRAP;

 if(!secret||req.get('Authorization')!==`Bearer ${secret}`)throw error('Acceso no autorizado',401);

 const actor=await transaction(async c=>{const e=await c.query('SELECT id FROM distribucion.empresas WHERE codigo=$1 AND activo=true FOR UPDATE',[req.body.empresa]);if(!e.rowCount)throw error('Empresa no encontrada');const exists=await c.query("SELECT 1 FROM distribucion.miembros WHERE empresa_id=$1 AND rol='ADMIN'",[e.rows[0].id]);if(exists.rowCount)throw error('Empresa ya inicializada',409);const a=await alta(c,e.rows[0].id,req.body,'ADMIN');await audit(c,{empresa_id:e.rows[0].id,id:a.id},'INICIALIZACION',{legajo:a.legajo});return a;});res.status(201).json(actor);

}));

const accesoSEC=require('./distribucion-acceso-sec')(db,{master,clave,verifica,hash});
router.use(accesoSEC);
router.actorSEC=accesoSEC.actor;

const attempts=new Map();

router.post('/login',wrap(async(req,res)=>{

 const k=req.ip,old=attempts.get(k)||{n:0,until:Date.now()+60000};if(old.until<Date.now()){old.n=0;old.until=Date.now()+60000;}old.n++;attempts.set(k,old);if(attempts.size>10000)for(const [key,v]of attempts)if(v.until<Date.now())attempts.delete(key);if(old.n>20)throw error('Esperar un minuto antes de reintentar',429);

 const b=req.body;if(typeof b.clave!=='string'||b.clave.length>128)throw error('Credenciales incorrectas',401);

 await master.iniciar();const global=b.master===true||b.master==='SI';
 const r=await db.query(`SELECT m.*,e.codigo FROM distribucion.miembros m JOIN distribucion.empresas e ON e.id=m.empresa_id JOIN public.usuarios u ON u.id=m.usuario_id WHERE (($3::boolean AND EXISTS(SELECT 1 FROM distribucion.administrador_master_global a WHERE a.miembro_id=m.id)) OR (NOT $3::boolean AND e.codigo=$1 AND e.activo=true)) AND m.legajo=$2 AND m.activo=true AND u.activo=true AND u.deleted_at IS NULL`,[b.empresa,b.legajo,global]);

 const a=r.rows[0];if(!a||!verifica(b.clave,a.clave_hash))throw error('Credenciales incorrectas',401);

 const es_master=await master.esMaster(a),sectores=await accesoSEC.permisos.resolver({...a,empresa:a.codigo,es_master}),empresaElegida=es_master?await master.contexto({codigo:b.empresa}):{id:a.empresa_id,codigo:a.codigo};
 const token=crypto.randomBytes(32).toString('hex');await db.query("INSERT INTO distribucion.sesiones VALUES($1,$2,now()+interval '12 hours')",[hash(token),a.id]);res.json({token,usuario:{id:a.id,empresa:empresaElegida.codigo,empresa_id:empresaElegida.id,rol:a.rol,nombre:a.nombre,apellido:a.apellido,legajo:a.legajo,es_master,sectores}});

}));

router.use(async(req,res,next)=>{try{

 await master.iniciar();const token=(req.get('Authorization')||'').replace(/^Bearer /,'');const r=await db.query(`SELECT m.id,m.usuario_id,m.empresa_id,m.rol,m.nombre,m.apellido,e.codigo AS empresa FROM distribucion.sesiones s JOIN distribucion.miembros m ON m.id=s.miembro_id JOIN distribucion.empresas e ON e.id=m.empresa_id JOIN public.usuarios u ON u.id=m.usuario_id WHERE s.token_hash=$1 AND s.expira>now() AND m.activo=true AND (e.activo=true OR EXISTS(SELECT 1 FROM distribucion.administrador_master_global a WHERE a.miembro_id=m.id)) AND u.activo=true AND u.deleted_at IS NULL`,[hash(token)]);if(!r.rowCount){req.actor=await accesoSEC.consultaComercial(req);return next();}req.actor=r.rows[0];req.actor.es_master=await master.esMaster(req.actor);req.actor.sectores=await accesoSEC.permisos.resolver(req.actor);await master.aplicarContexto(req.actor,req.get('X-SEC-Empresa'));const accesoTarjetas=await require('../services/sec-acceso-tarjetas').resolver(db,req.actor,req.get('X-SEC-Sector'));if(accesoTarjetas?.comercial){req.actor=await accesoSEC.consultaComercial(req,{...req.actor,sectores:['COMERCIAL']});return next();}if(accesoTarjetas)req.actor.acceso_tarjetas=accesoTarjetas;next();

}catch(e){next(e);}});

router.use(async(req,res,next)=>{try{if(['/master','/usuarios'].some(p=>req.path===p||req.path.startsWith(p+'/')))return next();await require('../services/sec-datos-empresa').preparar(db);const e=await db.query('SELECT id FROM public.empresas WHERE lower(codigo)=lower($1) AND activo',[req.actor.empresa_codigo||req.actor.empresa]);if(e.rowCount!==1)throw error('Empresa no disponible',403);return db.conEmpresa(e.rows[0].id,()=>next());}catch(e){next(e);}});
router.use(require('../services/sec-acceso-tarjetas').restringir);
router.use(require('./distribucion-mecanico-acceso').restringir);
const admin=(req,res,next)=>['ADMIN','SUPERVISOR'].includes(req.actor.rol)?next():next(error('Acceso restringido',403));
const operacion=(req,res,next)=>['ADMIN','SUPERVISOR','OPERADOR'].includes(req.actor.rol)?next():next(error('Acceso restringido',403));
router.use(require('./distribucion-ingreso-conductor').vinculos(db));

router.post('/logout',wrap(async(req,res)=>{await db.query('DELETE FROM distribucion.sesiones WHERE token_hash=$1',[hash((req.get('Authorization')||'').replace(/^Bearer /,''))]);res.json({ok:true});}));

router.post('/gps-apk/iniciar',wrap(async(req,res)=>{

 if(req.actor.rol!=='CONDUCTOR')throw error('Ingresar como conductor',403);

 const key='dist_'+crypto.randomBytes(32).toString('hex'),session=hash((req.get('Authorization')||'').replace(/^Bearer /,''));

 await transaction(async c=>{await c.query('UPDATE distribucion.gps_apk SET activo=false WHERE miembro_id=$1',[req.actor.id]);await c.query('INSERT INTO distribucion.gps_apk(clave_hash,sesion_hash,miembro_id) VALUES($1,$2,$3)',[hash(key),session,req.actor.id]);await audit(c,req.actor,'INICIO_GPS_APK',{});});res.json({clave:key});

}));

router.post('/gps-apk/detener',wrap(async(req,res)=>{await db.query('UPDATE distribucion.gps_apk SET activo=false WHERE miembro_id=$1',[req.actor.id]);res.json({ok:true});}));

router.get('/me',wrap(async(req,res)=>{const e=await db.query('SELECT id FROM public.empresas WHERE lower(codigo)=lower($1) AND activo',[req.actor.empresa_codigo||req.actor.empresa]);const logo=e.rowCount?await require('../services/sec-logo-empresa').leer(db,e.rows[0].id):null;res.json({...req.actor,empresa_logo:logo});}));

const soloAdmin=(req,res,next)=>req.actor.rol==='ADMIN'?next():next(error('Solo el administrador puede gestionar usuarios',403));
router.use(master.router);
router.use(require('./distribucion-usuarios-claves')(db,clave,master.esMaster));

router.get('/usuarios',soloAdmin,wrap(async(req,res)=>{
 const r=await db.query("SELECT id,usuario_id,legajo,nombre,apellido,rol,activo,EXISTS(SELECT 1 FROM distribucion.administrador_master_global a WHERE a.miembro_id=distribucion.miembros.id) AS es_master FROM distribucion.miembros WHERE empresa_id=$1 ORDER BY apellido,nombre",[req.actor.empresa_id]);res.set('Cache-Control','no-store').json(await accesoSEC.permisos.listar(r.rows.map(u=>({...u,sector:'DISTRIBUCION'})),req.actor.empresa_codigo||req.actor.empresa));
}));

router.post('/usuarios',soloAdmin,wrap(async(req,res)=>{
 const b=req.body||{};accesoSEC.permisos.validar(b.sectores);await accesoSEC.permisos.iniciar();if(!['ADMIN','SUPERVISOR','OPERADOR','MECANICO'].includes(b.rol))throw error('Perfil inválido');
 const r=await transaction(async c=>{const m=await alta(c,req.actor.empresa_id,b,b.rol);const persona=await c.query('SELECT usuario_id FROM distribucion.miembros WHERE id=$1',[m.id]);await accesoSEC.permisos.guardar(c,req.actor,persona.rows[0].usuario_id,req.actor.empresa_codigo||req.actor.empresa,b.sectores);await audit(c,req.actor,'ALTA_USUARIO',{id:m.id,legajo:m.legajo,rol:m.rol});return m;});
 res.status(201).json(r);
}));

router.put('/usuarios/:id',soloAdmin,wrap(async(req,res)=>{
 const b=req.body||{};if(typeof b.activo!=='boolean')throw error('Estado inválido');
 if(await master.esMaster({empresa_id:req.actor.empresa_id,id:req.params.id})&&!req.actor.es_master)throw error('Solo el Master puede administrar su cuenta',403);
 if(req.params.id===String(req.actor.id)&&!b.activo)throw error('No podés desactivar tu propio acceso');
 const r=await transaction(async c=>{
  const old=await c.query("SELECT id,usuario_id,rol FROM distribucion.miembros WHERE id=$1 AND empresa_id=$2 FOR UPDATE",[req.params.id,req.actor.empresa_id]);
  if(!old.rowCount)throw error('Usuario no encontrado',404);
  if(old.rows[0].rol==='ADMIN'&&!b.activo){const admins=await c.query("SELECT count(*)::int AS total FROM distribucion.miembros WHERE empresa_id=$1 AND rol='ADMIN' AND activo=true",[req.actor.empresa_id]);if(admins.rows[0].total<=1)throw error('Debe permanecer al menos un administrador activo');}
  const u=await c.query("UPDATE distribucion.miembros SET activo=$3 WHERE id=$1 AND empresa_id=$2 RETURNING id,legajo,nombre,apellido,rol,activo",[req.params.id,req.actor.empresa_id,b.activo]);
  await c.query("UPDATE public.usuarios SET activo=$2,updated_at=now() WHERE id=$1",[old.rows[0].usuario_id,b.activo]);
  if(!b.activo)await c.query("DELETE FROM distribucion.sesiones WHERE miembro_id=$1",[req.params.id]);
  await audit(c,req.actor,'ESTADO_USUARIO',{id:req.params.id,activo:b.activo});return u.rows[0];
 });res.json(r);
}));

router.get('/conductores',operacion,wrap(async(req,res)=>{const r=await db.query("SELECT id,legajo,nombre,apellido,telefono,activo FROM distribucion.miembros WHERE empresa_id=$1 AND rol='CONDUCTOR' ORDER BY apellido,nombre",[req.actor.empresa_id]);res.json(r.rows);}));

router.post('/conductores',admin,wrap(async(req,res)=>{const r=await transaction(async c=>{const m=await alta(c,req.actor.empresa_id,req.body,'CONDUCTOR');await audit(c,req.actor,'ALTA_CONDUCTOR',{id:m.id,legajo:m.legajo});return m;});res.status(201).json(r);}));

router.put('/conductores/:id',admin,wrap(async(req,res)=>{

 const b=req.body;for(const k of ['legajo','nombre','apellido'])if(typeof b[k]!=='string'||!b[k].trim()||b[k].length>(k==='legajo'?20:100))throw error('Completar '+k);if(typeof b.activo!=='boolean')throw error('Estado inválido');if(b.clave&&(b.clave.length<8||b.clave.length>128))throw error('Clave inválida');

 const r=await transaction(async c=>{const old=await c.query("SELECT id,usuario_id FROM distribucion.miembros WHERE id=$1 AND empresa_id=$2 AND rol='CONDUCTOR' FOR UPDATE",[req.params.id,req.actor.empresa_id]);if(!old.rowCount)throw error('Conductor no encontrado',404);const row=await c.query(`UPDATE distribucion.miembros SET legajo=$3,nombre=$4,apellido=$5,telefono=$6,activo=$7,clave_hash=coalesce($8,clave_hash) WHERE id=$1 AND empresa_id=$2 RETURNING id,legajo,nombre,apellido,telefono,activo`,[req.params.id,req.actor.empresa_id,b.legajo.trim(),b.nombre.trim(),b.apellido.trim(),b.telefono||'',b.activo,b.clave?clave(b.clave):null]);await c.query('UPDATE public.usuarios SET nombre=$2,apellido=$3,activo=$4,legajo=$5,updated_at=now() WHERE id=$1',[old.rows[0].usuario_id,b.nombre.trim(),b.apellido.trim(),b.activo,b.legajo.trim()]);if(b.clave||!b.activo)await c.query('DELETE FROM distribucion.sesiones WHERE miembro_id=$1',[req.params.id]);await audit(c,req.actor,'MODIFICACION_CONDUCTOR',{id:req.params.id,activo:b.activo});return row.rows[0];});res.json(r);

}));

router.get('/repartos',wrap(async(req,res)=>{const r=await db.query(`SELECT r.*,m.nombre||' '||m.apellido AS conductor,v.interno,v.patente,s.interno AS interno_semi,s.patente AS patente_semi FROM distribucion.repartos r LEFT JOIN distribucion.miembros m ON m.id=r.conductor_id AND m.empresa_id=r.empresa_id LEFT JOIN distribucion.vehiculos v ON v.id=r.principal_id AND v.empresa_id=r.empresa_id LEFT JOIN distribucion.vehiculos s ON s.id=r.semi_id AND s.empresa_id=r.empresa_id WHERE r.empresa_id=$1 AND (($3::uuid IS NOT NULL AND r.fecha=(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) OR ($3::uuid IS NULL AND ($2::date IS NULL OR r.fecha=$2::date))) AND ($3::uuid IS NULL OR r.conductor_id=$3::uuid) ORDER BY r.fecha DESC,r.despacho`,[req.actor.empresa_id,req.query.fecha||null,req.actor.rol==='CONDUCTOR'?req.actor.id:null]);res.json(r.rows);}));

router.get('/pedidos',wrap(async(req,res)=>{const r=await db.query(`SELECT p.*,r.despacho,r.conductor_nombre,r.conductor_id,c.latitud,c.longitud,c.direccion,c.radio_geocerca FROM distribucion.pedidos p JOIN distribucion.repartos r ON r.id=p.reparto_id AND r.empresa_id=p.empresa_id LEFT JOIN distribucion.clientes dc ON dc.empresa_id=p.empresa_id AND dc.codigo=p.codigo_cliente LEFT JOIN public.clientes c ON c.id=dc.cliente_id AND c.deleted_at IS NULL WHERE p.empresa_id=$1 AND (($3::uuid IS NOT NULL AND p.fecha=(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) OR ($3::uuid IS NULL AND ($2::date IS NULL OR p.fecha=$2::date))) AND ($3::uuid IS NULL OR r.conductor_id=$3::uuid) ORDER BY p.fecha DESC,r.despacho,p.codigo_cliente`,[req.actor.empresa_id,req.query.fecha||null,req.actor.rol==='CONDUCTOR'?req.actor.id:null]);res.json(r.rows);}));

// Importador de horarios de recepción. Validación previa obligatoria desde la interfaz.
router.post('/importar-horarios',admin,upload.single('archivo'),wrap(async(req,res)=>{
 if(!req.file)throw error('Seleccioná un Excel o CSV');
 const XLSX=require('xlsx');
 let workbook;try{workbook=XLSX.read(req.file.buffer,{type:'buffer'});}catch{throw error('No se pudo leer el archivo');}
 const sheet=workbook.Sheets[workbook.SheetNames[0]];
 if(!sheet)throw error('Archivo sin hojas');
 const filas=XLSX.utils.sheet_to_json(sheet,{defval:'',raw:false});
 if(!filas.length)throw error('Archivo sin clientes');
 if(filas.length>15000)throw error('Máximo 15.000 filas por importación');
 const normalizar=x=>String(x).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]/g,'');
 const hh=x=>{const m=String(x||'').trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);return m?m[1].padStart(2,'0')+':'+m[2]:null;};
 const dias={DOMINGO:0,LUNES:1,MARTES:2,MIERCOLES:3,JUEVES:4,VIERNES:5,SABADO:6};
 const cambios=[],errores=[],vistos=new Set();
 for(let i=0;i<filas.length;i++){
  const f=Object.fromEntries(Object.entries(filas[i]).map(([k,v])=>[normalizar(k),v]));
  const codigo=String(f.CLIENTE||f.CODCLI||f.CODIGOCLIENTE||'').trim();
  const horario=String(f.HORARIO||f.HORARIORECEPCION||'').trim().replace(/[–—]/g,'-');
  const diaTexto=normalizar(f.DIA||f.DIASEMANA||'TODOS');
  const ds=diaTexto==='TODOS'||diaTexto==='TODOSLOSDIAS'?[0,1,2,3,4,5,6]:dias[diaTexto]!==undefined?[dias[diaTexto]]:[];
  const partes=horario.split(/\s*(?:\/|;)\s*/).filter(Boolean);
  const turnos=partes.map(p=>{const m=p.match(/^\s*(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})\s*$/);return m?[hh(m[1]),hh(m[2])]:[];});
  const descarga=String(f.DESCARGAMIN||f.MINUTOSDESCARGA||'').trim();
  const minutos=descarga===''?5:Number(descarga);
  if(!codigo||codigo.length>100||!ds.length||!turnos.length||turnos.length>2||turnos.some(t=>t.length!==2||!t[0]||!t[1]||t[0]>=t[1])||(turnos[1]&&turnos[1][0]<turnos[0][1])||!Number.isInteger(minutos)||minutos<0||minutos>480){
   errores.push({fila:i+2,cliente:codigo,detalle:'Cliente, día, horario o descarga inválidos'});continue;
  }
  for(const dia of ds){const key=codigo+'|'+dia;if(vistos.has(key)){errores.push({fila:i+2,cliente:codigo,detalle:'Cliente y día duplicados en el archivo'});continue;}vistos.add(key);
   cambios.push({codigo,dia,turnos,minutos});
  }
 }
 if(errores.length)return res.status(422).json({error:'Archivo sin importar: corregí las filas indicadas',filas:errores.slice(0,100),total_errores:errores.length});
 if(req.body.solo_validar==='1')return res.json({validado:true,filas:filas.length,clientes:new Set(cambios.map(x=>x.codigo)).size,horarios:cambios.length});
 if(req.body.confirmar!=='SI')throw error('Primero validá y confirmá la importación');
 await require('./distribucion-ruteo-horarios').asegurarHorarios(db);
 await transaction(async c=>{
  await require('./distribucion-horarios-guardar')(c,req.actor.empresa_id,cambios);
  await audit(c,req.actor,'IMPORTAR_HORARIOS',{filas:filas.length,clientes:new Set(cambios.map(x=>x.codigo)).size});
 });
 res.json({ok:true,clientes:new Set(cambios.map(x=>x.codigo)).size,horarios:cambios.length});
}));

router.use(require('./distribucion-corregir-importaciones')(db));
router.use(require('./distribucion-viajes-pendientes')(db));

router.post('/importar',operacion,upload.single('archivo'),wrap(async(req,res)=>{

 if(!req.file)throw error('Seleccionar Excel');
 const fechaManual=String(req.body.fecha_entrega_real||'').trim();
 if(!/^\d{4}-\d{2}-\d{2}$/.test(fechaManual))throw error('Seleccioná la fecha real de entrega (AAAA-MM-DD)');
 const parsed=new Date(fechaManual+'T00:00:00Z');
 if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==fechaManual)throw error('Fecha real de entrega inválida');
 const out=importador.pedidos(req.file.buffer,req.actor.empresa_id,{});
 if(out.errores.length)return res.status(422).json({error:'Archivo sin importar',filas:out.errores});
 for(const p of out.pedidos)p.fecha=fechaManual;
 const aditiva=require('./distribucion-importacion-aditiva');
 if(req.body.solo_validar==='1')return res.json({validado:true,pedidos:out.pedidos.length,despachos:new Set(out.pedidos.map(p=>p.despacho||'SIN_DESPACHO')).size,fecha_entrega_real:fechaManual,...await aditiva.evaluarPedidosSEC(db,req.actor.empresa_id,out.pedidos)});

 const grouped=new Map();for(const p of out.pedidos){const k=p.fecha+'|'+(p.despacho||'SIN_DESPACHO');const g=grouped.get(k)||new Set();if(p.conductor)g.add(p.conductor);grouped.set(k,g);}if([...grouped.values()].some(v=>v.size>1))throw error('Un despacho tiene varios conductores: revisar el archivo');

 const resultado=await transaction(async c=>{await require('./distribucion-viajes-pendientes').lock(c,req.actor.empresa_id);const r=await aditiva.agregarPedidosSEC(c,req.actor.empresa_id,out.pedidos);await audit(c,req.actor,'IMPORTACION_PEDIDOS',{...r,fecha_entrega_real:fechaManual,modo:'AGREGAR_SIN_REEMPLAZAR'});return r;});res.json(resultado);

}));


/* Asigno: fila 1 fecha, fila 2 encabezados, filas 3+ asignaciones.
   El servidor revalida el archivo en cada solicitud: la vista previa nunca escribe. */
router.post('/asigno/importar',operacion,upload.single('archivo'),wrap(async(req,res)=>{
 if(!req.file)throw error('Seleccionar archivo Asigno');
 const fecha=String(req.body.fecha_entrega_real||'').trim();
 if(!/^\d{4}-\d{2}-\d{2}$/.test(fecha)||new Date(fecha+'T00:00:00Z').toISOString().slice(0,10)!==fecha)throw error('Fecha real de entrega inválida');
 const XLSX=require('xlsx');
 const wb=XLSX.read(req.file.buffer,{type:'buffer'});
 const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,defval:null});
 if(!rows[1]||String(rows[1][5]||'').trim().toLowerCase()!=='despacho'||String(rows[1][4]||'').trim().toLowerCase()!=='int')throw error('Formato Asigno inválido: se esperan Int y Despacho en la fila 2');
 const registros=[],duplicados=new Set(),vistos=new Set();
 for(let i=2;i<rows.length;i++){
  const r=rows[i],celda=String(r[5]??'').trim();
  if(!celda)continue;
  // Un renglon del Asigno representa un viaje; puede contener varios despachos separados por /.
  const despachos=celda.split(/\s*\/\s*/);
  if(!despachos.every(d=>/^\d+$/.test(d)))continue;
  for(const despacho of despachos){
   if(vistos.has(despacho)){duplicados.add(despacho);continue;}vistos.add(despacho);
   registros.push({despacho,interno:String(r[4]??'').trim(),legajo:String(r[9]??'').trim(),conductor:String(r[10]??'').trim(),fila:i+1,despachos_viaje:celda});
  }
 }
 if(!registros.length)throw error('No se encontraron despachos en Asigno');
 const [repartos,conductores,vehiculos]=await Promise.all([
  db.query('SELECT id,despacho,conductor_id,principal_id,semi_id FROM distribucion.repartos WHERE empresa_id=$1 AND fecha=$2',[req.actor.empresa_id,fecha]),
  db.query("SELECT id,legajo FROM distribucion.miembros WHERE empresa_id=$1 AND rol='CONDUCTOR' AND activo=true",[req.actor.empresa_id]),
  db.query("SELECT id,interno,tipo FROM distribucion.vehiculos WHERE empresa_id=$1 AND tipo IN('camion','tractor') AND activo=true",[req.actor.empresa_id])
 ]);
 const rm=new Map(repartos.rows.map(x=>[String(x.despacho),x]));
 const cm=new Map(conductores.rows.map(x=>[String(x.legajo).trim(),x]));
 const vm=new Map(vehiculos.rows.map(x=>[String(x.interno).trim(),x]));
 const detalle=registros.map(x=>{
  const reparto=rm.get(x.despacho),conductor=cm.get(x.legajo),vehiculo=vm.get(x.interno),motivos=[];
  if(duplicados.has(x.despacho))motivos.push('Despacho repetido en Asigno');
  if(!reparto)motivos.push('Sin pedidos importados para este despacho');
  if(!conductor)motivos.push('Legajo no encontrado en Conductores');
  if(!vehiculo)motivos.push('Interno no encontrado en Vehículos');
  if(vehiculo?.tipo==='tractor')motivos.push('Tractor: requiere asignar semirremolque manualmente');
  if(reparto&&(reparto.conductor_id||reparto.principal_id||reparto.semi_id))motivos.push('Ya tiene asignación: no se sobrescribe');
  return {...x,estado:reparto&&(reparto.conductor_id||reparto.principal_id||reparto.semi_id)?'conservada':motivos.length?'pendiente':'asignable',motivos,conductor_id:conductor?.id,principal_id:vehiculo?.id,reparto_id:reparto?.id};
 });
 const enAsigno=new Set(registros.map(x=>x.despacho));
 for(const r of repartos.rows)if(!enAsigno.has(String(r.despacho))&&!r.conductor_id&&!r.principal_id&&!r.semi_id)detalle.push({despacho:String(r.despacho),interno:'',legajo:'',conductor:'',estado:'pendiente',motivos:['Despacho de Pedidos ausente en Asigno']});
 const asignables=detalle.filter(x=>x.estado==='asignable'),conservadas=detalle.filter(x=>x.estado==='conservada').length;
 if(req.body.solo_validar==='1')return res.json({fecha,asignables:asignables.length,conservadas,pendientes:detalle.filter(x=>x.estado==='pendiente').length,detalle:detalle.map(({conductor_id,principal_id,reparto_id,...x})=>x)});
 let aplicados=0;
 await transaction(async c=>{
  await require('./distribucion-viajes-pendientes').lock(c,req.actor.empresa_id);
  for(const x of asignables){
   const updated=await c.query('UPDATE distribucion.repartos SET conductor_id=$3,principal_id=$4 WHERE id=$1 AND empresa_id=$2 AND conductor_id IS NULL AND principal_id IS NULL AND semi_id IS NULL',[x.reparto_id,req.actor.empresa_id,x.conductor_id,x.principal_id]);
   aplicados+=updated.rowCount;
  }
  await audit(c,req.actor,'IMPORTACION_ASIGNO',{fecha,aplicados,pendientes:detalle.length-asignables.length});
 });
 res.json({fecha,aplicados,conservadas,pendientes:detalle.filter(x=>x.estado==='pendiente').length+(asignables.length-aplicados),detalle:detalle.map(({conductor_id,principal_id,reparto_id,...x})=>x)});
}));

router.get('/vehiculos',(req,res,next)=>['ADMIN','SUPERVISOR','OPERADOR','MECANICO'].includes(req.actor.rol)?next():next(error('Acceso restringido',403)),wrap(async(req,res)=>{await require('../services/safe-logistica').preparar(db);const r=await db.query('SELECT v.id,v.interno,v.patente,v.tipo,v.activo,f.capacidad_campos,f.capacidad_modo,f.capacidad_m3,f.metros_utiles,f.peso_max_kg,f.unidades_max,f.ancho_util_m,f.alto_util_m FROM distribucion.vehiculos v LEFT JOIN distribucion.vehiculo_fichas f ON f.empresa_id=v.empresa_id AND f.vehiculo_id=v.id WHERE v.empresa_id=$1 ORDER BY v.interno',[req.actor.empresa_id]);res.json(r.rows);}));

router.post('/vehiculos/importar',(req,res,next)=>['ADMIN','SUPERVISOR','MECANICO'].includes(req.actor.rol)?next():next(error('Acceso restringido',403)),upload.single('archivo'),wrap(async(req,res)=>{if(!req.file)throw error('Seleccionar tabla');const rows=importador.vehiculos(req.file.buffer,req.actor.empresa_id);await transaction(async c=>{for(const v of rows)await c.query(`INSERT INTO distribucion.vehiculos(empresa_id,interno,patente,tipo) VALUES($1,$2,$3,$4) ON CONFLICT(empresa_id,interno) DO UPDATE SET patente=excluded.patente,tipo=excluded.tipo`,[req.actor.empresa_id,v.interno,v.patente,v.tipo]);await audit(c,req.actor,'IMPORTACION_VEHICULOS',{cantidad:rows.length});});res.json({importados:rows.length});}));

router.put('/repartos/:id',operacion,wrap(async(req,res)=>{const b=req.body;await transaction(async c=>{const old=await c.query('SELECT * FROM distribucion.repartos WHERE id=$1 AND empresa_id=$2 FOR UPDATE',[req.params.id,req.actor.empresa_id]);if(!old.rowCount)throw error('Reparto no encontrado',404);if(b.conductor_id){const r=await c.query("SELECT 1 FROM distribucion.miembros WHERE id=$1 AND empresa_id=$2 AND rol='CONDUCTOR' AND activo=true",[b.conductor_id,req.actor.empresa_id]);if(!r.rowCount)throw error('Conductor inválido');}let principal=null,semi=null;if(b.principal_id){const r=await c.query("SELECT * FROM distribucion.vehiculos WHERE id=$1 AND empresa_id=$2 AND tipo IN('camion','tractor') AND activo=true",[b.principal_id,req.actor.empresa_id]);principal=r.rows[0];if(!principal)throw error('Vehículo inválido');}if(b.semi_id){const r=await c.query("SELECT * FROM distribucion.vehiculos WHERE id=$1 AND empresa_id=$2 AND tipo='semi' AND activo=true",[b.semi_id,req.actor.empresa_id]);semi=r.rows[0];if(!semi||principal?.tipo!=='tractor')throw error('El semi requiere un tractor');}if(principal?.tipo==='tractor'&&!semi)throw error('Seleccionar semi');await c.query('UPDATE distribucion.repartos SET conductor_id=$3,principal_id=$4,semi_id=$5 WHERE id=$1 AND empresa_id=$2',[req.params.id,req.actor.empresa_id,b.conductor_id||null,b.principal_id||null,b.semi_id||null]);await audit(c,req.actor,'ASIGNACION_REPARTO',{id:req.params.id,anterior:old.rows[0],actual:b});});res.json({ok:true});}));

// Reemplazos por inasistencia sobre repartos ya importados.
function fechaReemplazo(v) {
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))throw error('Fecha inválida');
  const d=new Date(v+'T00:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==v)throw error('Fecha inválida');
  return v;
}
function uuidReemplazo(v) {
  if(typeof v!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))throw error('Seleccionar conductor');
  return v.toLowerCase();
}
function detalleReemplazo(v){return typeof v==='string'?JSON.parse(v):v;}
router.get('/reemplazos',admin,wrap(async(req,res)=>{
  const r=await db.query("SELECT id,fecha,accion,detalle FROM distribucion.auditoria WHERE empresa_id=$1 AND accion IN ('REEMPLAZO_INASISTENCIA','DESHACER_REEMPLAZO') ORDER BY id DESC",[req.actor.empresa_id]);
  const anulados=new Set(r.rows.filter(a=>a.accion==='DESHACER_REEMPLAZO').map(a=>String(detalleReemplazo(a.detalle).reemplazo_id)));
  res.json(r.rows.filter(a=>a.accion==='REEMPLAZO_INASISTENCIA').map(a=>({...a,detalle:detalleReemplazo(a.detalle),deshecho:anulados.has(String(a.id))})));
}));
router.post('/reemplazos',admin,wrap(async(req,res)=>{
  const b=req.body,ausente=uuidReemplazo(b.ausente_id),reemplazante=uuidReemplazo(b.reemplazante_id);
  const desde=fechaReemplazo(b.desde),hasta=fechaReemplazo(b.hasta);
  if(desde>hasta)throw error('La fecha hasta debe ser igual o posterior a desde');
  if(ausente===reemplazante)throw error('El reemplazante debe ser otro conductor');
  if(typeof b.motivo!=='string'||!b.motivo.trim()||b.motivo.length>500)throw error('Completar motivo (hasta 500 caracteres)');
  if(!Array.isArray(b.reparto_ids)||!b.reparto_ids.length)throw error('No hay repartos seleccionados');
  const ids=b.reparto_ids.map(uuidReemplazo).sort();
  if(new Set(ids).size!==ids.length)throw error('Repartos repetidos');
  const cantidad=await transaction(async c=>{
    const miembros=await c.query("SELECT id,legajo,nombre,apellido,activo FROM distribucion.miembros WHERE empresa_id=$1 AND id IN ($2,$3) AND rol='CONDUCTOR' ORDER BY id FOR SHARE",[req.actor.empresa_id,ausente,reemplazante]);
    const a=miembros.rows.find(m=>m.id===ausente),r=miembros.rows.find(m=>m.id===reemplazante);
    if(!a||!r||!r.activo)throw error('Conductor no disponible');
    const repartos=await c.query('SELECT id,fecha,despacho,conductor_id FROM distribucion.repartos WHERE empresa_id=$1 AND conductor_id=$2 AND fecha BETWEEN $3::date AND $4::date ORDER BY id FOR UPDATE',[req.actor.empresa_id,ausente,desde,hasta]);
    if(JSON.stringify(repartos.rows.map(r=>r.id).sort())!==JSON.stringify(ids))throw error('Los repartos cambiaron. Revisar nuevamente antes de aplicar.',409);
    await c.query('UPDATE distribucion.repartos SET conductor_id=$3 WHERE empresa_id=$1 AND id=ANY($2::uuid[])',[req.actor.empresa_id,ids,reemplazante]);
    await audit(c,req.actor,'REEMPLAZO_INASISTENCIA',{ausente_id:ausente,reemplazante_id:reemplazante,ausente:a.legajo+' · '+a.nombre+' '+a.apellido,reemplazante:r.legajo+' · '+r.nombre+' '+r.apellido,desde,hasta,motivo:b.motivo.trim(),repartos:repartos.rows});
    return ids.length;
  });
  res.status(201).json({cantidad});
}));
router.post('/reemplazos/:id/deshacer',admin,wrap(async(req,res)=>{
  await transaction(async c=>{
    const registro=await c.query("SELECT id,detalle FROM distribucion.auditoria WHERE empresa_id=$1 AND id::text=$2 AND accion='REEMPLAZO_INASISTENCIA' FOR UPDATE",[req.actor.empresa_id,req.params.id]);
    if(!registro.rowCount)throw error('Reemplazo no encontrado',404);
    const anteriores=await c.query("SELECT detalle FROM distribucion.auditoria WHERE empresa_id=$1 AND accion='DESHACER_REEMPLAZO'",[req.actor.empresa_id]);
    if(anteriores.rows.some(a=>String(detalleReemplazo(a.detalle).reemplazo_id)===String(req.params.id)))throw error('El reemplazo ya fue deshecho',409);
    const d=detalleReemplazo(registro.rows[0].detalle),ids=d.repartos.map(r=>r.id);
    const miembro=await c.query("SELECT id FROM distribucion.miembros WHERE empresa_id=$1 AND id=$2 AND rol='CONDUCTOR' AND activo=true FOR SHARE",[req.actor.empresa_id,d.ausente_id]);
    if(!miembro.rowCount)throw error('El conductor original está inactivo');
    const actuales=await c.query('SELECT id,conductor_id FROM distribucion.repartos WHERE empresa_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',[req.actor.empresa_id,ids]);
    if(actuales.rowCount!==ids.length||actuales.rows.some(r=>r.conductor_id!==d.reemplazante_id))throw error('Hay repartos modificados después del reemplazo. Revisarlos en Asignación de repartos.',409);
    await c.query('UPDATE distribucion.repartos SET conductor_id=$3 WHERE empresa_id=$1 AND id=ANY($2::uuid[])',[req.actor.empresa_id,ids,d.ausente_id]);
    await audit(c,req.actor,'DESHACER_REEMPLAZO',{reemplazo_id:req.params.id,reparto_ids:ids});
  });
  res.json({ok:true});
}));

router.get('/auditoria',admin,wrap(async(req,res)=>{const r=await db.query('SELECT a.id,a.fecha,a.accion,a.detalle,m.nombre,m.apellido FROM distribucion.auditoria a LEFT JOIN distribucion.miembros m ON m.id=a.actor_id AND m.empresa_id=a.empresa_id WHERE a.empresa_id=$1 ORDER BY a.id DESC LIMIT 500',[req.actor.empresa_id]);res.json(r.rows);}));

router.use(require('./distribucion-alertas')(db));
router.use(require('./distribucion-oficina')(db));
router.use(require('./distribucion-alertas-operativas')(db));
router.use(require('./distribucion-anomalias')(db));
router.use(require('./distribucion-flota')(db));
router.use(asistenciaMecanica.officeRouter);
router.use(require('./distribucion-rendicion')(db));
router.use(require('./distribucion-estadisticas')(db));
router.use(require('./distribucion-recorridos')(db));
router.use(require('./distribucion-vehiculos-abm')(db));
router.use(require('./distribucion-telefonos')(db));
router.use(require('./distribucion-seguimiento-cliente')(db).officeRouter);
router.use(require('./distribucion-preventivo')(db));

router.use((e,req,res,next)=>{console.error('Distribución:',e.code||e.message);res.status(e.code==='23505'?409:e.status||500).json({error:e.code==='23505'?'Registro duplicado en esta empresa':e.status?e.message:'Error de Distribución; consultar el registro del servidor'});});

module.exports=router;

module.exports._test={hash,clave,verifica,credenciales};


