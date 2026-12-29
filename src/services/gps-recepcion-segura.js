'use strict';
const crypto=require('node:crypto'),{AsyncLocalStorage}=require('node:async_hooks');
const contexto=new AsyncLocalStorage(),adaptados=new WeakMap(),listos=new WeakMap();
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_EDAD_MS=90000,MAX_FUTURO_MS=30000,MAX_PRECISION=100,MAX_KMH=160;
const SQL=`CREATE TABLE IF NOT EXISTS public.sec_gps_recepciones(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,sec_empresa_id uuid NOT NULL REFERENCES public.empresas(id),
 vendedor_id uuid NOT NULL REFERENCES public.usuarios(id),clave text NOT NULL,huella text NOT NULL,
 fecha_captura timestamptz,recibido_en timestamptz NOT NULL DEFAULT now(),resultado text NOT NULL,
 latitud double precision,longitud double precision,precision_metros double precision,gps_id uuid,detalle jsonb NOT NULL,
 UNIQUE(sec_empresa_id,vendedor_id,clave));
 CREATE INDEX IF NOT EXISTS sec_gps_recepcion_vendedor ON public.sec_gps_recepciones(sec_empresa_id,vendedor_id,recibido_en DESC);
 ALTER TABLE public.sec_gps_recepciones ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.sec_gps_recepciones FORCE ROW LEVEL SECURITY;
 DROP POLICY IF EXISTS empresa ON public.sec_gps_recepciones;
 CREATE POLICY empresa ON public.sec_gps_recepciones USING(sec_empresa_id=public.sec_empresa_datos_actual()) WITH CHECK(sec_empresa_id=public.sec_empresa_datos_actual());`;
function adaptar(base){if(adaptados.has(base))return adaptados.get(base);const proxy=new Proxy(base,{get(target,key){if(key==='query')return (...args)=>{const c=contexto.getStore();return c?.base===base?c.conexion.query(...args):base.query(...args);};const valor=target[key];return typeof valor==='function'?valor.bind(target):valor;}});adaptados.set(base,proxy);return proxy;}
async function preparar(db){if(!listos.has(db)){const p=(async()=>{const c=await db.connect();try{await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='5s';SET LOCAL statement_timeout='20s'");await c.query('SELECT pg_advisory_xact_lock(734918317)');await c.query(SQL);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}})();listos.set(db,p);p.catch(()=>listos.delete(db));}return listos.get(db);}
function numero(v){if(v==null||v==='')return null;const n=Number(v);return Number.isFinite(n)?n:null;}
function captura(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(v))return null;const n=Date.parse(v);return Number.isFinite(n)?n:null;}
function distancia(a,b){const r=Math.PI/180,x=(b.latitud-a.latitud)*r,y=(b.longitud-a.longitud)*r;return 6371000*2*Math.asin(Math.min(1,Math.sqrt(Math.sin(x/2)**2+Math.cos(a.latitud*r)*Math.cos(b.latitud*r)*Math.sin(y/2)**2)));}
function evaluar(b,anterior,ahora=Date.now()){
 const latitud=numero(b.latitud),longitud=numero(b.longitud),precision_metros=numero(b.precision_metros),velocidad=numero(b.velocidad),sinFecha=b.fecha_local==null||b.fecha_local==='';
 const fecha=sinFecha?ahora:captura(b.fecha_local),p={latitud,longitud,precision_metros,velocidad,fecha_captura:fecha==null?null:new Date(fecha).toISOString(),sin_fecha:sinFecha};
 let motivo=null;
 if(latitud==null||longitud==null||Math.abs(latitud)>90||Math.abs(longitud)>180||latitud===0||longitud===0)motivo='COORDENADAS_INVALIDAS';
 else if(fecha==null)motivo='FECHA_INVALIDA';
 else if(ahora-fecha>MAX_EDAD_MS)motivo='GPS_ATRASADO';
 else if(fecha-ahora>MAX_FUTURO_MS)motivo='RELOJ_ADELANTADO';
 else if(b.archivo_gps===true)motivo='REENVIO_HISTORICO';
 else if(precision_metros!=null&&(precision_metros<0||precision_metros>MAX_PRECISION))motivo='PRECISION_INSUFICIENTE';
 else if(anterior){const antes=Date.parse(anterior.fecha_captura),ms=fecha-antes;
  if(ms<=0)motivo='FUERA_DE_ORDEN';
  else{const metros=distancia(anterior,p),margen=Math.max(30,Number(anterior.precision_metros||0)+Number(precision_metros||0));if(Math.max(0,metros-margen)/(ms/1000)*3.6>MAX_KMH)motivo='SALTO_INCOMPATIBLE';}
 }
 return {...p,aceptado:!motivo,motivo:motivo||(sinFecha?'ACEPTADO_SIN_FECHA':'ACEPTADO')};
}
function resumenArchivado(motivo,p){return {estado:'GPS_ARCHIVADO',gps_aceptado:false,motivo,fecha_captura:p.fecha_captura,mensaje:'Ubicación conservada como dato recibido; no se usa para modificar visitas ni la posición actual.'};}
async function recibir(c,empresa,b,ahora=Date.now()){
 const basico=evaluar(b,null,ahora),detalle={fecha_local:typeof b.fecha_local==='string'?b.fecha_local.slice(0,100):null,archivo_gps:b.archivo_gps===true,fuente:String(b.fuente_gps||'APK_LEGADA').slice(0,40),sin_fecha:basico.sin_fecha};
 const huella=crypto.createHash('sha256').update(JSON.stringify([basico.latitud,basico.longitud,detalle.fecha_local,basico.precision_metros])).digest('hex');
 const clave=UUID.test(b.evento_id||'')?'evento:'+b.evento_id:basico.sin_fecha?'recepcion:'+Math.floor(ahora/15000)+':'+huella:'captura:'+huella;
 const repetido=(await c.query('SELECT huella,resultado,fecha_captura FROM public.sec_gps_recepciones WHERE sec_empresa_id=$1 AND vendedor_id=$2 AND clave=$3',[empresa,b.vendedor_id,clave])).rows[0];
 if(repetido)return {aceptado:false,respuesta:resumenArchivado(repetido.huella===huella?'DUPLICADO':'EVENTO_REUTILIZADO',basico)};
 const anterior=(await c.query(`SELECT latitud::float8,longitud::float8,precision_metros::float8,fecha_hora AT TIME ZONE 'UTC' AS fecha_captura FROM public.gps_logs WHERE sec_empresa_id=$1 AND vendedor_id=$2 ORDER BY fecha_hora DESC,id DESC LIMIT 1`,[empresa,b.vendedor_id])).rows[0];
 const p=evaluar(b,anterior&&{...anterior,fecha_captura:anterior.fecha_captura.toISOString()},ahora);let gps=null;
 if(p.aceptado){gps=(await c.query(`INSERT INTO public.gps_logs(vendedor_id,sec_empresa_id,latitud,longitud,precision_metros,velocidad,fecha_hora) VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz AT TIME ZONE 'UTC') RETURNING *`,[b.vendedor_id,empresa,p.latitud,p.longitud,p.precision_metros,p.velocidad||0,p.fecha_captura])).rows[0];}
 await c.query('INSERT INTO public.sec_gps_recepciones(sec_empresa_id,vendedor_id,clave,huella,fecha_captura,resultado,latitud,longitud,precision_metros,gps_id,detalle) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)',[empresa,b.vendedor_id,clave,huella,p.fecha_captura,p.motivo,p.latitud,p.longitud,p.precision_metros,gps?.id||null,JSON.stringify(detalle)]);
 return p.aceptado?{aceptado:true,gps}:{aceptado:false,respuesta:resumenArchivado(p.motivo,p)};
}
function proteger(db,base,handler){return async(req,res,next)=>{
 let c,bloqueado=false,empresa,lockPrevio='0';try{
  const b=req.body||{};if(!UUID.test(b.vendedor_id||''))return res.status(400).json({error:'Vendedor inválido'});
  await preparar(db);c=await db.connect();
  const u=(await c.query("SELECT u.id,coalesce(u.empresa_id,public.sec_empresa_datos_actual()) AS empresa_id,current_setting('lock_timeout') AS lock_previo FROM public.usuarios u WHERE u.id=$1 AND u.activo AND u.deleted_at IS NULL AND upper(trim(u.rol)) IN('VENDEDOR','TRADE_MARKETING') AND coalesce(u.empresa_id,public.sec_empresa_datos_actual())=public.sec_empresa_datos_actual()",[b.vendedor_id])).rows[0];
  if(!u)return res.status(403).json({error:'Vendedor no disponible para esta empresa'});empresa=u.empresa_id;lockPrevio=u.lock_previo;
  await c.query("SELECT set_config('lock_timeout','5s',false)");
  await c.query('SELECT pg_advisory_lock(hashtextextended($1,0))',['sec-gps:'+empresa+':'+b.vendedor_id]);bloqueado=true;
  await c.query('BEGIN');let entrada;try{entrada=await recibir(c,empresa,b);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}
  if(!entrada.aceptado)return res.status(202).json(entrada.respuesta);
  req.gpsSEC=entrada;
  // Reuse this connection while holding the seller lock; no extra pool connection is consumed.
  return await contexto.run({base,conexion:c},()=>handler(req,res,next));
 }catch(e){console.error('Error de recepción GPS:',e.code||e.message);if(!res.headersSent)res.status(503).json({error:'No se pudo procesar la ubicación. Se puede reintentar sin duplicarla.'});}
 finally{if(c){try{if(bloqueado)await c.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',['sec-gps:'+empresa+':'+req.body.vendedor_id]);await c.query("SELECT set_config('lock_timeout',$1,false)",[lockPrevio]);}catch(e){c.release(e);c=null;}if(c)c.release();}}
};}
function middleware(db){return async(q,s,n)=>{try{await preparar(db);n();}catch(e){n(e);}};}
module.exports={SQL,adaptar,preparar,evaluar,recibir,proteger,middleware,MAX_EDAD_MS,MAX_FUTURO_MS};
