'use strict';
const crypto=require('node:crypto');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const EMPRESA_LEGACY='4232d7af-6dc2-4859-9ba3-167f949c66ce';
const DDL=`
CREATE TABLE IF NOT EXISTS public.sec_confirmaciones_clave(id boolean PRIMARY KEY DEFAULT true CHECK(id),clave text NOT NULL);
REVOKE ALL ON public.sec_confirmaciones_clave FROM PUBLIC;
INSERT INTO public.sec_confirmaciones_clave(id,clave) VALUES(true,$1) ON CONFLICT DO NOTHING;
`;
async function preparar(c){
 await c.query(DDL.split('INSERT INTO')[0]);
 await c.query('INSERT INTO public.sec_confirmaciones_clave(id,clave) VALUES(true,$1) ON CONFLICT DO NOTHING',[crypto.randomBytes(32).toString('hex')]);
 await c.query(`CREATE TABLE IF NOT EXISTS public.sec_visitas_confirmaciones(
 id bigserial PRIMARY KEY,evento_id uuid NOT NULL UNIQUE,sec_empresa_id uuid NOT NULL REFERENCES public.empresas(id),
 visita_id uuid NOT NULL REFERENCES public.visitas(id),vendedor_id uuid NOT NULL REFERENCES public.usuarios(id),cliente_id uuid NOT NULL REFERENCES public.clientes(id),
 fecha date NOT NULL,resultado text NOT NULL CHECK(resultado IN ('ATENDIDO','CERRADO')),actor_nombre text NOT NULL,registrado timestamptz NOT NULL DEFAULT now());
 ALTER TABLE public.sec_visitas_confirmaciones ADD COLUMN IF NOT EXISTS compra boolean;
 CREATE INDEX IF NOT EXISTS sec_confirmaciones_dia ON public.sec_visitas_confirmaciones(sec_empresa_id,vendedor_id,cliente_id,fecha,id DESC);
 ALTER TABLE public.sec_visitas_confirmaciones ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.sec_visitas_confirmaciones FORCE ROW LEVEL SECURITY;
 DROP POLICY IF EXISTS empresa ON public.sec_visitas_confirmaciones;
 CREATE POLICY empresa ON public.sec_visitas_confirmaciones USING(sec_empresa_id=coalesce(nullif(current_setting('sec.empresa_id',true),'')::uuid,'${EMPRESA_LEGACY}'::uuid)) WITH CHECK(sec_empresa_id=coalesce(nullif(current_setting('sec.empresa_id',true),'')::uuid,'${EMPRESA_LEGACY}'::uuid));`);
}
function firma(clave,v){return crypto.createHmac('sha256',clave).update([v.id,v.vendedor_id,v.cliente_id,v.sec_empresa_id,String(v.fecha).slice(0,10)].join('|')).digest('hex');}
function igual(a,b){return /^[a-f0-9]{64}$/.test(a||'')&&crypto.timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));}
async function clave(db){return (await db.query('SELECT clave FROM public.sec_confirmaciones_clave WHERE id=true')).rows[0].clave;}
// The capability is issued only in the existing successful GPS response, never in public read APIs.
function avisar(db){return (req,res,next)=>{
 const original=res.json.bind(res),manual=['/entrada-manual','/llegada'].includes(req.path);
 res.json=function(datos){
  const id=datos?.visita_id||datos?.visita?.id;
  if(req.method!=='POST'||(!manual&&datos?.estado!=='DENTRO')||!UUID.test(id||'')||res.statusCode>=400)return original(datos);
  (async()=>{try{
   await require('./visitas-validez').preparar(db);
   const r=await db.query("SELECT id,vendedor_id,cliente_id,sec_empresa_id,to_char(fecha,'YYYY-MM-DD') AS fecha FROM public.visitas WHERE id=$1 AND vendedor_id=$2 AND fecha=CURRENT_DATE",[id,req.body?.vendedor_id]);
   if(r.rowCount===1&&(manual||r.rows[0].cliente_id===datos.cliente_id)){datos.confirmacion_token=firma(await clave(db),r.rows[0]);datos.visita_id=id;datos.cliente_id=r.rows[0].cliente_id;if(manual)datos.estado='DENTRO';}
  }catch(e){console.error('Confirmación de cercanía pendiente:',e.message);}original(datos);})();return res;
 };next();
};}
function router(db){
 const r=require('express').Router();
 r.post('/',async(req,res)=>{try{
  const {visita_id,evento_id,resultado,compra}=req.body||{};
  if((compra!=null&&typeof compra!=='boolean')||(resultado==='CERRADO'&&compra!=null))return res.status(400).json({error:'Respuesta de compra inválida'});
  if(!UUID.test(visita_id||'')||!UUID.test(evento_id||'')||!['ATENDIDO','CERRADO'].includes(resultado))return res.status(400).json({error:'Confirmación incompleta'});
  await require('./visitas-validez').preparar(db);
  // Legacy APK uses the same isolated Comercial context as its GPS route.
  const v=(await db.query(`SELECT v.id,v.vendedor_id,v.cliente_id,v.sec_empresa_id,to_char(v.fecha,'YYYY-MM-DD') AS fecha,trim(coalesce(u.nombre,'')||' '||coalesce(u.apellido,'')) AS actor_nombre FROM public.visitas v JOIN public.usuarios u ON u.id=v.vendedor_id WHERE v.id=$1 AND u.activo AND u.deleted_at IS NULL AND v.fecha BETWEEN CURRENT_DATE-7 AND CURRENT_DATE`,[visita_id])).rows[0];
  if(!v||!igual(req.get('X-SEC-Confirmacion'),firma(await clave(db),v)))return res.status(403).json({error:'Actualizá la APK y volvé a detectar al cliente para confirmar'});
  const guardar=async()=>{
   const c=await db.connect();try{await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[v.sec_empresa_id+v.vendedor_id+v.cliente_id+v.fecha]);
    const previo=await c.query('SELECT visita_id,resultado,compra FROM public.sec_visitas_confirmaciones WHERE evento_id=$1',[evento_id]);
    if(previo.rowCount&& (previo.rows[0].visita_id!==visita_id||previo.rows[0].resultado!==resultado||(previo.rows[0].compra??null)!==(compra??null))){await c.query('ROLLBACK');return res.status(409).json({error:'Identificador de confirmación ya utilizado'});}
    await c.query(`INSERT INTO public.sec_visitas_confirmaciones(evento_id,sec_empresa_id,visita_id,vendedor_id,cliente_id,fecha,resultado,actor_nombre,compra) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(evento_id) DO NOTHING`,[evento_id,v.sec_empresa_id,visita_id,v.vendedor_id,v.cliente_id,v.fecha,resultado,v.actor_nombre,compra??null]);
    await c.query('COMMIT');res.json({ok:true,resultado,compra:compra??null,cliente_id:v.cliente_id});
   }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  };await (db.conEmpresa?db.conEmpresa(v.sec_empresa_id,guardar):guardar());
 }catch(e){console.error('Error confirmando gestión:',e.message);res.status(500).json({error:'No se pudo guardar la confirmación. Se puede reintentar sin duplicarla.'});}});
 return r;
}
module.exports={preparar,firma,igual,avisar,router};

