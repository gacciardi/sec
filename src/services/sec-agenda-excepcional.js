'use strict';
const crypto=require('node:crypto'),listos=new WeakMap();
const SQL=`
CREATE TABLE IF NOT EXISTS public.sec_agenda_excepciones(
 id uuid PRIMARY KEY,empresa_id uuid NOT NULL REFERENCES public.empresas(id),
 fecha_operativa date NOT NULL,fecha_agenda date NOT NULL,
 alcance text NOT NULL CHECK(alcance IN('EMPRESA','RUTA','VENDEDOR')),objetivo_id uuid,
 motivo text NOT NULL CHECK(length(motivo) BETWEEN 3 AND 500),
 activo boolean NOT NULL DEFAULT true,revision integer NOT NULL DEFAULT 1,actor_id uuid NOT NULL,
 creado timestamptz NOT NULL DEFAULT now(),cancelado timestamptz,
 CHECK(fecha_operativa<>fecha_agenda),CHECK((alcance='EMPRESA')=(objetivo_id IS NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS sec_agenda_unica_activa ON public.sec_agenda_excepciones(empresa_id,fecha_operativa,alcance,coalesce(objetivo_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE activo;
CREATE INDEX IF NOT EXISTS sec_agenda_buscar ON public.sec_agenda_excepciones(empresa_id,fecha_operativa) WHERE activo;
CREATE TABLE IF NOT EXISTS public.sec_agenda_eventos(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,empresa_id uuid NOT NULL,excepcion_id uuid NOT NULL,actor_id uuid NOT NULL,accion text NOT NULL,detalle jsonb NOT NULL,creado timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION public.sec_fecha_agenda_comercial(dia date,vendedor uuid,ruta uuid) RETURNS date LANGUAGE plpgsql STABLE AS $func$
 DECLARE empresa uuid; resultado date;
 BEGIN
  empresa:=nullif(current_setting('sec.empresa_id',true),'')::uuid;
  IF empresa IS NULL THEN
   SELECT u.empresa_id INTO empresa FROM public.usuarios u WHERE u.id=vendedor;
   empresa:=coalesce(empresa,public.sec_empresa_datos_actual());
  END IF;
  SELECT x.fecha_agenda INTO resultado FROM public.sec_agenda_excepciones x
  WHERE x.empresa_id=empresa AND x.fecha_operativa=dia AND x.activo
    AND (x.alcance='EMPRESA' OR (x.alcance='RUTA' AND x.objetivo_id=ruta) OR (x.alcance='VENDEDOR' AND x.objetivo_id=vendedor))
  ORDER BY CASE x.alcance WHEN 'VENDEDOR' THEN 0 WHEN 'RUTA' THEN 1 ELSE 2 END,x.creado DESC,x.id LIMIT 1;
  RETURN coalesce(resultado,dia);
 END;
$func$;
`;
async function preparar(db){if(!listos.has(db))listos.set(db,(async()=>{
 const run=async()=>{const c=await db.connect();try{await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='5s';SET LOCAL statement_timeout='30s'");await c.query('SELECT pg_advisory_xact_lock(734918251)');await c.query(SQL);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
 await (db.sinEmpresa?db.sinEmpresa(run):run());
})().catch(e=>{listos.delete(db);throw e;}));return listos.get(db);}
const adaptados=new WeakMap();
function sinExcepciones(sql){const inicio='public.sec_fecha_agenda_comercial(';let out='',pos=0;while(true){const a=sql.indexOf(inicio,pos);if(a<0)return out+sql.slice(pos);let i=a+inicio.length,depth=1,coma=-1;for(;i<sql.length&&depth;i++){if(sql[i]==='(')depth++;else if(sql[i]===')')depth--;else if(sql[i]===','&&depth===1&&coma<0)coma=i;}if(depth||coma<0)throw Error('Fecha de agenda inválida');out+=sql.slice(pos,a)+'('+sql.slice(a+inicio.length,coma)+')::date';pos=i;}}
function optimizar(base){if(adaptados.has(base))return adaptados.get(base);const query=async(sql,...args)=>{if(typeof sql!=='string'||!/^\s*(SELECT|WITH)\b/i.test(sql)||!sql.includes('public.sec_fecha_agenda_comercial('))return base.query(sql,...args);const r=await base.query("SELECT EXISTS(SELECT 1 FROM public.sec_agenda_excepciones WHERE activo AND (nullif(current_setting('sec.empresa_id',true),'') IS NULL OR empresa_id=public.sec_empresa_datos_actual())) AS activa");return base.query(r.rows[0]?.activa?sql:sinExcepciones(sql),...args);};const proxy=new Proxy(base,{get(target,key){if(key==='query')return query;const value=target[key];return typeof value==='function'?value.bind(target):value;}});adaptados.set(base,proxy);return proxy;}
function middleware(db){return async(q,s,n)=>{try{await preparar(db);n();}catch(e){n(e);}};}
function fechaSql(dia,vendedor,ruta){return 'public.sec_fecha_agenda_comercial(('+dia+')::date,('+vendedor+')::uuid,('+ruta+')::uuid)';}
const fail=(m,status=400)=>Object.assign(Error(m),{status});
function fecha(x){const s=String(x||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)throw fail('IndicÃ¡ una fecha vÃ¡lida.');return s;}
function validar(b,hoy){
 const op=fecha(b.fecha_operativa),agenda=fecha(b.fecha_agenda),alcance=b.alcance,motivo=String(b.motivo||'').trim(),objetivo=b.objetivo_id||null;
 if(op<hoy)throw fail('Las excepciones se programan para hoy o una fecha futura. No se cambia el historial anterior.');
 if(op===agenda)throw fail('ElegÃ­ una agenda de otra fecha.');
 const diferencia=Math.abs(Date.parse(op)-Date.parse(agenda))/86400000;
 if(diferencia>31)throw fail('ElegÃ­ una agenda a no mÃ¡s de 31 dÃ­as de la fecha de trabajo.');
 if(!['EMPRESA','RUTA','VENDEDOR'].includes(alcance)||alcance==='EMPRESA'&&objetivo||alcance!=='EMPRESA'&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(objetivo||''))throw fail('ElegÃ­ el alcance y su ruta o vendedor.');
 if(motivo.length<3||motivo.length>500)throw fail('EscribÃ­ un motivo de 3 a 500 caracteres.');
 return {fecha_operativa:op,fecha_agenda:agenda,alcance,objetivo_id:objetivo,motivo};
}
async function objetivo(db,e,b){if(b.alcance==='EMPRESA')return 'Toda la empresa';const tabla=b.alcance==='RUTA'?'rutas':'usuarios',where=b.alcance==='RUTA'?'sec_empresa_id=$2 AND activo':'empresa_id=$2 AND activo AND deleted_at IS NULL AND upper(rol) IN(\'VENDEDOR\',\'TRADE_MARKETING\')',nombre=b.alcance==='RUTA'?'nombre':"trim(coalesce(nombre,'')||' '||coalesce(apellido,''))";const r=await db.query('SELECT '+nombre+' AS nombre FROM public.'+tabla+' WHERE id=$1 AND '+where,[b.objetivo_id,e]);if(r.rowCount!==1)throw fail('La ruta o el vendedor no pertenece a esta empresa activa.',403);return r.rows[0].nombre;}
module.exports={SQL,preparar,optimizar,sinExcepciones,middleware,fechaSql,fecha,validar,objetivo,fail,uuid:()=>crypto.randomUUID()};
