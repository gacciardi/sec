'use strict';
const normal=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
const valida=(lat,lng)=>lat!=null&&lng!=null&&String(lat).trim()!==''&&String(lng).trim()!==''&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lng))&&Number(lat)!==0&&Number(lng)!==0&&Math.abs(Number(lat))<=90&&Math.abs(Number(lng))<=180;
const coordenadasSQL="(c.latitud IS NOT NULL AND c.longitud IS NOT NULL AND c.latitud<>0 AND c.longitud<>0 AND abs(c.latitud)<=90 AND abs(c.longitud)<=180)";
const alcanceAnteriorSQL="(EXISTS(SELECT 1 FROM distribucion.clientes dc JOIN distribucion.empresas de ON de.id=dc.empresa_id WHERE dc.cliente_id=c.id AND lower(de.codigo)=lower($1)) OR EXISTS(SELECT 1 FROM public.usuarios u WHERE u.id=c.vendedor_id AND (u.empresa_id=$2::uuid OR (u.empresa_id IS NULL AND lower($1)='rebesa'))) OR EXISTS(SELECT 1 FROM public.rutas r JOIN public.usuarios u ON u.id=r.vendedor_id WHERE r.id=c.ruta_id AND (u.empresa_id=$2::uuid OR (u.empresa_id IS NULL AND lower($1)='rebesa'))) OR EXISTS(SELECT 1 FROM public.clientes_asignaciones a LEFT JOIN public.rutas r ON r.id=a.ruta_id JOIN public.usuarios u ON u.id=coalesce(a.vendedor_id,r.vendedor_id) WHERE a.cliente_id=c.id AND a.activo AND (u.empresa_id=$2::uuid OR (u.empresa_id IS NULL AND lower($1)='rebesa'))))";

const alcanceSQL="(to_jsonb(c)->>'sec_empresa_id'=$2::text OR (to_jsonb(c)->>'sec_empresa_id' IS NULL AND "+alcanceAnteriorSQL+"))";
function localidadBusqueda(valor){
 const original=String(valor??'').trim(),k=normal(original).replace(/[^A-Z0-9]/g,'');
 const equivalencias={VDELPINO:'Virrey del Pino',VIRREYDELPINO:'Virrey del Pino',GCATAN:'González Catán',GONZALEZCATAN:'González Catán',LAFERRERE:'Gregorio de Laferrere',GLAFERRERE:'Gregorio de Laferrere',GREGORIODELAFERRERE:'Gregorio de Laferrere'};
 return equivalencias[k]||original;
}
function direccionBusqueda(valor){
 return String(valor??'').trim().replace(/\bAV(?:DA)?\.?\s+/gi,'Avenida ').replace(/\bDR\.?\s+/gi,'Doctor ').replace(/\bGRAL\.?\s+/gi,'General ').replace(/\bPTE\.?\s+/gi,'Presidente ').replace(/\s+/g,' ');
}
function consultaDireccion(cliente){return [direccionBusqueda(cliente.direccion),localidadBusqueda(cliente.localidad),'Buenos Aires','Argentina'].filter(Boolean).join(', ');}

function diasFrecuencia(valor){
 const f=require('./clientes-maestro-formato').frecuencia(valor);
 const codigos={LU:['LU'],MA:['MA'],MI:['MI'],JU:['JU'],VI:['VI'],SA:['SA'],DO:['DO'],LUJU:['LU','JU'],MAVI:['MA','VI'],MISA:['MI','SA']};
 return (codigos[f]||[normal(f)]).join('/');
}
function comparar(filas,actuales){
 if(!filas.length||filas.some(f=>!f.codigo_cliente))throw Object.assign(Error('La hoja no tiene el formato del maestro: revisá la columna Código.'),{status:400});
 const maestro=new Map(),sec=new Map(),diferencias=[];
 for(const f of filas){const codigo=String(f.codigo_cliente).trim();if(!maestro.has(codigo))maestro.set(codigo,[]);maestro.get(codigo).push(f);}
 for(const c of actuales){const codigo=String(c.codigo_cliente||'').trim();if(!sec.has(codigo))sec.set(codigo,[]);sec.get(codigo).push(c);}
 const agregar=(codigo,cliente,campo,valorSEC,valorMaestro,tipo='Diferencia')=>diferencias.push({codigo,cliente,campo,sec:valorSEC??'',maestro:valorMaestro??'',tipo});
 let iguales=0;
 for(const [codigo,fs] of maestro){
  const antes=diferencias.length,cs=sec.get(codigo);
  if(!cs){agregar(codigo,fs[0].nombre,'Cliente','No figura en SEC','Figura en maestro','Alta pendiente');continue;}
  if(new Set(cs.map(c=>c.id)).size>1)agregar(codigo,fs[0].nombre,'Código duplicado',new Set(cs.map(c=>c.id)).size,'Un cliente','Duplicado SEC');
  for(const campo of ['nombre','direccion','localidad','canal']){
   const valores=[...new Set(fs.map(f=>f[campo]).filter(v=>v!=null&&String(v).trim()!==''))];
   if(new Set(valores.map(normal)).size>1){agregar(codigo,fs[0].nombre,campo,'',valores.join(' / '),'Conflicto en maestro');continue;}
   if(valores.length&&normal(cs[0][campo])!==normal(valores[0]))agregar(codigo,fs[0].nombre,campo,cs[0][campo],valores[0]);
  }
  if(cs.every(c=>c.activo===false))agregar(codigo,fs[0].nombre,'Estado','Suspendido','Presente en maestro');
  const firmaMaestro=f=>[f.__ejecucion_mk?'MK':normal(f.modalidad||'PR'),normal(f.ruta),diasFrecuencia(f.frecuencia),Number(f.__rotacion_dias||7)].join(' · ');
  const firmaSEC=c=>[c.modalidad==='PR'&&c.es_ejecucion?'MK':normal(c.modalidad||'PR'),normal(c.ruta),(c.dias||[]).join('/'),Number(c.rotacion_dias||7)].join(' · ');
  const esperado=[...new Set(fs.map(firmaMaestro))].sort(),actual=[...new Set(cs.filter(c=>c.asignacion_activa!==false).map(firmaSEC))].sort();
  if(JSON.stringify(esperado)!==JSON.stringify(actual))agregar(codigo,fs[0].nombre,'Atención · Ruta · Días · Rotación',actual.join(' | '),esperado.join(' | '));
  if(diferencias.length===antes)iguales++;
 }
 for(const [codigo,cs] of sec)if(!maestro.has(codigo))agregar(codigo,cs[0].nombre,'Cliente','Figura en SEC','No figura en la hoja elegida','Solo en SEC');
 return {clientes_maestro:maestro.size,clientes_sec:sec.size,coincidentes:iguales,clientes_con_diferencias:new Set(diferencias.map(x=>x.codigo)).size,diferencias};
}
function elegirResultado(datos,cliente){
 const resultados=datos.results||[];
 if(datos.status==='ZERO_RESULTS')return {estado:'REVISAR',detalle:'Dirección no encontrada.'};
 if(datos.status!=='OK')throw Object.assign(Error(['REQUEST_DENIED','OVER_DAILY_LIMIT','OVER_QUERY_LIMIT'].includes(datos.status)?'Google no habilitó la localización con la configuración actual o alcanzó su límite. Revisá Geocoding API y su cuota.':'El servicio de localización no está disponible. Reanudá más tarde.'),{status:503});
 if(resultados.length!==1)return {estado:'REVISAR',detalle:'Dirección ambigua: hay más de un resultado.'};
 const r=resultados[0],componentes=r.address_components||[],pais=componentes.find(c=>c.types?.includes('country'))?.short_name;
 const numero=componentes.some(c=>c.types?.includes('street_number'));
 const localidades=componentes.filter(c=>c.types?.some(t=>['locality','sublocality','sublocality_level_1','administrative_area_level_2'].includes(t))).flatMap(c=>[normal(localidadBusqueda(c.long_name)),normal(localidadBusqueda(c.short_name))]);
 const n=normal(localidadBusqueda(cliente.localidad));
 const sugerencia=r.formatted_address?' Google sugiere: '+r.formatted_address+'.':'';
 if(r.partial_match||pais!=='AR'||!numero||!['ROOFTOP','RANGE_INTERPOLATED'].includes(r.geometry?.location_type)||!localidades.includes(n)||!valida(r.geometry?.location?.lat,r.geometry?.location?.lng))
  return {estado:'REVISAR',detalle:'La coincidencia no es suficientemente precisa para guardar automáticamente.'+sugerencia};
 return {estado:'LOCALIZADO',detalle:r.geometry.location_type==='ROOFTOP'?'Ubicación localizada por dirección.':'Ubicación estimada por altura de calle.',latitud:r.geometry.location.lat,longitud:r.geometry.location.lng};
}
module.exports={localidadBusqueda,direccionBusqueda,consultaDireccion,normal,valida,coordenadasSQL,alcanceSQL,diasFrecuencia,comparar,elegirResultado};
