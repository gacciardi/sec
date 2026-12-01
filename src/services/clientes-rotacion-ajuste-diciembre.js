'use strict';
const AJUSTE='rebesa-mk-semanas-alternadas-20261201-v1';
const EMPRESA='4232d7af-6dc2-4859-9ba3-167f949c66ce';
function distribuir(filas){
 const grupos=new Map(),ids=new Set();
 for(const f of filas){
  if(ids.has(f.id))throw Error('Asignación repetida en el ajuste');ids.add(f.id);
  if(!f.vendedor_id||!Number.isInteger(Number(f.dia))||Number(f.dia)<1||Number(f.dia)>6)throw Error('Día o vendedor inválido');
  const k=f.vendedor_id+':'+f.dia;if(!grupos.has(k))grupos.set(k,[]);grupos.get(k).push(f);
 }
 const cambios=[],resumen=[];
 for(const [grupo,lista] of grupos){
  lista.sort((a,b)=>Number(!!b.visitado_hoy)-Number(!!a.visitado_hoy)||
   (a.ultima_visita==null?-Infinity:Date.parse(a.ultima_visita))-(b.ultima_visita==null?-Infinity:Date.parse(b.ultima_visita))||
   Number(a.latitud??0)-Number(b.latitud??0)||Number(a.longitud??0)-Number(b.longitud??0)||String(a.codigo_cliente).localeCompare(String(b.codigo_cliente)));
  const atendidos=lista.filter(x=>x.visitado_hoy).length,primera=Math.max(Math.ceil(lista.length/2),atendidos);
  lista.forEach((f,i)=>cambios.push({id:f.id,cliente_id:f.cliente_id,codigo_cliente:f.codigo_cliente,vendedor_id:f.vendedor_id,dia:Number(f.dia),antes:Number(f.fase||0),despues:i<primera?0:1,visitado_hoy:!!f.visitado_hoy}));
  resumen.push({grupo,total:lista.length,semana_inicial:primera,semana_alterna:lista.length-primera,atendidos_preservados:atendidos});
 }
 return {cambios,resumen};
}
async function aplicar(db){
 // La ampliación del esquema confirma inmediatamente, sin mantener un bloqueo
 // de estructura durante la selección y actualización de las asignaciones.
 await db.query('ALTER TABLE public.clientes_asignaciones ADD COLUMN IF NOT EXISTS rotacion_desfase_semanas smallint NOT NULL DEFAULT 0 CHECK(rotacion_desfase_semanas IN (0,1))');
 await db.query('CREATE TABLE IF NOT EXISTS public.sec_ajustes_rotacion(clave text PRIMARY KEY,empresa_id uuid NOT NULL,creado_en timestamptz NOT NULL DEFAULT now(),detalle jsonb NOT NULL)');
 const c=await db.connect();
 try{
  await c.query('BEGIN');
  const lock=await c.query('SELECT pg_try_advisory_xact_lock(73159421) AS obtenido');
  if(!lock.rows[0]?.obtenido)throw Error('Hay una importación en curso; ajuste no aplicado');
  const anterior=await c.query('SELECT clave FROM public.sec_ajustes_rotacion WHERE clave=$1',[AJUSTE]);
  if(anterior.rowCount){await c.query('COMMIT');return {ya_aplicado:true};}
  const r=await c.query(`SELECT a.id::text,a.cliente_id::text,c.codigo_cliente,c.latitud,c.longitud,a.rotacion_desfase_semanas AS fase,
    coalesce(rr.vendedor_reemplazo_id,r.vendedor_id) AS vendedor_id,
    (CASE WHEN f.lunes THEN 1 WHEN f.martes THEN 2 WHEN f.miercoles THEN 3 WHEN f.jueves THEN 4 WHEN f.viernes THEN 5 WHEN f.sabado THEN 6 END)::int AS dia,
    (f.lunes::int+f.martes::int+f.miercoles::int+f.jueves::int+f.viernes::int+f.sabado::int)::int AS dias_configurados,
    EXISTS(SELECT 1 FROM public.visitas v WHERE v.cliente_id=c.id AND v.vendedor_id=ANY(ARRAY[coalesce(rr.vendedor_reemplazo_id,r.vendedor_id),r.vendedor_id,a.vendedor_id]) AND v.fecha='2026-12-01') AS visitado_hoy,
    (SELECT max(v.fecha) FROM public.visitas v WHERE v.cliente_id=c.id AND v.vendedor_id=ANY(ARRAY[coalesce(rr.vendedor_reemplazo_id,r.vendedor_id),r.vendedor_id,a.vendedor_id]) AND v.fecha<'2026-12-01') AS ultima_visita
    FROM public.clientes_asignaciones a JOIN public.clientes c ON c.id=a.cliente_id
    JOIN public.rutas r ON r.id=a.ruta_id JOIN public.usuarios u ON u.id=r.vendedor_id
    JOIN public.frecuencias f ON f.id=a.frecuencia_id
    LEFT JOIN LATERAL(SELECT vendedor_reemplazo_id FROM public.reemplazos_ruta WHERE ruta_id=r.id AND activo AND '2026-12-01'::date BETWEEN fecha_desde AND fecha_hasta ORDER BY created_at DESC LIMIT 1) rr ON true
    WHERE a.activo AND a.modalidad='PR' AND a.rotacion_dias=14 AND a.rotacion_inicio='2026-12-01'
    AND c.activo AND c.deleted_at IS NULL AND c.es_ejecucion AND r.activo AND r.tipo_atencion='PRESENCIAL'
    AND u.empresa_id=$1 FOR UPDATE OF a`,[EMPRESA]);
  if(r.rows.length!==2374||r.rows.some(x=>x.dias_configurados!==1))throw Error('El padrón cambió: revisar antes de aplicar el reparto');
  const plan=distribuir(r.rows),fase0=plan.cambios.filter(x=>x.despues===0).map(x=>x.id),fase1=plan.cambios.filter(x=>x.despues===1).map(x=>x.id);
  for(const [fase,ids] of [[0,fase0],[1,fase1]]){
   const cambio=await c.query('UPDATE public.clientes_asignaciones SET rotacion_desfase_semanas=$2,updated_at=now() WHERE id=ANY($1::uuid[]) AND activo AND rotacion_dias=14 AND rotacion_inicio=\'2026-12-01\' RETURNING id',[ids,fase]);
   if(cambio.rowCount!==ids.length)throw Error('Una asignación cambió durante el ajuste');
  }
  await c.query('INSERT INTO public.sec_ajustes_rotacion(clave,empresa_id,detalle) VALUES($1,$2,$3::jsonb)',[AJUSTE,EMPRESA,JSON.stringify({...plan,solicitud:'Ajuste provisional autorizado para toda la fuerza de ventas; conservar visitas ya realizadas',inicio:'2026-12-01'})]);
  await c.query('COMMIT');
  return {clientes:r.rows.length,semana_inicial:fase0.length,semana_alterna:fase1.length,grupos:plan.resumen.length};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
module.exports={aplicar,distribuir,AJUSTE};
