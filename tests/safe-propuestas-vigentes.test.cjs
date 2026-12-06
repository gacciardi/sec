const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),{vigentes}=require('../src/services/safe-propuestas-vigentes');
const p=(id,ordenes)=>({id,datos:{ruta:{ordenes}}});
test('no vuelve a mostrar propuestas de pedidos asignados a un viaje',()=>{const propuestas=[p('vieja',['asignada']),p('mixta',['asignada','libre']),p('vigente',['libre']),p('vacia',[])];assert.deepEqual(vigentes(propuestas,[{id:'libre'}]).map(p=>p.id),['vigente']);assert.equal(propuestas.length,4);});
test('sin pedidos libres no aparecen propuestas ni carga ficticia',()=>{assert.deepEqual(vigentes([p('antigua',['pedido'])],[]),[]);});
