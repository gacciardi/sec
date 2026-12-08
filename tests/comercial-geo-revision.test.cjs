const {test}=require('node:test'),assert=require('node:assert/strict'),Module=require('node:module');
const core=require('../src/services/comercial-geo-revision');
const ficha={id:'22222222-2222-4222-8222-222222222222',codigo_cliente:'TEST',nombre:'Ejemplo de prueba',direccion:'Avenida Test 123',localidad:'G.CATAN',latitud:'-34.7000000',longitud:'-58.6000000',radio_geocerca:15,updated_at:'2026-01-01 00:00:00',historial:0,localizador:false,encontrado:false,original_comprobable:true};
const datos=()=>({status:'OK',results:[{formatted_address:'Avenida Test 123, González Catán, Argentina',partial_match:false,geometry:{location_type:'ROOFTOP',location:{lat:-34.701,lng:-58.601}},address_components:[{types:['country'],short_name:'AR'},{types:['street_number'],long_name:'123'},{types:['route'],long_name:'Avenida Test'},{types:['locality'],long_name:'González Catán'}]}]});
test('una dirección exacta permite el lote; números y localidad se verifican',()=>{
 assert.equal(core.resolver(datos(),ficha).estado,'APTO');
 for(const edit of [d=>d.results[0].partial_match=true,d=>d.results[0].geometry.location_type='RANGE_INTERPOLATED',d=>d.results[0].address_components[1].long_name='124',d=>d.results[0].address_components[2].long_name='Otra avenida',d=>d.results[0].address_components[3].long_name='Morón']){const d=datos();edit(d);assert.equal(core.resolver(d,ficha).estado,'REVISAR');}
});
test('encontrados, historial, localizador y origen incierto se protegen incluso con coincidencia exacta',()=>{
 for(const cambio of [{encontrado:true},{historial:1},{localizador:true},{original_comprobable:false}])assert.equal(core.resolver(datos(),{...ficha,...cambio}).estado,'PROTEGIDO');
});
test('no aplica aproximaciones, ambigüedad, otro país, cambios mayores a 5km ni faltantes',()=>{
 assert.equal(core.resolver({status:'ZERO_RESULTS'},ficha).estado,'REVISAR');
 const d=datos();d.results.push(d.results[0]);assert.equal(core.resolver(d,ficha).estado,'REVISAR');
 const otro=datos();otro.results[0].address_components[0].short_name='UY';assert.equal(core.resolver(otro,ficha).estado,'REVISAR');
 const lejos=datos();lejos.results[0].geometry.location.lat=-35;assert.equal(core.resolver(lejos,ficha).estado,'REVISAR');
 assert.equal(core.resolver(datos(),{...ficha,latitud:null}).estado,'REVISAR');
});
test('un punto a menos de 15m ya coincide; errores de Google pausan en lugar de proponer',()=>{
 const d=datos();d.results[0].geometry.location={lat:-34.7,lng:-58.6};assert.equal(core.resolver(d,ficha).estado,'COINCIDE');
 assert.throws(()=>core.resolver({status:'OVER_QUERY_LIMIT'},ficha),e=>e.status===503);
 assert.equal(core.distancia(0,0,-34,-58),null);assert.equal(core.mismaFicha(ficha,{...ficha,direccion:'Otra'}),false);
});
const originalLoad=Module._load;
Module._load=function(name,...args){if(name==='express')return {Router:()=>{const handlers=[];return {handlers,get(path,fn){handlers.push({method:'GET',path,fn});},post(path,fn){handlers.push({method:'POST',path,fn});}};}};return originalLoad.call(this,name,...args);};
const factory=require('../src/routes/comercial-geo-revision');
const empresa='33333333-3333-4333-8333-333333333333',id='11111111-1111-4111-8111-111111111111',actorId='44444444-4444-4444-8444-444444444444';
function fixture({fase='APLICANDO',f={},fallo=false,otraEmpresa=false,aptos=301,p={}}={}){
 const calls=[],job={id,empresa_id:empresa,actor_id:actorId,estado:fase},propuesta={latitud:-34.701,longitud:-58.601,aplicado_updated_at:'nuevo',...p},item={cliente_id:ficha.id,ficha:{...ficha},estado:fase==='REVERTIENDO'?'REVERTIR':fase==='DIAGNOSTICANDO'?'PENDIENTE':'PROGRAMADO',propuesta,historial_id:'historial'},actual={...ficha,...f};
 if(p.revision_especial_autorizada)item.ficha.original_comprobable=false;
 let escritura=0,rollback=false,commits=0;
 const db={connect:async()=>({...db,release(){}}),query:async(sql,p=[])=>{
 calls.push([sql,p]);
 if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'){if(sql==='ROLLBACK')rollback=true;if(sql==='COMMIT')commits++;return {rows:[],rowCount:0};}
 if(sql.includes('to_regclass'))return {rows:[{t:true}]};
 if(sql.includes('pg_try_advisory_lock'))return {rows:[{ok:true}]};
 if(sql.startsWith('SELECT * FROM public.comercial_geo_revision WHERE id=$1 AND empresa_id=')){assert.equal(p[1],empresa);return {rows:otraEmpresa?[]:[job]};}
 if(sql.startsWith('SELECT * FROM public.comercial_geo_revision WHERE'))return {rows:[job]};
 if(sql.startsWith('SELECT * FROM public.comercial_geo_revision_items'))return {rows:[item]};
 if(sql.startsWith('SELECT c.id,c.codigo_cliente')){assert.equal(p[1],empresa);return {rows:[actual]};}
 if(sql.startsWith('UPDATE public.clientes SET')){assert.equal(p[1],empresa);escritura++;return {rows:[{updated_at:'nuevo'}],rowCount:1};}
 if(sql.startsWith('SELECT id FROM public.clientes_coordenadas_historial'))return {rows:fallo?[]:[{id:'historial'}]};
 if(sql.startsWith('SELECT count(*)::int AS n FROM public.comercial_geo_revision_items'))return {rows:[{n:aptos}]};
 if(sql.startsWith('SELECT id FROM public.comercial_geo_revision WHERE empresa_id='))return {rows:[]};
 if(sql.startsWith('UPDATE public.comercial_geo_revision_items SET estado=')){item.estado=p[2];return {rows:[],rowCount:1};}
 return {rows:[],rowCount:1};
 }};
 const r=factory(db,async()=>({rol:'ADMIN',empresa_publica_id:empresa,usuario_id:actorId}),{sinWorker:true,env:{GOOGLE_MAPS_GEOCODING_API_KEY:'prueba'},fetch:async()=>({ok:true,json:async()=>datos()})});
 return {r,calls,item,stats:()=>({escritura,rollback,commits})};
}
test('el worker de diagnóstico nunca escribe coordenadas ni registra visitas',async()=>{
 const f=fixture({fase:'DIAGNOSTICANDO'});await f.r.tick();assert.equal(f.item.estado,'APTO');assert.equal(f.stats().escritura,0);assert(!f.calls.some(([s])=>/INSERT INTO.*visitas/.test(s)));
});
test('el lote aplica bajo bloqueo y contexto de empresa, con origen y auditoría',async()=>{
 const f=fixture();await f.r.tick();assert.equal(f.stats().escritura,1);assert.equal(f.item.estado,'APLICADO');
 assert(f.calls.some(([s])=>s.includes('FOR UPDATE OF c')));assert(f.calls.some(([s,p])=>s.includes("set_config('sec.geo_origen'")&&p[0]==='REVISION_LOTE'));assert(f.calls.some(([s,p])=>s.includes("set_config('sec.empresa_id'")&&p[0]===empresa));assert.equal(f.stats().rollback,false);
});
test('una visita, localización, historial o cambio concurrente impide aplicar el lote',async()=>{
 for(const cambio of [{encontrado:true},{historial:2},{localizador:true},{original_comprobable:false},{direccion:'Nueva dirección'},{latitud:'-34.8'},{updated_at:'otro'}]){const f=fixture({f:cambio});await f.r.tick();assert.equal(f.stats().escritura,0);assert(['PROTEGIDO','OMITIDO'].includes(f.item.estado));}
});
test('falta de historial provoca rollback y pausa; no informa aplicado',async()=>{
 const f=fixture({fallo:true});await f.r.tick();assert.equal(f.stats().rollback,true);assert.notEqual(f.item.estado,'APLICADO');assert(f.calls.some(([s])=>s.includes("estado='PAUSADO'")));
});
test('reversión recupera solo el cambio del lote y respeta visitas o modificaciones posteriores',async()=>{
 for(const [cambio,esperado]of [[{},'REVERTIDO'],[{encontrado:true},'NO_REVERTIDO'],[{updated_at:'más nuevo'},'NO_REVERTIDO'],[{localizador:true},'NO_REVERTIDO']]){
 const f=fixture({fase:'REVERTIENDO',f:{latitud:'-34.7010000',longitud:'-58.6010000',updated_at:'nuevo',...cambio}});await f.r.tick();assert.equal(f.item.estado,esperado);assert.equal(f.stats().escritura,esperado==='REVERTIDO'?1:0);
 }
});
test('otro tenant no puede leer el proceso aunque conozca su id',async()=>{
 const f=fixture({otraEmpresa:true}),h=f.r.handlers.find(x=>x.method==='GET'&&x.path==='/revision/:id');
 const error=await new Promise(resolve=>h.fn({params:{id},query:{}},{set(){return this;},json(){resolve(null);}},resolve));assert.equal(error.status,404);assert.equal(f.stats().escritura,0);
});
test('no aplica un lote sin confirmación explícita ni con cantidad desactualizada',async()=>{
 const f=fixture(),h=f.r.handlers.find(x=>x.path==='/revision/:id/aplicar');const e=await new Promise(resolve=>h.fn({params:{id},body:{}},{json(){resolve(null);}},resolve));assert.equal(e.status,400);assert.equal(f.stats().escritura,0);
 const g=fixture({fase:'DIAGNOSTICADO'}),hh=g.r.handlers.find(x=>x.path==='/revision/:id/aplicar');const ee=await new Promise(resolve=>hh.fn({params:{id},body:{confirmar:true,cantidad:300}},{json(){resolve(null);}},resolve));assert.equal(ee.status,409);assert.equal(g.stats().escritura,0);
});
test('permite aprobar 301 coincidencias con una sola confirmación sin limitar el lote a una página',async()=>{
 const f=fixture({fase:'DIAGNOSTICADO'}),h=f.r.handlers.find(x=>x.path==='/revision/:id/aplicar');const e=await new Promise(resolve=>h.fn({params:{id},body:{confirmar:true,cantidad:301}},{json(){resolve(null);}},resolve));assert.equal(e,null);assert(f.calls.some(([s])=>s.includes("SET estado='PROGRAMADO'")&&!s.includes('LIMIT')));assert.equal(f.stats().escritura,0);
});
test('la revisión especial solo admite propuesta exacta ROOFTOP y mantiene bloqueados verdes e historial',()=>{
 const p={latitud:-34.701,longitud:-58.601,direccion:datos().results[0].formatted_address,precision:'ROOFTOP'};
 assert.equal(core.candidatoRevisado({...ficha,original_comprobable:false},p).estado,'CANDIDATO');
 for(const f of [{encontrado:true},{historial:1},{localizador:true}])assert.equal(core.candidatoRevisado({...ficha,...f},p).estado,'PROTEGIDO');
 for(const edit of [{precision:'RANGE_INTERPOLATED'},{direccion:'Otra calle 123, González Catán, Argentina'},{direccion:'Avenida Test 124, González Catán, Argentina'},{latitud:-35},{direccion:'Avenida Test 123, Uruguay'}])assert.equal(core.candidatoRevisado(ficha,{...p,...edit}).estado,'REVISAR');
 assert.equal(core.candidatoRevisado(ficha,{...p,latitud:-34.7,longitud:-58.6}).estado,'COINCIDE');
});
test('la aprobación especial exige aceptar expresamente la incertidumbre y verifica cantidad de todo el lote',async()=>{
 const f=fixture({fase:'DIAGNOSTICADO'}),h=f.r.handlers.find(x=>x.path==='/revision/:id/aplicar-revisados');
 const solicitar=body=>new Promise(resolve=>h.fn({params:{id},body},{json(){resolve(null);}},resolve));
 assert.equal((await solicitar({confirmar:true,cantidad:301})).status,400);
 assert.equal((await solicitar({confirmar:true,aceptar_origen_sin_verificar:true,cantidad:300})).status,409);
 assert.equal(await solicitar({confirmar:true,aceptar_origen_sin_verificar:true,cantidad:301}),null);
 assert(f.calls.some(([s])=>s.includes("'revision_especial_autorizada',true")));assert.equal(f.stats().escritura,0);
});
test('incluso un lote especial ya aprobado respeta un verde, historial o ficha cambiada antes de escribir',async()=>{
 const p={latitud:-34.701,longitud:-58.601,direccion:datos().results[0].formatted_address,precision:'ROOFTOP',revision_especial_autorizada:true};
 for(const [extra,permitida]of [[{},true],[{encontrado:true},false],[{historial:1},false],[{localizador:true},false],[{updated_at:'más reciente'},false]]){
 const f=fixture({f:{original_comprobable:false,...extra},p});await f.r.tick();assert.equal(f.stats().escritura,permitida?1:0);
 }
});
