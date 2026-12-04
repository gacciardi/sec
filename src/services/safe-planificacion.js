'use strict';
const crypto=require('node:crypto');
const fail=(m,s=400)=>Object.assign(Error(m),{status:s});
const positivo=v=>v!=null&&v!==''&&Number.isFinite(Number(v))&&Number(v)>0;
const geo=p=>p&&p.latitud!=null&&p.longitud!=null&&Number.isFinite(Number(p.latitud))&&Number.isFinite(Number(p.longitud))&&Math.abs(Number(p.latitud))<=90&&Math.abs(Number(p.longitud))<=180&&!(Number(p.latitud)===0&&Number(p.longitud)===0);
const normal=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const direccionNormal=s=>normal(String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[.,]/g,' ').replace(/\b(?:av|avda)\b/g,'avenida').replace(/\bgral\b/g,'general').replace(/\bdr\b/g,'doctor'));
function resumir(o,lineas){
 const faltantes=[],t={peso_kg:0,volumen_m3:0,metros:0,unidades:0,ancho_m:0,alto_m:0,largo_m:0};
 if(!lineas.length)faltantes.push('Completar la mercadería');
 for(const l of lineas){const n=Number(l.cantidad),veh=!!l.unidad_id,k=veh?1:0.01,peso=Number(veh?l.peso_kg:l.peso),largo=Number(veh?l.largo_m:l.largo)*k,ancho=Number(veh?l.ancho_m:l.ancho)*k,alto=Number(veh?l.alto_m:l.alto)*k;
  if(!positivo(peso))faltantes.push('Peso de '+(l.pieza||l.vin));if(![largo,ancho,alto].every(positivo))faltantes.push('Medidas de '+(l.pieza||l.vin));
  t.peso_kg+=peso*n||0;t.volumen_m3+=largo*ancho*alto*n||0;if(veh){t.metros+=largo*n||0;t.unidades+=n;}t.ancho_m=Math.max(t.ancho_m,ancho||0);t.alto_m=Math.max(t.alto_m,alto||0);t.largo_m=Math.max(t.largo_m,largo||0);
 }
 const destinoPropio=!String(o.destino||'').trim()||[o.direccion,[o.direccion,o.localidad].filter(Boolean).join(', '),[o.direccion,o.localidad,o.provincia].filter(Boolean).join(', ')].some(d=>d&&direccionNormal(o.destino)===direccionNormal(d));
 const puntoOrden=geo({latitud:o.destino_latitud,longitud:o.destino_longitud}),punto=puntoOrden?{latitud:Number(o.destino_latitud),longitud:Number(o.destino_longitud)}:destinoPropio&&geo(o)?{latitud:Number(o.latitud),longitud:Number(o.longitud)}:null;
 if(!punto)faltantes.push('Ubicación GPS del destino');
 return {...o,lineas,totales:t,punto,punto_fuente:puntoOrden?'ORDEN':punto?'CONCESIONARIA':null,faltantes:[...new Set(faltantes)]};
}
async function pedidos(db,empresa,ids=null,viaje=null){
 const os=await db.query("SELECT o.*,c.nombre AS concesionaria,c.direccion,c.localidad,c.provincia,c.latitud,c.longitud FROM safe_logistica.ordenes o JOIN safe_logistica.concesionarias c ON c.empresa_id=o.empresa_id AND c.id=o.concesionaria_id WHERE o.empresa_id=$1 AND ($2::uuid[] IS NULL OR o.id=ANY($2::uuid[])) AND o.estado IN('PENDIENTE','PREPARADA') AND (o.viaje_id IS NULL OR o.viaje_id=$3::uuid) ORDER BY o.creado,o.id",[empresa,ids,viaje]);
 if(!os.rows.length)return [];
 const ls=await db.query('SELECT d.*,r.pieza,r.descripcion,r.peso,r.largo,r.ancho,r.alto,u.vin,u.modelo,u.peso_kg,u.largo_m,u.ancho_m,u.alto_m FROM safe_logistica.detalles d LEFT JOIN safe_logistica.repuestos r ON r.empresa_id=d.empresa_id AND r.id=d.repuesto_id LEFT JOIN safe_logistica.unidades u ON u.empresa_id=d.empresa_id AND u.id=d.unidad_id WHERE d.empresa_id=$1 AND d.orden_id=ANY($2::uuid[])',[empresa,os.rows.map(o=>o.id)]);
 return os.rows.map(o=>resumir(o,ls.rows.filter(l=>l.orden_id===o.id)));
}
const camposCapacidad=['capacidad_m3','metros_utiles','peso_max_kg','unidades_max','ancho_util_m','alto_util_m'];
const nombreCapacidad={capacidad_m3:'Capacidad útil (m³)',metros_utiles:'Largo útil (m)',peso_max_kg:'Carga máxima (kg)',unidades_max:'Cantidad de vehículos transportables',ancho_util_m:'Ancho útil (m)',alto_util_m:'Alto útil (m)'};
function aplica(k,b){if(typeof b.capacidad_campos?.[k]==='boolean')return b.capacidad_campos[k];const modo=b.capacidad_modo;if(k==='peso_max_kg')return true;if(k==='capacidad_m3')return !['PORTAVEHICULOS','PLATAFORMA'].includes(modo);if(k==='unidades_max')return ['PORTAVEHICULOS','MIXTO'].includes(modo)||!['CERRADO','PLATAFORMA'].includes(modo)&&positivo(b[k]);if(k==='metros_utiles')return ['PORTAVEHICULOS','MIXTO'].includes(modo)||positivo(b[k]);return positivo(b[k]);}
function capacidad(b){const out={};if(b.capacidad_modo!=null&&!['','CERRADO','PORTAVEHICULOS','PLATAFORMA','MIXTO'].includes(b.capacidad_modo))throw fail('Tipo de capacidad inválido');out.capacidad_modo=b.capacidad_modo||'';const flags=b.capacidad_campos;if(flags!=null&&(typeof flags!=='object'||Array.isArray(flags)||Object.entries(flags).some(([k,v])=>!camposCapacidad.includes(k)||typeof v!=='boolean')))throw fail('Revisá los tildes de las características');out.capacidad_campos=Object.fromEntries(camposCapacidad.map(k=>[k,aplica(k,b)]));
 for(const k of camposCapacidad){let n=b[k]==null||b[k]===''?null:Number(b[k]);if(n!==null&&(!Number.isFinite(n)||n<=0||n>1000000||k==='unidades_max'&&!Number.isInteger(n))){if(out.capacidad_campos[k])throw fail('Revisá las capacidades habilitadas: deben ser positivas; las unidades, enteras.');n=null;}out[k]=n;}return out;}
function verificar(os,cap,estricto=true){
 const errores=[],avisos=[],t={peso_kg:0,volumen_m3:0,metros:0,unidades:0};for(const o of os){for(const k of Object.keys(t))t[k]+=o.totales[k];const fs=o.faltantes.filter(f=>!f.startsWith('Peso de ')||aplica('peso_max_kg',cap)).filter(f=>!f.startsWith('Medidas de ')||['capacidad_m3','metros_utiles','ancho_util_m','alto_util_m'].some(k=>aplica(k,cap)&&!(k==='capacidad_m3'&&o.tipo==='VEHICULOS')));if(fs.length)(estricto?errores:avisos).push('Orden '+o.numero+': '+fs.join(', '));}
 const rep=os.some(o=>o.tipo==='REPUESTOS'),veh=os.some(o=>o.tipo==='VEHICULOS'),modo=cap.capacidad_modo;
 if(!modo)(estricto?errores:avisos).push('Completar tipo de capacidad del equipo');
 if(modo==='CERRADO'&&veh||modo==='PORTAVEHICULOS'&&rep)errores.push('El tipo de equipo no corresponde a esta mercadería');
 const limites=[['peso_kg','peso_max_kg','kg'],...(rep?[['volumen_m3','capacidad_m3','m³']]:[]),...(veh?[['metros','metros_utiles','metros'],['unidades','unidades_max','unidades']]:[])];
 if(!limites.some(([,c])=>aplica(c,cap)))(estricto?errores:avisos).push('Habilitá al menos un límite de carga para esta mercadería');
 for(const [m,c,unidad]of limites){if(!aplica(c,cap))continue;if(!positivo(cap[c]))(estricto?errores:avisos).push('Completar '+nombreCapacidad[c]);else if(t[m]>Number(cap[c])+1e-7)errores.push('Se excede la capacidad: '+t[m].toFixed(2)+' '+unidad+' / '+cap[c]);}
 for(const [k,c]of [['ancho_m','ancho_util_m'],['alto_m','alto_util_m'],['largo_m','metros_utiles']]){if(!aplica(c,cap))continue;if(!positivo(cap[c]))(estricto?errores:avisos).push('Completar '+nombreCapacidad[c]);else for(const o of os)if(o.totales[k]>Number(cap[c])+1e-7)errores.push('Orden '+o.numero+': una pieza o vehículo supera las dimensiones del equipo');}
 return {ok:!errores.length,errores:[...new Set(errores)],avisos:[...new Set(avisos)],totales:t,capacidad:cap};
}
async function equipos(db,e,de){return (await db.query("SELECT v.*,f.*,v.id AS id FROM distribucion.vehiculos v LEFT JOIN distribucion.vehiculo_fichas f ON f.empresa_id=v.empresa_id AND f.vehiculo_id=v.id WHERE v.empresa_id=$1 AND v.activo AND NOT EXISTS(SELECT 1 FROM safe_logistica.viajes x WHERE x.empresa_id=$2 AND x.estado IN('PROGRAMADO','EN_VIAJE') AND (x.vehiculo_id=v.id OR x.remolque_id=v.id)) ORDER BY v.interno",[de,e])).rows;}
function candidatos(vs){const tractores=vs.filter(v=>v.tipo==='tractor'),semis=vs.filter(v=>['semi','carreton'].includes(v.tipo));return [...vs.filter(v=>['camion','pickup'].includes(v.tipo)).map(v=>({vehiculo:v,semi:null,cap:v})),...tractores.flatMap(v=>semis.map(s=>({vehiculo:v,semi:s,cap:s})))];}
function distancia(a,b){const r=x=>x*Math.PI/180,t=Math.sin(r(b.latitud-a.latitud)/2)**2+Math.cos(r(a.latitud))*Math.cos(r(b.latitud))*Math.sin(r(b.longitud-a.longitud)/2)**2;return 6371000*2*Math.atan2(Math.sqrt(t),Math.sqrt(Math.max(0,1-t)));}
function asignar(os,vs){const grupos=[],omitidos=[],usados=new Set(),cs=candidatos(vs);const orden=[...os].sort((a,b)=>b.totales.peso_kg-a.totales.peso_kg||String(a.id).localeCompare(String(b.id)));
 for(const o of orden){const fs=o.faltantes.filter(f=>!f.startsWith('Peso de ')&&!f.startsWith('Medidas de '));if(fs.length){omitidos.push({id:o.id,numero:o.numero,motivo:fs.join(', ')});continue;}let g=grupos.filter(g=>g.pedidos.length<24&&verificar([...g.pedidos,o],g.cap).ok).sort((a,b)=>distancia(a.pedidos.at(-1).punto,o.punto)-distancia(b.pedidos.at(-1).punto,o.punto))[0];
  if(g){g.pedidos.push(o);continue;}const c=cs.filter(c=>!usados.has(c.vehiculo.id)&&(!c.semi||!usados.has(c.semi.id))&&verificar([o],c.cap).ok).sort((a,b)=>(Number(a.cap.peso_max_kg)||Infinity)-(Number(b.cap.peso_max_kg)||Infinity))[0];
  if(!c){omitidos.push({id:o.id,numero:o.numero,motivo:'Sin equipo disponible con capacidades completas y suficientes'});continue;}g={...c,pedidos:[o]};grupos.push(g);usados.add(c.vehiculo.id);if(c.semi)usados.add(c.semi.id);
 }return {grupos,omitidos};}
function huella(os,c){return crypto.createHash('sha256').update(JSON.stringify({ordenes:os.map(o=>({id:o.id,destino:o.destino,punto:o.punto,totales:o.totales,lineas:o.lineas.map(l=>[l.repuesto_id,l.unidad_id,l.cantidad])})),cap:capacidad(c)})).digest('hex');}
async function ruta(os,origen,{key,fetcher=fetch,optimizar=true,volver=false,salida}={}){
 if(!key)throw fail('Falta la conexión con Maps para calcular el recorrido.',503);if(!geo(origen)||!os.length||os.length>24||os.some(o=>!o.punto))throw fail('Revisá el origen y las ubicaciones de hasta 24 pedidos.');
 const wp=p=>({location:{latLng:{latitude:Number(p.latitud),longitude:Number(p.longitud)}}});
 let grupo=[...os];if(optimizar&&!volver)grupo.sort((a,b)=>distancia(origen,a.punto)-distancia(origen,b.punto));
 const intermedias=volver?grupo:grupo.slice(0,-1),destino=volver?origen:grupo.at(-1).punto;
 const payload={origin:wp(origen),destination:wp(destino),intermediates:intermedias.map(o=>wp(o.punto)),travelMode:'DRIVE',routingPreference:'TRAFFIC_AWARE',optimizeWaypointOrder:optimizar&&intermedias.length>1,languageCode:'es-AR',units:'METRIC'};
 if(salida&&Date.parse(salida)>Date.now()+60000)payload.departureTime=salida;
 let r,d;try{r=await fetcher('https://routes.googleapis.com/directions/v2:computeRoutes',{method:'POST',headers:{'Content-Type':'application/json','X-Goog-Api-Key':key,'X-Goog-FieldMask':'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.optimizedIntermediateWaypointIndex,routes.legs.duration,routes.legs.distanceMeters'},body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});d=await r.json();}catch{throw fail('No se pudo consultar Maps. No se creó ningún viaje.',502);}
 const x=d?.routes?.[0];if(!r.ok||!x||!Array.isArray(x.legs)||x.legs.length!==os.length+(volver?1:0))throw fail('Maps no devolvió un recorrido completo. Revisá los destinos.',502);
 const indices=payload.optimizeWaypointOrder?x.optimizedIntermediateWaypointIndex:intermedias.map((_,i)=>i);if(!Array.isArray(indices)||indices.length!==intermedias.length||new Set(indices).size!==indices.length||indices.some(i=>!Number.isInteger(i)||i<0||i>=intermedias.length))throw fail('Maps no devolvió un orden válido.',502);
 const orden=[...indices.map(i=>intermedias[i]),...(volver?[]:[grupo.at(-1)])];return {ordenes:orden.map(o=>o.id),paradas:orden.map((o,i)=>({orden_id:o.id,numero:o.numero,concesionaria:o.concesionaria,destino:o.destino,...o.punto,distancia_metros:x.legs[i]?.distanceMeters,duracion:x.legs[i]?.duration})),origen,volver,distancia_metros:x.distanceMeters,duracion:x.duration,polilinea:x.polyline?.encodedPolyline||'',generado:new Date().toISOString()};
}
module.exports={fail,geo,positivo,resumir,pedidos,capacidad,verificar,equipos,candidatos,asignar,huella,ruta};

