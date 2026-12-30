'use strict';
// Classification is read-only. The original visit rows and GPS history are kept.
const DEFINICION=`
CREATE OR REPLACE VIEW public.sec_visitas_clasificadas WITH (security_invoker=true) AS
SELECT d.*,
 (cf.resultado='ATENDIDO' OR (cf.resultado IS NULL AND ((d.minimo_configurado_segundos>0 AND d.permanencia_acumulada_segundos>=d.minimo_configurado_segundos) OR (d.sec_empresa_id='4232d7af-6dc2-4859-9ba3-167f949c66ce'::uuid AND d.fecha>=DATE '2026-12-30' AND d.hora_llegada IS NOT NULL)))) IS TRUE AS visita_valida,
 CASE WHEN cf.resultado='CERRADO' THEN 'CERRADO' WHEN cf.resultado='ATENDIDO' OR (d.minimo_configurado_segundos>0 AND d.permanencia_acumulada_segundos>=d.minimo_configurado_segundos) OR (d.sec_empresa_id='4232d7af-6dc2-4859-9ba3-167f949c66ce'::uuid AND d.fecha>=DATE '2026-12-30' AND d.hora_llegada IS NOT NULL) THEN 'VISITA_VALIDA' ELSE 'PASO_DETECTADO' END::text AS estado_visita,
 cf.resultado AS resultado_confirmado,cf.registrado AS confirmado_en,cf.actor_nombre AS confirmado_por,
 (cf.resultado IS NOT NULL OR (d.minimo_configurado_segundos>0 AND d.permanencia_acumulada_segundos>=d.minimo_configurado_segundos) OR (d.sec_empresa_id='4232d7af-6dc2-4859-9ba3-167f949c66ce'::uuid AND d.fecha>=DATE '2026-12-30' AND d.hora_llegada IS NOT NULL)) IS TRUE AS gestionada,cf.compra AS compra_confirmada,
 (d.minimo_configurado_segundos>0 AND d.permanencia_acumulada_segundos<d.minimo_configurado_segundos) IS TRUE AS permanencia_baja,
 (d.minimo_configurado_segundos>0 AND d.permanencia_acumulada_segundos>=d.minimo_configurado_segundos) IS TRUE AS cumple_permanencia,
 ((d.sec_empresa_id='4232d7af-6dc2-4859-9ba3-167f949c66ce'::uuid AND d.fecha>=DATE '2026-12-30' AND d.hora_llegada IS NOT NULL) AND cf.resultado IS NULL AND NOT COALESCE((d.minimo_configurado_segundos>0 AND d.permanencia_acumulada_segundos>=d.minimo_configurado_segundos),false)) IS TRUE AS visita_por_deteccion
FROM (
 SELECT b.*,SUM(b.permanencia_computable_segundos) OVER(PARTITION BY b.sec_empresa_id,b.vendedor_id,b.cliente_id,b.fecha ORDER BY b.hora_llegada,b.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS permanencia_acumulada_segundos
 FROM (
 SELECT v.*,
  CASE WHEN c.es_ejecucion IS TRUE AND c.sec_empresa_id='4232d7af-6dc2-4859-9ba3-167f949c66ce'::uuid AND v.fecha>=DATE '2026-12-30' THEN 60 WHEN c.canal_id IS NULL THEN COALESCE((SELECT k.permanencia_minima*60 FROM public.canales k WHERE k.sec_empresa_id=c.sec_empresa_id AND upper(trim(k.nombre)) IN ('KIOSCO','KIOSCOS') AND k.deleted_at IS NULL AND k.permanencia_minima>0 ORDER BY CASE WHEN upper(trim(k.nombre))='KIOSCOS' THEN 0 ELSE 1 END,k.id LIMIT 1),60) WHEN ca.permanencia_minima>0 THEN ca.permanencia_minima*60 ELSE NULL END AS minimo_configurado_segundos,
  GREATEST(0,CASE WHEN v.hora_llegada IS NULL THEN 0
   WHEN v.hora_salida IS NOT NULL THEN LEAST(
    GREATEST(0,EXTRACT(EPOCH FROM(v.hora_salida-v.hora_llegada))),
    GREATEST(0,coalesce(v.permanencia_segundos,EXTRACT(EPOCH FROM(v.hora_salida-v.hora_llegada)))))
   ELSE EXTRACT(EPOCH FROM(LEAST(now() AT TIME ZONE 'UTC',coalesce(g.fecha_hora,v.hora_llegada))-v.hora_llegada)) END)::numeric AS permanencia_computable_segundos
 FROM public.visitas v
 LEFT JOIN public.clientes c ON c.id=v.cliente_id
 LEFT JOIN public.canales ca ON ca.id=c.canal_id AND ca.sec_empresa_id=c.sec_empresa_id
 LEFT JOIN LATERAL (
  SELECT fecha_hora FROM public.gps_logs g
  WHERE v.hora_salida IS NULL AND g.sec_empresa_id=v.sec_empresa_id AND g.vendedor_id=v.vendedor_id
   AND g.fecha_hora>=v.hora_llegada AND g.fecha_hora<(v.fecha+1)::timestamp
  ORDER BY g.fecha_hora DESC LIMIT 1
 ) g ON true
) b
) d LEFT JOIN LATERAL (
 SELECT resultado,registrado,actor_nombre,compra FROM public.sec_visitas_confirmaciones cf
 WHERE cf.sec_empresa_id=d.sec_empresa_id AND cf.vendedor_id=d.vendedor_id AND cf.cliente_id=d.cliente_id AND cf.fecha=d.fecha ORDER BY cf.id DESC LIMIT 1
) cf ON true;
CREATE OR REPLACE VIEW public.sec_visitas_validas WITH (security_invoker=true) AS
SELECT * FROM public.sec_visitas_clasificadas WHERE visita_valida;
CREATE OR REPLACE VIEW public.sec_visitas_gestionadas WITH (security_invoker=true) AS SELECT * FROM public.sec_visitas_clasificadas WHERE gestionada;
`;
let listo;
async function ajustarMinimos(db){
 const empresa='4232d7af-6dc2-4859-9ba3-167f949c66ce',version='rebesa-restar-dos-minutos-20261228';
 await db.query(`CREATE TABLE IF NOT EXISTS public.sec_permanencia_ajustes(empresa_id uuid NOT NULL REFERENCES public.empresas(id),version text NOT NULL,detalle jsonb NOT NULL,creado timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(empresa_id,version))`);
 const hecho=await db.query('SELECT 1 FROM public.sec_permanencia_ajustes WHERE empresa_id=$1 AND version=$2',[empresa,version]);
 if(hecho.rowCount)return;
 const antes=await db.query('SELECT id,nombre,permanencia_minima FROM public.canales WHERE sec_empresa_id=$1 AND deleted_at IS NULL AND permanencia_minima>0 ORDER BY id FOR UPDATE',[empresa]);
 if(antes.rowCount){await db.query('UPDATE public.canales SET permanencia_minima=GREATEST(1,permanencia_minima-2) WHERE sec_empresa_id=$1 AND id=ANY($2::uuid[])',[empresa,antes.rows.map(x=>x.id)]);}
 await db.query('INSERT INTO public.sec_permanencia_ajustes(empresa_id,version,detalle) VALUES($1,$2,$3::jsonb)',[empresa,version,JSON.stringify({motivo:'Reducción de dos minutos por canal solicitada por el administrador; mínimo un minuto.',canales:antes.rows.map(x=>({id:x.id,nombre:x.nombre,antes:x.permanencia_minima,despues:Math.max(1,x.permanencia_minima-2)}))})]);
}
async function preparar(db){
 if(!listo)listo=(async()=>{
  const run=async()=>{const c=await db.connect();try{await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='5s';SET LOCAL statement_timeout='30s'");await c.query('SELECT pg_advisory_xact_lock(734918299)');await ajustarMinimos(c);await require('./visitas-confirmaciones').preparar(c);await c.query(DEFINICION);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
  await (db.sinEmpresa?db.sinEmpresa(run):run());
 })().catch(e=>{listo=null;throw e;});
 return listo;
}
function middleware(db){return async(q,s,n)=>{try{await preparar(db);n();}catch(e){n(e);}};}
module.exports={DEFINICION,ajustarMinimos,preparar,middleware};



