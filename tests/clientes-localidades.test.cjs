'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const nombres=require('../src/services/clientes-localidades'),geo=require('../src/services/comercial-geo-revision'),busqueda=require('../src/services/comercial-clientes-control');
test('unifica variantes conocidas con puntos, espacios, dos puntos y tildes; no adivina otras ciudades',()=>{
 for(const v of ['G. Catan','G.CATAN','G:CATAN','G CATAN','Gonzalez Catan','GONZÁLEZ CATÁN'])assert.equal(nombres.canonica(v),'González Catán');
 for(const v of ['V. Del Pino','V.DEL PINO','Virrey del Pino','VIRREY DEL PINO'])assert.equal(nombres.canonica(v),'Virrey del Pino');
 for(const v of ['PONTEVEDRA','G. Rodriguez',null,''])assert.equal(nombres.canonica(v),v);
});
test('el geocodificador ya interpreta las abreviaturas; la unificación no obliga a mover ningún punto',()=>{
 assert.equal(busqueda.consultaDireccion({direccion:'Test 123',localidad:'G. Catan'}),busqueda.consultaDireccion({direccion:'Test 123',localidad:'González Catán'}));
 assert.equal(geo.mismaLocalidad('V.DEL PINO','Virrey del Pino'),true);assert.equal(geo.mismaLocalidad('G.CATAN','Virrey del Pino'),false);
 const f={direccion:'Test 123',localidad:'G.CATAN',latitud:'-34.7',longitud:'-58.6',radio_geocerca:30,updated_at:'igual'};
 assert.equal(geo.mismaFicha(f,{...f,localidad:'González Catán'}),true);assert.equal(geo.mismaFicha(f,{...f,localidad:'Pontevedra'}),false);
});
function fixture(fallar=false){const llamadas=[];const c={query:async(s,p)=>{llamadas.push([s,p]);if(s.startsWith('WITH anteriores'))return {rows:[{cliente_id:'22222222-2222-4222-8222-222222222222',anterior:'G.CATAN',nueva:'González Catán'}]};if(fallar&&s.startsWith('INSERT INTO public.comercial_localidades_historial'))throw Error('Falla de historial simulada');return {rows:[]};},release(){}};return {db:{connect:async()=>c},llamadas};}
test('la normalización cambia únicamente la localidad, se limita a la empresa y audita en la misma transacción',async()=>{
 const f=fixture(),a={empresa_publica_id:'33333333-3333-4333-8333-333333333333',usuario_id:'44444444-4444-4444-8444-444444444444'};
 const out=await nombres.aplicar(f.db,a);assert.equal(out.normalizados,1);
 const [sql,p]=f.llamadas.find(([s])=>s.startsWith('WITH anteriores'));assert.equal(p[0],a.empresa_publica_id);assert.match(sql,/SET localidad=a.nueva/);assert.doesNotMatch(sql,/updated_at|latitud|longitud|radio_geocerca/);
 assert(f.llamadas.some(([s])=>s.startsWith('INSERT INTO public.comercial_localidades_historial')));assert(f.llamadas.some(([s])=>s==='COMMIT'));
});
test('si falla la auditoría de localidades se revierte el lote',async()=>{const f=fixture(true);await assert.rejects(nombres.aplicar(f.db,{empresa_publica_id:'empresa',usuario_id:'actor'}));assert(f.llamadas.some(([s])=>s==='ROLLBACK'));assert(!f.llamadas.some(([s])=>s==='COMMIT'));});
