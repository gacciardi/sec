'use strict';
const crypto=require('node:crypto');
const {normalizar,codigo,normalizarTelefono,telefono,preparar}=require('../services/distribucion-telefonos-importacion');
module.exports=function(db){
 const express=require('express'),multer=require('multer'),ExcelJS=require('exceljs');
 const router=express.Router(),wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next),upload=multer({storage:multer.memoryStorage(),limits:{fileSize:8*1024*1024}});
 const error=(s,status=400)=>Object.assign(Error(s),{status});
 router.use('/telefonos-clientes',(req,res,next)=>{res.set('Cache-Control','no-store');return ['ADMIN','SUPERVISOR','OPERADOR'].includes(req.actor.rol)?next():next(error('Acceso restringido',403));});
 let inicializacion;
 async function iniciar(){if(!inicializacion)inicializacion=db.query(`CREATE TABLE IF NOT EXISTS distribucion.telefonos_clientes(empresa_id uuid NOT NULL REFERENCES distribucion.empresas(id),cliente_id uuid NOT NULL REFERENCES public.clientes(id),telefono text NOT NULL,actualizado_en timestamptz NOT NULL DEFAULT now(),actor_id uuid NOT NULL,PRIMARY KEY(empresa_id,cliente_id));CREATE TABLE IF NOT EXISTS distribucion.telefonos_importaciones(id uuid PRIMARY KEY,empresa_id uuid NOT NULL REFERENCES distribucion.empresas(id),actor_id uuid NOT NULL,filas jsonb NOT NULL,expira timestamptz NOT NULL DEFAULT now()+interval '2 hours',confirmada_en timestamptz);`).catch(e=>{inicializacion=null;throw e;});await inicializacion;}
 async function catalogo(c,empresa){await iniciar();return (await c.query(`SELECT c.id,dc.codigo,c.nombre,c.direccion,c.localidad,c.activo,t.telefono AS telefono_actual FROM distribucion.clientes dc JOIN public.clientes c ON c.id=dc.cliente_id LEFT JOIN distribucion.telefonos_clientes t ON t.empresa_id=dc.empresa_id AND t.cliente_id=dc.cliente_id WHERE dc.empresa_id=$1 AND c.deleted_at IS NULL ORDER BY c.nombre,c.id`,[empresa])).rows;}
 router.get('/telefonos-clientes/catalogo',wrap(async(req,res)=>res.json(await catalogo(db,req.actor.empresa_id))));
 router.get('/telefonos-clientes',wrap(async(req,res)=>{await iniciar();const buscar=String(req.query.buscar||'').trim().slice(0,150),offset=Math.max(0,parseInt(req.query.offset,10)||0);const where=`FROM distribucion.telefonos_clientes t JOIN distribucion.clientes dc ON dc.empresa_id=t.empresa_id AND dc.cliente_id=t.cliente_id JOIN public.clientes c ON c.id=t.cliente_id WHERE t.empresa_id=$1 AND c.deleted_at IS NULL AND ($2='' OR c.nombre ILIKE '%'||$2||'%' OR dc.codigo ILIKE '%'||$2||'%' OR t.telefono ILIKE '%'||$2||'%')`;const total=await db.query('SELECT count(*)::int AS total '+where,[req.actor.empresa_id,buscar]);const r=await db.query('SELECT dc.codigo,c.nombre,c.direccion,t.telefono,t.actualizado_en '+where+' ORDER BY c.nombre,c.id LIMIT 50 OFFSET $3',[req.actor.empresa_id,buscar,offset]);res.json({filas:r.rows,total:total.rows[0].total});}));
 router.get('/telefonos-clientes/revision-pendiente',wrap(async(req,res)=>{
  await iniciar();const i=(await db.query('SELECT id,filas,expira,confirmada_en,expira>now() AS vigente FROM distribucion.telefonos_importaciones WHERE empresa_id=$1 AND actor_id=$2 ORDER BY expira DESC,id DESC LIMIT 1',[req.actor.empresa_id,req.actor.id])).rows[0];
  if(!i||i.confirmada_en||!i.vigente)return res.json({pendiente:false});
  res.json({pendiente:true,id:i.id,filas:i.filas,clientes:await catalogo(db,req.actor.empresa_id),expira:i.expira});
 }));
 router.post('/telefonos-clientes/revisar',upload.single('archivo'),wrap(async(req,res)=>{
  if(!req.file||!req.file.originalname.toLowerCase().endsWith('.xlsx'))throw error('Seleccioná un archivo Excel .xlsx con Nombre y Telefono');
  let libro;try{libro=new ExcelJS.Workbook();await libro.xlsx.load(req.file.buffer);}catch{throw error('No se pudo leer el Excel');}
  const hoja=libro.worksheets[0];if(!hoja||hoja.rowCount>10001)throw error('El archivo debe contener hasta 10.000 contactos');
  const texto=celda=>{if(celda.type===ExcelJS.ValueType.Formula)throw error('El archivo contiene fórmulas; convertí las columnas a valores');return celda.text;};
  const encabezados=new Map();hoja.getRow(1).eachCell((c,i)=>encabezados.set(normalizar(texto(c)),i));const ni=encabezados.get('NOMBRE')||encabezados.get('CLIENTENOMBRE'),ti=encabezados.get('TELEFONO'),ci=encabezados.get('CODIGO')||encabezados.get('CODIGO CLIENTE')||encabezados.get('NUMERO DE CLIENTE');if(!ti||(!ni&&!ci))throw error('Faltan las columnas Telefono y Codigo (o Nombre) en la primera hoja');
  const filas=[];for(let i=2;i<=hoja.rowCount;i++){const row=hoja.getRow(i),nombre=ni?texto(row.getCell(ni)):'',tel=texto(row.getCell(ti)),cod=ci?texto(row.getCell(ci)):null;if(nombre||tel||cod)filas.push({fila:i,nombre,telefono:tel,...(ci?{codigo:cod,usar_codigo:true}:{})});}
  if(!filas.length)throw error('El listado está vacío');const clientes=await catalogo(db,req.actor.empresa_id),revision=preparar(filas,clientes);await iniciar();const id=crypto.randomUUID();await db.query('DELETE FROM distribucion.telefonos_importaciones WHERE expira<now() AND empresa_id=$1',[req.actor.empresa_id]);await db.query('INSERT INTO distribucion.telefonos_importaciones(id,empresa_id,actor_id,filas) VALUES($1,$2,$3,$4)',[id,req.actor.empresa_id,req.actor.id,JSON.stringify(revision)]);res.json({id,filas:revision,clientes});
 }));
 router.post('/telefonos-clientes/confirmar',wrap(async(req,res)=>{
  const b=req.body;if(!/^[a-f0-9-]{36}$/.test(b.id||'')||!Array.isArray(b.selecciones)||!b.selecciones.length||b.selecciones.length>10000)throw error('Seleccioná contactos de una revisión válida');await iniciar();const c=await db.connect();try{await c.query('BEGIN');
   const r=await c.query('SELECT * FROM distribucion.telefonos_importaciones WHERE id=$1 AND empresa_id=$2 AND actor_id=$3 AND expira>now() FOR UPDATE',[b.id,req.actor.empresa_id,req.actor.id]);if(!r.rowCount)throw error('La revisión venció; volvé a cargar el Excel',409);if(r.rows[0].confirmada_en)throw error('Esta importación ya fue confirmada',409);
   const filas=r.rows[0].filas,cat=new Map((await catalogo(c,req.actor.empresa_id)).map(x=>[x.id,x])),clientes=new Set(cat.keys()),vistos=new Set(),contactos=new Set(),selecciones=[];
   for(const s of b.selecciones){const f=filas.find(x=>x.fila===s.fila);if(!f||!f.telefono||!clientes.has(s.cliente_id)||cat.get(s.cliente_id).activo===false||f.usar_codigo&&codigo(cat.get(s.cliente_id).codigo)!==f.codigo||vistos.has(s.fila)||contactos.has(s.cliente_id))throw error('Revisá la selección: un teléfono principal por cliente, sin duplicados');if(f.original!=null&&normalizarTelefono(f.original,cat.get(s.cliente_id).telefono_actual).telefono!==f.telefono)throw error('Cambió la normalización del teléfono. Volvé a cargar el archivo y revisar antes de confirmar.',409);vistos.add(s.fila);contactos.add(s.cliente_id);selecciones.push({cliente_id:s.cliente_id,telefono:f.telefono});}
   // Serializar importaciones de la empresa, sin exponer contactos a otros perfiles.
   await c.query('SELECT id FROM distribucion.empresas WHERE id=$1 FOR UPDATE',[req.actor.empresa_id]);
   await c.query(`INSERT INTO distribucion.telefonos_clientes(empresa_id,cliente_id,telefono,actor_id) SELECT $1::uuid,t.cliente_id,t.telefono,$2::uuid FROM jsonb_to_recordset($3::jsonb) AS t(cliente_id uuid,telefono text) ON CONFLICT(empresa_id,cliente_id) DO UPDATE SET telefono=excluded.telefono,actor_id=excluded.actor_id,actualizado_en=now()`,[req.actor.empresa_id,req.actor.id,JSON.stringify(selecciones)]);
   await c.query('UPDATE distribucion.telefonos_importaciones SET confirmada_en=now(),filas=$2 WHERE id=$1',[b.id,JSON.stringify([])]);await c.query('INSERT INTO distribucion.auditoria(empresa_id,actor_id,accion,detalle) VALUES($1,$2,$3,$4)',[req.actor.empresa_id,req.actor.id,'IMPORTAR_TELEFONOS_CLIENTES',JSON.stringify({cantidad:selecciones.length,importacion_id:b.id})]);await c.query('COMMIT');res.json({guardados:selecciones.length});
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 }));
 return router;
};
module.exports.normalizar=normalizar;module.exports.telefono=telefono;module.exports.preparar=preparar;




