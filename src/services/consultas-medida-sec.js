'use strict';
const fail=m=>Object.assign(Error(m),{status:400});
const campo=(titulo,tipo='texto')=>({titulo,tipo});
const catalogo={
 clientes:{sector:'COMERCIAL',titulo:'Clientes y asignaciones',fecha:false,columnas:{codigo:campo('Código'),cliente:campo('Cliente'),direccion:campo('Dirección'),localidad:campo('Localidad'),ruta:campo('Ruta'),vendedor:campo('Vendedor'),modalidad:campo('Atención'),frecuencia:campo('Día de visita'),estado:campo('Estado'),ejecucion:campo('Ejecución'),coordenadas:campo('Tiene coordenadas')}},
 visitas:{sector:'COMERCIAL',titulo:'Visitas registradas',fecha:true,columnas:{fecha:campo('Fecha','fecha'),codigo:campo('Código'),cliente:campo('Cliente'),vendedor:campo('Vendedor'),legajo:campo('Legajo'),llegada:campo('Llegada'),salida:campo('Salida'),minutos:campo('Permanencia (min)','numero'),geocerca:campo('Dentro de geocerca')}},
 entregas:{sector:'DISTRIBUCION',titulo:'Entregas y pedidos',fecha:true,columnas:{fecha:campo('Fecha','fecha'),despacho:campo('Despacho'),interno:campo('Interno'),chofer:campo('Chofer'),codigo:campo('Código cliente'),cliente:campo('Cliente'),estado:campo('Resultado'),pedido:campo('Importe pedido','numero'),entregado:campo('Importe entregado','numero'),rechazado:campo('Importe descontado','numero'),ayudante:campo('Cobró ayudante')}},
 gps:{sector:'DISTRIBUCION',titulo:'Camiones y reporte GPS',fecha:false,columnas:{interno:campo('Interno'),patente:campo('Patente'),chofer:campo('Chofer de hoy'),fuente:campo('Fuente GPS'),estado:campo('Estado del reporte'),ultimo:campo('Último reporte'),minutos:campo('Minutos sin reportar','numero')}},
 cobros:{sector:'DISTRIBUCION',titulo:'Cobros registrados',fecha:true,columnas:{fecha:campo('Fecha','fecha'),despacho:campo('Despacho'),chofer:campo('Chofer'),codigo:campo('Código cliente'),cliente:campo('Cliente'),medio:campo('Forma de pago'),importe:campo('Importe','numero'),ayudante:campo('Cobró ayudante')}},
 mensajes:{sector:'DISTRIBUCION',titulo:'Avisos de cercanía',fecha:true,columnas:{fecha:campo('Fecha','fecha'),despacho:campo('Despacho'),interno:campo('Interno'),codigo:campo('Código cliente'),cliente:campo('Cliente'),telefono:campo('Teléfono'),fuente:campo('Fuente GPS'),distancia:campo('Distancia (m)','numero'),estado:campo('Estado del envío'),detectado:campo('Detectado')}}
};
function validar(b){const d=catalogo[b?.dataset];if(!d||b.sector!==d.sector)throw fail('Elegí una consulta del sector.');if(!Array.isArray(b.columnas)||!b.columnas.length||b.columnas.length>20||new Set(b.columnas).size!==b.columnas.length||b.columnas.some(c=>!d.columnas[c]))throw fail('Elegí columnas válidas.');if(d.fecha)require('./distribucion-informes').periodo(b.desde,b.hasta);if(!Array.isArray(b.filtros)||b.filtros.length>12)throw fail('Podés combinar hasta 12 filtros.');for(const f of b.filtros){const c=d.columnas[f.campo];if(!c||!['igual','contiene','mayor','menor','sin_dato'].includes(f.operador)||typeof f.valor!=='string'||f.valor.length>150)throw fail('Revisá los filtros.');if(['mayor','menor'].includes(f.operador)&&c.tipo!=='numero')throw fail('La comparación requiere una columna numérica.');if(c.tipo==='numero'&&f.operador!=='sin_dato'&&(!f.valor.trim()||!Number.isFinite(Number(f.valor))))throw fail('Ingresá un número válido.');if(c.tipo==='fecha'&&!['igual','sin_dato'].includes(f.operador))throw fail('Para una fecha usá igual.');if(c.tipo==='fecha'&&f.operador==='igual')require('./distribucion-informes').periodo(f.valor,f.valor);}
 if(b.filtros.some(f=>d.columnas[f.campo].tipo==='numero'&&f.operador==='contiene'))throw fail('Para números usá igual, mayor o menor.');
 if(!d.columnas[b.orden?.campo]||!['ASC','DESC'].includes(b.orden.direccion))throw fail('Elegí un orden válido.');const offset=Number(b.offset||0);if(!Number.isInteger(offset)||offset<0||offset>100000)throw fail('Página inválida.');return {...b,offset};}
function construir(b,contexto){b=validar(b);const d=catalogo[b.dataset],params=[contexto.codigo],propio=['VENDEDOR','TRADE_MARKETING'].includes(contexto.rol);let base;
 const nombre="trim(coalesce(u.nombre,'')||' '||coalesce(u.apellido,''))";
 if(b.dataset==='clientes')base=`SELECT c.codigo_cliente::text AS codigo,c.nombre AS cliente,c.direccion,c.localidad,r.nombre::text AS ruta,${nombre} AS vendedor,a.modalidad,a.frecuencia_id,fr.nombre AS frecuencia,CASE WHEN c.activo THEN 'Activo' ELSE 'Suspendido' END AS estado,CASE WHEN c.es_ejecucion THEN 'Sí' ELSE 'No' END AS ejecucion,CASE WHEN c.latitud IS NOT NULL AND c.longitud IS NOT NULL AND c.latitud<>0 AND c.longitud<>0 THEN 'Sí' ELSE 'No' END AS coordenadas FROM public.clientes c JOIN LATERAL(SELECT a.modalidad,a.ruta_id,a.vendedor_id,a.frecuencia_id FROM public.clientes_asignaciones a WHERE a.cliente_id=c.id AND a.activo UNION ALL SELECT 'PR',c.ruta_id,c.vendedor_id,c.frecuencia_id WHERE NOT EXISTS(SELECT 1 FROM public.clientes_asignaciones a WHERE a.cliente_id=c.id AND a.activo)) a ON true LEFT JOIN public.rutas r ON r.id=a.ruta_id LEFT JOIN public.frecuencias fr ON fr.id=a.frecuencia_id LEFT JOIN public.usuarios u ON u.id=coalesce(r.vendedor_id,a.vendedor_id,c.vendedor_id) JOIN public.empresas e ON lower(e.codigo)=lower($1) AND e.activo WHERE c.deleted_at IS NULL AND (u.empresa_id=e.id OR (u.empresa_id IS NULL AND lower(e.codigo)='rebesa'))`;
 if(b.dataset==='visitas')base=`SELECT v.fecha::text AS fecha,c.codigo_cliente::text AS codigo,c.nombre AS cliente,${nombre} AS vendedor,u.legajo::text,coalesce(v.hora_llegada::text,'') AS llegada,coalesce(v.hora_salida::text,'') AS salida,round(coalesce(v.permanencia_segundos,0)::numeric/60,1) AS minutos,CASE WHEN v.dentro_geocerca THEN 'Sí' ELSE 'No' END AS geocerca FROM public.visitas v JOIN public.clientes c ON c.id=v.cliente_id JOIN public.usuarios u ON u.id=v.vendedor_id JOIN public.empresas e ON lower(e.codigo)=lower($1) AND e.activo WHERE c.deleted_at IS NULL AND (u.empresa_id=e.id OR (u.empresa_id IS NULL AND lower(e.codigo)='rebesa'))`;
 if(propio&&d.sector==='COMERCIAL'){params.push(contexto.usuario_id);base+=' AND u.id=$'+params.length+'::uuid';}
 if(d.sector==='DISTRIBUCION'){

  if(b.dataset==='gps'){
   params.push(require('./cusat-cuenta-grupo').codigos(process.env),!!(process.env.CUSAT_API_CODE&&process.env.CUSAT_PHONE));
   base=`SELECT v.interno::text,v.patente,asignacion.chofer,
    CASE f.fuente WHEN 'CUSAT' THEN 'Cusat' ELSE 'Teléfono' END AS fuente,
    CASE WHEN punto.fecha IS NULL THEN 'Sin reporte'
     WHEN punto.fecha BETWEEN now()-interval '5 minutes' AND now() THEN 'Reportando'
     ELSE 'Sin señal reciente' END AS estado,
    to_char(punto.fecha AT TIME ZONE 'America/Argentina/Buenos_Aires','YYYY-MM-DD HH24:MI:SS') AS ultimo,
    round((extract(epoch FROM(now()-punto.fecha))/60)::numeric,1) AS minutos
   FROM distribucion.vehiculos v JOIN distribucion.empresas e ON e.id=v.empresa_id AND lower(e.codigo)=lower($1) AND e.activo
   LEFT JOIN distribucion.vehiculo_fuente_gps configuracion ON configuracion.empresa_id=v.empresa_id AND configuracion.vehiculo_id=v.id
   CROSS JOIN LATERAL(SELECT coalesce(configuracion.fuente,CASE WHEN lower(e.codigo)=ANY($2::text[]) AND $3::boolean THEN 'CUSAT' ELSE 'CELULAR' END) AS fuente) f
   LEFT JOIN LATERAL(
    SELECT string_agg(DISTINCT trim(coalesce(u.nombre,'')||' '||coalesce(u.apellido,'')),', ') AS chofer
    FROM distribucion.repartos r JOIN distribucion.miembros u ON u.empresa_id=r.empresa_id AND u.id=r.conductor_id
    WHERE r.empresa_id=v.empresa_id AND r.principal_id=v.id AND r.fecha=(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
   ) asignacion ON true
   LEFT JOIN LATERAL(
    SELECT p.reporte AS fecha FROM distribucion.cusat_puntos p
    WHERE f.fuente='CUSAT' AND p.empresa_id=v.empresa_id AND p.vehiculo_id=v.id
     AND (configuracion.actualizado_en IS NULL OR p.reporte>=configuracion.actualizado_en)
     AND p.reporte<=now() ORDER BY p.reporte DESC LIMIT 1
   ) cp ON true
   LEFT JOIN LATERAL(
    SELECT g.fecha FROM (
     SELECT DISTINCT r.conductor_id,r.fecha FROM distribucion.repartos r
     WHERE f.fuente='CELULAR' AND r.empresa_id=v.empresa_id AND r.principal_id=v.id
      AND r.fecha=(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
      AND NOT EXISTS(SELECT 1 FROM distribucion.repartos otro
       WHERE otro.empresa_id=v.empresa_id AND otro.conductor_id=r.conductor_id
        AND otro.fecha=r.fecha AND otro.principal_id IS NOT NULL AND otro.principal_id<>v.id)
    ) conductor
    CROSS JOIN LATERAL(
     SELECT p.fecha FROM distribucion.gps p WHERE p.empresa_id=v.empresa_id AND p.conductor_id=conductor.conductor_id
      AND p.fecha>=conductor.fecha::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires' AND p.fecha<=now()
      AND (configuracion.actualizado_en IS NULL OR p.fecha>=configuracion.actualizado_en)
     ORDER BY p.fecha DESC LIMIT 1
    ) g ORDER BY g.fecha DESC LIMIT 1
   ) celular ON true
   CROSS JOIN LATERAL(SELECT coalesce(cp.fecha,celular.fecha) AS fecha) punto
   WHERE v.activo AND v.tipo IN('camion','tractor','pickup')`;
  }

  const comun=` JOIN distribucion.repartos r ON r.empresa_id=p.empresa_id AND r.id=p.reparto_id JOIN distribucion.empresas e ON e.id=r.empresa_id AND lower(e.codigo)=lower($1) AND e.activo LEFT JOIN distribucion.miembros u ON u.empresa_id=r.empresa_id AND u.id=r.conductor_id LEFT JOIN distribucion.vehiculos v ON v.empresa_id=r.empresa_id AND v.id=r.principal_id`;
  if(b.dataset==='entregas')base=`SELECT r.fecha::text AS fecha,r.despacho::text,v.interno::text,${nombre} AS chofer,p.codigo_cliente AS codigo,p.nombre_cliente AS cliente,coalesce(re.estado,'PENDIENTE') AS estado,p.importe AS pedido,coalesce(re.importe_entregado,0) AS entregado,coalesce(re.importe_rechazado,0) AS rechazado,CASE WHEN re.cobrado_por_ayudante THEN 'Sí' ELSE 'No' END AS ayudante FROM (SELECT empresa_id,reparto_id,codigo_cliente,max(nombre_cliente) AS nombre_cliente,sum(importe) AS importe FROM distribucion.pedidos GROUP BY empresa_id,reparto_id,codigo_cliente) p`+comun+` LEFT JOIN distribucion.rendicion_entregas re ON re.empresa_id=p.empresa_id AND re.reparto_id=p.reparto_id AND re.codigo_cliente=p.codigo_cliente`;
  if(b.dataset==='cobros')base=`SELECT r.fecha::text AS fecha,r.despacho::text,${nombre} AS chofer,re.codigo_cliente AS codigo,p.nombre_cliente AS cliente,co.medio_nombre AS medio,co.importe,CASE WHEN re.cobrado_por_ayudante THEN 'Sí' ELSE 'No' END AS ayudante FROM distribucion.rendicion_cobros co JOIN distribucion.rendicion_entregas re ON re.empresa_id=co.empresa_id AND re.id=co.rendicion_entrega_id JOIN (SELECT empresa_id,reparto_id,codigo_cliente,max(nombre_cliente) AS nombre_cliente FROM distribucion.pedidos GROUP BY empresa_id,reparto_id,codigo_cliente) p ON p.empresa_id=re.empresa_id AND p.reparto_id=re.reparto_id AND p.codigo_cliente=re.codigo_cliente`+comun;
  if(b.dataset==='mensajes')base=`SELECT a.fecha::text AS fecha,a.despacho,a.interno,a.codigo_cliente AS codigo,a.cliente_nombre AS cliente,a.telefono,a.fuente,a.distancia_metros AS distancia,coalesce(a.envio_estado,'PREPARADO_SIN_ENVIAR') AS estado,to_char(a.detectado_en AT TIME ZONE 'America/Argentina/Buenos_Aires','YYYY-MM-DD HH24:MI:SS') AS detectado FROM distribucion.avisos_cercania_preparados a JOIN distribucion.empresas e ON e.id=a.empresa_id AND lower(e.codigo)=lower($1) AND e.activo`;
 }
 const condiciones=[];if(d.fecha){params.push(b.desde,b.hasta);condiciones.push('q.fecha::date BETWEEN $'+(params.length-1)+'::date AND $'+params.length+'::date');}
 for(const f of b.filtros){const col='q."'+f.campo+'"',tipo=d.columnas[f.campo].tipo;if(f.operador==='sin_dato'){condiciones.push(`(${col} IS NULL OR ${col}::text='')`);continue;}const valor=tipo==='numero'?Number(f.valor):f.operador==='contiene'?'%'+f.valor.replace(/[\\%_]/g,'\\$&')+'%':f.valor;params.push(valor);const op={igual:'=',contiene:'ILIKE',mayor:'>',menor:'<'}[f.operador];condiciones.push(`${col}${tipo==='texto'?'::text':''} ${op} $${params.length}${tipo==='numero'?'::numeric':tipo==='fecha'?'::text':''}`);}
 const where=condiciones.length?' WHERE '+condiciones.join(' AND '):'',from=' FROM ('+base+') q'+where;
 const count='SELECT count(*)::int AS total'+from;
 const columnas=b.columnas.map(c=>'q."'+c+'"').join(',');
 const sql='SELECT '+columnas+from+' ORDER BY q."'+b.orden.campo+'" '+b.orden.direccion+' NULLS LAST, '+columnas+' LIMIT 100 OFFSET $'+(params.length+1);
 return {sql,count,params,queryParams:[...params,b.offset],catalogo:d,config:b};
}
module.exports={catalogo,validar,construir};
