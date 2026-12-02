'use strict';
const tablas=['clientes','clientes_asignaciones','clientes_coordenadas_historial','clientes_extra_dia','rutas','canales','frecuencias','visitas','gps_logs','alertas','fotos_evidencias','localizaciones_clientes','reemplazos_ruta','supervisores_vendedores','trade_visit_plan'];
let listo;
function preparar(db){if(!listo)listo=(async()=>{const tabla=await db.query("SELECT to_regclass('public.sec_datos_empresa_versiones') AS tabla");if(tabla.rows[0]?.tabla){const v=await db.query("SELECT legado FROM public.sec_datos_empresa_versiones WHERE clave='aislamiento-20261201-v1'");if(v.rowCount===1)return {legado:v.rows[0].legado};}const c=await db.connect();try{await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='60s'");await c.query('SELECT pg_advisory_xact_lock(734918210)');
 const e=await c.query("SELECT id::text FROM public.empresas WHERE lower(codigo)='rebesa'");if(e.rowCount!==1)throw Error('No se puede identificar el propietario del padrón anterior');const legado=e.rows[0].id;
 await c.query(`CREATE OR REPLACE FUNCTION public.sec_empresa_datos_actual() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('sec.empresa_id',true),'')::uuid,'${legado}'::uuid) $$`);
 for(const tabla of tablas){if(!(await c.query('SELECT to_regclass($1) AS tabla',['public.'+tabla])).rows[0].tabla)continue;
  await c.query(`ALTER TABLE public.${tabla} ADD COLUMN IF NOT EXISTS sec_empresa_id uuid NOT NULL DEFAULT '${legado}'::uuid REFERENCES public.empresas(id)`);
  await c.query(`ALTER TABLE public.${tabla} ALTER COLUMN sec_empresa_id SET DEFAULT public.sec_empresa_datos_actual()`);
  await c.query(`CREATE INDEX IF NOT EXISTS sec_empresa_${tabla}_idx ON public.${tabla}(sec_empresa_id)`);
  await c.query(`ALTER TABLE public.${tabla} ENABLE ROW LEVEL SECURITY; ALTER TABLE public.${tabla} FORCE ROW LEVEL SECURITY`);
  await c.query(`DROP POLICY IF EXISTS sec_empresa_aislada ON public.${tabla}; CREATE POLICY sec_empresa_aislada ON public.${tabla} USING(sec_empresa_id=public.sec_empresa_datos_actual()) WITH CHECK(sec_empresa_id=public.sec_empresa_datos_actual())`);
 }
 // Los catálogos propios de cada empresa pueden repetir los mismos nombres.
 for(const tabla of ['rutas','canales','frecuencias']){const nombre=tabla+'_nombre_key';const unica=await c.query('SELECT 1 FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2 AND contype=\'u\'',['public.'+tabla,nombre]);if(unica.rowCount){await c.query(`ALTER TABLE public.${tabla} DROP CONSTRAINT ${nombre}; ALTER TABLE public.${tabla} ADD CONSTRAINT ${nombre} UNIQUE(sec_empresa_id,nombre)`);}}
 await c.query(`ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY; ALTER TABLE public.usuarios FORCE ROW LEVEL SECURITY; DROP POLICY IF EXISTS sec_empresa_usuarios ON public.usuarios; CREATE POLICY sec_empresa_usuarios ON public.usuarios USING(nullif(current_setting('sec.empresa_id',true),'') IS NULL OR empresa_id=public.sec_empresa_datos_actual() OR (empresa_id IS NULL AND public.sec_empresa_datos_actual()='${legado}'::uuid)) WITH CHECK(nullif(current_setting('sec.empresa_id',true),'') IS NULL OR empresa_id=public.sec_empresa_datos_actual() OR (empresa_id IS NULL AND public.sec_empresa_datos_actual()='${legado}'::uuid))`);
 await c.query("CREATE TABLE IF NOT EXISTS public.sec_datos_empresa_versiones(clave text PRIMARY KEY,legado uuid NOT NULL,aplicado_en timestamptz NOT NULL DEFAULT now())");await c.query("INSERT INTO public.sec_datos_empresa_versiones(clave,legado) VALUES('aislamiento-20261201-v1',$1) ON CONFLICT DO NOTHING",[legado]);await c.query('COMMIT');return {legado};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}})().catch(e=>{listo=null;throw e;});return listo;}
module.exports={preparar,tablas};
