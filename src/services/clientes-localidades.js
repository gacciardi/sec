'use strict';
const equivalencias={GCATAN:'González Catán',GONZALEZCATAN:'González Catán',VDELPINO:'Virrey del Pino',VIRREYDELPINO:'Virrey del Pino'};
function canonica(v){if(v==null)return v;const k=String(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]/g,'');return equivalencias[k]||v;}
function expresionSQL(campo){return `CASE regexp_replace(translate(upper(${campo}),'ÁÉÍÓÚÜÑ','AEIOUUN'),'[^A-Z0-9]','','g') WHEN 'GCATAN' THEN 'González Catán' WHEN 'GONZALEZCATAN' THEN 'González Catán' WHEN 'VDELPINO' THEN 'Virrey del Pino' WHEN 'VIRREYDELPINO' THEN 'Virrey del Pino' ELSE ${campo} END`;}
async function resumen(db,empresa){return (await db.query(`SELECT localidad AS anterior,${expresionSQL('localidad')} AS nueva,count(*)::int AS cantidad FROM public.clientes WHERE sec_empresa_id=$1 AND deleted_at IS NULL AND localidad IS DISTINCT FROM (${expresionSQL('localidad')}) GROUP BY localidad ORDER BY cantidad DESC`,[empresa])).rows;}
async function aplicar(db,a){
 const c=await db.connect();try{
 await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='10s'; SET LOCAL statement_timeout='30s'");await c.query("SELECT set_config('sec.empresa_id',$1,true)",[a.empresa_publica_id]);await c.query('SELECT pg_advisory_xact_lock(734918219)');
 await c.query(`CREATE TABLE IF NOT EXISTS public.comercial_localidades_config(empresa_id uuid PRIMARY KEY REFERENCES public.empresas(id));
 CREATE TABLE IF NOT EXISTS public.comercial_localidades_historial(id bigserial PRIMARY KEY,empresa_id uuid NOT NULL REFERENCES public.empresas(id),cliente_id uuid NOT NULL REFERENCES public.clientes(id),anterior text,nueva text,actor_id uuid NOT NULL REFERENCES public.usuarios(id),creado_en timestamptz NOT NULL DEFAULT now());
 CREATE OR REPLACE FUNCTION public.sec_localidad_canonica(valor text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT ${expresionSQL('valor')} $$;
 CREATE OR REPLACE FUNCTION public.sec_cliente_unificar_localidad() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$ BEGIN IF EXISTS(SELECT 1 FROM public.comercial_localidades_config WHERE empresa_id=NEW.sec_empresa_id) THEN NEW.localidad:=public.sec_localidad_canonica(NEW.localidad); END IF; RETURN NEW; END $$;
 DROP TRIGGER IF EXISTS sec_cliente_unificar_localidad ON public.clientes;
 CREATE TRIGGER sec_cliente_unificar_localidad BEFORE INSERT OR UPDATE OF localidad ON public.clientes FOR EACH ROW EXECUTE FUNCTION public.sec_cliente_unificar_localidad();`);
 await c.query('INSERT INTO public.comercial_localidades_config(empresa_id) VALUES($1) ON CONFLICT DO NOTHING',[a.empresa_publica_id]);
 // Es un cambio de escritura de localidad. No cambia el punto, el radio,
 // updated_at ni los diagnósticos/historiales de coordenadas existentes.
 const cambios=(await c.query(`WITH anteriores AS MATERIALIZED (SELECT id,localidad AS anterior,public.sec_localidad_canonica(localidad) AS nueva FROM public.clientes WHERE sec_empresa_id=$1 AND deleted_at IS NULL AND localidad IS DISTINCT FROM public.sec_localidad_canonica(localidad) FOR UPDATE) UPDATE public.clientes c SET localidad=a.nueva FROM anteriores a WHERE c.id=a.id AND c.sec_empresa_id=$1 RETURNING c.id AS cliente_id,a.anterior,c.localidad AS nueva`,[a.empresa_publica_id])).rows;
 if(cambios.length)await c.query(`INSERT INTO public.comercial_localidades_historial(empresa_id,cliente_id,anterior,nueva,actor_id) SELECT $1,x.cliente_id,x.anterior,x.nueva,$3 FROM jsonb_to_recordset($2::jsonb) AS x(cliente_id uuid,anterior text,nueva text)`,[a.empresa_publica_id,JSON.stringify(cambios),a.usuario_id]);
 await c.query('COMMIT');return {ok:true,normalizados:cambios.length};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
module.exports={canonica,expresionSQL,resumen,aplicar};
