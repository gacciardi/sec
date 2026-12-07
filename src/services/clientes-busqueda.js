'use strict';
const normalizar=v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/\s+/g,' ');
const sqlNormal=v=>`translate(lower(coalesce(${v},'')),'áéíóúüñ','aeiouun')`;
function condiciones(query,params){
 const buscar=normalizar(query.buscar).slice(0,200),palabras=buscar.split(' ').filter(Boolean).slice(0,12),campos=['c.nombre','c.codigo_cliente','c.direccion','c.localidad','r.nombre',"ur.nombre || ' ' || ur.apellido","uc.nombre || ' ' || uc.apellido"];
 let where='',orden='';
 for(const palabra of palabras){const numerico=palabras.length===1&&/^\d+$/.test(palabra),texto=numerico?palabra.replace(/^0+(?=\d)/,''):palabra,valor=texto.replace(/[\\%_]/g,'\\$&');params.push('%'+valor+'%');const p='$'+params.length;where+=' AND ('+campos.map(c=>sqlNormal(c)+' LIKE '+p).concat(numerico?[`ltrim(coalesce(c.codigo_cliente,''),'0') LIKE ${p}`]:[]).join(' OR ')+')';if(numerico)orden=`CASE WHEN ltrim(coalesce(c.codigo_cliente,''),'0')=ltrim(btrim(${p}::text,'%'),'0') THEN 0 ELSE 1 END, `;}
 for(const k of ['canal_id','frecuencia_id','ruta_id'])if(query[k]&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(query[k])))throw Object.assign(Error('Filtro inválido'),{status:400});
 for(const k of ['canal_id','frecuencia_id'])if(query[k]){params.push(query[k]);where+=` AND c.${k}=$${params.length}::uuid`;}
 return {where,orden};
}
module.exports={normalizar,condiciones};

