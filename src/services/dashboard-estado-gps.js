'use strict';
const LIMITE_GPS_MS=5*60*1000;
function instante(v){if(v==null||v==='')return NaN;if(v instanceof Date)return v.getTime();const s=String(v).trim().replace(' ','T');return Date.parse(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)?s:s+'Z');}
function clasificar(r,ahora=Date.now()){
 const gps=instante(r.ultimo_gps),cierre=instante(r.cierre_sesion),minutos=Number.isFinite(gps)?Math.max(0,Math.floor((ahora-gps)/60000)):null;
 let estado;
 if(r.estado_sesion==='CERRADA'&&Number.isFinite(cierre)&&(!Number.isFinite(gps)||gps<=cierre))estado='SESION_CERRADA';
 else if(!Number.isFinite(gps))estado='SIN_GPS';
 else if(ahora-gps>LIMITE_GPS_MS)estado='GPS_DESACTUALIZADO';
 else if(r.llegada_actual)estado='EN_CLIENTE';
 else estado='REPORTANDO';
 return {estado_seguimiento:estado,minutos_sin_gps:minutos,cierre_sesion:r.cierre_sesion||null};
}
module.exports={clasificar,LIMITE_GPS_MS};
