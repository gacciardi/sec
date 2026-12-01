const {test}=require('node:test'),assert=require('node:assert/strict');
const {aplicar,seleccionar,textoSugerido}=require('../src/services/comercial-sugerencias');
const proceso='11111111-1111-4111-8111-111111111111',cliente='22222222-2222-4222-8222-222222222222';
const actor={empresa_publica_id:'33333333-3333-4333-8333-333333333333',codigo:'REBESA',usuario_id:'44444444-4444-4444-8444-444444444444'};
const item={estado:'REVISAR',direccion:'Calle 123',localidad:'G.CATAN',detalle:'Revisar. Google sugiere: Calle 123, González Catán, Argentina.'};
const datos=()=>({status:'OK',results:[{formatted_address:'Calle 123, González Catán, Argentina',geometry:{location_type:'APPROXIMATE',location:{lat:-34.7,lng:-58.6}},address_components:[{types:['country'],short_name:'AR'}]}]});
function base(op={}){
 const llamadas=[];let lecturas=0;
 const db={connect:async()=>({...db,release(){llamadas.push(['release']);}}),query:async(sql,p)=>{
 llamadas.push([sql,p]);
 if(sql.startsWith('SELECT i.*')){assert.equal(p[2],actor.empresa_publica_id);lecturas++;return {rows:op.sinAcceso?[]:[lecturas===1?{...item,...op.previo}:{...item,...op.actual}]};}
 if(sql.startsWith('SELECT c.id')){assert.match(sql,/FOR UPDATE OF c/);assert.equal(p[0],'REBESA');return {rows:[{id:cliente,latitud:null,longitud:null,direccion:item.direccion,localidad:item.localidad,...op.ficha}]};}
 if(/^(BEGIN|COMMIT|ROLLBACK|UPDATE|INSERT)/.test(sql))return {rows:[],rowCount:1};
 throw Error('Consulta inesperada: '+sql);
 }};
 return {db,llamadas};
}
test('selección manual admite la ubicación aproximada mostrada, pero nunca otra sugerencia ni otro país',()=>{
 assert.equal(seleccionar(datos(),textoSugerido(item.detalle)).aproximada,true);
 const d=datos();d.results[0].formatted_address='Otra calle';assert.throws(()=>seleccionar(d,textoSugerido(item.detalle)),e=>e.status===409);
 d.results[0].formatted_address=datos().results[0].formatted_address;d.results[0].address_components[0].short_name='UY';assert.throws(()=>seleccionar(d,textoSugerido(item.detalle)));
});
test('guarda solamente coordenadas, conserva dirección y registra autor e historial en una transacción',async()=>{
 const {db,llamadas}=base();await aplicar(db,actor,proceso,cliente,async()=>datos());
 const update=llamadas.find(([s])=>s.startsWith('UPDATE public.clientes SET'));
 assert.match(update[0],/SET latitud=/);assert.doesNotMatch(update[0],/direccion\s*=/);
 const historial=llamadas.find(([s])=>s.startsWith('INSERT INTO public.clientes_coordenadas_historial'));
 assert.equal(historial[1][5],actor.usuario_id);assert(llamadas.some(([s])=>s==='COMMIT'));
 assert.match(llamadas.find(([s])=>s.startsWith('UPDATE public.comercial_geolocalizaciones_items'))[1][2],/aproximada elegida manualmente/);
});
test('rechaza otra empresa antes de consultar Google o modificar una ficha',async()=>{
 const {db,llamadas}=base({sinAcceso:true});let externas=0;
 await assert.rejects(aplicar(db,actor,proceso,cliente,async()=>{externas++;return datos();}),e=>e.status===404);
 assert.equal(externas,0);assert(!llamadas.some(([s])=>s.startsWith('UPDATE')));
});
test('protege las coordenadas y direcciones cambiadas desde otra PC',async()=>{
 for(const ficha of [{latitud:-34,longitud:-58},{direccion:'Nueva dirección'}]){
 const {db,llamadas}=base({ficha});await assert.rejects(aplicar(db,actor,proceso,cliente,async()=>datos()),e=>e.status===409);
 assert(llamadas.some(([s])=>s==='ROLLBACK'));assert(!llamadas.some(([s])=>s.startsWith('UPDATE public.clientes')));
 }
});
test('repetir Utilizar no duplica el historial ni sobrescribe la ubicación',async()=>{
 const {db,llamadas}=base({previo:{estado:'LOCALIZADO'}});let externas=0;
 const out=await aplicar(db,actor,proceso,cliente,async()=>{externas++;return datos();});
 assert.equal(out.ya_aplicada,true);assert.equal(externas,0);assert(!llamadas.some(([s])=>s.startsWith('INSERT')));
});
