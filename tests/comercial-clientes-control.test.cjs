const {test}=require('node:test'),assert=require('node:assert/strict');
const control=require('../src/services/comercial-clientes-control'),factory=require('../src/routes/comercial-clientes-control');
const actor={rol:'OPERADOR',sectores:['COMERCIAL'],empresa:'REBESA',id:'usuario'};
const upload={single:()=>((q,s,n)=>n())};
test('coordenadas vacías, cero y fuera de rango no son ubicaciones',()=>{
 for(const p of [[null,null],['',''],[' ',1],[0,0],[91,-58],[-34,-181]])assert.equal(control.valida(...p),false);
 assert.equal(control.valida('-34.5','-58.6'),true);
});
test('verificación consolida visitas y mantiene televentas separada de ejecución',()=>{
 const formato=require('../src/services/clientes-maestro-formato');
 const filas=formato.consolidarFilas([{Codigo:'7',ClienteNombre:'José',ModalidadTipoatencion:'PR',ModadalidadRutaVentaCodigo:'3',ModadlidadFrecVenta:'1-Lunes'},{Codigo:'7',ClienteNombre:'José',ModalidadTipoatencion:'PR',ModadalidadRutaVentaCodigo:'3',ModadlidadFrecVenta:'4-Jueves'}].map(formato.normalizarFila));
 const actuales=[{id:'a',codigo_cliente:'7',nombre:'JOSE',activo:true,modalidad:'PR',ruta:'3',dias:['LU','JU'],rotacion_dias:7}];
 assert.equal(control.comparar(filas,actuales).diferencias.length,0);
 filas.push(formato.normalizarFila({Codigo:'7',ClienteNombre:'José',ModalidadTipoatencion:'MK',ModadalidadRutaVentaCodigo:'4',ModadlidadFrecVenta:'2-Martes',Rotacion:14}));
 assert.match(control.comparar(filas,actuales).diferencias[0].maestro,/MK.*4.*MA.*14/);
 const r=control.comparar(filas,[...actuales,{id:'b',codigo_cliente:'8',nombre:'Otro'}]);
 assert.equal(r.diferencias.find(x=>x.codigo==='8').tipo,'Solo en SEC');
});
const resultado=()=>({status:'OK',results:[{geometry:{location_type:'ROOFTOP',location:{lat:-34.5,lng:-58.5}},address_components:[{types:['country'],short_name:'AR'},{types:['street_number'],long_name:'123'},{types:['locality'],long_name:'Morón'}]}]});
test('localización no guarda ciudades, otros países, direcciones ambiguas o coincidencias parciales',()=>{
 const cliente={localidad:'Moron'};
 assert.equal(control.elegirResultado(resultado(),cliente).estado,'LOCALIZADO');
 for(const modificar of [r=>r.results[0].partial_match=true,r=>r.results[0].geometry.location_type='APPROXIMATE',r=>r.results[0].address_components[0].short_name='UY',r=>r.results.push(r.results[0]),r=>r.results[0].address_components.pop()]){
 const r=resultado();modificar(r);assert.equal(control.elegirResultado(r,cliente).estado,'REVISAR');}
 assert.throws(()=>control.elegirResultado({status:'REQUEST_DENIED'},cliente),e=>e.status===503);
});
test('control de clientes rechaza choferes, vendedores y operadores de otro sector antes de acceder a fichas',async()=>{
 let consultas=0;const db={query:async()=>{consultas++;return {rows:[{id:'empresa',codigo:'REBESA'}]};}};
 for(const a of [{rol:'CONDUCTOR',sectores:['DISTRIBUCION']},{rol:'VENDEDOR',sectores:['COMERCIAL']},{rol:'OPERADOR',sectores:['DISTRIBUCION']}]){
 const r=factory(db,async()=>a,{sinWorker:true,upload});await assert.rejects(r.contexto({}),e=>e.status===403);
 }assert.equal(consultas,0);
 const r=factory(db,async()=>actor,{sinWorker:true,upload});assert.equal((await r.contexto({})).empresa_publica_id,'empresa');
});
test('el proceso omite una ficha que ya tiene coordenadas y no consulta al geocodificador',async()=>{
 let externas=0,guardados=0;const item={cliente_id:'cliente',direccion:'Calle 123',localidad:'Morón'},job={id:'proceso',empresa_id:'empresa',empresa_codigo:'REBESA'};
 const db={connect:async()=>({...db,release(){}}),query:async(sql,args)=>{
 if(sql.includes('to_regclass'))return {rows:[{tabla:true}]};
 if(sql.startsWith('CREATE'))return {rows:[]};
 if(sql.includes('pg_try_advisory_lock'))return {rows:[{ok:true}]};
 if(sql.includes("WHERE estado='EN_PROCESO'"))return {rows:[job]};
 if(sql.includes("estado='PENDIENTE'"))return {rows:[item]};
 if(sql.startsWith('SELECT c.id'))return {rows:[{...item,id:'cliente',latitud:-34.5,longitud:-58.5}]};
 if(sql.startsWith('UPDATE public.clientes c'))guardados++;
 if(sql.startsWith('UPDATE public.comercial_geolocalizaciones_items'))assert.equal(args[2],'OMITIDO');
 return {rows:[],rowCount:0};
 }};
 const r=factory(db,async()=>actor,{sinWorker:true,upload,fetch:async()=>{externas++;throw Error('No debe consultar');}});await r.tick();assert.equal(externas,0);assert.equal(guardados,0);
});

test('un cambio concurrente de coordenadas no se sobrescribe ni genera historial falso',async()=>{
 let updates=0,historial=0;const job={id:'p',empresa_id:'empresa',empresa_codigo:'REBESA'},item={cliente_id:'c',direccion:'Calle 123',localidad:'Morón'};
 const db={connect:async()=>({...db,release(){}}),query:async(sql,args)=>{
 if(sql.includes('to_regclass'))return {rows:[{tabla:true}]};
 if(sql.startsWith('CREATE'))return {rows:[]};
 if(sql.includes('pg_try_advisory_lock'))return {rows:[{ok:true}]};
 if(sql.includes("WHERE estado='EN_PROCESO'"))return {rows:[job]};
 if(sql.includes("estado='PENDIENTE'"))return {rows:[item]};
 if(sql.startsWith('SELECT c.id'))return {rows:[{...item,latitud:null,longitud:null}]};
 if(sql.startsWith('UPDATE public.clientes c')){updates++;assert.match(sql,/AND NOT \(c.latitud IS NOT NULL/);assert.match(sql,/c.direccion IS NOT DISTINCT FROM/);assert.equal(args[0],'REBESA');return {rows:[],rowCount:0};}
 if(sql.startsWith('INSERT INTO public.clientes_coordenadas_historial'))historial++;
 if(sql.startsWith('UPDATE public.comercial_geolocalizaciones_items'))assert.equal(args[2],'OMITIDO');
 return {rows:[],rowCount:0};
 }};
 const r=factory(db,async()=>actor,{sinWorker:true,upload,env:{GOOGLE_MAPS_GEOCODING_API_KEY:'solo-test'},fetch:async()=>({ok:true,json:async()=>resultado()})});await r.tick();assert.equal(updates,1);assert.equal(historial,0);
});

test('la verificación del Excel continúa al lector de archivos después de autorizar al operador',async()=>{
 const db={query:async()=>({rows:[{id:'empresa',codigo:'REBESA'}]})};
 const r=factory(db,async()=>actor,{sinWorker:true,upload});
 for(const path of ['/comercial/clientes-control/maestro/hojas','/comercial/clientes-control/verificacion']){
 const capa=r.stack.find(x=>x.route?.path===path);let llamado=false,error;
 const req={};await capa.route.stack[0].handle(req,{},e=>{llamado=true;error=e;});
 assert.equal(llamado,true);assert.equal(error,undefined);assert.equal(req.controlActor.empresa_publica_id,'empresa');
 }
});

test('localidades abreviadas y puntuación se normalizan solo para buscar, sin cambiar el maestro',()=>{
 for(const valor of ['V.DEL PINO','V. del Pino','V del Pino','Virrey del Pino'])assert.equal(control.localidadBusqueda(valor),'Virrey del Pino');
 for(const valor of ['G.CATAN','G:CATAN','G. Catán','Gonzalez Catan'])assert.equal(control.localidadBusqueda(valor),'González Catán');
 assert.equal(control.localidadBusqueda('LA FERRERE'),'Gregorio de Laferrere');
 assert.equal(control.localidadBusqueda('Libertad'),'Libertad');
 const c={direccion:'AV. LURO 6957',localidad:'V.DEL PINO'};
 assert.equal(control.consultaDireccion(c),'Avenida LURO 6957, Virrey del Pino, Buenos Aires, Argentina');
 assert.equal(c.direccion,'AV. LURO 6957');assert.equal(c.localidad,'V.DEL PINO');
 assert.equal(control.direccionBusqueda('MURGUIONDO 5166'),'MURGUIONDO 5166');
});
test('acepta abreviatura equivalente pero rechaza otra ciudad y mantiene coincidencias parciales para revisión',()=>{
 const r=resultado();r.results[0].address_components[2].long_name='Virrey del Pino';
 assert.equal(control.elegirResultado(r,{localidad:'V.DEL PINO'}).estado,'LOCALIZADO');
 assert.equal(control.elegirResultado(r,{localidad:'G.CATAN'}).estado,'REVISAR');
 r.results[0].partial_match=true;r.results[0].formatted_address='Calle correcta 123, Virrey del Pino';
 const out=control.elegirResultado(r,{localidad:'V.DEL PINO'});
 assert.equal(out.estado,'REVISAR');assert.match(out.detalle,/Google sugiere: Calle correcta/);
});
