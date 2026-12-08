'use strict';
const control=require('../services/comercial-clientes-control'),crypto=require('node:crypto');
module.exports=function(db,actor,options={}){
 const r=require('express').Router(),env=options.env||process.env,fetcher=options.fetch||fetch;
 const wrap=f=>(q,s,n)=>Promise.resolve().then(()=>f(q,s,n)).catch(n);
 const fail=(m,status=400)=>Object.assign(Error(m),{status});
 let ready,busy=false;
 const key=()=>env.GOOGLE_MAPS_GEOCODING_API_KEY||env.GOOGLE_MAPS_ROUTES_API_KEY;
 async function contexto(q){const a=await actor(q);if(q.secEmpresaPublica)return {...a,codigo:q.secEmpresaPublica.codigo,empresa_publica_id:q.secEmpresaPublica.id,usuario_id:a.usuario_id||a.id};if(!['ADMIN','SUPERVISOR','OPERADOR'].includes(a.rol)||(!a.es_master&&!a.sectores?.includes('COMERCIAL')))throw fail('Solo personal autorizado de Comercial.',403);
 const e=(await db.query('SELECT id,codigo FROM public.empresas WHERE lower(codigo)=lower($1) AND activo',[a.empresa_codigo||a.empresa])).rows;
 if(e.length!==1)throw fail('Empresa no disponible.',403);return {...a,codigo:e[0].codigo,empresa_publica_id:e[0].id,usuario_id:a.usuario_id||a.id};}
 async function preparar(){if(!ready)ready=(async()=>{
 await db.query("CREATE TABLE IF NOT EXISTS public.comercial_geolocalizaciones(id uuid PRIMARY KEY,empresa_id uuid NOT NULL REFERENCES public.empresas(id),empresa_codigo text NOT NULL,actor_id uuid NOT NULL REFERENCES public.usuarios(id),estado text NOT NULL CHECK(estado IN('EN_PROCESO','PAUSADO','FINALIZADO')),detalle text NOT NULL DEFAULT '',creado_en timestamptz NOT NULL DEFAULT now(),actualizado_en timestamptz NOT NULL DEFAULT now())");
 await db.query("CREATE UNIQUE INDEX IF NOT EXISTS comercial_geo_un_proceso_empresa ON public.comercial_geolocalizaciones(empresa_id) WHERE estado IN('EN_PROCESO','PAUSADO')");
 await db.query("CREATE TABLE IF NOT EXISTS public.comercial_geolocalizaciones_items(proceso_id uuid NOT NULL REFERENCES public.comercial_geolocalizaciones(id),cliente_id uuid NOT NULL REFERENCES public.clientes(id),codigo text,nombre text,direccion text,localidad text,estado text NOT NULL DEFAULT 'PENDIENTE',detalle text NOT NULL DEFAULT '',latitud numeric,longitud numeric,actualizado_en timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(proceso_id,cliente_id))");
 })().catch(e=>{ready=null;throw e;});await ready;}
 const scope=control.alcanceSQL;
 async function listado(a){return (await db.query("SELECT c.id,c.codigo_cliente,c.nombre,c.direccion,c.localidad,c.latitud,c.longitud FROM public.clientes c WHERE c.deleted_at IS NULL AND c.activo AND "+scope+" AND NOT "+control.coordenadasSQL+" ORDER BY c.codigo_cliente,c.id",[a.codigo,a.empresa_publica_id])).rows;}
 async function estado(a,id){
 const p=(await db.query('SELECT id,estado,detalle,creado_en,actualizado_en FROM public.comercial_geolocalizaciones WHERE empresa_id=$1 AND ($2::uuid IS NULL OR id=$2) ORDER BY creado_en DESC LIMIT 1',[a.empresa_publica_id,id||null])).rows[0];if(!p)return {proceso:null,filas:[]};
 const filas=(await db.query('SELECT cliente_id,codigo,nombre,direccion,localidad,estado,detalle,latitud,longitud FROM public.comercial_geolocalizaciones_items WHERE proceso_id=$1 ORDER BY codigo,nombre',[p.id])).rows;
 return {proceso:p,filas:filas.map(f=>({...f,sugerencia:require('../services/comercial-sugerencias').textoSugerido(f.detalle)})),total:filas.length,pendientes:filas.filter(x=>x.estado==='PENDIENTE').length,localizados:filas.filter(x=>x.estado==='LOCALIZADO').length,revisar:filas.filter(x=>x.estado==='REVISAR').length,omitidos:filas.filter(x=>x.estado==='OMITIDO').length};}
 r.get('/comercial/clientes-control/sin-coordenadas',wrap(async(q,s)=>{const a=await contexto(q);s.set('Cache-Control','no-store').json({filas:await listado(a)});}));
 r.post('/comercial/clientes-control/localizar',wrap(async(q,s)=>{
 const a=await contexto(q);if(!key())throw fail('Falta habilitar la búsqueda de direcciones de Google en SEC.',503);await preparar();
 const c=await db.connect();let id;try{await c.query('BEGIN');await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",['comercial-geo-'+a.empresa_publica_id]);
 const activo=(await c.query("SELECT id FROM public.comercial_geolocalizaciones WHERE empresa_id=$1 AND estado IN('EN_PROCESO','PAUSADO')",[a.empresa_publica_id])).rows[0];
 if(activo)id=activo.id;else{
 id=crypto.randomUUID();await c.query("INSERT INTO public.comercial_geolocalizaciones(id,empresa_id,empresa_codigo,actor_id,estado) VALUES($1,$2,$3,$4,'EN_PROCESO')",[id,a.empresa_publica_id,a.codigo,a.usuario_id]);
 await c.query("INSERT INTO public.comercial_geolocalizaciones_items(proceso_id,cliente_id,codigo,nombre,direccion,localidad) SELECT $3,c.id,c.codigo_cliente,c.nombre,c.direccion,c.localidad FROM public.clientes c WHERE c.deleted_at IS NULL AND c.activo AND "+scope+" AND NOT "+control.coordenadasSQL,[a.codigo,a.empresa_publica_id,id]);
 }
 await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 s.set('Cache-Control','no-store').json(await estado(a,id));
 }));
 r.get('/comercial/clientes-control/localizar',wrap(async(q,s)=>{const a=await contexto(q);await preparar();s.set('Cache-Control','no-store').json(await estado(a));}));
 r.post('/comercial/clientes-control/localizar/:id/estado',wrap(async(q,s)=>{const a=await contexto(q);if(!['EN_PROCESO','PAUSADO'].includes(q.body?.estado))throw fail('Estado inválido.');await preparar();
 const c=await db.connect();try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(73159422)');const out=await c.query("UPDATE public.comercial_geolocalizaciones SET estado=$3,detalle='',actualizado_en=now() WHERE id=$1 AND empresa_id=$2 AND estado IN('EN_PROCESO','PAUSADO') RETURNING id",[q.params.id,a.empresa_publica_id,q.body.estado]);if(!out.rowCount)throw fail('Proceso no disponible.',404);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}s.json({ok:true});}));

 r.post('/comercial/clientes-control/localizar/:id/clientes/:cliente/utilizar',wrap(async(q,s)=>{
 const a=await contexto(q);await preparar();
 const out=await require('../services/comercial-sugerencias').aplicar(db,a,q.params.id,q.params.cliente,async item=>{
 if(!key())throw fail('Falta habilitar Google Geocoding API en SEC.',503);
 const params=new URLSearchParams({address:control.consultaDireccion(item),components:'country:AR',language:'es',key:key()});
 let response;try{response=await fetcher('https://maps.googleapis.com/maps/api/geocode/json?'+params,{signal:AbortSignal.timeout(15000)});}catch{throw fail('No se pudo recuperar la sugerencia de Google. Volvé a intentar.',503);}
 if(!response.ok)throw fail('Google no está disponible. Volvé a intentar.',503);
 return response.json();
 });s.set('Cache-Control','no-store').json(out);
 }));

 const upload=options.upload||require('multer')({storage:require('multer').memoryStorage(),limits:{fileSize:15*1024*1024,files:1}});
 r.post('/comercial/clientes-control/maestro/hojas',wrap(async(q,s,n)=>{q.controlActor=await contexto(q);n();}),upload.single('archivo'),wrap(async(q,s)=>{
 if(!q.file)throw fail('Elegí el archivo del maestro.');const w=require('xlsx').read(q.file.buffer,{type:'buffer'});s.json({hojas:w.SheetNames});}));
 r.post('/comercial/clientes-control/verificacion',wrap(async(q,s,n)=>{q.controlActor=await contexto(q);n();}),upload.single('archivo'),wrap(async(q,s)=>{
 const a=q.controlActor;if(!q.file)throw fail('Elegí el archivo del maestro.');const XLSX=require('xlsx'),w=XLSX.read(q.file.buffer,{type:'buffer'}),lectura=require('../services/clientes-maestro-formato').leerHoja(w,q.body?.hoja,XLSX);
 const actuales=(await db.query("SELECT c.id,c.codigo_cliente,c.nombre,c.direccion,c.localidad,c.activo,c.es_ejecucion,can.nombre AS canal,a.activo AS asignacion_activa,a.modalidad,a.rotacion_dias,r.nombre AS ruta,array_remove(ARRAY[CASE WHEN f.lunes THEN 'LU' END,CASE WHEN f.martes THEN 'MA' END,CASE WHEN f.miercoles THEN 'MI' END,CASE WHEN f.jueves THEN 'JU' END,CASE WHEN f.viernes THEN 'VI' END,CASE WHEN f.sabado THEN 'SA' END],NULL) AS dias FROM public.clientes c LEFT JOIN public.canales can ON can.id=c.canal_id LEFT JOIN public.clientes_asignaciones a ON a.cliente_id=c.id AND a.activo LEFT JOIN public.rutas r ON r.id=coalesce(a.ruta_id,c.ruta_id) LEFT JOIN public.frecuencias f ON f.id=coalesce(a.frecuencia_id,c.frecuencia_id) WHERE c.deleted_at IS NULL AND "+scope+" ORDER BY c.codigo_cliente",[a.codigo,a.empresa_publica_id])).rows;
 s.set('Cache-Control','no-store').json({...control.comparar(lectura.filas,actuales),hoja:lectura.hoja,generado_en:new Date().toISOString()});
 }));
 async function tick(){
 if(busy)return;busy=true;let c,locked=false,job;
 try{
 // La tabla se crea al usar la función; al reiniciar se reanudan procesos existentes.
 if(!ready){const t=await db.query("SELECT to_regclass('public.comercial_geolocalizaciones') AS tabla");if(!t.rows[0].tabla)return;await preparar();}else await ready;
 c=await db.connect();locked=(await c.query('SELECT pg_try_advisory_lock(73159422) AS ok')).rows[0].ok;if(!locked)return;
 job=(await c.query("SELECT * FROM public.comercial_geolocalizaciones WHERE estado='EN_PROCESO' ORDER BY actualizado_en,creado_en LIMIT 1")).rows[0];if(!job)return;
 await c.query("SELECT set_config('sec.empresa_id',$1,false)",[job.empresa_id]);
 const item=(await c.query("SELECT * FROM public.comercial_geolocalizaciones_items WHERE proceso_id=$1 AND estado='PENDIENTE' ORDER BY codigo,cliente_id LIMIT 1",[job.id])).rows[0];
 if(!item){await c.query("UPDATE public.comercial_geolocalizaciones SET estado='FINALIZADO',detalle='Búsqueda terminada.',actualizado_en=now() WHERE id=$1",[job.id]);return;}
 let out;
 const actual=(await c.query("SELECT c.id,c.direccion,c.localidad,c.latitud,c.longitud FROM public.clientes c WHERE c.id=$3 AND c.deleted_at IS NULL AND c.activo AND "+scope,[job.empresa_codigo,job.empresa_id,item.cliente_id])).rows[0];
 if(!actual||control.valida(actual.latitud,actual.longitud))out={estado:'OMITIDO',detalle:'El cliente ya tiene coordenadas, está inactivo o cambió de empresa.'};
 else if(actual.direccion!==item.direccion||!require('../services/comercial-geo-revision').mismaLocalidad(actual.localidad,item.localidad))out={estado:'REVISAR',detalle:'La dirección cambió desde el inicio. Volvé a iniciar una búsqueda al finalizar.'};
 else if(!item.direccion?.trim()||!item.localidad?.trim())out={estado:'REVISAR',detalle:'Falta dirección o localidad en el maestro.'};
 else{
 if(!key())throw fail('Falta habilitar Google Geocoding API en SEC.',503);
 const params=new URLSearchParams({address:control.consultaDireccion(item),components:'country:AR',language:'es',key:key()});
 let response;try{response=await fetcher('https://maps.googleapis.com/maps/api/geocode/json?'+params,{signal:AbortSignal.timeout(15000)});}catch{throw fail('No se pudo consultar Google. El proceso quedó pausado; podés reanudarlo.',503);}
 if(!response.ok)throw fail('Google no está disponible. El proceso quedó pausado.',503);
 out=control.elegirResultado(await response.json(),item);
 }
 await c.query('BEGIN');
 // No reemplaza coordenadas cargadas por otra PC mientras se consultaba Google.
 if(out.estado==='LOCALIZADO'){
 const cambio=await c.query("UPDATE public.clientes c SET latitud=$4,longitud=$5,updated_at=now() WHERE c.id=$3 AND c.deleted_at IS NULL AND c.activo AND "+scope+" AND NOT "+control.coordenadasSQL+" AND c.direccion IS NOT DISTINCT FROM $6 AND regexp_replace(translate(upper(c.localidad),'ÁÉÍÓÚÜÑ','AEIOUUN'),'[^A-Z0-9]','','g')=regexp_replace(translate(upper($7),'ÁÉÍÓÚÜÑ','AEIOUUN'),'[^A-Z0-9]','','g') RETURNING c.id",[job.empresa_codigo,job.empresa_id,item.cliente_id,out.latitud,out.longitud,item.direccion,actual.localidad]);
 if(cambio.rowCount)await c.query("INSERT INTO public.clientes_coordenadas_historial(cliente_id,latitud_anterior,longitud_anterior,latitud_nueva,longitud_nueva,origen,vendedor_id,created_at) VALUES($1,$2,$3,$4,$5,'GEOCODIFICACION',NULL,now())",[item.cliente_id,actual.latitud,actual.longitud,out.latitud,out.longitud]);
 else out={estado:'OMITIDO',detalle:'La ficha o sus coordenadas cambiaron durante la búsqueda.'};
 }
 await c.query("UPDATE public.comercial_geolocalizaciones_items SET estado=$3,detalle=$4,latitud=$5,longitud=$6,actualizado_en=now() WHERE proceso_id=$1 AND cliente_id=$2",[job.id,item.cliente_id,out.estado,out.detalle,out.latitud||null,out.longitud||null]);
 await c.query("UPDATE public.comercial_geolocalizaciones SET actualizado_en=now() WHERE id=$1",[job.id]);await c.query('COMMIT');
 }catch(e){
 if(c)try{await c.query('ROLLBACK');if(job)await c.query("UPDATE public.comercial_geolocalizaciones SET estado='PAUSADO',detalle=$2,actualizado_en=now() WHERE id=$1",[job.id,e.status?e.message:'El proceso se pausó por un error. Reanudá para volver a intentar.']);}catch{}
 }finally{if(locked)try{await c.query('SELECT pg_advisory_unlock(73159422)');}catch{}if(c&&job)try{await c.query("SELECT set_config('sec.empresa_id','',false)");}catch{}c?.release();busy=false;}
 }
 if(!options.sinWorker){const timer=setInterval(tick,1500);timer.unref();}
 r.use('/comercial/clientes-control',require('./comercial-geo-revision')(db,contexto,options));
 r.tick=tick;r.contexto=contexto;return r;
};
