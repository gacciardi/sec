'use strict';
let listo;
module.exports=async function preparar(db){
 if(!listo)listo=(async()=>{
 const c=await db.connect();try{
 await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
 await c.query('SELECT pg_advisory_xact_lock(734918218)');
 await c.query(`CREATE TABLE IF NOT EXISTS public.comercial_geo_revision (
 id uuid PRIMARY KEY,empresa_id uuid NOT NULL REFERENCES public.empresas(id),actor_id uuid NOT NULL REFERENCES public.usuarios(id),ruta_id uuid,
 estado text NOT NULL DEFAULT 'DIAGNOSTICANDO',fase text NOT NULL DEFAULT 'DIAGNOSTICANDO',detalle text NOT NULL DEFAULT '',
 creado_en timestamptz NOT NULL DEFAULT now(),actualizado_en timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS public.comercial_geo_revision_items (
 proceso_id uuid NOT NULL REFERENCES public.comercial_geo_revision(id),cliente_id uuid NOT NULL REFERENCES public.clientes(id),
 ficha jsonb NOT NULL,propuesta jsonb,estado text NOT NULL DEFAULT 'PENDIENTE',detalle text NOT NULL DEFAULT '',historial_id uuid,
 actualizado_en timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(proceso_id,cliente_id));
 CREATE UNIQUE INDEX IF NOT EXISTS comercial_geo_revision_activo ON public.comercial_geo_revision(empresa_id) WHERE estado IN ('DIAGNOSTICANDO','PAUSADO','APLICANDO','REVERTIENDO');
 CREATE UNIQUE INDEX IF NOT EXISTS comercial_geo_revision_activo_v2 ON public.comercial_geo_revision(empresa_id) WHERE estado IN ('DIAGNOSTICANDO','SEGUNDA_REVISION','APLICANDO_SEGUNDA','PAUSADO','APLICANDO','REVERTIENDO');
 CREATE INDEX IF NOT EXISTS comercial_geo_revision_pendientes ON public.comercial_geo_revision_items(proceso_id,estado);
 CREATE INDEX IF NOT EXISTS comercial_geo_historial_cliente ON public.clientes_coordenadas_historial(cliente_id);
 CREATE INDEX IF NOT EXISTS comercial_geo_visitas_cliente ON public.visitas(cliente_id);
 CREATE INDEX IF NOT EXISTS comercial_geo_localizador_cliente ON public.localizaciones_clientes(cliente_id);`);
 await c.query(`CREATE TABLE IF NOT EXISTS public.comercial_geo_correcciones_manuales (
 id uuid PRIMARY KEY,empresa_id uuid NOT NULL REFERENCES public.empresas(id),cliente_id uuid NOT NULL REFERENCES public.clientes(id),
 actor_id uuid NOT NULL REFERENCES public.usuarios(id),autor_nombre text NOT NULL,motivo text NOT NULL CHECK(char_length(motivo) BETWEEN 5 AND 1000),
 proteccion_anterior text NOT NULL,antes jsonb NOT NULL,despues jsonb NOT NULL,creado_en timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS comercial_geo_correcciones_cliente ON public.comercial_geo_correcciones_manuales(empresa_id,cliente_id,creado_en DESC);`);
 // Registra también los cambios de la ficha web que antes no dejaban historial.
 // El origen de lote se establece solamente dentro de la transacción que lo aplica.
 await c.query(`CREATE OR REPLACE FUNCTION public.sec_geo_auditar_cambio() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
 DECLARE ori text; autor uuid;
 BEGIN
 IF OLD.latitud IS NOT DISTINCT FROM NEW.latitud AND OLD.longitud IS NOT DISTINCT FROM NEW.longitud THEN RETURN NEW; END IF;
 IF NEW.latitud IS NULL OR NEW.longitud IS NULL THEN RETURN NEW; END IF;
 ori:=coalesce(nullif(current_setting('sec.geo_origen',true),''),'SEC_CAMBIO');
 IF ori NOT IN ('REVISION_LOTE','REVISION_DESHACER') THEN ori:='SEC_CAMBIO'; END IF;
 autor:=nullif(current_setting('sec.geo_actor',true),'')::uuid;
 IF ori='SEC_CAMBIO' AND EXISTS(SELECT 1 FROM public.clientes_coordenadas_historial h WHERE h.cliente_id=NEW.id AND h.sec_empresa_id=NEW.sec_empresa_id AND h.latitud_nueva=NEW.latitud AND h.longitud_nueva=NEW.longitud AND h.created_at>=transaction_timestamp()::timestamp) THEN RETURN NEW; END IF;
 INSERT INTO public.clientes_coordenadas_historial(cliente_id,latitud_anterior,longitud_anterior,latitud_nueva,longitud_nueva,origen,vendedor_id,sec_empresa_id,created_at)
 VALUES(NEW.id,OLD.latitud,OLD.longitud,NEW.latitud,NEW.longitud,ori,autor,NEW.sec_empresa_id,now());
 RETURN NEW; END $$;
 DROP TRIGGER IF EXISTS sec_geo_auditar_cambio ON public.clientes;
 CREATE TRIGGER sec_geo_auditar_cambio AFTER UPDATE OF latitud,longitud ON public.clientes FOR EACH ROW EXECUTE FUNCTION public.sec_geo_auditar_cambio();`);
 await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 })().catch(e=>{listo=null;throw e;});return listo;
};



