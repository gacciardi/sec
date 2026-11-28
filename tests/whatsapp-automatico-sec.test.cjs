const {test}=require('node:test'),assert=require('node:assert/strict');
const factory=require('../src/services/whatsapp-automatico-sec');
const ahora=()=>new Date().toISOString();
const base={empresa_id:'empresa',reparto_id:'reparto',codigo_cliente:'cliente',vehiculo_id:'camion',conductor_id:'chofer',telefono:'+5491131740736'};
function sistema({inicio,enabled='true',cerrada=false,fuente='CUSAT',viejo=false,falla=false,otraEmpresa=false,fuera=false}={}){
 let reservado=false,sends=0,links=0,estado=null;const queries=[];
 const env={WHATSAPP_SEND_ENABLED:enabled,WHATSAPP_ACCESS_TOKEN:'falso',WHATSAPP_EMPRESA_CODIGO:'rebesa',WHATSAPP_AUTO_START_AT:inicio};
 const db={query:async(sql,a)=>{queries.push({sql,a});
  if(sql.startsWith('UPDATE distribucion.avisos_cercania_preparados a SET')){if(reservado||viejo||otraEmpresa)return {rowCount:0,rows:[]};reservado=true;return {rowCount:1,rows:[base]};}
  if(sql.startsWith('UPDATE distribucion.avisos_cercania_preparados SET')){estado=a[3];return {rowCount:1,rows:[]};}
  if(sql.startsWith('SELECT a.*,cfg.'))return {rows:cerrada?[]:[{...base,radio_metros:500,cliente_latitud:-34,cliente_longitud:-58,plantilla_id:'123'}]};
  if(sql.includes('coalesce(f.fuente'))return {rows:[{vehiculo_id:'camion',fuente}]};
  if(sql.includes('FROM distribucion.cusat_puntos')||sql.includes('FROM distribucion.gps'))return {rows:[{fecha:ahora(),latitud:fuera?-35:-34,longitud:-58,precision_metros:fuente==='CELULAR'?20:null}]};
  throw Error('Consulta no prevista');
 }};
 const meta={plantilla:async()=>({estado:'APPROVED',seguimiento:true}),enviar:async()=>{sends++;if(falla)throw Error('Respuesta incierta');return 'wamid.simulado';}};
 const seguimiento={crearEnlace:async()=>{links++;return {token:'x'.repeat(43)};}};
 return {sender:factory(db,{env,meta,seguimiento}),result:()=>({sends,links,estado,queries})};
}
test('sábado y domingo no envían; habilitación exacta el lunes de Argentina',async()=>{
 const env={WHATSAPP_SEND_ENABLED:'true',WHATSAPP_ACCESS_TOKEN:'x',WHATSAPP_EMPRESA_CODIGO:'rebesa',WHATSAPP_AUTO_START_AT:'2026-11-30T03:00:00Z'};
 assert.equal(factory.habilitado(env,Date.parse('2026-11-30T02:59:59Z')),false);
 assert.equal(factory.habilitado(env,Date.parse('2026-11-30T03:00:00Z')),true);
 assert.equal(factory.habilitado({...env,WHATSAPP_AUTO_START_AT:'inválido'}),false);
 const x=sistema({inicio:'2099-01-01T00:00:00Z'});await x.sender.enviar(base);assert.equal(x.result().queries.length,0);
});
test('dos procesos concurrentes solo generan un enlace y un envío',async()=>{const x=sistema();await Promise.all([x.sender.enviar(base),x.sender.enviar(base)]);const r=x.result();assert.equal(r.sends,1);assert.equal(r.links,1);assert.equal(r.estado,'ACEPTADO_META');});
test('no envía historial ni datos de otra empresa',async()=>{for(const opt of [{viejo:true},{otraEmpresa:true},{enabled:'false'}]){const x=sistema(opt);await x.sender.enviar(base);assert.equal(x.result().sends,0);assert.equal(x.result().links,0);}});
test('cierre de entrega y salida del radio cancelan antes de compartir ubicación',async()=>{for(const opt of [{cerrada:true},{fuera:true}]){const x=sistema(opt);await x.sender.enviar(base);assert.equal(x.result().sends,0);assert.equal(x.result().links,0);assert.equal(x.result().estado,'OMITIDO');}});
test('respeta la fuente seleccionada y no reintenta una respuesta incierta',async()=>{const x=sistema({fuente:'CELULAR',falla:true});await x.sender.enviar(base);await x.sender.enviar(base);const r=x.result();assert.equal(r.sends,1);assert.equal(r.estado,'REVISAR_RESULTADO');assert(r.queries.some(q=>q.sql.includes('FROM distribucion.gps')));assert(!r.queries.some(q=>q.sql.includes('FROM distribucion.cusat_puntos')));});
