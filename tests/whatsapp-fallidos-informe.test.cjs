const {test}=require('node:test'),assert=require('node:assert/strict');
const {listar,MAX_FILAS}=require('../src/services/whatsapp-fallidos-informe');
const empresa='a03ebeaf-874e-45bf-880a-e3971b1eb6fb';
test('exportación mantiene número utilizado y actual y limita empresa y período',async()=>{
let args;const db={query:async(sql,p)=>{args=p;assert.match(sql,/w\.empresa_id=a\.empresa_id/);assert.match(sql,/w\.entregado_en IS NULL/);return {rows:[{telefono_utilizado:'111',telefono_actual:'222',codigo_error:131026}]};}};
const r=await listar(db,empresa,'2026-12-01','2026-12-01');
assert.deepEqual(args,[empresa,'2026-12-01','2026-12-01']);assert.equal(r.filas[0].telefono_utilizado,'111');assert.equal(r.filas[0].telefono_actual,'222');assert.match(r.filas[0].motivo,/Verificar/);
});
test('no descarga listados truncados ni permite empresa o período inválido',async()=>{
await assert.rejects(listar({query:async()=>({rows:Array(MAX_FILAS+1).fill({})})},empresa,'2026-12-01','2026-12-01'),/más corto/);
const db={query:()=>{throw Error('No debe consultar');}};
await assert.rejects(listar(db,'','2026-12-01','2026-12-01'),e=>e.status===403);
await assert.rejects(listar(db,empresa,'2026-12-02','2026-12-01'));
});
