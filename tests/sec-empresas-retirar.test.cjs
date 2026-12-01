const {test}=require('node:test'),assert=require('node:assert/strict');
const servicio=require('../src/services/sec-empresas-retirar');
const id='11111111-1111-4111-8111-111111111111',dist='22222222-2222-4222-8222-222222222222',sector='33333333-3333-4333-8333-333333333333';
function base(usado=false,registro=null){
 const consultas=[];
 const c={query:async(sql,p)=>{consultas.push([sql,p]);
 if(sql.startsWith('SELECT id,codigo'))return {rows:[{id,codigo:'prueba',nombre:'Prueba',activo:true}]};
 if(sql.startsWith('SELECT restaurada_en'))return {rows:registro?[registro]:[]};
 if(sql.startsWith('SELECT id,activo FROM distribucion'))return {rows:[{id:dist,activo:true}]};
 if(sql.startsWith('SELECT id,activo FROM public.sectores'))return {rows:[{id:sector,activo:false}]};
 if(sql.startsWith('SELECT DISTINCT'))return {rows:[{esquema:'public',tabla:'sectores',columna:'empresa_id',tipo:'empresa'},{esquema:'public',tabla:'usuarios',columna:'empresa_id',tipo:'empresa'},{esquema:'distribucion',tabla:'repartos',columna:'empresa_id',tipo:'empresa'}]};
 if(sql.startsWith('SELECT EXISTS'))return {rows:[{usado}]};
 if(sql.startsWith('SELECT estado_anterior'))return {rows:registro?[registro]:[]};
 if(/^(INSERT|UPDATE)/.test(sql))return {rowCount:1,rows:[]};
 throw Error(sql);
 }};return {c,consultas};
}
test('retira una empresa sin uso conservando datos y estados anteriores para restaurar',async()=>{
 const {c,consultas}=base();await servicio.retirar(c,id);
 assert(!consultas.some(([s])=>/^DELETE|TRUNCATE/.test(s)));
 const guardado=consultas.find(([s])=>s.startsWith('INSERT INTO public.sec_empresas_retiradas'));
 assert.equal(JSON.parse(guardado[1][1]).sectores[0].activo,false);
 assert(consultas.some(([s])=>s==='UPDATE public.empresas SET activo=false WHERE id=$1'));
 const consultasUso=consultas.filter(([s])=>s.startsWith('SELECT EXISTS'));
 for(const [,p] of consultasUso)assert.deepEqual(p[0],[id,dist]);
});
test('bloquea empresas con usuarios u operaciones antes de realizar cualquier cambio',async()=>{
 const {c,consultas}=base(true);await assert.rejects(servicio.retirar(c,id),e=>e.status===409);
 assert(!consultas.some(([s])=>/^(INSERT|UPDATE)/.test(s)));
});
test('una segunda eliminación no cambia el estado guardado para restaurar',async()=>{
 const {c,consultas}=base(false,{restaurada_en:null});const r=await servicio.retirar(c,id);
 assert.equal(r.ya_retirada,true);assert(!consultas.some(([s])=>/^(INSERT|UPDATE)/.test(s)));
});
test('restaurar no activa sectores que estaban inactivos y no borra historial',async()=>{
 const {c,consultas}=base(false,{restaurada_en:null,estado_anterior:{distribucion:[{id:dist,activo:true}],sectores:[{id:sector,activo:false}]}});
 await servicio.restaurar(c,id);
 const sectorUpdate=consultas.find(([s])=>s.startsWith('UPDATE public.sectores SET activo=$2'));
 assert.deepEqual(sectorUpdate[1],[sector,false,id]);
 assert(!consultas.some(([s])=>/^DELETE/.test(s)));
});
test('solo Master puede eliminar o restaurar empresas',async()=>{
 const factory=require('../src/routes/distribucion-master');
 const r=factory({query:()=>{throw Error('No debe consultar DB');}},()=>{},()=>{}).router;
 for(const accion of ['retirar','restaurar']){
 const capa=r.stack.find(x=>x.route?.path==='/master/configuracion/empresas/:id/'+accion);
 let error;await capa.route.stack[0].handle({actor:{rol:'ADMIN',es_master:false},params:{id},body:{confirmar:true}},{},e=>error=e);
 assert.equal(error.status,403);
 }
});

test('las dos respuestas iniciales automáticas no bloquean; una respuesta personalizada sí',async()=>{
 for(const personalizada of [false,true]){
 let verificada=false;
 const c={query:async(sql,p)=>{
 if(sql.startsWith('SELECT DISTINCT'))return {rows:[{esquema:'distribucion',tabla:'oficina_respuestas',columna:'empresa_id',tipo:'empresa'}]};
 assert.match(sql,/AND NOT \(activo=true AND/);assert.match(sql,/codigo='ESPERAR' AND nombre='Esperar en el cliente'/);assert.match(sql,/codigo='CONTINUAR' AND nombre='Seguir a otro cliente'/);assert.deepEqual(p[0],[id,dist]);verificada=true;
 return {rows:[{usado:personalizada}]};
 }};
 const run=servicio.verificarSinUso(c,{id,codigo:'prueba'},[{id:dist}],[]);
 if(personalizada)await assert.rejects(run,e=>e.status===409);else await run;
 assert.equal(verificada,true);
 }
});
