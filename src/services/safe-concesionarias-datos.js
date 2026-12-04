'use strict';
const fail=m=>Object.assign(Error(m),{status:400});
function datos(b){
 const razon_social=String(b.razon_social||'').trim();if(razon_social.length>200)throw fail('La razón social admite hasta 200 caracteres.');
 const original=String(b.cuit||'').trim(),cuit=original.replace(/[ .-]/g,'');if(original&&(!/^[0-9 .-]+$/.test(original)||!/^\d{11}$/.test(cuit)))throw fail('Ingresá el CUIT con 11 dígitos; puede llevar guiones.');
 const vacio=v=>v==null||String(v).trim()==='',sinLat=vacio(b.latitud),sinLng=vacio(b.longitud);if(sinLat!==sinLng)throw fail('Completá latitud y longitud, o dejá ambas vacías.');
 const latitud=sinLat?null:Number(String(b.latitud).replace(',','.')),longitud=sinLng?null:Number(String(b.longitud).replace(',','.'));
 if(latitud!==null&&(!Number.isFinite(latitud)||Math.abs(latitud)>90)||longitud!==null&&(!Number.isFinite(longitud)||Math.abs(longitud)>180))throw fail('Coordenadas GPS inválidas. Latitud: -90 a 90; longitud: -180 a 180.');
 return {razon_social,cuit,latitud,longitud};
}
module.exports={datos};
