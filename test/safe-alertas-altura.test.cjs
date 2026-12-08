const test=require('node:test'),assert=require('node:assert/strict');
const route=require('../src/routes/safe-alertas-altura');
const id='268be85b-df10-4c2a-ad49-d474d7f992ae';
const fail=(message,status)=>Object.assign(Error(message),{status});
function fixture(viaje){
 const handlers={},queries=[];
 const query=async(sql,params)=>{
  queries.push([sql,params]);
  if(sql.includes('SELECT estado FROM'))return {rowCount:viaje?1:0,rows:viaje?[{estado:viaje}]:[]};
  if(sql.includes('INSERT INTO'))return {rowCount:1};
  if(sql.includes('SELECT a.id'))return {rows:[{viaje:'514',distancia_m:5000}]};
  return {rows:[]};
 };
 const r={post:(p,f)=>handlers.post=f,get:(p,f)=>handlers.get=f},db={query};
 const S={id:v=>{if(v!==id)throw fail('id inválido',400);return v;},fail,tx:(_,f)=>f(db)};
 const a=route(r,db,S,f=>f);a.conductor();a.oficina();
 const q={choferSafe:{id:'empresa',actor:{id:'conductor'}},safe:{id:'empresa',area:'LOGISTICA',dist:'distribucion'},params:{id},
  body:{aviso_id:id,distancia_m:4800,altura_m:4.1,registrado_ms:Date.now()}};
 const result={};const s={json:x=>{result.body=x;},set:(k,v)=>{result[k]=v;return s;}};
 return {q,queries,result,post:()=>handlers.post(q,s),get:()=>handlers.get(q,s)};
}
test('solo guarda un aviso válido del conductor y viaje propios en marcha',async()=>{
 const f=fixture('EN_VIAJE');await f.post();assert.deepEqual(f.result.body,{ok:true,nuevo:true});
 const select=f.queries.find(x=>x[0].includes('SELECT estado'));
 assert.deepEqual(select[1],['empresa','conductor',id]);
 const insert=f.queries.find(x=>x[0].includes('INSERT INTO'));
 assert.deepEqual(insert[1].slice(0,6),[id,'empresa',id,'conductor',4800,4.1]);
 assert.match(insert[0],/ON CONFLICT\(id\) DO NOTHING/);
});
test('no emite avisos para viajes ajenos ni finalizados',async()=>{
 for(const [estado,status] of [[null,404],['FINALIZADO',409]]){
  const f=fixture(estado);await assert.rejects(f.post(),{status});
  assert.ok(!f.queries.some(x=>x[0].includes('INSERT INTO')));
 }
});
test('rechaza eventos vencidos, distancia inválida o altura no numérica',async()=>{
 for(const patch of [{registrado_ms:Date.now()-160000},{distancia_m:5001},{altura_m:'4.1'}]){
  const f=fixture('EN_VIAJE');Object.assign(f.q.body,patch);await assert.rejects(f.post(),{status:400});assert.equal(f.queries.length,0);
 }
});
test('la oficina lee solo alertas recientes de su empresa y no Warehouse',async()=>{
 const f=fixture('EN_VIAJE');await f.get();
 assert.deepEqual(f.result.body,{avisos:[{viaje:'514',distancia_m:5000}]});
 assert.deepEqual(f.queries.at(-1)[1],['empresa','distribucion']);
 assert.equal(f.result['Cache-Control'],'no-store');
 f.q.safe.area='WAREHOUSE';await assert.rejects(f.get(),{status:403});
});
