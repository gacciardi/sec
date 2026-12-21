'use strict';
const S=require('../services/safe-logistica'),F=require('../services/safe-facturacion');
module.exports=db=>{const r=require('express').Router(),wrap=f=>(q,s,n)=>Promise.resolve().then(()=>f(q,s)).catch(e=>n(e.code==='23505'?S.fail('Uno de los cargos ya fue incluido. Actualizá el listado.',409):e)),eid=q=>q.safe.id,aid=q=>q.safe.actor.usuario_id||q.safe.actor.id;
r.use(async(q,s,n)=>{try{if(q.safe?.area!=='WAREHOUSE'||q.safe.codigo.toLowerCase()!=='safe')throw S.fail('Facturación corresponde a Warehouse de Safe',403);await F.preparar(db);n();}catch(e){n(e);}});
r.get('/contexto',wrap(async(q,s)=>s.json({...await F.contexto(db,eid(q)),administrar:['ADMIN','SUPERVISOR'].includes(q.safe.actor.rol)})));
r.get('/consulta',wrap(async(q,s)=>s.json(await F.consulta(db,eid(q),{desde:q.query.desde,hasta:q.query.hasta,importador_id:q.query.importador_id,origen:q.query.origen,incluir_resumidos:q.query.incluir_resumidos==='1'}))));
r.get('/tarifas',wrap(async(q,s)=>s.json(await F.tarifas(db,eid(q),q.query.fecha))));
r.get('/',wrap(async(q,s)=>s.json(await F.pendientes(db,eid(q),q.query.mes))));
r.post('/servicios',wrap(async(q,s)=>s.status(201).json(await F.guardarServicio(db,eid(q),aid(q),q.body))));
r.put('/servicios/:id',wrap(async(q,s)=>s.json(await F.guardarServicio(db,eid(q),aid(q),q.body,q.params.id))));
r.post('/servicios/:id/baja',wrap(async(q,s)=>s.json(await F.bajaServicio(db,eid(q),aid(q),q.params.id,q.body?.revision))));
r.get('/resumenes',wrap(async(q,s)=>s.json(await F.resumenes(db,eid(q)))));
r.post('/resumenes',wrap(async(q,s)=>s.status(201).json(await F.crearResumen(db,eid(q),aid(q),q.body||{}))));
r.get('/resumenes/:id',wrap(async(q,s)=>s.json(await F.leerResumen(db,eid(q),q.params.id))));
r.put('/resumenes/:id/estado',wrap(async(q,s)=>{if(!['ADMIN','SUPERVISOR'].includes(q.safe.actor.rol))throw S.fail('Solo administración o supervisión puede cancelar resúmenes o registrar facturas',403);s.json(await F.estadoResumen(db,eid(q),aid(q),q.params.id,q.body||{}));}));
return r;};

