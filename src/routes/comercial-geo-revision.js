'use strict';
const crypto=require('node:crypto'),core=require('../services/comercial-geo-revision'),base=require('../services/comercial-clientes-control');
const preparar=require('../services/comercial-geo-esquema');
const LOCK=734918219;
module.exports=function(db,contexto,options={}){
 const r=require('express').Router(),env=options.env||process.env,fetcher=options.fetch||fetch;
 let busy=false;
 const fail=(m,status=400)=>Object.assign(Error(m),{status});
 const wrap=f=>(q,s,n)=>Promise.resolve().then(()=>f(q,s,n)).catch(n);
 const key=()=>env.GOOGLE_MAPS_GEOCODING_API_KEY||env.GOOGLE_MAPS_ROUTES_API_KEY;
 async function actor(q){const a=await contexto(q);if(!['ADMIN','SUPERVISOR','OPERADOR'].includes(a.rol))throw fail('Solo personal autorizado de Comercial.',403);return a;}
 async function transaccion(a,fn){const c=await db.connect();try{await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='10s'");await c.query("SELECT set_config('sec.empresa_id',$1,true)",[a.empresa_publica_id]);await c.query('SELECT pg_advisory_xact_lock($1)',[LOCK]);const out=await fn(c);await c.query('COMMIT');return out;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
 async function trabajo(c,a,id,bloquear=false){if(!core.uuid(id))throw fail('Proceso inválido.');const j=(await c.query('SELECT * FROM public.comercial_geo_revision WHERE id=$1 AND empresa_id=$2'+(bloquear?' FOR UPDATE':''),[id,a.empresa_publica_id])).rows[0];if(!j)throw fail('Proceso no disponible en esta empresa.',404);return j;}
 async function estado(a,id,q={}){
 const j=id?await trabajo(db,a,id):(await db.query('SELECT * FROM public.comercial_geo_revision WHERE empresa_id=$1 ORDER BY creado_en DESC LIMIT 1',[a.empresa_publica_id])).rows[0];
 if(!j)return {proceso:null,filas:[],total:0,resumen:{}};
 const resumen=Object.fromEntries((await db.query('SELECT estado,count(*)::int AS n FROM public.comercial_geo_revision_items WHERE proceso_id=$1 GROUP BY estado',[j.id])).rows.map(x=>[x.estado,x.n]));
 const filtro=String(q.resultado||'').slice(0,30),buscar=String(q.buscar||'').slice(0,100),offset=Math.max(0,Math.min(100000,parseInt(q.offset)||0)),limite=q.exportar==='1'?10000:100;
 const where="proceso_id=$1 AND ($2='' OR estado=$2 OR ($2='DIFERENCIA' AND (propuesta->>'distancia_m')::numeric>100) OR ($2='HASTA_15' AND (propuesta->>'distancia_m')::numeric<=15) OR ($2='ENTRE_16_100' AND (propuesta->>'distancia_m')::numeric>15 AND (propuesta->>'distancia_m')::numeric<=100) OR ($2='HASTA_100' AND (propuesta->>'distancia_m')::numeric<=100) OR ($2='FUERA_RADIO' AND (propuesta->>'distancia_m')::numeric>coalesce(nullif((ficha->>'radio_geocerca')::numeric,0),30)) OR ($2='SIN_PROPUESTA' AND propuesta IS NULL)) AND ($3='' OR strpos(lower(concat_ws(' ',ficha->>'codigo_cliente',ficha->>'nombre',ficha->>'direccion',ficha->>'localidad',detalle)),lower($3))>0)";
 const p=[j.id,filtro,buscar];let total=(await db.query('SELECT count(*)::int AS n FROM public.comercial_geo_revision_items WHERE '+where,p)).rows[0].n;
 let filas=(await db.query('SELECT cliente_id,ficha,propuesta,estado,detalle FROM public.comercial_geo_revision_items WHERE '+where+" ORDER BY ficha->>'codigo_cliente',cliente_id LIMIT $4 OFFSET $5",[...p,limite,offset])).rows.map(f=>({...f,detalle:f.detalle?.replace('Cliente encontrado en verde: conserva su ubicación.','Protegido por visitas anteriores.'),ficha:{...f.ficha,localidad:require('../services/clientes-localidades').canonica(f.ficha.localidad)}}));
 if(filtro==='MANUAL'){
 const manual=core.manualSQL;
 total=(await db.query('SELECT count(*)::int AS n '+manual,[j.id,j.empresa_id,buscar])).rows[0].n;
 filas=(await db.query(`SELECT i.cliente_id,jsonb_build_object('codigo_cliente',c.codigo_cliente,'nombre',c.nombre,'direccion',c.direccion,'localidad',c.localidad,'latitud',c.latitud,'longitud',c.longitud,'radio_geocerca',c.radio_geocerca,'ruta',r.nombre) AS ficha,i.propuesta,i.estado,i.detalle `+manual+" ORDER BY c.codigo_cliente,c.id LIMIT $4 OFFSET $5",[j.id,j.empresa_id,buscar,limite,offset])).rows;
 }
 const protecciones=(await db.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE ficha->>'encontrado'='true')::int AS encontrados,count(*) FILTER(WHERE coalesce((ficha->>'encontrado')::boolean,false)=false AND ((ficha->>'historial')::int>0 OR ficha->>'localizador'='true'))::int AS corregidos,count(*) FILTER(WHERE estado='PROTEGIDO' AND propuesta IS NOT NULL AND coalesce((ficha->>'encontrado')::boolean,false)=false AND coalesce((ficha->>'historial')::int,0)=0 AND coalesce((ficha->>'localizador')::boolean,false)=false)::int AS propuestas_sin_historial,count(*) FILTER(WHERE propuesta IS NOT NULL)::int AS comparados,count(*) FILTER(WHERE (propuesta->>'distancia_m')::numeric<=15)::int AS hasta_15,count(*) FILTER(WHERE (propuesta->>'distancia_m')::numeric>15 AND (propuesta->>'distancia_m')::numeric<=100)::int AS entre_16_100,count(*) FILTER(WHERE (propuesta->>'distancia_m')::numeric>coalesce(nullif((ficha->>'radio_geocerca')::numeric,0),30))::int AS fuera_radio,count(*) FILTER(WHERE (propuesta->>'distancia_m')::numeric>100)::int AS diferencias FROM public.comercial_geo_revision_items WHERE proceso_id=$1`,[j.id])).rows[0];
 return {proceso:j,resumen,protecciones,total,offset,filas};
 }
 r.get('/revision/rutas',wrap(async(q,s)=>{const a=await actor(q);await preparar(db);const rutas=(await db.query("SELECT r.id,r.nombre FROM public.rutas r WHERE r.sec_empresa_id=$1 AND r.activo AND r.tipo_atencion='PRESENCIAL' ORDER BY r.nombre",[a.empresa_publica_id])).rows;s.set('Cache-Control','no-store').json({rutas});}));
 r.get('/revision',wrap(async(q,s)=>{const a=await actor(q);await preparar(db);s.set('Cache-Control','no-store').json(await estado(a,null,q.query));}));
 r.get('/revision/localidades/resumen',wrap(async(q,s)=>{const a=await actor(q);s.set('Cache-Control','no-store').json({cambios:await require('../services/clientes-localidades').resumen(db,a.empresa_publica_id)});}));
 r.post('/revision/localidades/normalizar',wrap(async(q,s)=>{const a=await actor(q);if(q.body?.confirmar!==true)throw fail('Confirmá la unificación de localidades.');s.set('Cache-Control','no-store').json(await require('../services/clientes-localidades').aplicar(db,a));}));
 const protegido=f=>f.encontrado||Number(f.historial)>0||f.localizador;
 // Excepción exclusiva del formulario manual: nunca se aplica a procesos por lote.
 function autorizarManual(f,b={},guardar=false){
 if(b.correccion_manual!==true){if(protegido(f))throw fail(core.proteccion(f),409);return null;}
 // Consultar Maps no cambia la ubicación; el motivo es obligatorio al guardar.
 if(!guardar)return null;
 if(typeof b.motivo!=='string'||b.motivo.trim().length<5||b.motivo.trim().length>1000)throw fail('Escribí el motivo de la corrección manual (de 5 a 1000 caracteres).');
 if(guardar&&b.confirmar!==true)throw fail('Confirmá la corrección manual excepcional.');
 return b.motivo.trim();
 }
 async function fichaUbicar(c,a,id,bloquear=false){
 if(!core.uuid(id))throw fail('Cliente inválido.');
 const f=(await c.query(core.fichaSQL+(bloquear?' FOR UPDATE OF c':''),[id,a.empresa_publica_id])).rows[0];
 if(!f)throw fail('Cliente no disponible en esta empresa.',404);return f;
 }
 r.get('/revision/ubicar/configuracion',wrap(async(q,s)=>{await actor(q);s.set('Cache-Control','no-store').json({api_key:env.GOOGLE_MAPS_BROWSER_API_KEY||null});}));
 r.get('/revision/ubicar/:cliente',wrap(async(q,s)=>{
 const a=await actor(q);await preparar(db);const f=await fichaUbicar(db,a,q.params.cliente);
 const ultima=f.encontrado?(await db.query("SELECT CASE WHEN hora_llegada IS NULL THEN to_char(fecha,'DD/MM/YYYY') ELSE to_char(hora_llegada AT TIME ZONE 'UTC' AT TIME ZONE 'America/Argentina/Buenos_Aires','DD/MM/YYYY HH24:MI') END AS fecha_hora FROM public.visitas WHERE cliente_id=$1 AND sec_empresa_id=$2 ORDER BY fecha DESC,hora_llegada DESC NULLS LAST,created_at DESC,id DESC LIMIT 1",[f.id,a.empresa_publica_id])).rows[0]||null:null;
 const correcciones=(await db.query("SELECT motivo,autor_nombre,to_char(creado_en AT TIME ZONE 'America/Argentina/Buenos_Aires','DD/MM/YYYY HH24:MI') AS fecha_hora,antes,despues FROM public.comercial_geo_correcciones_manuales WHERE empresa_id=$1 AND cliente_id=$2 ORDER BY creado_en DESC,id DESC LIMIT 20",[a.empresa_publica_id,f.id])).rows;
 s.set('Cache-Control','no-store').json({cliente:f,protegido:!!protegido(f),motivo:protegido(f)?core.proteccion(f):'',ultima_visita:ultima,puede_corregir_manualmente:true,correcciones_manuales:correcciones});
 }));
 r.post('/revision/ubicar/:cliente/buscar',wrap(async(q,s)=>{
 const a=await actor(q);await preparar(db);const f=await fichaUbicar(db,a,q.params.cliente);
 autorizarManual(f,q.body);
 if(!f.direccion?.trim()||!f.localidad?.trim())throw fail('Completá dirección y localidad en Clientes antes de buscar.');
 if(!key())throw fail('Falta habilitar Google Geocoding API.',503);
 const params=new URLSearchParams({address:base.consultaDireccion(f),components:'country:AR',language:'es',key:key()});
 let resp;try{resp=await fetcher('https://maps.googleapis.com/maps/api/geocode/json?'+params,{signal:AbortSignal.timeout(12000)});}catch{throw fail('Google no respondió. Podés volver a intentar.',503);}
 if(!resp.ok)throw fail('Google Maps no está disponible. Volvé a intentar.',503);
 const datos=await resp.json(),out=base.elegirResultado(datos,f);
 if(out.estado!=='LOCALIZADO')throw fail(out.detalle);
 const r=datos.results[0];s.set('Cache-Control','no-store').json({latitud:out.latitud,longitud:out.longitud,direccion:r.formatted_address,precision:r.geometry.location_type,detalle:out.detalle+' Verificá el pin antes de guardar. Las coordenadas todavía no se modificaron.'});
 }));
 r.put('/revision/ubicar/:cliente',wrap(async(q,s)=>{
 const a=await actor(q);await preparar(db);const b=q.body||{};
 if(!base.valida(b.latitud,b.longitud)||!Number.isFinite(Number(b.radio_geocerca))||Number(b.radio_geocerca)<=0)throw fail('Coordenadas o radio inválidos.');
 await transaccion(a,async c=>{
 const f=await fichaUbicar(c,a,q.params.cliente,true);
 const motivo=autorizarManual(f,b,true);
 if(!b.updated_at||String(f.updated_at)!==String(b.updated_at))throw fail('La ficha cambió. Actualizá la pantalla antes de guardar.',409);
 await c.query("SELECT set_config('sec.geo_actor',$1,true),set_config('sec.geo_origen','SEC_CAMBIO',true)",[a.usuario_id]);
 await c.query('UPDATE public.clientes SET latitud=$3,longitud=$4,radio_geocerca=$5,updated_at=now() WHERE id=$1 AND sec_empresa_id=$2',[f.id,a.empresa_publica_id,Number(b.latitud),Number(b.longitud),Number(b.radio_geocerca)]);
 if(motivo){const antes={latitud:f.latitud,longitud:f.longitud,radio_geocerca:f.radio_geocerca},despues={latitud:Number(b.latitud),longitud:Number(b.longitud),radio_geocerca:Number(b.radio_geocerca)};
 await c.query(`INSERT INTO public.comercial_geo_correcciones_manuales(id,empresa_id,cliente_id,actor_id,autor_nombre,motivo,proteccion_anterior,antes,despues) VALUES($1,$2,$3,$4,coalesce((SELECT nullif(concat_ws(' ',to_jsonb(u)->>'nombre',to_jsonb(u)->>'apellido'),'') FROM public.usuarios u WHERE u.id=$4),$4::text),$5,$6,$7::jsonb,$8::jsonb)`,[crypto.randomUUID(),a.empresa_publica_id,f.id,a.usuario_id,motivo,core.proteccion(f)||'',JSON.stringify(antes),JSON.stringify(despues)]);
 }
 });s.json({ok:true,mensaje:'Ubicación guardada con historial. El cliente queda protegido de futuras correcciones automáticas.'});
 }));
 r.get('/revision/:id',wrap(async(q,s)=>{const a=await actor(q);await preparar(db);s.set('Cache-Control','no-store').json(await estado(a,q.params.id,q.query));}));
 r.post('/revision',wrap(async(q,s)=>{
 const a=await actor(q),ruta=q.body?.ruta_id||null;if(ruta&&!core.uuid(ruta))throw fail('Elegí una ruta válida.');if(q.body?.confirmar!==true)throw fail('Confirmá el diagnóstico y el uso de Google.');
 if(!key())throw fail('Falta habilitar Google Geocoding API.',503);await preparar(db);
 const id=await transaccion(a,async c=>{
 if(ruta&&!(await c.query('SELECT id FROM public.rutas WHERE id=$1 AND sec_empresa_id=$2 AND activo',[ruta,a.empresa_publica_id])).rowCount)throw fail('Ruta no disponible.',404);
 if((await c.query("SELECT id FROM public.comercial_geo_revision WHERE empresa_id=$1 AND estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','PAUSADO','APLICANDO','REVERTIENDO')",[a.empresa_publica_id])).rowCount)throw fail('Ya hay un proceso activo. Consultalo o pausalo antes de continuar.',409);
 const id=crypto.randomUUID();await c.query('INSERT INTO public.comercial_geo_revision(id,empresa_id,actor_id,ruta_id) VALUES($1,$2,$3,$4)',[id,a.empresa_publica_id,a.usuario_id,ruta]);
 const sql=core.fichaSQL.replace('c.id=$1 AND c.sec_empresa_id=$2','c.sec_empresa_id=$1')+" AND ($2::uuid IS NULL OR c.ruta_id=$2 OR EXISTS(SELECT 1 FROM public.clientes_asignaciones ca WHERE ca.cliente_id=c.id AND ca.sec_empresa_id=c.sec_empresa_id AND ca.activo AND ca.ruta_id=$2))";
 const fs=(await c.query(sql,[a.empresa_publica_id,ruta])).rows;
 const items=fs.map(f=>{const motivo=core.proteccion(f),conocido=f.encontrado||Number(f.historial)>0||f.localizador;return {cliente_id:f.id,ficha:f,estado:conocido?'PROTEGIDO':'PENDIENTE',detalle:motivo||'Pendiente de comparar con la dirección del maestro.'};});
 await c.query(`INSERT INTO public.comercial_geo_revision_items(proceso_id,cliente_id,ficha,estado,detalle) SELECT $1,x.cliente_id,x.ficha,x.estado,x.detalle FROM jsonb_to_recordset($2::jsonb) AS x(cliente_id uuid,ficha jsonb,estado text,detalle text)`,[id,JSON.stringify(items)]);
 // Los encontrados y las correcciones conocidas se conservan sin consultas pagas.
 // Un origen desconocido se compara, pero nunca se reemplaza automáticamente.
 return id;
 });s.status(201).set('Cache-Control','no-store').json(await estado(a,id));
 }));
 r.post('/revision/:id/pausa',wrap(async(q,s)=>{const a=await actor(q);await preparar(db);await transaccion(a,async c=>{const j=await trabajo(c,a,q.params.id,true);if(q.body?.reanudar===true){if(j.estado!=='PAUSADO')throw fail('El proceso no está pausado.',409);await c.query("UPDATE public.comercial_geo_revision SET estado=fase,detalle='',actualizado_en=now() WHERE id=$1",[j.id]);}else{if(!['DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','APLICANDO','REVERTIENDO'].includes(j.estado))throw fail('El proceso ya terminó.',409);await c.query("UPDATE public.comercial_geo_revision SET estado='PAUSADO',fase=CASE WHEN fase='SEGUNDA_REVISION' THEN fase ELSE $2 END,detalle='Pausado por el operador.',actualizado_en=now() WHERE id=$1",[j.id,j.estado]);}});s.json({ok:true});}));
 r.post('/revision/:id/aplicar',wrap(async(q,s)=>{const a=await actor(q);await preparar(db);if(q.body?.confirmar!==true)throw fail('Confirmá la aplicación por lote.');
 await transaccion(a,async c=>{const j=await trabajo(c,a,q.params.id,true);if(!['DIAGNOSTICADO','FINALIZADO'].includes(j.estado))throw fail('Esperá a que termine el diagnóstico.',409);
 if((await c.query("SELECT id FROM public.comercial_geo_revision WHERE empresa_id=$1 AND id<>$2 AND estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','PAUSADO','APLICANDO','REVERTIENDO')",[a.empresa_publica_id,j.id])).rowCount)throw fail('Hay otro proceso activo.',409);
 const aptos=(await c.query("SELECT count(*)::int AS n FROM public.comercial_geo_revision_items WHERE proceso_id=$1 AND estado='APTO'",[j.id])).rows[0].n;
 if(!aptos||q.body.cantidad!==aptos)throw fail('Cambió la cantidad de correcciones. Actualizá y revisá el resumen.',409);
 await c.query("UPDATE public.comercial_geo_revision_items SET estado='PROGRAMADO' WHERE proceso_id=$1 AND estado='APTO'",[j.id]);
 await c.query("UPDATE public.comercial_geo_revision SET estado='APLICANDO',fase='APLICANDO',actor_id=$2,detalle='Aplicación autorizada por lote.',actualizado_en=now() WHERE id=$1",[j.id,a.usuario_id]);
 });s.json({ok:true});}));
 r.post('/revision/:id/candidatos',wrap(async(q,s)=>{
 const a=await actor(q);await preparar(db);
 const resultado=await transaccion(a,async c=>{
 const j=await trabajo(c,a,q.params.id,true);if(!['DIAGNOSTICADO','FINALIZADO'].includes(j.estado))throw fail('Esperá a que termine el diagnóstico.',409);
 const items=(await c.query("SELECT * FROM public.comercial_geo_revision_items WHERE proceso_id=$1 AND estado='PROTEGIDO' AND propuesta IS NOT NULL AND coalesce((ficha->>'encontrado')::boolean,false)=false AND coalesce((ficha->>'historial')::int,0)=0 AND coalesce((ficha->>'localizador')::boolean,false)=false FOR UPDATE",[j.id])).rows;
 for(const item of items){
 const f=(await c.query(core.fichaSQL,[item.cliente_id,j.empresa_id])).rows[0];
 const out=!f?{estado:'OMITIDO',detalle:'Cliente no disponible.'}:!core.mismaFicha(f,item.ficha)?{estado:'OMITIDO',detalle:'La ficha cambió desde el diagnóstico.'}:core.candidatoRevisado(f,item.propuesta);
 await guardar(c,j,item,out);
 }
 const resumen=(await c.query("SELECT count(*) FILTER(WHERE estado='CANDIDATO')::int AS candidatos,count(*) FILTER(WHERE estado='REVISAR')::int AS revisar FROM public.comercial_geo_revision_items WHERE proceso_id=$1",[j.id])).rows[0];
 return {ok:true,evaluados:items.length,...resumen,mensaje:resumen.candidatos?'Hay '+resumen.candidatos+' propuestas precisas listas para revisar. Las coordenadas todavía no se modificaron.':'No hay propuestas precisas sin historial para aprobar.'+(resumen.revisar?' Podés consultar los '+resumen.revisar+' casos que requieren revisión.':'')};
 });s.json(resultado);
 }));
 r.post('/revision/:id/segunda-revision',wrap(async(q,s)=>{
 const a=await actor(q);await preparar(db);
 if(q.body?.confirmar!==true)throw fail('Confirmá la segunda revisión y las consultas a Google Maps.');
 if(!key())throw fail('Falta habilitar Google Geocoding API.',503);
 const resultado=await transaccion(a,async c=>{
 const j=await trabajo(c,a,q.params.id,true);
 if(!['DIAGNOSTICADO','FINALIZADO'].includes(j.estado))throw fail('Esperá a que termine el proceso activo.',409);
 if((await c.query("SELECT id FROM public.comercial_geo_revision WHERE empresa_id=$1 AND id<>$2 AND estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','PAUSADO','APLICANDO','REVERTIENDO')",[a.empresa_publica_id,j.id])).rowCount)throw fail('Hay otro proceso activo.',409);
 const conteo=(await c.query("SELECT count(*)::int AS n,count(*) FILTER(WHERE estado='SEGUNDA_PENDIENTE')::int AS pendientes FROM public.comercial_geo_revision_items WHERE proceso_id=$1 AND estado IN ('REVISAR','SEGUNDA_PENDIENTE')",[j.id])).rows[0];
 const continuar=Number(conteo.pendientes)>0,n=continuar?conteo.pendientes:conteo.n;
 if(!n||q.body.cantidad!==n)throw fail('Cambió la cantidad pendiente. Actualizá el listado antes de iniciar.',409);
 if(!continuar)await c.query("UPDATE public.comercial_geo_revision_items SET estado='SEGUNDA_PENDIENTE',detalle='Pendiente de segunda revisión automática.',actualizado_en=now() WHERE proceso_id=$1 AND estado='REVISAR'",[j.id]);
 await c.query("UPDATE public.comercial_geo_revision SET estado='SEGUNDA_REVISION',fase='SEGUNDA_REVISION',detalle='Segunda revisión automática en curso. No modifica coordenadas.',actualizado_en=now() WHERE id=$1",[j.id]);
 return {ok:true,cantidad:n,mensaje:'Segunda revisión iniciada. Las coincidencias confiables quedarán pendientes de aprobación.'};
 });s.json(resultado);
 }));
 r.post('/revision/:id/aplicar-revisados',wrap(async(q,s)=>{
 const a=await actor(q);await preparar(db);
 if(q.body?.confirmar!==true||q.body?.aceptar_origen_sin_verificar!==true)throw fail('Revisá el listado y confirmá expresamente el lote sin historial.');
 await transaccion(a,async c=>{
 const j=await trabajo(c,a,q.params.id,true);if(!['DIAGNOSTICADO','FINALIZADO'].includes(j.estado))throw fail('El proceso sigue activo.',409);
 if((await c.query("SELECT id FROM public.comercial_geo_revision WHERE empresa_id=$1 AND id<>$2 AND estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','PAUSADO','APLICANDO','REVERTIENDO')",[a.empresa_publica_id,j.id])).rowCount)throw fail('Hay otro proceso activo.',409);
 const n=(await c.query("SELECT count(*)::int AS n FROM public.comercial_geo_revision_items WHERE proceso_id=$1 AND estado='CANDIDATO'",[j.id])).rows[0].n;
 if(!n||q.body.cantidad!==n)throw fail('Cambió el listado. Actualizá antes de aprobarlo.',409);
 await c.query("UPDATE public.comercial_geo_revision_items SET estado='PROGRAMADO',propuesta=propuesta||jsonb_build_object('revision_especial_autorizada',true,'autor_revision',$2::text,'fecha_revision',now()) WHERE proceso_id=$1 AND estado='CANDIDATO'",[j.id,a.usuario_id]);
 await c.query("UPDATE public.comercial_geo_revision SET estado='APLICANDO_SEGUNDA',fase='APLICANDO_SEGUNDA',actor_id=$2,detalle='Lote sin historial aprobado expresamente después de revisar las propuestas.',actualizado_en=now() WHERE id=$1",[j.id,a.usuario_id]);
 });s.json({ok:true});
 }));
 r.post('/revision/:id/revertir',wrap(async(q,s)=>{const a=await actor(q);await preparar(db);if(q.body?.confirmar!==true)throw fail('Confirmá la reversión del lote.');
 await transaccion(a,async c=>{const j=await trabajo(c,a,q.params.id,true);if(!['FINALIZADO','DIAGNOSTICADO'].includes(j.estado))throw fail('El proceso sigue activo.',409);
 if((await c.query("SELECT id FROM public.comercial_geo_revision WHERE empresa_id=$1 AND id<>$2 AND estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','PAUSADO','APLICANDO','REVERTIENDO')",[a.empresa_publica_id,j.id])).rowCount)throw fail('Hay otro proceso activo.',409);
 const n=await c.query("UPDATE public.comercial_geo_revision_items SET estado='REVERTIR' WHERE proceso_id=$1 AND estado='APLICADO'",[j.id]);if(!n.rowCount)throw fail('No hay cambios aplicados para revertir.');
 await c.query("UPDATE public.comercial_geo_revision SET estado='REVERTIENDO',fase='REVERTIENDO',actor_id=$2,detalle='Reversión autorizada.',actualizado_en=now() WHERE id=$1",[j.id,a.usuario_id]);});s.json({ok:true});}));
 async function guardar(c,j,item,out){await c.query('UPDATE public.comercial_geo_revision_items SET estado=$3,detalle=$4,propuesta=CASE WHEN $6::boolean THEN $5::jsonb ELSE coalesce($5::jsonb,propuesta) END,actualizado_en=now() WHERE proceso_id=$1 AND cliente_id=$2',[j.id,item.cliente_id,out.estado,out.detalle,out.propuesta?JSON.stringify(out.propuesta):null,out.limpiar_propuesta===true]);await c.query('UPDATE public.comercial_geo_revision SET actualizado_en=now() WHERE id=$1',[j.id]);}
 async function cambiar(c,j,item,revertir){
 const f=(await c.query(core.fichaSQL+' FOR UPDATE OF c',[item.cliente_id,j.empresa_id])).rows[0];
 if(!f)return {estado:'OMITIDO',detalle:'La ficha ya no está disponible.'};
 const old=item.ficha,p=item.propuesta;
 if(revertir){
 const ultimo=(await c.query('SELECT id FROM public.clientes_coordenadas_historial WHERE cliente_id=$1 AND sec_empresa_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1',[f.id,j.empresa_id])).rows[0];
 if(f.encontrado||f.localizador||ultimo?.id!==item.historial_id||Number(f.latitud)!==Number(p.latitud)||Number(f.longitud)!==Number(p.longitud)||f.updated_at!==p.aplicado_updated_at||f.direccion!==old.direccion||!core.mismaLocalidad(f.localidad,old.localidad))return {estado:'NO_REVERTIDO',detalle:'Se conserva un cambio o una visita posterior al lote.'};
 }else{
 const motivo=core.proteccion(f),especial=p?.revision_especial_autorizada===true;
 if(motivo&&(!especial||f.encontrado||Number(f.historial)>0||f.localizador))return {estado:'PROTEGIDO',detalle:motivo};
 if(!core.mismaFicha(f,old))return {estado:'OMITIDO',detalle:'La ficha cambió desde el diagnóstico. No se reemplazó.'};
 if(especial&&core.candidatoRevisado(f,p).estado!=='CANDIDATO')return {estado:'OMITIDO',detalle:'La propuesta dejó de ser apta para la revisión especial.'};
 if(!p||!base.valida(p.latitud,p.longitud))return {estado:'OMITIDO',detalle:'Propuesta inválida.'};
 }
 await c.query("SELECT set_config('sec.geo_origen',$1,true),set_config('sec.geo_actor',$2,true)",[revertir?'REVISION_DESHACER':'REVISION_LOTE',j.actor_id]);
 const dest=revertir?old:p;
 const cambio=(await c.query('UPDATE public.clientes SET latitud=$3,longitud=$4,updated_at=now() WHERE id=$1 AND sec_empresa_id=$2 RETURNING updated_at::text',[f.id,j.empresa_id,dest.latitud,dest.longitud])).rows[0];
 const h=(await c.query('SELECT id FROM public.clientes_coordenadas_historial WHERE cliente_id=$1 AND sec_empresa_id=$2 AND origen=$3 ORDER BY created_at DESC,id DESC LIMIT 1',[f.id,j.empresa_id,revertir?'REVISION_DESHACER':'REVISION_LOTE'])).rows[0];
 if(!h)throw Error('No se confirmó el historial del cambio.');
 if(!revertir)await c.query('UPDATE public.comercial_geo_revision_items SET historial_id=$3 WHERE proceso_id=$1 AND cliente_id=$2',[j.id,f.id,h.id]);
 return {estado:revertir?'REVERTIDO':'APLICADO',detalle:revertir?'Se recuperó la ubicación anterior.':'Ubicación corregida. Se conserva la anterior en el historial.',propuesta:{...p,aplicado_updated_at:cambio.updated_at}};
 }
 async function tick(){
 if(busy)return;busy=true;let c,locked=false,j;
 try{
 const exists=(await db.query("SELECT to_regclass('public.comercial_geo_revision') AS t")).rows[0]?.t;if(!exists)return;
 c=await db.connect();locked=(await c.query('SELECT pg_try_advisory_lock($1) AS ok',[LOCK])).rows[0].ok;if(!locked)return;
 j=(await c.query("SELECT * FROM public.comercial_geo_revision WHERE estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','APLICANDO','REVERTIENDO') ORDER BY actualizado_en,creado_en LIMIT 1")).rows[0];if(!j)return;
 await preparar(db);await c.query('BEGIN');await c.query("SELECT set_config('sec.empresa_id',$1,true)",[j.empresa_id]);
 // Se vuelve a leer bajo bloqueo: pausa/aprobación y procesamiento se serializan.
 j=(await c.query('SELECT * FROM public.comercial_geo_revision WHERE id=$1 FOR UPDATE',[j.id])).rows[0];
 const segunda=j.estado==='SEGUNDA_REVISION';
 const estadoPendiente=segunda?'SEGUNDA_PENDIENTE':{DIAGNOSTICANDO:'PENDIENTE',APLICANDO:'PROGRAMADO',APLICANDO_SEGUNDA:'PROGRAMADO',REVERTIENDO:'REVERTIR'}[j.estado];if(!estadoPendiente){await c.query('COMMIT');return;}
 const item=(await c.query('SELECT * FROM public.comercial_geo_revision_items WHERE proceso_id=$1 AND estado=$2 ORDER BY cliente_id LIMIT 1 FOR UPDATE',[j.id,estadoPendiente])).rows[0];
 if(!item){await c.query("UPDATE public.comercial_geo_revision SET estado=$2,detalle=$3,actualizado_en=now() WHERE id=$1",[j.id,(segunda||j.estado==='DIAGNOSTICANDO')?'DIAGNOSTICADO':'FINALIZADO',segunda?'Segunda revisión terminada. Revisá las coincidencias confiables antes de aprobar el lote. Las coordenadas no se modificaron.':j.estado==='DIAGNOSTICANDO'?'Diagnóstico terminado. Las coordenadas no se modificaron.':'Proceso terminado.']);await c.query('COMMIT');return;}
 let out;
 if(!segunda&&j.estado!=='DIAGNOSTICANDO')out=await cambiar(c,j,item,j.estado==='REVERTIENDO');
 else{
 const f=(await c.query(core.fichaSQL,[item.cliente_id,j.empresa_id])).rows[0];
 if(!f)out={estado:'OMITIDO',detalle:'Cliente no disponible.'};
 else if(f.encontrado||Number(f.historial)>0||f.localizador)out={estado:'PROTEGIDO',detalle:core.proteccion(f)};
 else if(!core.mismaFicha(f,item.ficha))out={estado:'OMITIDO',detalle:'La ficha cambió durante el diagnóstico.'};
 else if(!f.direccion?.trim()||!f.localidad?.trim())out={estado:'REVISAR',detalle:'Falta dirección o localidad en el maestro.'};
 else{
 if(!key())throw fail('Falta habilitar Google Geocoding API.',503);
 const p=new URLSearchParams({address:segunda?core.consultaSegunda(f):base.consultaDireccion(f),components:'country:AR',language:'es',key:key()});
 let resp;try{resp=await fetcher('https://maps.googleapis.com/maps/api/geocode/json?'+p,{signal:AbortSignal.timeout(12000)});}catch{throw fail('Google no respondió. El proceso se pausó y se puede reanudar.',503);}
 if(!resp.ok)throw fail('Google no está disponible. El proceso se pausó.',503);
 out=(segunda?core.resolverSegunda:core.resolver)(await resp.json(),f);
 }
 }
 if(segunda)out.limpiar_propuesta=true;
 await guardar(c,j,item,out);await c.query('COMMIT');
 }catch(e){if(c){try{await c.query('ROLLBACK');if(j)await c.query("UPDATE public.comercial_geo_revision SET fase=CASE WHEN fase='SEGUNDA_REVISION' THEN fase ELSE estado END,estado='PAUSADO',detalle=$2,actualizado_en=now() WHERE id=$1 AND estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','APLICANDO','REVERTIENDO')",[j.id,e.status?e.message:'Proceso pausado. No se confirmó el último cambio; podés reanudar.']);}catch{}}}
 finally{if(locked)try{await c.query('SELECT pg_advisory_unlock($1)',[LOCK]);}catch{}c?.release();busy=false;}
 }
 if(!options.sinWorker){const t=setInterval(tick,1500);t.unref();}
 r.tick=tick;return r;
};





