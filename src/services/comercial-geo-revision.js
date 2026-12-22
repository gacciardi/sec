'use strict';
const base=require('./comercial-clientes-control');
const normal=v=>base.normal(v).replace(/[^A-Z0-9 ]/g,'').replace(/\s+/g,' ').trim();
const uuid=v=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(v||''));
function distancia(a,b,c,d){
 if(!base.valida(a,b)||!base.valida(c,d))return null;
 const r=x=>Number(x)*Math.PI/180,p=r(c-a),q=r(d-b);
 const h=Math.sin(p/2)**2+Math.cos(r(a))*Math.cos(r(c))*Math.sin(q/2)**2;
 return Math.round(6371000*2*Math.asin(Math.sqrt(Math.min(1,h))));
}
function proteccion(f){
 if(f.encontrado)return 'Cliente encontrado en verde: conserva su ubicación.';
 if(Number(f.historial)>0||f.localizador)return 'Ubicación con historial de SEC o APK: protegida.';
 if(!f.original_comprobable)return 'Origen de las coordenadas sin verificar: solo diagnóstico.';
 return '';
}
function resolver(datos,f){
 const motivo=proteccion(f),r=base.elegirResultado(datos,f);
 if(r.estado!=='LOCALIZADO')return {estado:motivo?'PROTEGIDO':'REVISAR',detalle:[motivo,r.detalle].filter(Boolean).join(' ')};
 const resultado=datos.results[0],componentes=resultado.address_components||[];
 const numero=componentes.find(x=>x.types?.includes('street_number'))?.long_name;
 const calle=componentes.find(x=>x.types?.includes('route'))?.long_name;
 const altura=String(f.direccion||'').match(/\b\d+[a-zA-Z]?\b/g)||[];
 const entrada=normal(base.direccionBusqueda(f.direccion)).replace(/\b\d+[A-Z]?\b/g,'').trim();
 const salida=normal(base.direccionBusqueda(calle));
 const exacta=altura.length===1&&normal(altura[0])===normal(numero)&&entrada===salida;
 const metros=distancia(f.latitud,f.longitud,r.latitud,r.longitud);
 const propuesta={latitud:r.latitud,longitud:r.longitud,direccion:resultado.formatted_address,precision:resultado.geometry.location_type,distancia_m:metros};
 if(motivo)return {estado:'PROTEGIDO',detalle:motivo,propuesta};
 if(metros!==null&&metros<=15)return {estado:'COINCIDE',detalle:'La dirección coincide con el punto actual (hasta 15 m).',propuesta};
 if(!exacta||resultado.geometry.location_type!=='ROOFTOP')return {estado:'REVISAR',detalle:'Altura, calle o precisión insuficientes para el reemplazo automático.',propuesta};
 if(metros===null)return {estado:'REVISAR',detalle:'Ubicación actual inválida; revisar desde Clientes sin Coordenadas.',propuesta};
 if(metros>5000)return {estado:'REVISAR',detalle:'Desplazamiento mayor a 5 km: requiere revisión del domicilio.',propuesta};
 return {estado:'APTO',detalle:'Coincidencia exacta de calle, altura y localidad. Lista para aprobar en lote.',propuesta};
}
const mismaLocalidad=(a,b)=>base.normal(base.localidadBusqueda(a))===base.normal(base.localidadBusqueda(b));
function mismaFicha(a,b){return mismaLocalidad(a.localidad,b.localidad)&&['direccion','latitud','longitud','radio_geocerca'].every(k=>String(a[k]??'')===String(b[k]??''))&&String(a.updated_at)===String(b.updated_at);}
function candidatoRevisado(f,p){
 if(p?.segunda_revision)return evaluarSegunda(f,p);
 // Se usa únicamente sobre propuestas guardadas por el servidor después de
 // validar país/localidad/altura y ausencia de partial_match en Google.
 if(f.encontrado||Number(f.historial)>0||f.localizador)return {estado:'PROTEGIDO',detalle:proteccion(f)};
 if(!p||!base.valida(p.latitud,p.longitud))return {estado:'REVISAR',detalle:'No hay una propuesta precisa disponible.'};
 const metros=distancia(f.latitud,f.longitud,p.latitud,p.longitud);
 if(metros===null)return {estado:'REVISAR',detalle:'La ubicación actual no es válida.'};
 if(metros<=15)return {estado:'COINCIDE',detalle:'El punto actual coincide hasta 15 m; se conserva.'};
 const entrada=normal(base.direccionBusqueda(f.direccion));
 const salida=normal(base.direccionBusqueda(String(p.direccion||'').split(',')[0]));
 if(p.precision!=='ROOFTOP'||entrada!==salida||!/,\s*Argentina\s*$/i.test(p.direccion||'')||metros>5000)return {estado:'REVISAR',detalle:'La calle, altura o precisión requieren revisión individual.'};
 return {estado:'CANDIDATO',detalle:'Propuesta exacta para revisión especial. No hay historial que compruebe el origen del punto actual.'};
}
// Equivalencias acotadas: nunca se acepta solo un apellido ni similitud difusa.
function calleSegunda(v){
 return normal(base.direccionBusqueda(v).replace(/\bCNEL\.?\s*/gi,'Coronel ').replace(/\bTTE\.?\s*/gi,'Teniente ').replace(/\bING\.?\s*/gi,'Ingeniero ').replace(/\bSGTO\.?\s*/gi,'Sargento ').replace(/\bCAP\.?\s*/gi,'Capitan '));
}
function domicilioSegunda(v){
 const m=String(v||'').trim().match(/^(.+?)\s+(\d+[a-zA-Z]?)\s*$/);
 if(!m||/\b(KM|KILOMETRO|S N|SIN NUMERO|MANZANA|LOTE)\b/.test(normal(m[1])))return null;
 return {calle:calleSegunda(m[1]),altura:normal(m[2])};
}
function consultaSegunda(f){const d=domicilioSegunda(f.direccion);return [d?d.calle+' '+d.altura:base.direccionBusqueda(f.direccion),base.localidadBusqueda(f.localidad),'Buenos Aires','Argentina'].join(', ');}
function evaluarSegunda(f,p){
 if(f.encontrado||Number(f.historial)>0||f.localizador)return {estado:'PROTEGIDO',detalle:proteccion(f)};
 const e=p?.segunda_revision,d=domicilioSegunda(f.direccion);
 const no=detalle=>({estado:'REVISAR',detalle,propuesta:p});
 if(!e||e.version!==1||e.resultados!==1||e.parcial!==false||e.pais!=='AR'||!base.valida(p.latitud,p.longitud))return no('Segunda revisión: resultado ambiguo, parcial o sin evidencia completa.');
 if(!e.localidades?.some(x=>mismaLocalidad(x,f.localidad)))return no('Segunda revisión: la localidad no coincide con el maestro.');
 if(!d||d.calle!==calleSegunda(e.calle)||d.altura!==normal(e.altura))return no('Segunda revisión: calle o altura diferentes o incompletas.');
 if(p.precision!=='ROOFTOP')return no('Segunda revisión: Google informa una ubicación aproximada; requiere confirmación.');
 const metros=distancia(f.latitud,f.longitud,p.latitud,p.longitud);
 if(metros===null||metros>5000)return no('Segunda revisión: punto actual inválido o desplazamiento mayor a 5 km.');
 if(metros<=15)return {estado:'COINCIDE',detalle:'Segunda revisión: coincide hasta 15 m; se conserva el punto actual.',propuesta:{...p,distancia_m:metros}};
 return {estado:'CANDIDATO',detalle:'Segunda revisión confiable: país, localidad, calle y altura coinciden; punto preciso de Google. Pendiente de aprobación por lote.',propuesta:{...p,distancia_m:metros}};
}
function resolverSegunda(datos,f){
 if(f.encontrado||Number(f.historial)>0||f.localizador)return {estado:'PROTEGIDO',detalle:proteccion(f)};
 if(datos.status==='ZERO_RESULTS')return {estado:'REVISAR',detalle:'Segunda revisión: dirección no encontrada.'};
 if(datos.status!=='OK')return resolver(datos,f); // conserva pausa y tratamiento de cuotas
 if(datos.results?.length!==1)return {estado:'REVISAR',detalle:'Segunda revisión: Google devuelve más de un resultado o ninguno.'};
 const r=datos.results[0],cs=r.address_components||[],componente=t=>cs.find(c=>c.types?.includes(t));
 const p={latitud:r.geometry?.location?.lat,longitud:r.geometry?.location?.lng,direccion:r.formatted_address,precision:r.geometry?.location_type,distancia_m:distancia(f.latitud,f.longitud,r.geometry?.location?.lat,r.geometry?.location?.lng),segunda_revision:{version:1,consultado_en:new Date().toISOString(),resultados:1,parcial:r.partial_match===true,pais:componente('country')?.short_name,calle:componente('route')?.long_name,altura:componente('street_number')?.long_name,localidades:cs.filter(c=>c.types?.some(t=>['locality','sublocality','sublocality_level_1'].includes(t))).flatMap(c=>[c.long_name,c.short_name]).filter(Boolean)}};
 return evaluarSegunda(f,p);
}
// Todas las protecciones se vuelven a consultar bajo bloqueo antes de escribir.
const fichaSQL=`SELECT c.id,c.codigo_cliente,c.nombre,c.direccion,c.localidad,c.latitud,c.longitud,c.radio_geocerca,c.ruta_id,c.updated_at::text,
 (c.updated_at IS NOT DISTINCT FROM c.created_at) AS original_comprobable,
 (SELECT count(*)::int FROM public.clientes_coordenadas_historial h WHERE h.cliente_id=c.id AND h.sec_empresa_id=c.sec_empresa_id) AS historial,
 EXISTS(SELECT 1 FROM public.localizaciones_clientes l WHERE l.cliente_id=c.id AND l.sec_empresa_id=c.sec_empresa_id) AS localizador,
 EXISTS(SELECT 1 FROM public.visitas v WHERE v.cliente_id=c.id AND v.sec_empresa_id=c.sec_empresa_id) AS encontrado
 FROM public.clientes c WHERE c.id=$1 AND c.sec_empresa_id=$2 AND c.activo AND c.deleted_at IS NULL`;
// El listado manual usa coordenadas actuales y excluye protecciones actuales,
// no solo las que había cuando se hizo el diagnóstico.
const manualSQL=`FROM public.comercial_geo_revision_items i
 JOIN public.clientes c ON c.id=i.cliente_id AND c.sec_empresa_id=$2
 LEFT JOIN public.rutas r ON r.id=c.ruta_id AND r.sec_empresa_id=c.sec_empresa_id
 WHERE i.proceso_id=$1 AND i.estado='REVISAR' AND c.activo AND c.deleted_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM public.visitas v WHERE v.cliente_id=c.id AND v.sec_empresa_id=c.sec_empresa_id)
 AND NOT EXISTS(SELECT 1 FROM public.clientes_coordenadas_historial h WHERE h.cliente_id=c.id AND h.sec_empresa_id=c.sec_empresa_id)
 AND NOT EXISTS(SELECT 1 FROM public.localizaciones_clientes l WHERE l.cliente_id=c.id AND l.sec_empresa_id=c.sec_empresa_id)
 AND ($3='' OR strpos(lower(concat_ws(' ',c.codigo_cliente,c.nombre,c.direccion,c.localidad,r.nombre)),lower($3))>0)`;
module.exports={uuid,distancia,proteccion,resolver,mismaFicha,mismaLocalidad,candidatoRevisado,fichaSQL,consultaSegunda,resolverSegunda,evaluarSegunda,domicilioSegunda,manualSQL};

