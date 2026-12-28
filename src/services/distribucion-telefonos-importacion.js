'use strict';
const normalizar=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim().replace(/\s+/g,' ');
const codigo=s=>String(s??'').trim().replace(/^0+(?=\d)/,'');
const nacional=s=>/^(?:11\d{8}|[23]\d{9})$/.test(s)&&!(/^(\d)\1+$/.test(s));
function normalizarTelefono(valor,actual=''){
 const original=String(valor??'').trim();if(!original)return {telefono:null,motivo:'Sin teléfono en el maestro'};
 if(!/^[+\d\s().-]+$/.test(original))return {telefono:null,motivo:'Texto, varios números o separadores ambiguos: revisar teléfono'};
 let d=original.replace(/[\s().-]/g,'');if(d.startsWith('00'))d='+'+d.slice(2);
 if(d.startsWith('+')){if(!/^\+[1-9]\d{7,14}$/.test(d))return {telefono:null,motivo:'Número internacional incompleto o inválido'};if(!d.startsWith('+54'))return {telefono:d,motivo:'Formato internacional conservado'};d=d.slice(1);}
 if(d.length===13&&d.startsWith('549')&&nacional(d.slice(3)))return {telefono:'+'+d,motivo:'Formato argentino internacional'};
 if(d.length===12&&d.startsWith('54')&&nacional(d.slice(2)))return {telefono:'+549'+d.slice(2),motivo:'Se agregó 9 al formato argentino de WhatsApp'};
 if(d.startsWith('0'))d=d.slice(1);
 if(nacional(d))return {telefono:'+549'+d,motivo:'Se agregó país 54 y prefijo 9'};
 // Quitar 15 únicamente después de un código de área explícito.
 if(d.length===12){const candidatos=[];for(const n of [2,3,4]){const area=d.slice(0,n);if((n===2?area==='11':/^[23]\d+$/.test(area))&&d.slice(n,n+2)==='15'){const candidato=area+d.slice(n+2);if(nacional(candidato))candidatos.push(candidato);}}if(new Set(candidatos).size===1)return {telefono:'+549'+candidatos[0],motivo:'Se quitó 15 después del código de área'};}
 // Sin área: solo recuperar la ya registrada para el MISMO cliente y abonado.
 const viejo=String(actual||'').replace(/[\s().-]/g,''),abonado=d.length===10&&d.startsWith('15')?d.slice(2):d.length===8?d:null;
 if(abonado&&/^\+54911\d{8}$/.test(viejo)&&viejo.endsWith(abonado))return {telefono:viejo,motivo:'Área 11 verificada contra el teléfono del mismo cliente en SEC'};
 return {telefono:null,motivo:abonado?'Falta código de área: no se completó por suposición':'Longitud o prefijo inválido: revisar teléfono'};
}
const telefono=v=>normalizarTelefono(v).telefono;
function preparar(filas,clientes){
 const nombres=new Map(),codigos=new Map();for(const c of clientes){const n=normalizar(c.nombre),k=codigo(c.codigo);if(!nombres.has(n))nombres.set(n,[]);nombres.get(n).push(c);if(!codigos.has(k))codigos.set(k,[]);codigos.get(k).push(c);}
 const salida=filas.map((f,i)=>{const usarCodigo=f.usar_codigo===true||f.codigo!=null,k=codigo(f.codigo),n=normalizar(f.nombre),coincidencias=usarCodigo?(k?codigos.get(k)||[]:[]):nombres.get(n)||[],unico=coincidencias.length===1&&(usarCodigo||n.split(' ').length>=2),c=unico?coincidencias[0]:null,tel=normalizarTelefono(f.telefono,c?.telefono_actual);
 const motivo=usarCodigo&&!k?'Falta número de cliente':usarCodigo&&!coincidencias.length?'Número de cliente no encontrado en esta empresa':coincidencias.length>1?(usarCodigo?'Número de cliente duplicado en SEC':'Nombre repetido en SEC'):c?.activo===false?'Cliente inactivo: revisar antes de importar':!tel.telefono?tel.motivo:unico?(usarCodigo?'Coincidencia por número de cliente':'Coincidencia exacta'):'Elegir cliente';
 return {fila:f.fila||i+2,codigo:k,usar_codigo:usarCodigo,nombre:String(f.nombre??'').slice(0,200),original:String(f.telefono??'').slice(0,100),telefono:tel.telefono,normalizacion:tel.motivo,cliente_id:c?.id||null,motivo,seleccionado:!!(unico&&tel.telefono&&c.activo!==false)};});
 const porCliente=new Map();for(const r of salida)if(r.cliente_id){if(!porCliente.has(r.cliente_id))porCliente.set(r.cliente_id,[]);porCliente.get(r.cliente_id).push(r);}for(const grupo of porCliente.values())if(grupo.length>1)for(const r of grupo){r.seleccionado=false;r.motivo=new Set(grupo.map(x=>x.telefono)).size>1?'Varios teléfonos: elegir uno':'Contacto repetido: elegir una fila';}
 return salida;
}
module.exports={normalizar,codigo,nacional,normalizarTelefono,telefono,preparar};

