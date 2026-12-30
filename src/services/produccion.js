'use strict';
const PLAN=require('./produccion-plan');
const LEGADO='4232d7af-6dc2-4859-9ba3-167f949c66ce';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hoy=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Buenos_Aires'}).format(new Date());
function fecha(v){const s=String(v||hoy());if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)throw Object.assign(Error('Elegí una fecha válida.'),{status:400});return s;}
function sql(detalle=false){return PLAN+`,
 limites AS(SELECT (($1::date)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') AT TIME ZONE 'UTC' AS desde,((($1::date+1)::timestamp) AT TIME ZONE 'America/Argentina/Buenos_Aires') AT TIME ZONE 'UTC' AS hasta,(($1::date+time '07:00') AT TIME ZONE 'America/Argentina/Buenos_Aires') AT TIME ZONE 'UTC' AS inicio_laboral,(($1::date+time '18:00') AT TIME ZONE 'America/Argentina/Buenos_Aires') AT TIME ZONE 'UTC' AS fin_laboral),
 usuarios_dia AS(
  SELECT u.id,trim(concat_ws(' ',u.nombre,u.apellido)) AS vendedor,u.legajo,u.rol
  FROM public.usuarios u
  WHERE coalesce(u.empresa_id,'${LEGADO}'::uuid)=$2 AND upper(trim(u.rol)) IN('VENDEDOR','TRADE_MARKETING')
   AND ($3::uuid IS NULL OR u.id=$3)
   AND ((u.activo AND u.deleted_at IS NULL) OR EXISTS(SELECT 1 FROM public.visitas v WHERE v.sec_empresa_id=$2 AND v.vendedor_id=u.id AND v.fecha=$1::date))
 ),
 confirmaciones AS(
  SELECT DISTINCT ON(cf.visita_id) cf.visita_id,cf.resultado FROM public.sec_visitas_confirmaciones cf
  WHERE cf.sec_empresa_id=$2 AND cf.fecha=$1::date ORDER BY cf.visita_id,cf.id DESC
 ),
 registros AS(
  SELECT v.*,
   (cf.resultado IN('ATENDIDO','CERRADO') OR (v.minimo_configurado_segundos>0 AND (
    v.permanencia_computable_segundos>=v.minimo_configurado_segundos OR
    (v.permanencia_acumulada_segundos>=v.minimo_configurado_segundos AND v.permanencia_acumulada_segundos-v.permanencia_computable_segundos<v.minimo_configurado_segundos)))) IS TRUE AS visita_jornada
  FROM public.sec_visitas_clasificadas v JOIN usuarios_dia u ON u.id=v.vendedor_id
  LEFT JOIN confirmaciones cf ON cf.visita_id=v.id WHERE v.sec_empresa_id=$2 AND v.fecha=$1::date
 ),
 registrados AS(
  SELECT vendedor_id,cliente_id,count(*)::int AS registros,
   min(hora_llegada) AS primera_deteccion,max(hora_llegada) AS ultima_deteccion,
   min(hora_llegada) FILTER(WHERE visita_jornada) AS primera_visita,max(hora_llegada) FILTER(WHERE visita_jornada) AS ultima_visita,
   bool_or(visita_valida) AS atendido,bool_or(estado_visita='CERRADO') AS cerrado,
   CASE WHEN bool_or(compra_confirmada IS TRUE) THEN true WHEN bool_or(compra_confirmada IS FALSE) THEN false ELSE null END AS compra
  FROM registros GROUP BY vendedor_id,cliente_id
 ),
 universo AS(
  SELECT cd.vendedor_id,cd.cliente_id,true AS programado FROM clientes_dia cd JOIN usuarios_dia u ON u.id=cd.vendedor_id
  UNION ALL
  SELECT r.vendedor_id,r.cliente_id,false FROM registrados r WHERE NOT EXISTS(SELECT 1 FROM clientes_dia cd WHERE cd.vendedor_id=r.vendedor_id AND cd.cliente_id=r.cliente_id)
 ),
 datos AS(
  SELECT a.*,c.codigo_cliente,c.nombre,c.direccion,c.localidad,r.registros,r.primera_deteccion,r.ultima_deteccion,r.primera_visita,r.ultima_visita,r.atendido,r.cerrado,r.compra
  FROM universo a JOIN public.clientes c ON c.id=a.cliente_id AND c.sec_empresa_id=$2
  LEFT JOIN registrados r ON r.vendedor_id=a.vendedor_id AND r.cliente_id=a.cliente_id
 ),
 resumen AS(
  SELECT vendedor_id,count(*) FILTER(WHERE programado)::int AS programados,
   count(*) FILTER(WHERE programado AND registros>0)::int AS encontrados,
   count(*) FILTER(WHERE registros>0 AND NOT programado)::int AS fuera_agenda,
   count(*) FILTER(WHERE atendido)::int AS atendidos,count(*) FILTER(WHERE cerrado)::int AS cerrados,
   count(*) FILTER(WHERE programado AND compra IS TRUE)::int AS con_compra_programados,
   count(*) FILTER(WHERE compra IS TRUE)::int AS con_compra,count(*) FILTER(WHERE compra IS FALSE)::int AS sin_compra,
   count(*) FILTER(WHERE registros>0 AND NOT coalesce(cerrado,false) AND compra IS NULL)::int AS sin_respuesta,
   min(primera_visita) AT TIME ZONE 'UTC' AS primera_visita,max(ultima_visita) AT TIME ZONE 'UTC' AS ultima_visita
   ${detalle?`,jsonb_agg(jsonb_build_object('cliente_id',cliente_id,'codigo_cliente',codigo_cliente,'nombre',nombre,'direccion',direccion,'localidad',localidad,'programado',programado,'registros',coalesce(registros,0),'primera_deteccion',primera_deteccion AT TIME ZONE 'UTC','ultima_deteccion',ultima_deteccion AT TIME ZONE 'UTC','primera_visita',primera_visita AT TIME ZONE 'UTC','ultima_visita',ultima_visita AT TIME ZONE 'UTC','atendido',coalesce(atendido,false),'cerrado',coalesce(cerrado,false),'compra',compra) ORDER BY codigo_cliente,cliente_id) AS clientes`:''}
  FROM datos GROUP BY vendedor_id
 )
 SELECT u.*,coalesce(r.programados,0) AS programados,coalesce(r.encontrados,0) AS encontrados,coalesce(r.fuera_agenda,0) AS fuera_agenda,
 coalesce(r.atendidos,0) AS atendidos,coalesce(r.cerrados,0) AS cerrados,coalesce(r.con_compra_programados,0) AS con_compra_programados,coalesce(r.con_compra,0) AS con_compra,coalesce(r.sin_compra,0) AS sin_compra,coalesce(r.sin_respuesta,0) AS sin_respuesta,
 r.primera_visita,r.ultima_visita,g.inicio_gps,g.inicio_jornada${detalle?',coalesce(r.clientes,\'[]\'::jsonb) AS clientes':''}
 FROM usuarios_dia u LEFT JOIN resumen r ON r.vendedor_id=u.id
 LEFT JOIN LATERAL(SELECT min(fecha_hora) AT TIME ZONE 'UTC' AS inicio_gps,
 min(fecha_hora) FILTER(WHERE g.fecha_hora>=l.inicio_laboral AND g.fecha_hora<l.fin_laboral AND g.velocidad>1 AND (g.precision_metros IS NULL OR g.precision_metros BETWEEN 0 AND 100)) AT TIME ZONE 'UTC' AS inicio_jornada
 FROM public.gps_logs g CROSS JOIN limites l WHERE g.sec_empresa_id=$2 AND g.vendedor_id=u.id AND g.fecha_hora>=l.desde AND g.fecha_hora<l.hasta)g ON true
 ORDER BY u.vendedor,u.legajo,u.id`;}
const conteos=['programados','encontrados','fuera_agenda','atendidos','cerrados','con_compra','con_compra_programados','sin_compra','sin_respuesta'];
const porcentaje=(n,d)=>d?Number((100*n/d).toFixed(2)):null;
function fila(r){const x={...r};for(const k of conteos)x[k]=Number(r[k]||0);x.respuestas_compra=x.con_compra+x.sin_compra;x.porcentaje_encontrados=porcentaje(x.encontrados,x.programados);x.porcentaje_compra=porcentaje(x.con_compra_programados,x.programados);x.jornada_segundos=x.primera_visita&&x.ultima_visita?Math.max(0,Math.round((new Date(x.ultima_visita)-new Date(x.primera_visita))/1000)):null;return x;}
function total(rows){const r=Object.fromEntries(conteos.map(k=>[k,rows.reduce((s,v)=>s+v[k],0)]));for(const [k,dir]of [['inicio_gps',1],['inicio_jornada',1],['primera_visita',1],['ultima_visita',-1]]){const fechas=rows.map(v=>v[k]).filter(Boolean).sort((a,b)=>dir*(new Date(a)-new Date(b)));r[k]=fechas[0]||null;}const x=fila(r),j=rows.filter(v=>v.jornada_segundos!=null);x.horas_equipo_segundos=j.length?j.reduce((s,v)=>s+v.jornada_segundos,0):null;x.vendedores=rows.length;return x;}
function router(db){const r=require('express').Router();r.get(['/','/:vendedor'],async(q,s)=>{try{
 if(!q.secEmpresaActor||!q.secEmpresaPublica)return s.status(401).json({error:'Ingresá a SEC para consultar Producción.'});
 if(!['ADMIN','SUPERVISOR','OPERADOR'].includes(q.secEmpresaActor.rol))return s.status(403).json({error:'Perfil no autorizado para consultar Producción.'});
 const dia=fecha(q.query.fecha),id=q.params.vendedor||null;if(id&&!UUID.test(id))return s.status(400).json({error:'Vendedor inválido.'});
 const rows=(await db.query(sql(!!id),[dia,q.secEmpresaPublica.id,id])).rows.map(fila);if(id&&!rows.length)return s.status(404).json({error:'Vendedor no disponible en esta empresa y fecha.'});
 s.set('Cache-Control','no-store').json({fecha:dia,zona_horaria:'America/Argentina/Buenos_Aires',vendedores:rows,total:total(rows),criterios:{inicio_jornada:'Primer movimiento GPS del día entre las 07:00 inclusive y las 18:00 exclusive, hora argentina. Se requiere velocidad mayor a 1 m/s y precisión hasta 100 m si fue informada. Si no hay evidencia, queda sin inicio detectado. No es un fichaje ni una modificación de los registros.',encontrados:'Clientes programados con algún registro de visita automático o manual, incluidas pasadas; cada cliente se cuenta una vez por vendedor.',compra:'Clientes programados con Compró confirmado / total de clientes programados. Se usa la última respuesta del cliente en el día. Las compras fuera de agenda se conservan pero no aumentan este porcentaje; sin respuesta no significa No compró.',jornada:'Desde la llegada de la primera visita válida o cerrada confirmada hasta la llegada de la última. Las pasadas sin validar no definen el inicio o fin.',total:'Los porcentajes se calculan sobre las cantidades totales, sin promediar porcentajes individuales. Un cliente atendido por dos vendedores representa dos gestiones.'}});
 }catch(e){console.error('Producción diaria:',e.message);s.status(e.status||503).json({error:e.status?e.message:'No se pudo obtener Producción. Volvé a intentar.'});}});return r;}
module.exports={sql,fila,total,fecha,router};


